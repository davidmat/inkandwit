/**
 * The API Worker's side of the admin portal (decisions 762 and 763; docs/admin-portal.md): the
 * sign-in hand-off with its fresh passkey check, the portal's sessions, `AdminService`, the audit
 * log, and the rule that nothing the portal can ask for comes from a library. The portal Worker
 * itself is tested in apps/admin.
 */

import { env } from "cloudflare:test";
import {
  ADMIN_API_METHODS,
  type AdminApi,
  type AuditPage,
  type AuditVia,
  FAIR_USE_DEFAULTS,
  integrationFigures,
  isRefused,
  MEMBERS_PAGE,
  MOVES_AT_ONCE,
  type PortalIntegration,
  type PortalReport,
  type PortalStatistics,
  sharedAddress,
  sharedKey,
} from "@library/schema";
import { CONTRACT } from "@library/schema/contract";
import { withoutLibraryWords } from "@library/schema/logs";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import * as changes from "../src/admin";
import { actorOf, auditRecord } from "../src/admin-audit";
import { PASSKEY_FRESH_MS } from "../src/admin-door";
import { runJobNow } from "../src/admin-jobs";
import { ADMIN_SESSION_TTL_MS, ADMIN_TICKET_TTL_MS, AdminService } from "../src/admin-service";
import { forgetSettings, workloadConfig } from "../src/ai";
import { NOT_VERIFIED } from "../src/auth";
import { BenchService } from "../src/bench-service";
import { answerDataRequest, askDataRequest } from "../src/data-requests";
import { fairUse, fairUseFigures, setAllowance, setFairUse } from "../src/fair-use";
import { through } from "../src/integrations/gateway";
import {
  approveRequest,
  declineRequest,
  requestsOpen,
  setRequestsOpen,
} from "../src/invite-requests";
import { setInvitesLeft } from "../src/invites";
import { useKeeper } from "../src/keeper";
import { memberLimits, setMemberLimits } from "../src/limits";
import { useFeeds } from "../src/made-feeds";
import { changeMember } from "../src/members";
import { readReport, readReportCopy } from "../src/reports";
import { useSharedWork } from "../src/shared-work";
import { rollUp } from "../src/statistics";
import { newId, sha256Hex } from "../src/util";
import { SoftwareAuthenticator } from "./authenticator";
import { StandInFeeds } from "./feeds";
import {
  ARTICLE,
  call,
  cookieFrom,
  createInvite,
  createUser,
  drainQueue,
  gateway,
  queued,
  settleBackground,
  testEnv,
  WEB_ORIGIN,
} from "./helpers";
import { addressOf, CANARY, seed } from "./isolation-seed";
import { mailTo, sentMail } from "./mail";
import { StandInShared } from "./shared";

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext;

const service = () => new AdminService(ctx, testEnv);
const STATE = "admin-state-0123456789abcdef";

afterEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM ai_settings"),
    env.DB.prepare("DELETE FROM ai_settings_changes"),
    env.DB.prepare("DELETE FROM reembeds"),
    env.DB.prepare("DELETE FROM job_runs"),
    // A move that was asked for here is not gone on with: its message is taken away below.
    env.DB.prepare("DELETE FROM store_moves WHERE state = 'asked' AND ended_at IS NULL"),
  ]);
  forgetSettings();
  queued.splice(
    0,
    queued.length,
    ...queued.filter((message) => !["job", "move"].includes((message as { stage: string }).stage)),
  );
});

const tokenOf = (cookie: string) => cookie.replace("__Host-session=", "");

/** Says when the session behind a cookie last had its passkey checked. */
async function passkeyChecked(cookie: string, at: number | null) {
  await env.DB.prepare("UPDATE sessions SET passkey_at = ? WHERE token_hash = ?")
    .bind(at, await sha256Hex(tokenOf(cookie)))
    .run();
}

/** An admin whose session had its passkey checked just now. */
async function createAdmin(name = "Owner") {
  const user = await createUser(name);
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(user.id).run();
  await passkeyChecked(user.cookie, Date.now());
  return user;
}

const handOff = (state: string, cookie?: string) =>
  call(`/admin-sign-in?state=${encodeURIComponent(state)}`, {
    redirect: "manual",
    ...(cookie ? { cookie } : {}),
  });

async function ticketFor(cookie: string, state = STATE): Promise<string> {
  const response = await handOff(state, cookie);
  expect(response.status).toBe(302);
  const back = new URL(response.headers.get("Location") ?? "");
  expect(back.origin).toBe(new URL(env.ADMIN_ORIGIN).origin);
  expect(back.pathname).toBe("/auth");
  expect(back.searchParams.get("state")).toBe(state);
  const ticket = back.searchParams.get("ticket");
  if (!ticket) throw new Error("no ticket");
  return ticket;
}

/** A signed-in portal session of a new admin. */
async function signedIn(name = "Owner") {
  const admin = await createAdmin(name);
  const session = await service().signIn(await ticketFor(admin.cookie), STATE);
  if (!session) throw new Error("no portal session");
  return { admin, token: session.token };
}

/** A member with one page they saved and shared with the admin; the share's id. */
async function sharedPage(name: string) {
  const member = await createUser(name);
  queued.length = 0;
  const saved = await call("/items", {
    method: "POST",
    cookie: member.cookie,
    body: JSON.stringify({ url: `https://example.com/shared-${newId()}`, html: ARTICLE }),
  });
  const { id: item } = (await saved.json()) as { id: string };
  await drainQueue();
  await settleBackground();
  const shared = await call(`/items/${item}/report`, {
    method: "POST",
    cookie: member.cookie,
    body: JSON.stringify({ note: "The second half is missing." }),
  });
  if (shared.status !== 200) throw new Error(`not shared: ${shared.status}`);
  return { member, item, share: await shareOf(member.id) };
}

/** The member's newest share of a page with the admin, by its id. */
async function shareOf(userId: string): Promise<string> {
  const row = await env.DB.prepare(
    "SELECT id FROM reports WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
  )
    .bind(userId)
    .first<{ id: string }>();
  if (!row) throw new Error("no share");
  return row.id;
}

/** A request for an invitation that waits, as the landing page's form stores one. */
async function requestFrom(name: string, words: string | null = null) {
  const id = newId();
  await env.DB.prepare(
    "INSERT INTO invite_requests (id, email, words, created_at) VALUES (?, ?, ?, ?)",
  )
    .bind(id, `${name}-${id.toLowerCase()}@example.test`, words, Date.now())
    .run();
  return id;
}

/** What a member asked about their data, as Membership stores it. */
async function askedBy(memberId: string, words = "") {
  const asked = await askDataRequest(env.DB, memberId, { kind: "access", words });
  if ("error" in asked) throw new Error(asked.error);
  return asked.id;
}

async function auditOf(adminId: string) {
  const { results } = await env.DB.prepare(
    "SELECT via, action, subject, before, after, admin_name FROM admin_audit WHERE admin_id = ? ORDER BY seq",
  )
    .bind(adminId)
    .all<{
      via: string;
      action: string;
      subject: string | null;
      before: string | null;
      after: string | null;
      admin_name: string;
    }>();
  return results.map((row) => ({
    ...row,
    before: row.before === null ? null : (JSON.parse(row.before) as unknown),
    after: row.after === null ? null : (JSON.parse(row.after) as unknown),
  }));
}

describe("the portal's sign-in hand-off", () => {
  it("sends a signed-out browser to the web app's sign-in, which comes back here", async () => {
    const response = await handOff(STATE);
    expect(response.status).toBe(302);
    const to = new URL(response.headers.get("Location") ?? "");
    expect(to.origin).toBe(new URL(env.WEB_ORIGIN).origin);
    expect(to.pathname).toBe("/");
    expect(to.searchParams.get("continue")).toContain("/admin-sign-in?state=");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("refuses a malformed state, and a member who is not an admin", async () => {
    const admin = await createAdmin();
    expect((await handOff("short", admin.cookie)).status).toBe(400);
    expect((await handOff("has spaces in it but long enough", admin.cookie)).status).toBe(400);
    const member = await createUser();
    await passkeyChecked(member.cookie, Date.now());
    const refused = await handOff(STATE, member.cookie);
    expect(refused.status).toBe(403);
    expect(refused.headers.get("Location")).toBeNull();
  });

  it("asks an admin to confirm with a passkey when the last check is old or missing", async () => {
    const admin = await createAdmin();
    const confirmFor = async () => {
      const response = await handOff(STATE, admin.cookie);
      expect(response.status).toBe(302);
      const to = new URL(response.headers.get("Location") ?? "");
      return to.origin === new URL(env.WEB_ORIGIN).origin && to.pathname === "/confirm"
        ? to.searchParams.get("continue")
        : null;
    };
    // A session that never had a passkey checked, as one started another way would be.
    await passkeyChecked(admin.cookie, null);
    expect(await confirmFor()).toContain("/admin-sign-in?state=");
    await passkeyChecked(admin.cookie, Date.now() - PASSKEY_FRESH_MS - 1000);
    expect(await confirmFor()).toContain("/admin-sign-in?state=");
    await passkeyChecked(admin.cookie, Date.now() - PASSKEY_FRESH_MS + 30_000);
    expect(await confirmFor()).toBeNull();
    expect(PASSKEY_FRESH_MS).toBe(5 * 60_000);
  });

  const post = (path: string, body: unknown, cookie?: string) =>
    call(path, { method: "POST", body: JSON.stringify(body), ...(cookie ? { cookie } : {}) });

  /** A new account with the admin role, registered with this passkey. */
  async function registerAdmin(authenticator: SoftwareAuthenticator) {
    const start = await post("/auth/register/options", {
      token: await createInvite(),
      name: "Owner",
    });
    const registration = (await start.json()) as {
      challengeId: string;
      options: { challenge: string; user: { id: string }; rp: { id: string } };
    };
    const registered = await post("/auth/register/verify", {
      challengeId: registration.challengeId,
      response: await authenticator.register(registration.options),
      name: "Owner",
    });
    const cookie = cookieFrom(registered);
    const me = (await (await call("/me", { cookie })).json()) as { id: string };
    await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(me.id).run();
    return { id: me.id, cookie };
  }

  /** Signs in with the passkey: as the confirm page does (`?verify=user`), or as the sign-in page. */
  async function signInWith(authenticator: SoftwareAuthenticator, query: string, cookie?: string) {
    const options = (await (await post(`/auth/sign-in/options${query}`, {})).json()) as {
      challengeId: string;
      options: { challenge: string; userVerification: string };
    };
    const response = await post(
      `/auth/sign-in/verify${query}`,
      { challengeId: options.challengeId, response: await authenticator.signIn(options.options) },
      cookie,
    );
    return { response, asked: options.options.userVerification };
  }

  const sentTo = async (cookie: string) =>
    new URL((await handOff(STATE, cookie)).headers.get("Location") ?? "").pathname;

  it("opens after the admin confirms with the passkey, which ends the older session", async () => {
    const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
    const { id, cookie: first } = await registerAdmin(authenticator);
    // A new session has just had its passkey checked.
    await ticketFor(first);

    // Hours later the check is old: the hand-off asks for the passkey again.
    await passkeyChecked(first, Date.now() - 3 * 3600_000);
    expect(await sentTo(first)).toBe("/confirm");

    const { response: confirmed, asked } = await signInWith(authenticator, "?verify=user", first);
    expect(asked).toBe("required");
    expect(confirmed.status).toBe(200);
    const second = cookieFrom(confirmed);
    expect(second).not.toBe(first);
    const session = await service().signIn(await ticketFor(second), STATE);
    expect(session?.admin.id).toBe(id);
    // One session for this browser, not two.
    expect((await call("/me", { cookie: first })).status).toBe(401);
    expect((await call("/me", { cookie: second })).status).toBe(200);
  });

  it("opens only after a passkey that checked who was using it", async () => {
    // A security key with no PIN proves that someone touched it, not who.
    const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
    authenticator.verifiesUser = false;
    const { cookie: first } = await registerAdmin(authenticator);
    // It signs in to the library, and the portal asks for more.
    expect((await call("/me", { cookie: first })).status).toBe(200);
    expect(await sentTo(first)).toBe("/confirm");

    // The confirm page asks the passkey to check the person. One that cannot is refused, and
    // the session the browser had stays.
    const refused = await signInWith(authenticator, "?verify=user", first);
    expect(refused.response.status).toBe(401);
    expect(await refused.response.json()).toEqual({ error: NOT_VERIFIED });
    expect((await call("/me", { cookie: first })).status).toBe(200);

    // The sign-in page does not ask, so the key still signs in, and still opens no portal.
    const plain = await signInWith(authenticator, "", first);
    expect(plain.asked).toBe("preferred");
    expect(plain.response.status).toBe(200);
    const second = cookieFrom(plain.response);
    expect(await sentTo(second)).toBe("/confirm");

    // With a PIN or a fingerprint on it, the same passkey opens the portal.
    authenticator.verifiesUser = true;
    const checked = await signInWith(authenticator, "?verify=user", second);
    expect(checked.response.status).toBe(200);
    expect(await service().signIn(await ticketFor(cookieFrom(checked.response)), STATE)).not.toBe(
      null,
    );
  });

  it("takes only the web app's own session", async () => {
    const admin = await createAdmin();
    // The extension's session, sent as if it were the cookie.
    await env.DB.prepare("UPDATE sessions SET client = 'extension' WHERE token_hash = ?")
      .bind(await sha256Hex(tokenOf(admin.cookie)))
      .run();
    const response = await handOff(STATE, admin.cookie);
    expect(new URL(response.headers.get("Location") ?? "").pathname).toBe("/");
    // And a bearer token is no cookie.
    const bearer = await call(`/admin-sign-in?state=${STATE}`, {
      redirect: "manual",
      headers: { Authorization: `Bearer ${tokenOf(admin.cookie)}` },
    });
    expect(new URL(bearer.headers.get("Location") ?? "").pathname).toBe("/");
  });

  it("gives a ticket only to a person going to a page, never to a picture, a frame or a script", async () => {
    const admin = await createAdmin();
    const notPages = [
      { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image" },
      { "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" },
      { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "iframe" },
    ];
    for (const headers of notPages) {
      const response = await call(`/admin-sign-in?state=${STATE}`, {
        redirect: "manual",
        cookie: admin.cookie,
        headers,
      });
      expect(response.status, JSON.stringify(headers)).toBe(400);
      expect(response.headers.get("Location")).toBeNull();
    }
    const made = await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_sign_ins WHERE admin_id = ?")
      .bind(admin.id)
      .first<{ n: number }>();
    expect(made?.n).toBe(0);
    const page = await call(`/admin-sign-in?state=${STATE}`, {
      redirect: "manual",
      cookie: admin.cookie,
      headers: { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" },
    });
    expect(page.status).toBe(302);
    expect(new URL(page.headers.get("Location") ?? "").pathname).toBe("/auth");
  });

  it("gives a ticket that works once, with its own state, and only at the portal", async () => {
    const admin = await createAdmin();
    const ticket = await ticketFor(admin.cookie);
    expect(await service().signIn(ticket, "another-state-0123456789")).toBeNull();
    // The bench has tickets of its own: neither door takes the other's.
    expect(await new BenchService(ctx, testEnv).signIn(ticket, STATE)).toBeNull();
    const session = await service().signIn(ticket, STATE);
    expect(session?.admin).toEqual({ id: admin.id, name: "Owner" });
    expect(session?.token.length).toBeGreaterThan(30);
    expect((session?.expiresAt ?? 0) - Date.now()).toBeGreaterThan(ADMIN_SESSION_TTL_MS - 5000);
    expect((session?.expiresAt ?? 0) - Date.now()).toBeLessThanOrEqual(ADMIN_SESSION_TTL_MS);
    expect(await service().signIn(ticket, STATE)).toBeNull();
    expect(await service().signIn("made-up", STATE)).toBeNull();

    const bench = await call(`/bench-sign-in?state=${STATE}`, {
      redirect: "manual",
      cookie: admin.cookie,
    });
    const benchTicket = new URL(bench.headers.get("Location") ?? "").searchParams.get("ticket");
    expect(benchTicket).toBeTruthy();
    expect(await service().signIn(benchTicket ?? "", STATE)).toBeNull();
    // Only the ticket's hash is stored.
    const stored = await env.DB.prepare("SELECT ticket_hash FROM admin_sign_ins WHERE admin_id = ?")
      .bind(admin.id)
      .all<{ ticket_hash: string }>();
    expect(stored.results.map((r) => r.ticket_hash)).toEqual([await sha256Hex(ticket)]);
  });

  it("refuses an expired ticket, and one whose account lost the role", async () => {
    const admin = await createAdmin();
    const expired = await ticketFor(admin.cookie);
    await env.DB.prepare("UPDATE admin_sign_ins SET expires_at = ? WHERE admin_id = ?")
      .bind(Date.now() - 1, admin.id)
      .run();
    expect(await service().signIn(expired, STATE)).toBeNull();

    const ticket = await ticketFor(admin.cookie);
    await env.DB.prepare("UPDATE users SET admin = 0 WHERE id = ?").bind(admin.id).run();
    expect(await service().signIn(ticket, STATE)).toBeNull();
    expect(ADMIN_TICKET_TTL_MS).toBeLessThanOrEqual(5 * 60_000);
  });
});

/** Fair use as the test database has it (`apply-migrations.ts`): the defaults under a far ceiling. */
const TEST_FAIR_USE = { ...FAIR_USE_DEFAULTS, ceilingEur: 100_000 };

/** A message the queue gave up on, kept as the API keeps it (`src/again.ts`). */
async function letter(kind: string, body: { userId?: string } & Record<string, unknown> = {}) {
  await env.DB.prepare(
    "INSERT INTO dead_letters (id, user_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(newId(), body.userId ?? null, kind, JSON.stringify({ stage: kind, ...body }), Date.now())
    .run();
}

/** One call of every method that needs a session, with arguments that would work. */
const CALLS: Record<
  Exclude<(typeof ADMIN_API_METHODS)[number], "signIn" | "session" | "signOut">,
  (api: AdminApi, token: string) => Promise<unknown>
> = {
  overview: (api, token) => api.overview(token),
  members: (api, token) => api.members(token),
  member: (api, token) => api.member(token, "no-such-member"),
  changeMember: (api, token) => api.changeMember(token, "pause", "no-such-member"),
  setInvites: (api, token) => api.setInvites(token, "no-such-member", 3),
  limits: (api, token) => api.limits(token),
  // The test database's own ceiling: every file makes accounts in it.
  setLimits: (api, token) => api.setLimits(token, { memberCeiling: 10_000, newMemberInvites: 3 }),
  fairUse: (api, token) => api.fairUse(token),
  // The test database's own ceiling on spend, for the same reason.
  setFairUse: (api, token) => api.setFairUse(token, TEST_FAIR_USE),
  setAllowance: (api, token) => api.setAllowance(token, "no-such-member", 10),
  statistics: (api, token) => api.statistics(token, 30),
  downloadStatistics: (api, token) => api.downloadStatistics(token, 30),
  integrations: (api, token) => api.integrations(token),
  // On, as every service is until it is turned off: the test files share one database.
  setIntegration: (api, token) => api.setIntegration(token, "websearch", true),
  health: (api, token) => api.health(token),
  letters: (api, token) => api.letters(token),
  resendLetters: async (api, token) => {
    await letter("index");
    return api.resendLetters(token, "index");
  },
  dropLetters: async (api, token) => {
    await letter("index");
    return api.dropLetters(token, "index");
  },
  feeds: (api, token) => api.feeds(token),
  feed: (api, token) => api.feed(token, "no-such-feed"),
  previewFeed: (api, token) => api.previewFeed(token, "no-such-feed", { entry: "li" }),
  changeFeed: (api, token) =>
    api.changeFeed(token, "no-such-feed", { title: "", recipe: { entry: "li" } }),
  repairFeed: (api, token) => api.repairFeed(token, "no-such-feed"),
  setFeedPaused: (api, token) => api.setFeedPaused(token, "no-such-feed", true),
  runFeed: (api, token) => api.runFeed(token, "no-such-feed"),
  removeFeed: (api, token) => api.removeFeed(token, "no-such-feed"),
  sharedWork: (api, token) => api.sharedWork(token),
  setSharedRemoved: (api, token) => api.setSharedRemoved(token, "https://example.com/a-page", true),
  repeatSharedRemovals: (api, token) => api.repeatSharedRemovals(token),
  models: (api, token) => api.models(token),
  setModel: (api, token) =>
    api.setModel(token, "summarise", {
      kind: "chat",
      model: "anthropic/claude-haiku-5.5",
      price: { input: 1, output: 5 },
    }),
  resetModel: (api, token) => api.resetModel(token, "summarise"),
  tryWebSearch: (api, token) => api.tryWebSearch(token, "message queue backpressure"),
  restartReembed: (api, token) => api.restartReembed(token),
  invites: (api, token) => api.invites(token),
  createInvite: (api, token) => api.createInvite(token, { note: "for a friend", days: 7 }),
  createInvites: (api, token) => api.createInvites(token, { addresses: ["no address"] }),
  resendInvite: (api, token) => api.resendInvite(token, "no-such-invite"),
  revokeInvite: (api, token) => api.revokeInvite(token, "no-such-invite"),
  requests: (api, token) => api.requests(token),
  approveRequest: (api, token) => api.approveRequest(token, "no-such-request"),
  approveRequests: (api, token) => api.approveRequests(token, ["no-such-request"]),
  declineRequests: (api, token) => api.declineRequests(token, ["no-such-request"]),
  declineRequest: (api, token) => api.declineRequest(token, "no-such-request"),
  setRequestsOpen: (api, token) => api.setRequestsOpen(token, true),
  ways: (api, token) => api.ways(token),
  // Off, which every environment can be set to: on needs a Google client.
  setGoogle: (api, token) => api.setGoogle(token, false),
  signUp: (api, token) => api.signUp(token),
  // Closed, as it is anyway: the test files share one database.
  appVersions: (api, token) => api.appVersions(token),
  setOldestApp: (api, token) => api.setOldestApp(token, ""),
  setSignUp: (api, token) =>
    api.setSignUp(token, { open: false, ceiling: 50, aDay: 20, allowanceEur: 1 }),
  review: (api, token) => api.review(token),
  openReview: (api, token) => api.openReview(token),
  closeReview: (api, token) => api.closeReview(token),
  jobs: (api, token) => api.jobs(token),
  jobRuns: (api, token) => api.jobRuns(token, "periodicals"),
  runJob: (api, token) => api.runJob(token, "bulletin"),
  stores: (api, token) => api.stores(token),
  // The admin's own library: the next group would be other tests' members.
  askMoves: (api, token) => api.askMoves(token, "mine"),
  reports: (api, token) => api.reports(token),
  report: (api, token) => api.report(token, "no-such-report"),
  reportCopy: (api, token) => api.reportCopy(token, "no-such-report"),
  announcements: (api, token) => api.announcements(token),
  announce: (api, token) => api.announce(token, {}),
  withdrawAnnouncement: (api, token) => api.withdrawAnnouncement(token, "no-such-message"),
  answerReport: (api, token) => api.answerReport(token, "no-such-report", { answer: "looked" }),
  dataRequests: (api, token) => api.dataRequests(token),
  answerDataRequest: (api, token) => api.answerDataRequest(token, "no-such-request", "Done."),
  audit: (api, token) => api.audit(token),
  recordOutsideRead: (api, token) => api.recordOutsideRead(token, "security", "database"),
};

const FEED_PAGE = "https://listed.example.com/";
const FEED_RECIPE = { entry: "li", link: "a", title: null, date: null, summary: null };

describe("a portal session", () => {
  it("names every method of the service in the contract's list and in CALLS", () => {
    const methods = Object.getOwnPropertyNames(AdminService.prototype).filter(
      (name) => name !== "constructor",
    );
    expect(methods.sort()).toEqual([...ADMIN_API_METHODS].sort());
    expect(Object.keys(CALLS).sort()).toEqual(
      ADMIN_API_METHODS.filter((m) => !["signIn", "session", "signOut"].includes(m)).sort(),
    );
  });

  it("opens every method for its admin", async () => {
    const { admin, token } = await signedIn();
    expect(await service().session(token)).toMatchObject({ id: admin.id, name: "Owner" });
    for (const [name, make] of Object.entries(CALLS))
      expect(isRefused(await make(service(), token)), name).toBe(false);
  });

  it("refuses every method without a live session of an admin, and changes nothing", async () => {
    const { admin, token } = await signedIn();
    const member = await createUser();
    const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_audit").first<{
      n: number;
    }>();
    const invitesBefore = await env.DB.prepare("SELECT COUNT(*) AS n FROM invites").first<{
      n: number;
    }>();

    const expired = (await signedIn("Expired")).token;
    await env.DB.prepare("UPDATE admin_sessions SET expires_at = ? WHERE token_hash = ?")
      .bind(Date.now() - 1, await sha256Hex(expired))
      .run();
    const countAfterSetup = await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_audit").first<{
      n: number;
    }>();

    const keys: Record<string, string> = {
      "no token": "",
      "a made-up token": "made-up-token-0123456789abcdefghijklmnop",
      // The web app's session of the same admin opens nothing here.
      "the admin's library session": tokenOf(admin.cookie),
      "a member's library session": tokenOf(member.cookie),
      "a session past its twelve hours": expired,
      // The stored hash is no key.
      "a session's hash": await sha256Hex(token),
    };
    for (const [what, key] of Object.entries(keys)) {
      expect(await service().session(key), what).toBeNull();
      for (const [name, make] of Object.entries(CALLS))
        expect(await make(service(), key), `${name} with ${what}`).toEqual({ refused: true });
      await service().signOut(key);
    }
    // Nothing was changed or recorded by any of it, and the real session still works.
    const after = await env.DB.prepare("SELECT COUNT(*) AS n FROM admin_audit").first<{
      n: number;
    }>();
    expect(after?.n).toBe(countAfterSetup?.n);
    expect(after?.n).toBeGreaterThan(before?.n ?? 0);
    const invitesAfter = await env.DB.prepare("SELECT COUNT(*) AS n FROM invites").first<{
      n: number;
    }>();
    expect(invitesAfter?.n).toBe((invitesBefore?.n ?? 0) + 1);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_settings").first()).toEqual({ n: 0 });
    expect(queued.filter((m) => (m as { stage: string }).stage === "job")).toEqual([]);
    expect(await service().session(token)).toMatchObject({ id: admin.id, name: "Owner" });
  });

  it("ends at once when the account loses the role or is removed", async () => {
    const { admin, token } = await signedIn();
    await env.DB.prepare("UPDATE users SET admin = 0 WHERE id = ?").bind(admin.id).run();
    expect(await service().session(token)).toBeNull();
    for (const [name, make] of Object.entries(CALLS))
      expect(await make(service(), token), name).toEqual({ refused: true });
    await env.DB.prepare("UPDATE users SET admin = 1, paused_at = ? WHERE id = ?")
      .bind(Date.now(), admin.id)
      .run();
    expect(await service().session(token)).toBeNull();
    expect(await service().overview(token)).toEqual({ refused: true });
  });

  it("ends when the admin signs out, and stores only the token's hash", async () => {
    const { admin, token } = await signedIn();
    const stored = await env.DB.prepare("SELECT token_hash FROM admin_sessions WHERE admin_id = ?")
      .bind(admin.id)
      .all<{ token_hash: string }>();
    expect(stored.results.map((r) => r.token_hash)).toEqual([await sha256Hex(token)]);
    await service().signOut(token);
    expect(await service().session(token)).toBeNull();
    expect((await auditOf(admin.id)).map((e) => e.action)).toEqual([
      "portal.sign-in",
      "portal.sign-out",
    ]);
  });
});

describe("the audit log", () => {
  it("records every change with the admin, the door and the value before and after", async () => {
    const { admin, token } = await signedIn("Ada");
    const api = service();
    const base = workloadConfig(env).summarise;
    const setting = {
      kind: "chat" as const,
      model: "anthropic/claude-haiku-5.5",
      price: { input: 1, output: 5 },
    };
    expect(await api.setModel(token, "summarise", setting)).toEqual({ ok: true });
    expect(await api.resetModel(token, "summarise")).toEqual({ ok: true });
    const created = await api.createInvite(token, { note: "for Grace", days: 3 });
    if (isRefused(created) || "error" in created) throw new Error("no invite");
    expect(created.link).toContain("/register#invite=");
    const revoked = await api.revokeInvite(token, created.invite.id);
    expect(revoked).toMatchObject({ id: created.invite.id, revoked: true });
    // Withdrawing it again changes nothing, so it is not recorded twice.
    await api.revokeInvite(token, created.invite.id);
    const started = await api.runJob(token, "bulletin");
    if (isRefused(started) || !("run" in started)) throw new Error("no run");
    expect(await api.restartReembed(token)).toEqual({ ok: true });
    expect(await api.tryWebSearch(token, "message queue backpressure")).toMatchObject({
      ok: true,
    });

    const log = await auditOf(admin.id);
    expect(log.every((e) => e.via === "portal" && e.admin_name === "Ada")).toBe(true);
    expect(log.map((e) => [e.action, e.subject])).toEqual([
      ["portal.sign-in", null],
      ["model.set", "summarise"],
      ["model.reset", "summarise"],
      ["invite.create", created.invite.id],
      ["invite.revoke", created.invite.id],
      ["job.run", "bulletin"],
      ["reembed.restart", workloadConfig(env).embed?.model],
      ["websearch.try", "ceramic"],
    ]);
    expect(log[1]).toMatchObject({ before: { model: base?.model }, after: setting });
    expect(log[2]).toMatchObject({ before: setting, after: null });
    // The time it lasts, and not its note, which may name a person: a record is never deleted.
    expect(Object.keys(log[3]?.after ?? {})).toEqual(["expiresAt", "addressed"]);
    expect(log[4]).toMatchObject({ before: { revoked: false }, after: { revoked: true } });
    expect(log[5]?.after).toMatchObject({ run: started.run.id });
    // An invite's link is never recorded.
    expect(JSON.stringify(log)).not.toContain(created.link?.split("#invite=")[1]);

    // What was refused is not recorded as done.
    expect(await api.setModel(token, "no-such-workload", setting)).toEqual({
      error: "no such workload",
      kind: "missing",
    });
    expect(await api.setModel(token, "embed", setting)).toMatchObject({
      error: expect.stringContaining("embed needs"),
    });
    expect(await api.runJob(token, "no-such-job")).toEqual({
      error: "no such job",
      kind: "missing",
    });
    expect(await api.createInvite(token, { days: 400 })).toEqual({
      error: "invalid invite",
      kind: "refused",
    });
    expect((await auditOf(admin.id)).length).toBe(log.length);
  });

  it("records a reading outside the portal with one of two reasons, and takes no words", async () => {
    // Cloudflare's own tools can read the database and the files, and no code sees it happen: the
    // admin who did it writes it down (decisions 763 and 849).
    const { admin, token } = await signedIn("Reader");
    const api = service();
    expect(await api.recordOutsideRead(token, "legal", "database")).toEqual({ ok: true });
    expect(await api.recordOutsideRead(token, "security", "files")).toEqual({ ok: true });
    // Anything but the form's own values is refused and leaves no record, so the log holds no
    // words a person typed (decision 800).
    for (const [reason, store] of [
      ["curiosity", "database"],
      ["legal", "Ada's library"],
      ["legal", undefined],
      [undefined, "files"],
    ])
      expect(await api.recordOutsideRead(token, reason as never, store as never)).toEqual({
        error: "Choose what was read and why.",
        kind: "refused",
      });
    const log = (await auditOf(admin.id)).filter((e) => e.action === "outside.read");
    expect(log.map((e) => [e.via, e.admin_name, e.subject, e.before, e.after])).toEqual([
      ["portal", "Reader", "database", null, { reason: "legal" }],
      ["portal", "Reader", "files", null, { reason: "security" }],
    ]);
  });

  it("leaves a record for every method that changes something, and none for one that reads", async () => {
    // A method added to the service lands in CALLS (the test above fails otherwise), and so here:
    // unless it is named as a read, it must leave a record.
    const READS = [
      "overview",
      "members",
      "member",
      "limits",
      "fairUse",
      "statistics",
      "health",
      "letters",
      "integrations",
      "feeds",
      "feed",
      "previewFeed",
      "sharedWork",
      "models",
      "invites",
      "requests",
      "ways",
      "signUp",
      "appVersions",
      "review",
      "jobs",
      "jobRuns",
      "stores",
      // The list of what members shared. Opening one page of it is recorded, as a read of a
      // library: `report` and `reportCopy` are not on this list.
      "announcements",
      "reports",
      // What members asked of the admin: words written to them, not a library.
      "dataRequests",
      "audit",
    ];
    const { admin, token } = await signedIn("Recorder");
    const page = await sharedPage("Shares a page");
    const records = async () => (await auditOf(admin.id)).length;
    const made = await service().createInvite(token, { note: "to withdraw", days: 7 });
    if (isRefused(made) || "error" in made) throw new Error("no invite");
    const message = newId();
    const addressed = await service().createInvite(token, { email: `${newId()}@example.test` });
    if (isRefused(addressed) || "error" in addressed) throw new Error("no invite");
    const member = await createUser("Member");
    const feeds = new StandInFeeds();
    feeds.pages[FEED_PAGE] = "<html><body><p>Nothing listed</p></body></html>";
    useFeeds(feeds);
    onTestFinished(() => useFeeds(new StandInFeeds()));
    const feed = await feeds.make({
      pageUrl: FEED_PAGE,
      title: "Listed",
      recipe: FEED_RECIPE,
      entries: [],
    });
    useSharedWork(new StandInShared());
    onTestFinished(() => useSharedWork(null));
    const calls: typeof CALLS = {
      ...CALLS,
      revokeInvite: (api, session) => api.revokeInvite(session, made.invite.id),
      createInvites: (api, session) =>
        api.createInvites(session, { addresses: [`${newId()}@example.test`] }),
      resendInvite: (api, session) => api.resendInvite(session, addressed.invite.id),
      approveRequests: async (api, session) =>
        api.approveRequests(session, [await requestFrom("approve-several")]),
      declineRequests: async (api, session) =>
        api.declineRequests(session, [await requestFrom("decline-several")]),
      changeMember: (api, session) => api.changeMember(session, "pause", member.id),
      setInvites: (api, session) => api.setInvites(session, member.id, 2),
      setAllowance: (api, session) => api.setAllowance(session, member.id, 20),
      approveRequest: async (api, session) =>
        api.approveRequest(session, await requestFrom("approve")),
      declineRequest: async (api, session) =>
        api.declineRequest(session, await requestFrom("decline")),
      answerDataRequest: async (api, session) =>
        api.answerDataRequest(session, await askedBy(member.id), "It is done."),
      changeFeed: (api, session) =>
        api.changeFeed(session, feed.id, { title: "", recipe: FEED_RECIPE }),
      repairFeed: (api, session) => api.repairFeed(session, feed.id),
      setFeedPaused: (api, session) => api.setFeedPaused(session, feed.id, true),
      runFeed: (api, session) => api.runFeed(session, feed.id),
      removeFeed: (api, session) => api.removeFeed(session, feed.id),
      report: (api, session) => api.report(session, page.share),
      reportCopy: (api, session) => api.reportCopy(session, page.share),
      announce: async (api, session) => {
        await env.DB.prepare("DELETE FROM announcements").run();
        return api.announce(session, { title: "Title", words: "Words" });
      },
      withdrawAnnouncement: async (api, session) => {
        await env.DB.prepare(
          "INSERT INTO announcements (id, title, words, created_at) VALUES (?, 'T', 'W', 1)",
        )
          .bind(message)
          .run();
        return api.withdrawAnnouncement(session, message);
      },
      answerReport: (api, session) => api.answerReport(session, page.share, { answer: "looked" }),
    };
    for (const [name, make] of Object.entries(calls)) {
      const before = await records();
      await make(service(), token);
      const added = (await records()) - before;
      if (READS.includes(name)) expect(added, name).toBe(0);
      else expect(added, name).toBeGreaterThanOrEqual(1);
    }
  });

  it("asks for moves into stores, the admin's own library first, and records each", async () => {
    const { admin, token } = await signedIn("Moves first");
    const api = service();
    const moves = async () =>
      (await auditOf(admin.id)).filter((record) => record.action === "store.move");
    const before = await api.stores(token);
    if (isRefused(before)) throw new Error("refused");
    expect(before.mine).toBe("shared");
    expect(before.places.shared).toBeGreaterThan(0);

    // Nobody else's is asked for while the admin's own library is the database's.
    expect(await api.askMoves(token, "next")).toEqual({
      error: "Your own library moves first: the others wait for it.",
      kind: "taken",
    });
    expect(await api.askMoves(token, "everyone" as never)).toEqual({
      error: "no such group",
      kind: "refused",
    });
    expect(await moves()).toEqual([]);
    expect(queued.filter((message) => message.stage === "move")).toEqual([]);

    expect(await api.askMoves(token, "mine")).toEqual({ asked: 1 });
    expect(queued.filter((message) => message.stage === "move")).toEqual([
      { stage: "move", userId: admin.id },
    ]);
    // On its way from the asking on, before the queue has taken the move up and the account
    // says so: the page offers the button once.
    expect(await api.stores(token)).toMatchObject({
      open: before.open + 1,
      mine: "moving",
      places: {
        shared: before.places.shared - 1,
        moving: before.places.moving + 1,
        own: before.places.own,
      },
    });
    // And once the account itself says so, with its move still open.
    await env.DB.prepare("UPDATE users SET store = 'moving' WHERE id = ?").bind(admin.id).run();
    expect(await api.stores(token)).toMatchObject({
      mine: "moving",
      places: { moving: before.places.moving + 1 },
    });
    // Turned, with its rows still leaving the database: the library lives in its store.
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET store = 'own' WHERE id = ?").bind(admin.id),
      env.DB.prepare("UPDATE store_moves SET state = 'leaving' WHERE user_id = ?").bind(admin.id),
    ]);
    expect(await api.stores(token)).toMatchObject({
      mine: "own",
      places: { moving: before.places.moving, own: before.places.own + 1 },
    });
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET store = 'shared' WHERE id = ?").bind(admin.id),
      env.DB.prepare("UPDATE store_moves SET state = 'asked' WHERE user_id = ?").bind(admin.id),
    ]);
    // Pressed twice: the move under way is not asked for again, and nothing more is recorded.
    expect(await api.askMoves(token, "mine")).toEqual({ asked: 0 });
    expect((await moves()).map((r) => [r.subject, r.before, r.after])).toEqual([
      [admin.id, { store: "shared", move: null }, { move: "asked" }],
    ]);

    // Its library lives in its store, as after the move: the next group is the oldest accounts
    // still in the database, those never asked before one whose move failed.
    const failed = await createUser("Failed before");
    await env.DB.batch([
      env.DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(admin.id),
      env.DB.prepare("UPDATE users SET store = 'own' WHERE id = ?").bind(admin.id),
      env.DB.prepare(
        `INSERT INTO store_moves (user_id, state, asked_at, ended_at, reason)
         VALUES (?, 'failed', 1, 2, 'differs')`,
      ).bind(failed.id),
    ]);
    onTestFinished(async () => {
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET store = 'shared' WHERE id = ?").bind(admin.id),
        env.DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(failed.id),
      ]);
    });
    queued.length = 0;
    const waiting = await api.stores(token);
    if (isRefused(waiting)) throw new Error("refused");
    expect(waiting.mine).toBe("own");
    expect(waiting.places.own).toBe(before.places.own + 1);
    expect(waiting.failed.find((row) => row.reason === "differs")?.libraries).toBeGreaterThan(0);
    const { results: oldest } = await env.DB.prepare(
      `SELECT u.id FROM users u WHERE u.store = 'shared' AND u.removal_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM store_moves m WHERE m.user_id = u.id)
       ORDER BY u.created_at, u.id LIMIT ?`,
    )
      .bind(MOVES_AT_ONCE)
      .all<{ id: string }>();
    expect(oldest).toHaveLength(MOVES_AT_ONCE);

    expect(await api.askMoves(token, "next")).toEqual({ asked: MOVES_AT_ONCE });
    const asked = queued.flatMap((message) => (message.stage === "move" ? [message.userId] : []));
    expect(asked).toEqual(oldest.map((row) => row.id));
    expect(asked).not.toContain(failed.id);
    expect((await moves()).slice(1).map((r) => r.subject)).toEqual(asked);
    // The log has the accounts' ids and no name.
    expect(JSON.stringify(await moves())).not.toContain("Failed before");
  });

  it("removes all shared work made from an address, under its hash and never the address", async () => {
    const { admin, token } = await signedIn("Removes");
    const shared = new StandInShared();
    useSharedWork(shared);
    onTestFinished(() => useSharedWork(null));
    const address = "https://example.com/a-page-to-remove";
    const source = await sharedKey("fetch", sharedAddress(address) ?? "");
    await shared.keep("fetch", source, source, "<html>");
    await shared.keep("extract", await sharedKey("extract", "x"), source, "{}");
    expect(await service().sharedWork(token)).toMatchObject({ here: true });

    // Written with a tracking parameter and a trailing slash, it is the same page.
    expect(await service().setSharedRemoved(token, `${address}/?utm_source=mail`, true)).toEqual({
      removed: 2,
    });
    expect(await shared.removed(source)).toBe(true);
    expect(await service().setSharedRemoved(token, address, true)).toEqual({ removed: 0 });
    expect(await service().setSharedRemoved(token, address, false)).toEqual({ removed: 0 });
    expect(await shared.removed(source)).toBe(false);

    const records = (await auditOf(admin.id)).filter((r) => r.action.startsWith("shared."));
    expect(records.map((r) => [r.action, r.subject, r.before, r.after])).toEqual([
      ["shared.remove", source, { removed: false }, { removed: true }],
      ["shared.remove", source, { removed: true }, { removed: true }],
      ["shared.allow", source, { removed: true }, { removed: false }],
    ]);
    expect(JSON.stringify(records)).not.toContain("a-page-to-remove");

    // An address nothing is ever kept for, and a Worker that is away: no record, and a sentence.
    const before = (await auditOf(admin.id)).length;
    for (const never of ["https://example.com/search?q=mine", "https://x.com/a/status/12345", "x"])
      expect(await service().setSharedRemoved(token, never, true)).toHaveProperty("error");
    useSharedWork(null);
    expect(await service().setSharedRemoved(token, address, true)).toHaveProperty("error");
    expect(await service().sharedWork(token)).toEqual({ here: false, figures: [] });
    shared.away = true;
    useSharedWork(shared);
    expect(await service().setSharedRemoved(token, address, true)).toHaveProperty("error");
    expect((await auditOf(admin.id)).length).toBe(before);

    // A Worker that answers the question and not the change: the log says the change is unsure.
    shared.away = false;
    shared.remove = async () => {
      throw new Error("away");
    };
    expect(await service().setSharedRemoved(token, address, true)).toHaveProperty("error");
    expect((await auditOf(admin.id)).slice(before).map((r) => [r.action, r.after])).toEqual([
      ["shared.remove", { removed: true }],
      ["shared.unanswered", { asked: "shared.remove" }],
    ]);
  });

  it("tells an empty shared database every removal again, and none that was taken back", async () => {
    const { admin, token } = await signedIn("Repeats");
    const lost = new StandInShared();
    useSharedWork(lost);
    onTestFinished(() => useSharedWork(null));
    const source = async (address: string) => sharedKey("fetch", sharedAddress(address) ?? "");
    const [gone, back] = ["https://example.com/gone-for-good", "https://example.com/let-in-again"];
    const api = service();
    // Written with http, it is still the page that is shared over https.
    await api.setSharedRemoved(token, gone.replace("https:", "http:"), true);
    expect(await lost.removed(await source(gone))).toBe(true);
    await api.setSharedRemoved(token, back, true);
    await api.setSharedRemoved(token, back, false);

    const anew = new StandInShared();
    useSharedWork(anew);
    const answer = await api.repeatSharedRemovals(token);
    expect(answer).toEqual({ told: anew.gone.size });
    // All in one call, however many: a call for each would meet the limit of one request.
    expect(anew.calls.filter(([name]) => name === "removeAll")).toHaveLength(1);
    expect(await anew.removed(await source(gone))).toBe(true);
    expect(await anew.removed(await source(back))).toBe(false);
    expect(
      (await auditOf(admin.id)).filter((r) => r.action === "shared.repeat").map((r) => r.after),
    ).toEqual([{ removed: anew.gone.size }]);

    anew.away = true;
    expect(await api.repeatSharedRemovals(token)).toHaveProperty("error");
    expect((await auditOf(admin.id)).slice(-2).map((r) => [r.action, r.after])).toEqual([
      ["shared.repeat", { removed: anew.gone.size }],
      ["shared.unanswered", { asked: "shared.repeat" }],
    ]);
  });

  it("hands on what the keeper knows, and says when it does not answer", async () => {
    const { token } = await signedIn("Watches");
    const known = { troubles: [], faults: [], backups: [], restores: [] };
    useKeeper({ health: async () => known });
    onTestFinished(() => useKeeper(null));
    expect(await service().health(token)).toEqual(known);
    const failed = {
      id: "b",
      startedAt: 1,
      finishedAt: 2,
      rows: 0,
      bytes: 0,
      files: 0,
      filesBytes: 0,
      filesGone: 0,
      filesLost: 0,
      error: 'could not read https://diary.example/ann, "my private diary"',
    };
    useKeeper({ health: async () => ({ ...known, backups: [failed] }) });
    expect(await service().health(token)).toMatchObject({
      backups: [{ error: "could not read [address] [text]" }],
    });
    useKeeper({
      health: async () => {
        throw new Error("no such Worker");
      },
    });
    expect(await service().health(token)).toEqual({
      error: expect.stringContaining("does not answer"),
      kind: "away",
    });
  });

  it("makes no change that it cannot record", async () => {
    // A door the table refuses stands for any failure to write a record. Each change must then
    // fail whole: one made first and recorded afterwards would be left standing here.
    const { admin, token } = await signedIn("Whole");
    const lost = { id: admin.id, name: "Whole", via: "nowhere" as AuditVia };
    const made = await service().createInvite(token, { note: "stays open", days: 7 });
    if (isRefused(made) || "error" in made) throw new Error("no invite");
    const count = async (sql: string, ...binds: string[]) =>
      (
        await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${sql}`)
          .bind(...binds)
          .first<{ n: number }>()
      )?.n;
    const records = await count("admin_audit WHERE admin_id = ?", admin.id);
    const messages = queued.length;
    const searches = gateway.callsFor("websearch").length;
    const reembeds = await count("reembeds");
    const setting = {
      kind: "chat" as const,
      model: "anthropic/claude-haiku-5.5",
      price: { input: 1, output: 5 },
    };

    await expect(changes.revokeInvite(env.DB, lost, made.invite.id)).rejects.toThrow();
    expect(await count("invites WHERE id = ? AND revoked_at IS NULL", made.invite.id)).toBe(1);

    await expect(runJobNow(testEnv, lost, "bulletin")).rejects.toThrow();
    expect(await count("job_runs WHERE requested_by = ?", admin.id)).toBe(0);

    await expect(changes.restartReembed(testEnv, lost)).rejects.toThrow();
    expect(await count("reembeds")).toBe(reembeds);

    await expect(
      changes.tryWebSearch(testEnv, lost, "message queue backpressure"),
    ).rejects.toThrow();
    expect(gateway.callsFor("websearch").length).toBe(searches);

    await expect(changes.setModel(testEnv, lost, "summarise", setting)).rejects.toThrow();
    expect(await count("ai_settings")).toBe(0);

    await expect(changes.createInvite(testEnv, lost, { note: "never made" })).rejects.toThrow();
    expect(await count("invites WHERE note = 'never made'")).toBe(0);

    const limits = await memberLimits(env.DB);
    await expect(
      setMemberLimits(env.DB, lost, { memberCeiling: 7, newMemberInvites: 9 }),
    ).rejects.toThrow();
    expect(await memberLimits(env.DB)).toEqual(limits);

    const fair = await fairUse(env.DB);
    await expect(setFairUse(env.DB, lost, { ...fair, ceilingEur: 7 })).rejects.toThrow();
    expect(await fairUse(env.DB)).toEqual(fair);

    const member = await createUser("Member");
    await expect(setInvitesLeft(env.DB, lost, member.id, 5)).rejects.toThrow();
    expect(await count("users WHERE id = ? AND invites_granted = 0", member.id)).toBe(1);
    await expect(setAllowance(env.DB, lost, member.id, 77)).rejects.toThrow();
    expect(
      await count("users WHERE id = ? AND monthly_budget_micro_eur = 77000000", member.id),
    ).toBe(0);
    for (const change of ["pause", "remove"] as const) {
      await expect(changeMember(env.DB, lost, change, member.id)).rejects.toThrow();
      expect(await count("users WHERE id = ? AND paused_at IS NULL", member.id)).toBe(1);
    }
    await env.DB.prepare("UPDATE users SET paused_at = 1, paused_by = 'admin' WHERE id = ?")
      .bind(member.id)
      .run();
    await expect(changeMember(env.DB, lost, "resume", member.id)).rejects.toThrow();
    expect(await count("users WHERE id = ? AND paused_at = 1", member.id)).toBe(1);

    // A request is neither approved nor declined, and the form stays as it was.
    const request = await requestFrom("stays");
    const mails = sentMail.length;
    await expect(approveRequest(testEnv, lost, request)).rejects.toThrow();
    await expect(declineRequest(env.DB, lost, request)).rejects.toThrow();
    expect(await count("invite_requests WHERE id = ?", request)).toBe(1);
    expect(await count("invites WHERE created_by = ? AND note IS NULL", admin.id)).toBe(0);
    expect(sentMail.length).toBe(mails);
    const open = await requestsOpen(env.DB);
    await expect(setRequestsOpen(env.DB, lost, !open)).rejects.toThrow();
    expect(await requestsOpen(env.DB)).toBe(open);
    await env.DB.prepare("DELETE FROM invite_requests WHERE id = ?").bind(request).run();

    expect(queued.length).toBe(messages);

    // A data request stays unanswered, and its member is told nothing.
    const asked = await askedBy(member.id);
    await expect(answerDataRequest(testEnv, lost, asked, "Done.")).rejects.toThrow();
    expect(await count("data_requests WHERE id = ? AND answered_at IS NULL", asked)).toBe(1);

    // A shared page is not read, and its copy not handed out, without the record of it.
    const page = await sharedPage("Shares and is not read");
    const queuedBySave = queued.length;
    await expect(readReport(testEnv, lost, page.share)).rejects.toThrow();
    expect(await count("reports WHERE id = ? AND opened_at IS NULL", page.share)).toBe(1);
    const copies = { ...testEnv, SNAPSHOTS: { get: () => expect.unreachable() } as never };
    await expect(readReportCopy(copies, lost, page.share)).rejects.toThrow(/CHECK|constraint/);

    expect(queued.length).toBe(queuedBySave);
    expect(await count("admin_audit WHERE admin_id = ?", admin.id)).toBe(records);
  });

  it("lists the members a page at a time, with the count of all of them (#422)", async () => {
    const { token } = await signedIn("Members pages");
    const api = service();
    const newest = await createUser("Newest member");
    const first = await api.members(token);
    if (isRefused(first)) throw new Error("refused");
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{
      n: number;
    }>()) ?? {
      n: 0,
    };
    expect(first.total).toBe(n);
    expect(first.from).toBe(0);
    expect(first.members).toHaveLength(Math.min(n, MEMBERS_PAGE));
    // The last account is reached however many come before it, and past it there is none.
    const last = await api.members(token, first.total - 1);
    if (isRefused(last)) throw new Error("refused");
    expect(last.from).toBe(first.total - 1);
    expect(last.members).toHaveLength(1);
    // The newest account is among the last two (the admin's may share its moment).
    const tail = await api.members(token, first.total - 2);
    if (isRefused(tail)) throw new Error("refused");
    expect(tail.members.map((m) => m.id)).toContain(newest.id);
    const past = await api.members(token, first.total);
    if (isRefused(past)) throw new Error("refused");
    expect(past.members).toEqual([]);
    // A start that is no count of accounts is the start.
    for (const from of [-1, 1.5, Number.NaN]) {
      const page = await api.members(token, from);
      if (isRefused(page)) throw new Error("refused");
      expect(page.from).toBe(0);
    }
  });

  it("lists the accounts of fair use a page at a time, with the count of all of them", async () => {
    const { token } = await signedIn("Pages through");
    const api = service();
    for (const name of ["Paged one", "Paged two", "Paged three"]) await createUser(name);
    const at = Date.now();
    const first = await fairUseFigures(env.DB, at, { from: 0, size: 2 });
    expect(first.from).toBe(0);
    expect(first.members).toHaveLength(2);
    expect(first.total).toBeGreaterThan(4);
    const second = await fairUseFigures(env.DB, at, { from: 2, size: 2 });
    expect(second.from).toBe(2);
    expect(second.total).toBe(first.total);
    // No account twice and none passed over: two pages are the first four of all.
    const all = await fairUseFigures(env.DB, at, { from: 0, size: first.total });
    expect(all.members).toHaveLength(first.total);
    expect([...first.members, ...second.members]).toEqual(all.members.slice(0, 4));
    // The month's total and the ceiling are everyone's on every page.
    expect(second.spentEur).toBe(first.spentEur);
    expect(second.atCeiling).toBe(first.atCeiling);
    // The last account is reached, and past it there is none.
    const last = await api.fairUse(token, first.total - 1);
    if (isRefused(last)) throw new Error("refused");
    expect(last.members).toEqual(all.members.slice(-1));
    expect((await fairUseFigures(env.DB, at, { from: first.total, size: 2 })).members).toEqual([]);
    // A start that is no count of accounts is the start.
    for (const from of [-1, 1.5, Number.NaN])
      expect(await fairUseFigures(env.DB, at, { from: from, size: 2 })).toEqual(first);
  });

  it("shows each account's spend against its allowance, and sets the allowance and fair use", async () => {
    const { admin, token } = await signedIn("Treasurer");
    const api = service();
    const member = await createUser("Spends");
    const month = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1);
    const usage = (cost: number, at: number) =>
      env.DB.prepare(
        "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'agent', 'standard', 0, 0, ?, ?)",
      ).bind(newId(), member.id, cost, at);
    // 12 euros this month, and 30 last month, which count no more.
    await env.DB.batch([usage(12_000_000, Date.now()), usage(30_000_000, month - 1)]);

    const row = async () => {
      const figures = await api.fairUse(token);
      if (isRefused(figures)) throw new Error("refused");
      expect(figures.settings).toEqual(TEST_FAIR_USE);
      expect(figures.monthStart).toBe(month);
      expect(figures.atCeiling).toBe(false);
      return figures.members.find((m) => m.id === member.id);
    };
    // An account made by hand has the column's 50 euros: an existing member keeps theirs.
    expect(await row()).toEqual({
      id: member.id,
      name: "Spends",
      allowanceEur: 50,
      spentEur: 12,
      level: "normal",
      // Its files were never measured: no figure, and room for more.
      storedBytes: null,
      measuredAt: null,
      full: false,
    });
    expect(await api.setAllowance(token, member.id, 12)).toEqual({ allowanceEur: 12 });
    expect(await row()).toMatchObject({ allowanceEur: 12, level: "essential-only" });
    expect(await api.setAllowance(token, member.id, 5)).toEqual({ allowanceEur: 5 });
    expect(await row()).toMatchObject({ allowanceEur: 5, level: "resting" });
    // Raising it lets the Librarian work again at once.
    expect(await api.setAllowance(token, member.id, 100)).toEqual({ allowanceEur: 100 });
    expect(await row()).toMatchObject({ allowanceEur: 100, level: "normal" });

    // What cannot be an allowance, and whom it cannot be set for, changes and records nothing.
    const records = (await auditOf(admin.id)).length;
    for (const eur of [-1, 1001, Number.NaN])
      expect(await api.setAllowance(token, member.id, eur)).toEqual({
        error: "An allowance is from 0 to 1000 euros a month.",
        kind: "refused",
      });
    expect(await api.setAllowance(token, "no-such-member", 5)).toEqual({
      error: "no such member",
      kind: "missing",
    });
    expect(await api.setFairUse(token, { ...TEST_FAIR_USE, dailySaves: 1.5 })).toMatchObject({
      error: expect.stringContaining("whole numbers"),
    });
    expect(await row()).toMatchObject({ allowanceEur: 100 });
    expect((await auditOf(admin.id)).length).toBe(records);

    // The settings, with a record of what they were and what they are.
    const set = { ...TEST_FAIR_USE, newMemberAllowanceEur: 4, dailyXPosts: 50 };
    try {
      expect(await api.setFairUse(token, set)).toEqual(set);
      expect(await fairUse(env.DB)).toEqual(set);
    } finally {
      expect(await api.setFairUse(token, TEST_FAIR_USE)).toEqual(TEST_FAIR_USE);
    }
    const log = await auditOf(admin.id);
    const allowances = log.filter((record) => record.action === "member.allowance");
    expect(allowances.map((record) => [record.subject, record.before, record.after])).toEqual([
      [member.id, { eur: 50 }, { eur: 12 }],
      [member.id, { eur: 12 }, { eur: 5 }],
      [member.id, { eur: 5 }, { eur: 100 }],
    ]);
    expect(log.at(-2)).toMatchObject({
      action: "fair-use.set",
      subject: null,
      before: TEST_FAIR_USE,
      after: set,
    });
    // Ids and figures only: never the member's name (decision 800).
    expect(JSON.stringify(log.map(({ admin_name: _name, ...record }) => record))).not.toContain(
      "Spends",
    );
  });

  it("records a run only when it starts one, and a search before it is made", async () => {
    const { admin, token } = await signedIn("Twice");
    const api = service();
    const first = await api.runJob(token, "bulletin");
    if (isRefused(first) || !("run" in first)) throw new Error("no run");
    // A second press while the first run waits starts nothing, so it is not recorded.
    expect(await api.runJob(token, "bulletin")).toMatchObject({ busy: { id: first.run.id } });
    const runs = (await auditOf(admin.id)).filter((e) => e.action === "job.run");
    expect(runs.map((e) => e.after)).toEqual([{ run: first.run.id }]);

    // A search that fails was still asked for, and paid for or not, it is in the log.
    gateway.webSearchStatus = 400;
    try {
      expect(await api.tryWebSearch(token, "message queue backpressure")).toMatchObject({
        ok: false,
      });
    } finally {
      gateway.webSearchStatus = 200;
    }
    const search = (await auditOf(admin.id)).filter((e) => e.action === "websearch.try");
    expect(search.map((e) => [e.subject, e.before, e.after])).toEqual([["ceramic", null, null]]);
    expect(JSON.stringify(await auditOf(admin.id))).not.toContain("backpressure");
  });

  it("shows why a search failed without an address or a key from the error", () => {
    // As long as a key, and put together here so that no scanner takes it for a real one.
    const long = "ab12".repeat(7);
    const shown = changes.withoutSecrets(
      `fetch https://api.search.example/v1?k=${long} failed (401): {"error":"not valid: ${long}"}`,
    );
    expect(shown).toBe('fetch [address] failed (401): {"error":"not valid: [key]"}');
    expect(changes.withoutSecrets("word ".repeat(100)).length).toBe(300);
  });

  it("records what is done from the bench too, and keeps what the app's old admin page left", async () => {
    const admin = await createAdmin("Bea");
    const setting = {
      kind: "chat",
      model: "anthropic/claude-haiku-5.5",
      price: { input: 1, output: 5 },
    };
    // A record as the web app's admin page wrote them, before it was removed (decision 871).
    await auditRecord(env.DB, await actorOf(env.DB, admin.id, "app"), "model.set", "summarise", {
      after: setting,
    }).run();
    expect(
      await new BenchService(ctx, testEnv).makeDefault(admin.id, "summarise", setting, {
        runId: "run-1",
        score: 0.9,
        cases: 20,
        datasetVersion: "v1",
      }),
    ).toEqual({ ok: true });
    expect((await auditOf(admin.id)).map((e) => [e.via, e.action])).toEqual([
      ["app", "model.set"],
      ["bench", "model.set"],
    ]);
    // The portal still reads the old record, under its old door's name.
    const session = await service().signIn(await ticketFor(admin.cookie), STATE);
    const page = (await service().audit(session?.token ?? "")) as AuditPage;
    expect(page.entries.filter((e) => e.adminId === admin.id).map((e) => e.via)).toContain("app");
  });

  it("is the one door: the API serves no admin route, to an admin either (criterion 3)", async () => {
    const admin = await createAdmin("Cleo");
    // Every route the web app's admin page called, which were served until decision 871.
    const gone: [string, string][] = [
      ["GET", "/admin/ai"],
      ["PUT", "/admin/ai/summarise"],
      ["DELETE", "/admin/ai/summarise"],
      ["POST", "/admin/ai/websearch/try"],
      ["POST", "/admin/ai/reembed"],
      ["GET", "/admin/invites"],
      ["POST", "/admin/invites"],
      ["DELETE", "/admin/invites/some-invite"],
      ["GET", "/admin/jobs"],
      ["POST", "/admin/jobs/bulletin/run"],
    ];
    for (const [method, path] of gone) {
      const response = await call(path, {
        method,
        cookie: admin.cookie,
        ...(method === "GET" || method === "DELETE" ? {} : { body: "{}" }),
      });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
    // Nothing was done by asking: no record, no run, no setting.
    expect(await auditOf(admin.id)).toEqual([]);
    // The contract names the hand-off to the portal and nothing else under that name.
    expect(CONTRACT.map((o) => o.path).filter((path) => path.startsWith("/admin"))).toEqual([
      "/admin-sign-in",
    ]);
  });

  it("only grows: a record cannot be changed or deleted", async () => {
    const { admin } = await signedIn("Cy");
    const before = await auditOf(admin.id);
    expect(before.length).toBe(1);
    await expect(
      env.DB.prepare("UPDATE admin_audit SET admin_name = 'someone else' WHERE admin_id = ?")
        .bind(admin.id)
        .run(),
    ).rejects.toThrow(/only grows/);
    await expect(
      env.DB.prepare("DELETE FROM admin_audit WHERE admin_id = ?").bind(admin.id).run(),
    ).rejects.toThrow(/only grows/);
    // Replacing a record is changing it: by its id, and by its place in the log.
    const first = await env.DB.prepare("SELECT seq, id FROM admin_audit WHERE admin_id = ?")
      .bind(admin.id)
      .first<{ seq: number; id: string }>();
    await expect(
      env.DB.prepare(
        "INSERT OR REPLACE INTO admin_audit (id, admin_id, admin_name, via, action, created_at) VALUES (?, ?, 'someone else', 'portal', 'portal.sign-in', 1)",
      )
        .bind(first?.id, admin.id)
        .run(),
    ).rejects.toThrow(/only grows/);
    await expect(
      env.DB.prepare(
        "REPLACE INTO admin_audit (seq, id, admin_id, admin_name, via, action, created_at) VALUES (?, ?, ?, 'someone else', 'portal', 'portal.sign-in', 1)",
      )
        .bind(first?.seq, newId(), admin.id)
        .run(),
    ).rejects.toThrow(/only grows/);
    expect(await auditOf(admin.id)).toEqual(before);
  });

  it("pages newest first, in the order written, even within one millisecond", async () => {
    const { admin, token } = await signedIn("Di");
    const at = Date.now();
    // 120 records of the same millisecond.
    await env.DB.batch(
      Array.from({ length: 120 }, (_, i) =>
        env.DB.prepare(
          "INSERT INTO admin_audit (id, admin_id, admin_name, via, action, subject, created_at) VALUES (?, ?, 'Di', 'portal', 'test.page', ?, ?)",
        ).bind(newId(), admin.id, String(i), at),
      ),
    );
    const seen: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < 3; page++) {
      const answer = await service().audit(token, before);
      if (isRefused(answer)) throw new Error("refused");
      expect(answer.entries.length).toBe(page < 2 ? 50 : Math.min(50, answer.entries.length));
      seen.push(
        ...answer.entries.filter((e) => e.adminId === admin.id).map((e) => e.subject ?? "sign-in"),
      );
      before = answer.next ?? undefined;
    }
    // Every record once, the last written first, and the sign-in before them all.
    expect(seen).toEqual([...Array.from({ length: 120 }, (_, i) => String(119 - i)), "sign-in"]);
    // A cursor that is not one starts from the top instead of failing.
    const again = await service().audit(token, "not a cursor");
    expect(isRefused(again) ? [] : again.entries.length).toBe(50);
  });
});

describe("requests for an invitation, in the portal", () => {
  it("are counted, listed, approved with an invite and declined, each with its record", async () => {
    const { admin, token } = await signedIn("Ada");
    const api = service();
    await env.DB.prepare("DELETE FROM invite_requests").run();
    const yes = await requestFrom("yes", "A friend of Grace.");
    const no = await requestFrom("no");
    const overview = await api.overview(token);
    if (isRefused(overview)) throw new Error("refused");
    expect(overview.waitingRequests).toBe(2);
    const listed = await api.requests(token);
    if (isRefused(listed)) throw new Error("refused");
    expect(listed.waiting.map((request) => request.id).sort()).toEqual([yes, no].sort());
    const to = listed.waiting.find((request) => request.id === yes)?.email ?? "";

    const approved = await api.approveRequest(token, yes);
    if (isRefused(approved) || "error" in approved) throw new Error("not approved");
    expect(approved).toMatchObject({ link: null, invite: { email: to, sent: true } });
    expect(mailTo(to)?.subject).toBe("Your invitation to Ink & Wit");
    expect(await api.declineRequest(token, no)).toEqual({ ok: true });
    expect(await api.approveRequest(token, no)).toEqual({
      error: "This request is gone: it was answered already, or it waited 90 days.",
      kind: "missing",
    });
    const after = await api.overview(token);
    expect(!isRefused(after) && after.waitingRequests).toBe(0);

    expect(await api.setRequestsOpen(token, false)).toEqual({ open: false });
    const closed = await api.requests(token);
    expect(!isRefused(closed) && closed.open).toBe(false);
    expect(await api.setRequestsOpen(token, true)).toEqual({ open: true });

    const log = (await auditOf(admin.id)).filter((entry) => entry.action !== "portal.sign-in");
    expect(log.map((entry) => [entry.via, entry.action, entry.subject])).toEqual([
      ["portal", "request.approve", approved.invite.id],
      ["portal", "request.decline", no],
      ["portal", "requests.set", null],
      ["portal", "requests.set", null],
    ]);
    // Ids and settings only: no address, and not the line a stranger typed (decision 800).
    expect(JSON.stringify(log)).not.toContain("example.test");
    expect(JSON.stringify(log)).not.toContain("Grace");
  });
});

describe("what the portal can see", () => {
  it("is never a word from a library", async () => {
    const alice = await createUser("Alice");
    const library = await seed(alice);
    // A step that failed on her library: its error names a page, a site and a title.
    await env.DB.prepare(
      `INSERT INTO job_runs (id, job, trigger, status, error, queued_at, started_at, finished_at)
       VALUES (?, 'periodicals', 'cron', 'failed', ?, ?, ?, ?)`,
    )
      .bind(
        newId(),
        `could not read https://${CANARY}.example/feed.xml for "${CANARY} on keeping things" at ${CANARY}.example`,
        Date.now(),
        Date.now(),
        Date.now(),
      )
      .run();
    // A stage of the pipeline that failed on one of her pages: its error names the page too.
    await env.DB.prepare(
      `INSERT INTO jobs (id, user_id, item_id, stage, status, error, created_at, updated_at)
       VALUES (?, ?, ?, 'snapshot', 'failed', ?, ?, ?)
       ON CONFLICT (item_id, stage, target_id) DO UPDATE SET
         status = excluded.status, error = excluded.error, updated_at = excluded.updated_at`,
    )
      .bind(
        newId(),
        alice.id,
        library.item,
        `https://${CANARY}.example/keeping is not on a public host`,
        Date.now(),
        Date.now(),
      )
      .run();
    // Work on her pages that the queue gave up on: its message names the page.
    await letter("media", { userId: alice.id, itemId: library.item, src: `https://${CANARY}/a` });
    // A call to an outside service that failed on one of her pages: its error names the page.
    await expect(
      through(env.DB, "rendering", async () => {
        throw new Error(`could not open https://${CANARY}.example/keeping: 503`);
      }),
    ).rejects.toThrow(CANARY);
    // Counted for the statistics, as the schedule does.
    await rollUp(env.DB, Date.now(), true);
    const { admin, token } = await signedIn();
    const api = service();
    // The seed shared her page with the admin (Report a problem). First she shares nothing.
    const first = await shareOf(alice.id);
    expect(
      (await call(`/items/${library.item}/report`, { method: "DELETE", cookie: alice.cookie }))
        .status,
    ).toBe(200);
    /** Her pages among those shared with the admin: other tests' members share theirs. */
    const hers = async () => {
      const shared = await api.reports(token);
      if (isRefused(shared)) throw new Error("refused");
      return shared.filter((report: PortalReport) => report.member.id === alice.id);
    };
    const everyAnswer = async (): Promise<Record<string, unknown>> => ({
      overview: await api.overview(token),
      // By her address: the files before this one can leave more than a page of members named Alice.
      members: await api.members(token, 0, { text: addressOf(library) }),
      member: await api.member(token, alice.id),
      limits: await api.limits(token),
      fairUse: await api.fairUse(token),
      statistics: await api.statistics(token, 90),
      letters: await api.letters(token),
      integrations: await api.integrations(token),
      setIntegration: await api.setIntegration(token, "rendering", true),
      feeds: await api.feeds(token),
      models: await api.models(token),
      invites: await api.invites(token),
      jobs: await api.jobs(token),
      jobRuns: await api.jobRuns(token, "periodicals"),
      audit: await api.audit(token),
      runJob: await api.runJob(token, "periodicals"),
    });
    // Every id but her invitation's: an invitation is the account's, as her address is, and
    // the admin sees accounts.
    const { invite: _invite, ...inLibrary } = library;
    const nothingOfHers = (answered: Record<string, unknown>) => {
      for (const [name, answer] of Object.entries(answered)) {
        const text = JSON.stringify(answer);
        expect(isRefused(answer), name).toBe(false);
        expect(text, `${name} holds the canary`).not.toContain(CANARY);
        for (const id of Object.values(inLibrary))
          expect(text, `${name} holds an id from the library`).not.toContain(id);
      }
    };
    const answers = await everyAnswer();
    nothingOfHers({
      ...answers,
      reports: await hers(),
      report: await api.report(token, first),
      reportCopy: await api.reportCopy(token, first),
    });
    expect(await api.report(token, first)).toEqual({
      error: "This page is not shared, or no longer.",
      kind: "missing",
    });
    // What she asked about her data is written to the admin, so her words are there. Beside them
    // the answer holds nothing of her library.
    const asked = await api.dataRequests(token);
    if (isRefused(asked)) throw new Error("the data requests are not shown");
    const hersAsked = asked.filter((request) => request.member.id === alice.id);
    expect(hersAsked).toHaveLength(1);
    expect(hersAsked[0]?.words).toContain(CANARY);
    nothingOfHers({
      dataRequests: hersAsked.map((request) => ({ ...request, words: "", answer: "" })),
    });

    // She shares the page: that page is shown, by the three calls that are for it, and by no
    // other. Reading it is written to the audit log by the share's id, which is no id of hers.
    const again = await call(`/items/${library.item}/report`, {
      method: "POST",
      cookie: alice.cookie,
      body: JSON.stringify({ note: `${CANARY} stops after the first paragraph` }),
    });
    expect(again.status).toBe(200);
    const second = await shareOf(alice.id);
    expect(second).not.toBe(first);
    expect(await hers()).toMatchObject([
      {
        id: second,
        member: { id: alice.id, name: "Alice" },
        url: `https://example.com/${CANARY}`,
        note: `${CANARY} stops after the first paragraph`,
        openedAt: null,
      },
    ]);
    const detail = await api.report(token, second);
    if (isRefused(detail) || "error" in detail) throw new Error("the shared page is not shown");
    expect(detail.text).toContain(`Paragraph 1 of a private article about ${CANARY}`);
    expect(detail.stages.find((stage) => stage.stage === "snapshot")?.error).toBe(
      `https://${CANARY}.example/keeping is not on a public host`,
    );
    const copy = await api.reportCopy(token, second);
    if (isRefused(copy) || "error" in copy) throw new Error("the saved copy is not handed out");
    expect(new TextDecoder().decode(copy.bytes)).toContain(`<h1>${CANARY} on keeping things</h1>`);
    const whileShared = await everyAnswer();
    nothingOfHers(whileShared);
    const reads = (whileShared.audit as AuditPage).entries
      .filter((record) => record.subject === second)
      .map((record) => [record.action, record.adminId, record.before, record.after]);
    expect(reads.sort()).toEqual([
      ["report.copy", admin.id, null, null],
      ["report.read", admin.id, null, null],
    ]);

    // She stops sharing: the page is gone from all three at once.
    expect(
      (await call(`/items/${library.item}/report`, { method: "DELETE", cookie: alice.cookie }))
        .status,
    ).toBe(200);
    nothingOfHers({
      reports: await hers(),
      report: await api.report(token, second),
      reportCopy: await api.reportCopy(token, second),
    });
    // The member is there as an account, with her address, and the failed step as a failure.
    expect(JSON.stringify(answers.members)).toContain(alice.id);
    expect(JSON.stringify(answers.members)).toContain(addressOf(library));
    expect(JSON.stringify(answers.invites)).toContain(addressOf(library, "friend"));
    // Her library is in the statistics as numbers: what was saved, and a failure by its kind.
    const { figures } = answers.statistics as PortalStatistics;
    expect(figures["items.saved"]?.at(-1)).toBeGreaterThanOrEqual(1);
    expect(figures["failures.address"]?.at(-1)).toBeGreaterThanOrEqual(1);
    // The service's failure is there as a kind, and counted.
    const rendering = (answers.integrations as PortalIntegration[]).find(
      (service) => service.id === "rendering",
    );
    expect(rendering).toMatchObject({ lastFailure: "down" });
    expect(rendering?.today.failed).toBeGreaterThanOrEqual(1);
    expect(figures[integrationFigures("rendering").failed]?.at(-1)).toBeGreaterThanOrEqual(1);
    const jobs = answers.jobs as { job: string; last: { error: string | null } | null }[];
    expect(jobs.find((j) => j.job === "periodicals")?.last?.error).toBe(
      "could not read [address] for [text] at [site]",
    );
    expect((answers.jobRuns as { runs: { error: string | null }[] }).runs[0]?.error).toBe(
      "could not read [address] for [text] at [site]",
    );
  });

  it("takes addresses, site names and quoted words out of an error's text", () => {
    expect(withoutLibraryWords("fetch https://example.com/a?b=1 failed: 503")).toBe(
      "fetch [address] failed: 503",
    );
    expect(withoutLibraryWords("no feed at blog.example.co.uk (timeout)")).toBe(
      "no feed at [site] (timeout)",
    );
    expect(withoutLibraryWords("could not summarise “On saving things”")).toBe(
      "could not summarise [text]",
    );
    expect(withoutLibraryWords("r2://bucket/captures/u1/i1/a.png missing")).toBe(
      "[address] missing",
    );
    // What says where the fault is stays readable.
    expect(withoutLibraryWords("D1_ERROR: UNIQUE constraint failed: items.url_hash")).toBe(
      "D1_ERROR: UNIQUE constraint failed: items.url_hash",
    );
    expect(withoutLibraryWords("Too many subrequests.")).toBe("Too many subrequests.");
    expect(withoutLibraryWords("the run took 12.5 s")).toBe("the run took 12.5 s");
  });
});
