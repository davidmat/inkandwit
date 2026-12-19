/**
 * Requests for an invitation (milestone 19, criterion 8; docs/accounts.md, decision 810): the
 * landing page's form stores a request and sends nothing, the admin approves it (an invite is
 * e-mailed) or declines it (it is gone), an unanswered one is deleted after 90 days, and the
 * admin can close the form.
 */
import { env } from "cloudflare:test";
import {
  INVITE_DAYS,
  type InviteRequest,
  REQUEST_DAYS,
  REQUEST_WORDS_MAX,
  REQUESTS_WAITING_MAX,
} from "@library/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "../src/admin-audit";
import {
  approveRequest,
  declineRequest,
  expireRequests,
  listRequests,
  REQUEST_PAGES,
  requestsOpen,
  setRequestsOpen,
} from "../src/invite-requests";
import { runJob } from "../src/jobs";
import { newId } from "../src/util";
import { SoftwareAuthenticator } from "./authenticator";
import { call, cookieFrom, createUser, testEnv, WEB_ORIGIN } from "./helpers";
import { mailTo, refuseMail, sentMail, tokenIn } from "./mail";

const SITE = env.SITE_ORIGIN;
const address = (name: string) => `${name}-${newId().toLowerCase()}@example.test`;

/** Posts the landing page's form as a browser would, from that page unless told otherwise. */
function send(
  fields: Record<string, string>,
  from: { origin?: string; type?: string; length?: number; address?: string } = {},
) {
  const body = new URLSearchParams(fields).toString();
  return call("/invite-requests", {
    method: "POST",
    body,
    headers: {
      Origin: from.origin ?? SITE,
      "Content-Type": from.type ?? "application/x-www-form-urlencoded",
      "Content-Length": String(from.length ?? body.length),
      ...(from.address ? { "CF-Connecting-IP": from.address } : {}),
    },
  });
}

/** Where the form's answer sends the browser: a page of the landing site. */
const page = (response: Response) => {
  expect(response.status).toBe(303);
  const to = new URL(response.headers.get("Location") ?? "");
  expect(to.origin).toBe(SITE);
  return to.pathname;
};

const waiting = async () => (await listRequests(env.DB)).waiting;
const requestFor = async (email: string): Promise<InviteRequest | undefined> =>
  (await waiting()).find((request) => request.email === email);

async function admin(name = "Owner") {
  const user = await createUser(name);
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(user.id).run();
  return { ...user, actor: { id: user.id, name, via: "portal" } satisfies Actor };
}

async function register(token: string, name: string) {
  const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
  const post = (path: string, body: unknown) =>
    call(path, { method: "POST", body: JSON.stringify(body) });
  const start = await post("/auth/register/options", { token, name });
  if (start.status !== 200) return start;
  const { challengeId, options } = (await start.json()) as {
    challengeId: string;
    options: { challenge: string; user: { id: string }; rp: { id: string } };
  };
  return post("/auth/register/verify", {
    challengeId,
    response: await authenticator.register(options),
    name,
  });
}

const auditOf = async (subject: string) =>
  (
    await env.DB.prepare(
      "SELECT action, before, after FROM admin_audit WHERE subject = ? ORDER BY seq",
    )
      .bind(subject)
      .all<{ action: string; before: string | null; after: string | null }>()
  ).results;

// The requests are one list for everyone, and the test files share one database.
beforeEach(async () => {
  await env.DB.prepare("DELETE FROM invite_requests").run();
  await env.DB.prepare("DELETE FROM portal_settings WHERE key = 'requests_open'").run();
});
afterEach(async () => {
  refuseMail(null);
  await env.DB.prepare("DELETE FROM invite_requests").run();
  await env.DB.prepare("DELETE FROM portal_settings WHERE key = 'requests_open'").run();
});

describe("the landing page's form", () => {
  it("stores a request and sends nothing to the address", async () => {
    const to = address("asks");
    const mails = sentMail.length;
    const response = await send({
      email: `  ${to.toUpperCase()} `,
      words: "  I read a lot.  ",
      website: "",
    });
    expect(page(response)).toBe(REQUEST_PAGES.taken);
    // No session is read or made, and no script is involved: a form and a redirect.
    expect(response.headers.get("Set-Cookie")).toBeNull();
    const request = await requestFor(to);
    expect(request).toMatchObject({ email: to, words: "I read a lot.", known: null });
    expect((request?.expiresAt ?? 0) - (request?.createdAt ?? 0)).toBe(REQUEST_DAYS * 86_400_000);
    expect(REQUEST_DAYS).toBe(90);
    // Nothing goes to an address before the admin has answered.
    expect(sentMail.length).toBe(mails);
    expect(mailTo(to)).toBeUndefined();
    // Only the address, the line and the time are kept: not where the request came from.
    const row = await env.DB.prepare("SELECT * FROM invite_requests WHERE email = ?")
      .bind(to)
      .first<Record<string, unknown>>();
    expect(Object.keys(row ?? {}).sort()).toEqual(["created_at", "email", "id", "words"]);
  });

  it("takes a request without a line, and keeps one address once", async () => {
    const to = address("once");
    expect(page(await send({ email: to }))).toBe(REQUEST_PAGES.taken);
    expect(page(await send({ email: to, words: "Again, with a line." }))).toBe(REQUEST_PAGES.taken);
    const mine = (await waiting()).filter((request) => request.email === to);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.words).toBeNull();
  });

  it("is taken from the landing page only, as a form of the size the form has", async () => {
    const to = address("elsewhere");
    for (const origin of [WEB_ORIGIN, "https://evil.example", "null", ""])
      expect((await send({ email: to }, { origin })).status, origin).toBe(403);
    expect((await send({ email: to }, { type: "application/json" })).status).toBe(415);
    expect((await send({ email: to }, { type: "multipart/form-data; boundary=x" })).status).toBe(
      415,
    );
    expect((await send({ email: to }, { length: 5000 })).status).toBe(413);
    expect(await requestFor(to)).toBeUndefined();
    // The session routes' own check still refuses the landing page everywhere else.
    const elsewhere = await call("/auth/sign-out", { method: "POST", headers: { Origin: SITE } });
    expect(elsewhere.status).toBe(403);
  });

  it("sends back what is not an address, and cuts nothing short in silence", async () => {
    for (const email of ["", "not an address", "a@b", "two@example.test, more@example.test"])
      expect(page(await send({ email })), email).toBe(REQUEST_PAGES.again);
    const to = address("long");
    const long = "x".repeat(REQUEST_WORDS_MAX + 1);
    expect(page(await send({ email: to, words: long }))).toBe(REQUEST_PAGES.again);
    expect(await waiting()).toEqual([]);
    expect(page(await send({ email: to, words: "x".repeat(REQUEST_WORDS_MAX) }))).toBe(
      REQUEST_PAGES.taken,
    );
  });

  it("tells a program that fills the hidden field that it was taken, and keeps nothing", async () => {
    const to = address("program");
    expect(page(await send({ email: to, website: "https://spam.example" }))).toBe(
      REQUEST_PAGES.taken,
    );
    expect(await requestFor(to)).toBeUndefined();
  });

  it("answers alike for an address that is a member's, was invited or already waits", async () => {
    const owner = await admin();
    const member = address("member");
    const holder = await createUser("Holder");
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
      .bind(member, Date.now(), holder.id)
      .run();
    const invited = address("invited");
    expect(
      (
        await call("/admin/invites", {
          method: "POST",
          body: JSON.stringify({ email: invited }),
          cookie: owner.cookie,
        })
      ).status,
    ).toBe(201);
    const fresh = address("fresh");
    const answers = [];
    for (const email of [member, invited, fresh, fresh]) {
      const response = await send({ email });
      answers.push([response.status, response.headers.get("Location")]);
    }
    // One answer for all four: the form tells nobody who is a member.
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    // The admin, who sees every address anyway, is told what is known of each.
    expect((await requestFor(member))?.known).toBe("member");
    expect((await requestFor(invited))?.known).toBe("invited");
    expect((await requestFor(fresh))?.known).toBeNull();
  });

  it("takes no more than may wait at once, and says so to everyone alike", async () => {
    const at = Date.now();
    const first = address("first");
    await env.DB.batch(
      Array.from({ length: REQUESTS_WAITING_MAX }, (_, i) =>
        env.DB.prepare("INSERT INTO invite_requests (id, email, created_at) VALUES (?, ?, ?)").bind(
          newId(),
          i === 0 ? first : address(`w${i}`),
          at,
        ),
      ),
    );
    const late = address("late");
    expect(page(await send({ email: late }))).toBe(REQUEST_PAGES.closed);
    expect(await requestFor(late)).toBeUndefined();
    expect(await waiting()).toHaveLength(REQUESTS_WAITING_MAX);
    // One that waits is answered like everyone, or the answer would tell who asked: its request
    // stays where it is.
    expect(page(await send({ email: first }))).toBe(REQUEST_PAGES.closed);
    expect(await requestFor(first)).toBeDefined();
    // A place comes free when the admin answers one.
    const owner = await admin();
    const one = await requestFor(first);
    expect(await declineRequest(env.DB, owner.actor, one?.id ?? "")).toEqual({ ok: true });
    expect(page(await send({ email: late }))).toBe(REQUEST_PAGES.taken);
  });

  it("takes nothing while the admin has closed it", async () => {
    const owner = await admin();
    expect(await requestsOpen(env.DB)).toBe(true);
    expect(await setRequestsOpen(env.DB, owner.actor, false)).toEqual({ open: false });
    const to = address("closed");
    expect(page(await send({ email: to }))).toBe(REQUEST_PAGES.closed);
    expect(await requestFor(to)).toBeUndefined();
    expect((await listRequests(env.DB)).open).toBe(false);
    expect(await setRequestsOpen(env.DB, owner.actor, true)).toEqual({ open: true });
    expect(page(await send({ email: to }))).toBe(REQUEST_PAGES.taken);
    const { results } = await env.DB.prepare(
      "SELECT before, after FROM admin_audit WHERE admin_id = ? AND action = 'requests.set' ORDER BY seq",
    )
      .bind(owner.id)
      .all<{ before: string; after: string }>();
    expect(results.map((r) => [JSON.parse(r.before), JSON.parse(r.after)])).toEqual([
      [{ open: true }, { open: false }],
      [{ open: false }, { open: true }],
    ]);
  });
});

describe("a request for an invitation", () => {
  it("is approved with an invite e-mailed to its address, and is then gone", async () => {
    const owner = await admin("Ada");
    const to = address("approved");
    await send({ email: to, words: "A friend of Grace." });
    const request = await requestFor(to);
    const created = await approveRequest(testEnv, owner.actor, request?.id ?? "");
    if ("error" in created) throw new Error(created.error);
    // As any invite the admin makes: for the address, e-mailed, 14 days, its link in the message.
    expect(created.link).toBeNull();
    expect(created.invite).toMatchObject({ email: to, sent: true, invitedBy: "Ada", note: null });
    expect(created.invite.expiresAt - created.invite.createdAt).toBe(INVITE_DAYS * 86_400_000);
    expect(mailTo(to)?.subject).toBe("Your invitation to Ink & Wit");
    expect(await requestFor(to)).toBeUndefined();

    // The record names the invite and the request by id: no address, and not the line.
    const log = await auditOf(created.invite.id);
    expect(log.map((entry) => entry.action)).toEqual(["request.approve"]);
    expect(JSON.parse(log[0]?.after ?? "{}")).toEqual({
      request: request?.id,
      expiresAt: created.invite.expiresAt,
    });
    expect(JSON.stringify(log)).not.toContain("example.test");
    expect(JSON.stringify(log)).not.toContain("Grace");

    // The invitation works, and the address is the new member's own.
    const registered = await register(tokenIn(mailTo(to)), "New");
    expect(registered.status).toBe(200);
    const email = await (
      await call("/membership/email", { cookie: cookieFrom(registered) })
    ).json();
    expect(email).toEqual({ email: to, verified: true, pending: null });
    // Answered once: a second approval finds nothing.
    expect(await approveRequest(testEnv, owner.actor, request?.id ?? "")).toMatchObject({
      status: 404,
    });
  });

  it("is approved with a link to pass on when the mail service does not take the message", async () => {
    const owner = await admin();
    const to = address("by-hand");
    await send({ email: to });
    const request = await requestFor(to);
    refuseMail("E_SENDER_DOMAIN_NOT_AVAILABLE");
    const created = await approveRequest(testEnv, owner.actor, request?.id ?? "");
    if ("error" in created) throw new Error(created.error);
    expect(created.link?.startsWith(`${WEB_ORIGIN}/register#invite=`)).toBe(true);
    expect(created.invite).toMatchObject({ email: to, sent: false });
    expect((await auditOf(created.invite.id)).map((entry) => entry.action)).toEqual([
      "request.approve",
      "invite.unsent",
    ]);
    expect(await requestFor(to)).toBeUndefined();
  });

  it("is declined by deleting it, and nothing is sent", async () => {
    const owner = await admin();
    const to = address("declined");
    await send({ email: to, words: "Please." });
    const request = await requestFor(to);
    const mails = sentMail.length;
    expect(await declineRequest(env.DB, owner.actor, request?.id ?? "")).toEqual({ ok: true });
    expect(await requestFor(to)).toBeUndefined();
    expect(sentMail.length).toBe(mails);
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE email = ?").bind(to).first(),
    ).toEqual({ n: 0 });
    const log = await auditOf(request?.id ?? "");
    expect(log.map((entry) => [entry.action, entry.before, entry.after])).toEqual([
      ["request.decline", null, null],
    ]);
    // Declined once: the second finds nothing and records nothing.
    expect(await declineRequest(env.DB, owner.actor, request?.id ?? "")).toMatchObject({
      status: 404,
    });
    expect(await auditOf(request?.id ?? "")).toHaveLength(1);
    // The person may ask again later.
    expect(page(await send({ email: to }))).toBe(REQUEST_PAGES.taken);
    expect(await requestFor(to)).toBeDefined();
  });

  it("is not approved for an address that has an account or an open invite, or past the ceiling", async () => {
    const owner = await admin();
    const member = address("has-account");
    const holder = await createUser("Holder");
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
      .bind(member, Date.now(), holder.id)
      .run();
    await send({ email: member });
    const known = await requestFor(member);
    const refused = await approveRequest(testEnv, owner.actor, known?.id ?? "");
    expect(refused).toMatchObject({ status: 409 });
    expect("error" in refused && refused.error).toContain("already has an account");
    // Nothing was made or sent, and the request still waits for the admin to decline it.
    expect(mailTo(member)).toBeUndefined();
    expect(await requestFor(member)).toBeDefined();

    const to = address("no-room");
    await send({ email: to });
    const request = await requestFor(to);
    await env.DB.prepare(
      "INSERT OR REPLACE INTO portal_settings (key, value, updated_at) VALUES ('member_ceiling', '1', 0)",
    ).run();
    try {
      const full = await approveRequest(testEnv, owner.actor, request?.id ?? "");
      expect(full).toMatchObject({ status: 409 });
      expect("error" in full && full.error).toContain("ceiling");
      expect(await requestFor(to)).toBeDefined();
      expect(mailTo(to)).toBeUndefined();
    } finally {
      await env.DB.prepare(
        "INSERT OR REPLACE INTO portal_settings (key, value, updated_at) VALUES ('member_ceiling', '10000', 0)",
      ).run();
    }
    expect(await auditOf(request?.id ?? "")).toEqual([]);
  });

  it("is deleted after 90 days unanswered, by the removals step", async () => {
    const old = address("old");
    const recent = address("recent");
    await send({ email: old });
    await send({ email: recent });
    const day = 86_400_000;
    await env.DB.prepare("UPDATE invite_requests SET created_at = ? WHERE email = ?")
      .bind(Date.now() - REQUEST_DAYS * day - 1000, old)
      .run();
    await env.DB.prepare("UPDATE invite_requests SET created_at = ? WHERE email = ?")
      .bind(Date.now() - (REQUEST_DAYS - 1) * day, recent)
      .run();
    const counts = await runJob(testEnv, "removals", false);
    expect(counts.requests).toBe(1);
    expect(await requestFor(old)).toBeUndefined();
    expect(await requestFor(recent)).toBeDefined();
    // Safe to run twice.
    expect(await expireRequests(env.DB)).toBe(0);
  });

  it("is listed oldest first", async () => {
    const first = address("first");
    const second = address("second");
    await send({ email: second });
    await send({ email: first });
    await env.DB.prepare(
      "UPDATE invite_requests SET created_at = created_at - 5000 WHERE email = ?",
    )
      .bind(first)
      .run();
    expect((await waiting()).map((request) => request.email)).toEqual([first, second]);
  });
});
