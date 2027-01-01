/**
 * The API Worker's side of the admin portal (`AdminApi` in `@library/schema`;
 * docs/admin-portal.md; decision 762). `AdminService` is a named `WorkerEntrypoint`, reachable
 * only through the portal Worker's Service Binding, never from the internet.
 *
 * The sign-in hand-off lives here too. `GET /admin-sign-in?state=` on the API host is the one way
 * in: it wants the web app's session of an account with the admin role, with a passkey checked
 * less than five minutes ago, and sends the browser to the portal's `/auth` with a one-time ticket
 * bound to that state. The portal's address is the `ADMIN_ORIGIN` variable, never the request.
 *
 * The portal holds nothing, so its sessions are rows here. Every method but `signIn` takes the
 * session's token and answers `{ refused: true }` unless it is live and its account is still an
 * admin: the role is read on every call, and a bug in the portal's own checks opens nothing.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import type {
  AdminApi,
  AiSettings,
  Answer,
  AppOldest,
  AuditPage,
  CreatedInvite,
  DeadLetters,
  Failed,
  FairUse,
  FeedPreview,
  FeedRecipe,
  Invite,
  InviteList,
  InviteRequests,
  JobRun,
  JobState,
  KeeperHealth,
  ManagedFeed,
  ManagedFeedDetail,
  MemberChange,
  MemberLimits,
  MovesAsked,
  OutsideReason,
  OutsideStore,
  PortalAppVersions,
  PortalDataRequest,
  PortalFairUse,
  PortalIntegration,
  PortalMembers,
  PortalOverview,
  PortalReport,
  PortalReportDetail,
  PortalReview,
  PortalSession,
  PortalSharedWork,
  PortalSignUp,
  PortalStatistics,
  PortalStores,
  PortalVisit,
  PortalWays,
  RefusalKind,
  Refused,
  ReportCopy,
  ReviewOpened,
  SignUpSettings,
  WebSearchTrial,
} from "@library/schema";
import { DATA_WORDS_MAX, MEMBER_CHANGES, MEMBERS_PAGE } from "@library/schema";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import {
  aiSettings,
  createInvite,
  isProblem,
  listInvites,
  portalWays,
  resetModel,
  restartReembed,
  revokeInvite,
  setGoogle,
  setModel,
  tryWebSearch,
} from "./admin";
import { type Actor, auditPage, auditRecord, recordOutsideRead } from "./admin-audit";
import {
  changeFeed,
  managedFeed,
  managedFeeds,
  previewFeed,
  removeFeed,
  repairFeed,
  runFeed,
  setFeedPaused,
} from "./admin-feeds";
import { portalJobs, runJobNow } from "./admin-jobs";
import { portalNow, portalWaiting, portalWaits } from "./admin-now";
import { portalSharedWork, repeatSharedRemovals, setSharedRemoved } from "./admin-shared";
import { askMoves, portalStores } from "./admin-stores";
import { deadLetters, dropDeadLetters, resendDeadLetters } from "./again";
import { portalAppVersions, setOldestApp } from "./app-versions";
import { type AppEnv, forgetSessions, SESSION_COOKIE } from "./auth";
import { answerDataRequest, listDataRequests } from "./data-requests";
import { fairUseFigures, setAllowance, setFairUse } from "./fair-use";
import { portalIntegrations, setIntegration } from "./integrations";
import { approveRequest, declineRequest, listRequests, setRequestsOpen } from "./invite-requests";
import { setInvitesLeft } from "./invites";
import { keeperHealth } from "./keeper";
import { memberLimits, OPEN_INVITE, SIGNED_UP, setMemberLimits } from "./limits";
import { changeMember, type MemberChanged, stateOf, tellClosed } from "./members";
import { reembedProgress } from "./reembed";
import { listReports, readReport, readReportCopy } from "./reports";
import { closeReview, openReview, portalReview } from "./review-access";
import { portalSignUp, setSignUp } from "./sign-up";
import { statistics } from "./statistics";
import { now, randomToken, sha256Hex } from "./util";

/** How old the session's passkey check may be when the portal is opened. */
export const PASSKEY_FRESH_MS = 5 * 60_000;
/** How long a portal sign-in ticket lasts: one redirect. */
export const ADMIN_TICKET_TTL_MS = 2 * 60_000;
/** How long a portal session lasts, whatever is done in it. */
export const ADMIN_SESSION_TTL_MS = 12 * 3600_000;

const STATE = /^[A-Za-z0-9_-]{16,128}$/;
const REFUSED: Refused = { refused: true };

/**
 * `GET /admin-sign-in?state=<the portal's state>`. Signed out: to the web app's sign-in, which
 * comes back here. Not an admin: 403. An admin whose passkey check is older than five minutes, or
 * who never made one in this session: to the web app's `/confirm`, which asks for the passkey and
 * comes back here. Otherwise: to the portal's `/auth` with a ticket.
 *
 * Only for a person going to a page: a browser says what a request is for, and a picture, a frame
 * or a script's fetch is never given a ticket.
 */
export async function adminSignIn(c: Context<AppEnv>): Promise<Response> {
  const state = c.req.query("state") ?? "";
  const [mode, dest] = [c.req.header("Sec-Fetch-Mode"), c.req.header("Sec-Fetch-Dest")];
  const page = (mode ?? "navigate") === "navigate" && (dest ?? "document") === "document";
  if (!STATE.test(state) || !page) return c.text("This is not a sign-in to the admin portal.", 400);
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  const token = getCookie(c, SESSION_COOKIE);
  const at = now();
  // Read from the database each time: a session cached by this instance says nothing of its
  // passkey check, and this door should not open on a session that ended a moment ago.
  const session = token
    ? await c.env.DB.prepare(
        `SELECT u.id, u.admin, s.passkey_at FROM sessions s
         JOIN users u ON u.id = s.user_id AND u.paused_at IS NULL
         WHERE s.token_hash = ? AND s.client = 'web' AND s.expires_at > ?`,
      )
        .bind(await sha256Hex(token), at)
        .first<{ id: string; admin: number; passkey_at: number | null }>()
    : null;
  const back = (path: string) => {
    const to = new URL(path, c.env.WEB_ORIGIN);
    to.searchParams.set("continue", c.req.url);
    return c.redirect(to.href, 302);
  };
  if (!session) return back("/");
  if (session.admin !== 1) return c.text("Only an admin can open the admin portal.", 403);
  if (session.passkey_at === null || at - session.passkey_at > PASSKEY_FRESH_MS)
    return back("/confirm");
  const ticket = randomToken();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM admin_sign_ins WHERE expires_at < ?").bind(at),
    c.env.DB.prepare(
      "INSERT INTO admin_sign_ins (ticket_hash, admin_id, state_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(
      await sha256Hex(ticket),
      session.id,
      await sha256Hex(state),
      at + ADMIN_TICKET_TTL_MS,
      at,
    ),
  ]);
  const target = new URL("/auth", c.env.ADMIN_ORIGIN);
  target.searchParams.set("ticket", ticket);
  target.searchParams.set("state", state);
  return c.redirect(target.href, 302);
}

/** What the status a route of the API would give a refusal says of its kind. */
const KINDS: Record<400 | 404 | 409 | 503, RefusalKind> = {
  400: "refused",
  404: "missing",
  409: "taken",
  503: "away",
};

/** A refusal as the portal is told it: its words and its kind. */
const failed = (problem: { error: string; status: keyof typeof KINDS }): Failed => ({
  error: problem.error,
  kind: KINDS[problem.status],
});

export class AdminService extends WorkerEntrypoint<Env> implements AdminApi {
  /** The admin a live session belongs to, as the actor of what it does; null otherwise. */
  async #actor(token: string): Promise<Actor | null> {
    if (typeof token !== "string" || token.length < 20) return null;
    const row = await this.env.DB.prepare(
      `SELECT u.id, u.name FROM admin_sessions s
       JOIN users u ON u.id = s.admin_id AND u.admin = 1 AND u.paused_at IS NULL
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
      .bind(await sha256Hex(token), now())
      .first<{ id: string; name: string }>();
    return row ? { id: row.id, name: row.name, via: "portal" } : null;
  }

  async signIn(ticket: string, state: string): Promise<PortalSession | null> {
    if (typeof ticket !== "string" || !ticket || typeof state !== "string" || !STATE.test(state))
      return null;
    const [ticketHash, stateHash, at] = [await sha256Hex(ticket), await sha256Hex(state), now()];
    // Spent in the same statement that reads it, so a ticket works once.
    const spent = await this.env.DB.prepare(
      `UPDATE admin_sign_ins SET used_at = ?
       WHERE ticket_hash = ? AND state_hash = ? AND expires_at > ? AND used_at IS NULL
       RETURNING admin_id`,
    )
      .bind(at, ticketHash, stateHash, at)
      .first<{ admin_id: string }>();
    if (!spent) return null;
    const admin = await this.env.DB.prepare(
      "SELECT id, name FROM users WHERE id = ? AND admin = 1 AND paused_at IS NULL",
    )
      .bind(spent.admin_id)
      .first<{ id: string; name: string }>();
    if (!admin) return null;
    const token = randomToken();
    const expiresAt = at + ADMIN_SESSION_TTL_MS;
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at < ?").bind(at),
      this.env.DB.prepare(
        "INSERT INTO admin_sessions (token_hash, admin_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      ).bind(await sha256Hex(token), admin.id, at, expiresAt),
      auditRecord(this.env.DB, { ...admin, via: "portal" }, "portal.sign-in", null, {}, at),
    ]);
    return { token, admin, expiresAt };
  }

  async session(token: string): Promise<PortalVisit | null> {
    const actor = await this.#actor(token);
    return actor
      ? { id: actor.id, name: actor.name, waiting: await portalWaiting(this.env) }
      : null;
  }

  async signOut(token: string): Promise<void> {
    const actor = await this.#actor(token);
    if (!actor) return;
    await this.env.DB.batch([
      this.env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").bind(
        await sha256Hex(token),
      ),
      auditRecord(this.env.DB, actor, "portal.sign-out", null),
    ]);
  }

  async overview(token: string): Promise<Answer<PortalOverview>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const at = now();
    const counts = await this.env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE removal_at IS NULL) AS members,
         (SELECT COUNT(*) FROM users WHERE removal_at IS NULL AND ${SIGNED_UP}) AS signed_up,
         (SELECT COUNT(*) FROM users WHERE admin = 1) AS admins,
         (SELECT COUNT(*) FROM users WHERE paused_at IS NOT NULL AND removal_at IS NULL) AS paused,
         (SELECT COUNT(*) FROM users WHERE removal_at IS NOT NULL) AS leaving,
         (SELECT COUNT(*) FROM invites WHERE ${OPEN_INVITE} AND expires_at > ?) AS open_invites`,
    )
      .bind(at)
      .first<{
        members: number;
        signed_up: number;
        admins: number;
        paused: number;
        leaving: number;
        open_invites: number;
      }>();
    const [jobs, reembed, limits, waits, wrong, log] = await Promise.all([
      portalJobs(this.env.DB),
      reembedProgress(this.env.DB),
      memberLimits(this.env.DB),
      portalWaits(this.env, at),
      portalNow(this.env, actor.id, at),
      auditPage(this.env.DB, undefined, 8),
    ]);
    return {
      members: counts?.members ?? 0,
      signedUp: counts?.signed_up ?? 0,
      admins: counts?.admins ?? 0,
      paused: counts?.paused ?? 0,
      leaving: counts?.leaving ?? 0,
      openInvites: counts?.open_invites ?? 0,
      memberCeiling: limits.memberCeiling,
      ...waits,
      failedJobs: jobs.filter((job) => job.last?.status === "failed").length,
      reembedding: reembed?.running ?? false,
      now: wrong,
      latest: log.entries,
    };
  }

  async members(token: string, from = 0): Promise<Answer<PortalMembers>> {
    if (!(await this.#actor(token))) return REFUSED;
    const at = now();
    const skip = Number.isSafeInteger(Number(from)) && Number(from) > 0 ? Number(from) : 0;
    const total = await this.env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{
      n: number;
    }>();
    // The account only: nothing here reads a library.
    const { results } = await this.env.DB.prepare(
      `SELECT u.id, u.name, u.admin, u.created_at, u.paused_at, u.paused_by, u.removal_at,
         u.email, u.email_verified_at, u.invites_granted,
         (SELECT COUNT(*) FROM invites i WHERE i.created_by = u.id AND i.from_supply = 1
            AND i.user_id IS NULL AND i.revoked_at IS NULL
            AND (i.used_at IS NOT NULL OR i.expires_at > ?1)) AS invites_held,
         (SELECT COUNT(*) FROM credentials c WHERE c.user_id = u.id) AS passkeys,
         (SELECT COUNT(*) FROM identities g WHERE g.user_id = u.id AND g.provider = 'google') AS google,
         (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?1) AS last_sign_in
       FROM users u ORDER BY u.created_at, u.id LIMIT ?2 OFFSET ?3`,
    )
      .bind(at, MEMBERS_PAGE, skip)
      .all<{
        id: string;
        name: string;
        admin: number;
        created_at: number;
        paused_at: number | null;
        paused_by: "admin" | "member" | null;
        removal_at: number | null;
        email: string | null;
        email_verified_at: number | null;
        invites_granted: number;
        invites_held: number;
        passkeys: number;
        google: number;
        last_sign_in: number | null;
      }>();
    const members = results.map((row) => ({
      id: row.id,
      name: row.name,
      admin: row.admin === 1,
      state: stateOf(row),
      closedBy: row.paused_by,
      removalAt: row.removal_at,
      joinedAt: row.created_at,
      passkeys: row.passkeys,
      google: row.google > 0,
      lastSignInAt: row.last_sign_in,
      email: row.email,
      emailVerified: row.email_verified_at !== null,
      invitesLeft: Math.max(0, row.invites_granted - row.invites_held),
    }));
    return { total: total?.n ?? 0, from: skip, members };
  }

  async changeMember(
    token: string,
    change: MemberChange,
    id: string,
  ): Promise<Answer<MemberChanged | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    if (!MEMBER_CHANGES.includes(change) || typeof id !== "string")
      return { error: "no such change", kind: "refused" };
    const changed = await changeMember(this.env.DB, actor, change, id);
    // A session this instance checked is forgotten, so the change holds here at once.
    forgetSessions();
    if ("error" in changed) return failed(changed);
    if (change === "remove" && changed.removalAt !== null)
      this.ctx.waitUntil(tellClosed(this.env, id, "admin", changed.removalAt));
    return changed;
  }

  async setInvites(
    token: string,
    id: string,
    left: number,
  ): Promise<Answer<{ left: number } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const set = await setInvitesLeft(this.env.DB, actor, id, left);
    return "error" in set ? failed(set) : set;
  }

  async limits(token: string): Promise<Answer<MemberLimits>> {
    if (!(await this.#actor(token))) return REFUSED;
    return memberLimits(this.env.DB);
  }

  async setLimits(token: string, input: unknown): Promise<Answer<MemberLimits | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const set = await setMemberLimits(this.env.DB, actor, input);
    return "error" in set ? failed(set) : set;
  }

  async fairUse(token: string, from = 0): Promise<Answer<PortalFairUse>> {
    if (!(await this.#actor(token))) return REFUSED;
    return fairUseFigures(this.env.DB, now(), Number(from));
  }

  async setFairUse(token: string, input: unknown): Promise<Answer<FairUse | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const set = await setFairUse(this.env.DB, actor, input);
    return "error" in set ? failed(set) : set;
  }

  async setAllowance(
    token: string,
    id: string,
    eur: number,
  ): Promise<Answer<{ allowanceEur: number } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const set = await setAllowance(this.env.DB, actor, id, eur);
    return "error" in set ? failed(set) : set;
  }

  async statistics(token: string, days: number): Promise<Answer<PortalStatistics>> {
    if (!(await this.#actor(token))) return REFUSED;
    return statistics(this.env.DB, days);
  }

  async downloadStatistics(token: string, days: number): Promise<Answer<PortalStatistics>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const figures = await statistics(this.env.DB, days);
    // A file leaves the portal, so it leaves a record, and there is no file without one.
    await auditRecord(this.env.DB, actor, "statistics.download", null, {
      after: { days: figures.days.length },
    }).run();
    return figures;
  }

  async integrations(token: string): Promise<Answer<PortalIntegration[]>> {
    if (!(await this.#actor(token))) return REFUSED;
    return portalIntegrations(this.env);
  }

  async setIntegration(
    token: string,
    id: string,
    on: boolean,
  ): Promise<Answer<PortalIntegration[] | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const set = await setIntegration(this.env, actor, String(id), on === true);
    return isProblem(set) ? failed(set) : set;
  }

  async health(token: string): Promise<Answer<KeeperHealth | Failed>> {
    if (!(await this.#actor(token))) return REFUSED;
    return keeperHealth(this.env);
  }

  async letters(token: string): Promise<Answer<DeadLetters[]>> {
    if (!(await this.#actor(token))) return REFUSED;
    return deadLetters(this.env.DB);
  }

  async resendLetters(token: string, kind: string): Promise<Answer<{ count: number } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const sent = await resendDeadLetters(this.env, actor, String(kind));
    return "error" in sent ? failed(sent) : sent;
  }

  async dropLetters(token: string, kind: string): Promise<Answer<{ count: number } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const gone = await dropDeadLetters(this.env.DB, actor, String(kind));
    return "error" in gone ? failed(gone) : gone;
  }

  async feeds(token: string): Promise<Answer<ManagedFeed[] | Failed>> {
    if (!(await this.#actor(token))) return REFUSED;
    return managedFeeds(this.env);
  }

  async feed(token: string, id: string): Promise<Answer<ManagedFeedDetail | Failed>> {
    if (!(await this.#actor(token))) return REFUSED;
    return managedFeed(this.env, String(id));
  }

  async previewFeed(
    token: string,
    id: string,
    recipe: unknown,
  ): Promise<Answer<FeedPreview | Failed>> {
    if (!(await this.#actor(token))) return REFUSED;
    return previewFeed(this.env, String(id), recipe);
  }

  async changeFeed(
    token: string,
    id: string,
    input: unknown,
  ): Promise<Answer<ManagedFeedDetail | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return changeFeed(this.env, actor, String(id), input);
  }

  async repairFeed(
    token: string,
    id: string,
  ): Promise<Answer<{ recipe: FeedRecipe; preview: FeedPreview } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return repairFeed(this.env, actor, String(id));
  }

  async setFeedPaused(
    token: string,
    id: string,
    paused: boolean,
  ): Promise<Answer<ManagedFeed | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return setFeedPaused(this.env, actor, String(id), paused === true);
  }

  async runFeed(token: string, id: string): Promise<Answer<ManagedFeed | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return runFeed(this.env, actor, String(id));
  }

  async removeFeed(token: string, id: string): Promise<Answer<{ ok: true } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return removeFeed(this.env, actor, String(id));
  }

  async sharedWork(token: string): Promise<Answer<PortalSharedWork>> {
    if (!(await this.#actor(token))) return REFUSED;
    return portalSharedWork(this.env);
  }

  async setSharedRemoved(
    token: string,
    address: string,
    removed: boolean,
  ): Promise<Answer<{ removed: number } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return setSharedRemoved(this.env, actor, String(address), removed === true);
  }

  async repeatSharedRemovals(token: string): Promise<Answer<{ told: number } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return repeatSharedRemovals(this.env, actor);
  }

  async models(token: string): Promise<Answer<AiSettings>> {
    if (!(await this.#actor(token))) return REFUSED;
    return aiSettings(this.env);
  }

  async setModel(
    token: string,
    workload: string,
    setting: unknown,
  ): Promise<Answer<{ ok: true } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const done = await setModel(this.env, actor, String(workload), setting);
    return isProblem(done) ? failed(done) : done;
  }

  async resetModel(token: string, workload: string): Promise<Answer<{ ok: true } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const done = await resetModel(this.env, actor, String(workload));
    return isProblem(done) ? failed(done) : done;
  }

  async tryWebSearch(token: string, query: string): Promise<Answer<WebSearchTrial | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const trial = await tryWebSearch(this.env, actor, query);
    return isProblem(trial) ? failed(trial) : trial;
  }

  async restartReembed(token: string): Promise<Answer<{ ok: true }>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    await restartReembed(this.env, actor);
    return { ok: true };
  }

  async invites(token: string): Promise<Answer<InviteList>> {
    if (!(await this.#actor(token))) return REFUSED;
    return listInvites(this.env.DB);
  }

  async createInvite(token: string, input: unknown): Promise<Answer<CreatedInvite | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const created = await createInvite(this.env, actor, input);
    return isProblem(created) ? failed(created) : created;
  }

  async revokeInvite(token: string, id: string): Promise<Answer<Invite | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const found = await revokeInvite(this.env.DB, actor, String(id));
    return isProblem(found) ? failed(found) : found;
  }

  async requests(token: string): Promise<Answer<InviteRequests>> {
    if (!(await this.#actor(token))) return REFUSED;
    return listRequests(this.env.DB);
  }

  async approveRequest(token: string, id: string): Promise<Answer<CreatedInvite | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const created = await approveRequest(this.env, actor, String(id));
    return isProblem(created) ? failed(created) : created;
  }

  async declineRequest(token: string, id: string): Promise<Answer<{ ok: true } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const done = await declineRequest(this.env.DB, actor, String(id));
    return isProblem(done) ? failed(done) : done;
  }

  async setRequestsOpen(token: string, open: boolean): Promise<Answer<{ open: boolean }>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return setRequestsOpen(this.env.DB, actor, open === true);
  }

  async reports(token: string): Promise<Answer<PortalReport[]>> {
    if (!(await this.#actor(token))) return REFUSED;
    return listReports(this.env);
  }

  async dataRequests(token: string): Promise<Answer<PortalDataRequest[]>> {
    if (!(await this.#actor(token))) return REFUSED;
    return listDataRequests(this.env.DB);
  }

  async answerDataRequest(
    token: string,
    id: string,
    answer: string,
  ): Promise<Answer<{ ok: true } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const words = typeof answer === "string" ? answer.trim() : "";
    if (!words || words.length > DATA_WORDS_MAX)
      return {
        error: `Write an answer of at most ${DATA_WORDS_MAX} characters.`,
        kind: "refused",
      };
    const done = await answerDataRequest(this.env, actor, String(id), words);
    return isProblem(done) ? failed(done) : done;
  }

  async report(token: string, id: string): Promise<Answer<PortalReportDetail | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return readReport(this.env, actor, String(id));
  }

  async reportCopy(token: string, id: string): Promise<Answer<ReportCopy | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return readReportCopy(this.env, actor, String(id));
  }

  async ways(token: string): Promise<Answer<PortalWays>> {
    if (!(await this.#actor(token))) return REFUSED;
    return portalWays(this.env);
  }

  async setGoogle(token: string, on: boolean): Promise<Answer<PortalWays | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const set = await setGoogle(this.env, actor, on === true);
    return isProblem(set) ? failed(set) : set;
  }

  async signUp(token: string): Promise<Answer<PortalSignUp>> {
    if (!(await this.#actor(token))) return REFUSED;
    return portalSignUp(this.env.DB);
  }

  async setSignUp(token: string, input: unknown): Promise<Answer<SignUpSettings | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const set = await setSignUp(this.env.DB, actor, input);
    return isProblem(set) ? failed(set) : set;
  }

  async appVersions(token: string): Promise<Answer<PortalAppVersions>> {
    if (!(await this.#actor(token))) return REFUSED;
    return portalAppVersions(this.env.DB);
  }

  async setOldestApp(token: string, input: unknown): Promise<Answer<AppOldest | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const set = await setOldestApp(this.env.DB, actor, input);
    return isProblem(set) ? failed(set) : set;
  }

  async review(token: string): Promise<Answer<PortalReview>> {
    if (!(await this.#actor(token))) return REFUSED;
    return portalReview(this.env.DB);
  }

  async openReview(token: string): Promise<Answer<ReviewOpened | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const opened = await openReview(this.env, actor);
    return isProblem(opened) ? failed(opened) : opened;
  }

  async closeReview(token: string): Promise<Answer<{ ok: true } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const closed = await closeReview(this.env, actor);
    return isProblem(closed) ? failed(closed) : closed;
  }

  async jobs(token: string): Promise<Answer<JobState[]>> {
    if (!(await this.#actor(token))) return REFUSED;
    return portalJobs(this.env.DB);
  }

  async runJob(
    token: string,
    job: string,
  ): Promise<Answer<{ run: JobRun } | { busy: JobRun } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const started = await runJobNow(this.env, actor, String(job));
    return "error" in started ? failed(started) : started;
  }

  async stores(token: string): Promise<Answer<PortalStores>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    return portalStores(this.env.DB, actor.id);
  }

  async askMoves(token: string, who: MovesAsked): Promise<Answer<{ asked: number } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const asked = await askMoves(this.env, actor, String(who));
    return "error" in asked ? failed(asked) : asked;
  }

  async audit(token: string, before?: string): Promise<Answer<AuditPage>> {
    if (!(await this.#actor(token))) return REFUSED;
    return auditPage(this.env.DB, typeof before === "string" ? before : undefined);
  }

  async recordOutsideRead(
    token: string,
    reason: OutsideReason,
    store: OutsideStore,
  ): Promise<Answer<{ ok: true } | Failed>> {
    const actor = await this.#actor(token);
    if (!actor) return REFUSED;
    const recorded = await recordOutsideRead(this.env.DB, actor, reason, store);
    return isProblem(recorded) ? failed(recorded) : recorded;
  }
}
