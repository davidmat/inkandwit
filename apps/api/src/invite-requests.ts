/**
 * Requests for an invitation (milestone 19, criterion 8; docs/accounts.md, decision 810). The
 * landing page has a plain form that posts here: no script runs on that page, and nothing is
 * sent to the address before the admin has answered. A request waits in the portal until the
 * admin approves it (an invite is e-mailed, as for any invite the admin makes) or declines it
 * (the request is deleted and nothing is sent), and is deleted after 90 days unanswered.
 *
 * Anyone can reach the form, so: only the landing page's own origin may post it, a caller's
 * address is limited to a few a minute, a hidden field catches a program that fills every field,
 * only so many requests wait at once, and the admin can close the form. The form's answer is a
 * redirect to one of three pages of the landing site, and it is the same for an address that is
 * a member's, was invited or already waits, so the form tells nobody who is a member. Where a
 * request came from is not kept.
 */
import { sitePath } from "@library/i18n/languages";
import {
  type CreatedInvite,
  type Invite,
  type InviteRequest,
  InviteRequestForm,
  type InviteRequests,
  REQUEST_DAYS,
  REQUESTS_WAITING_MAX,
  type RequestsApproved,
} from "@library/schema";
import type { Context } from "hono";
import { inviteById, type NotInvited, outcomeOf, type Problem } from "./admin";
import { type Actor, auditRecord, type Condition, settingsBefore } from "./admin-audit";
import {
  allOf,
  INVITE_MS,
  inviteInsert,
  inviteLink,
  mailInvite,
  type NewInvite,
  whyNot,
} from "./invites";
import { CONFIRMED, memberLimits, roomFor, unknownAddress } from "./limits";
import { callerAddress, withinLimit } from "./rate-limits";
import { newId, now, randomToken } from "./util";

export const REQUEST_MS = REQUEST_DAYS * 86_400_000;
/** The form sends an address and a line: anything much larger is not the form. */
const MAX_BODY = 4096;
const OPEN_KEY = "requests_open";

/** The pages of the landing site the form's answer leads to. */
export const REQUEST_PAGES = {
  /** Taken, or answered as if it were. */
  taken: "/requested",
  /** The admin closed the form, or as many requests wait as may. A request that waits stays. */
  closed: "/requests-closed",
  /** Not an address, or too many tries from one place in a minute. */
  again: "/request-again",
} as const;

/** Whether the admin lets the form take requests. Open unless it was closed. */
export async function requestsOpen(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare("SELECT value FROM portal_settings WHERE key = ?")
    .bind(OPEN_KEY)
    .first<{ value: string }>();
  return row?.value !== "0";
}

/**
 * `POST /invite-requests`: the landing page's form. Outside the session routes and the JSON
 * contract: a browser posts it as a form and follows the answer to a page.
 */
export async function requestInvite(c: Context<{ Bindings: Env }>): Promise<Response> {
  const site = c.env.SITE_ORIGIN;
  // A browser names the page a form was on. Only the landing page's form is taken: another
  // site cannot have its visitors' browsers post requests.
  if (c.req.header("Origin") !== site)
    return c.text("This form is on the Ink & Wit landing page.", 403);
  if (!(c.req.header("Content-Type") ?? "").startsWith("application/x-www-form-urlencoded"))
    return c.text("This address takes the landing page's form only.", 415);
  const length = Number(c.req.header("Content-Length") ?? Number.NaN);
  if (!Number.isFinite(length) || length > MAX_BODY)
    return c.text("That is more than the form sends.", 413);
  const fields = new URLSearchParams((await c.req.text()).slice(0, MAX_BODY));
  // The page the form was on says its language, and the answer is a page in it (decision 1920).
  const under = sitePath(fields.get("language") ?? "");
  const to = (page: string) => c.redirect(new URL(`${under}${page}`, site).toString(), 303);
  if (!(await withinLimit(c.env, "REQUEST_LIMIT", callerAddress(c.req.raw))))
    return to(REQUEST_PAGES.again);
  // A person never sees this field. A program that fills it is told its request was taken.
  if ((fields.get("website") ?? "") !== "") return to(REQUEST_PAGES.taken);
  const form = InviteRequestForm.safeParse({
    email: fields.get("email") ?? "",
    words: fields.get("words") ?? "",
  });
  if (!form.success) return to(REQUEST_PAGES.again);
  const db = c.env.DB;
  if (!(await requestsOpen(db))) return to(REQUEST_PAGES.closed);
  const at = now();
  // One address waits once, and only so many wait: both in the statement that stores it. The
  // answer does not depend on the address. An address that already waits, was invited or is a
  // member's is "taken" like any other, and a full list is "closed" for everyone, also for an
  // address that waits: a different answer there would tell anyone who asked for an invite.
  const stored = await db
    .prepare(
      `INSERT INTO invite_requests (id, email, words, created_at)
       SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM invite_requests) < ?
       ON CONFLICT (email) DO NOTHING`,
    )
    .bind(newId(), form.data.email, form.data.words || null, at, REQUESTS_WAITING_MAX)
    .run();
  // Counted for every request, stored or not, so that the answer takes as long for an address
  // that already waits as for one that does not.
  const waiting = await waitingRequests(db);
  if (stored.meta.changes === 1) return to(REQUEST_PAGES.taken);
  return to(waiting >= REQUESTS_WAITING_MAX ? REQUEST_PAGES.closed : REQUEST_PAGES.taken);
}

type Row = {
  id: string;
  email: string;
  words: string | null;
  created_at: number;
  member: number;
  invited: number;
};

/** The requests that wait, oldest first. */
export async function listRequests(db: D1Database, at = now()): Promise<InviteRequests> {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.email, r.words, r.created_at,
         EXISTS (SELECT 1 FROM users u WHERE u.email = r.email AND u.${CONFIRMED}) AS member,
         EXISTS (SELECT 1 FROM invites i WHERE i.email = r.email
                   AND i.user_id IS NULL AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.signup = 0
                   AND i.expires_at > ?) AS invited
       FROM invite_requests r ORDER BY r.created_at, r.id LIMIT ?`,
    )
    .bind(at, REQUESTS_WAITING_MAX)
    .all<Row>();
  return {
    open: await requestsOpen(db),
    max: REQUESTS_WAITING_MAX,
    waiting: results.map(
      (row): InviteRequest => ({
        id: row.id,
        email: row.email,
        words: row.words,
        createdAt: row.created_at,
        expiresAt: row.created_at + REQUEST_MS,
        known: row.member ? "member" : row.invited ? "invited" : null,
      }),
    ),
  };
}

/** How many requests wait. */
export async function waitingRequests(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM invite_requests").first<{ n: number }>();
  return row?.n ?? 0;
}

const GONE: Problem = {
  error: "This request is gone: it was answered already, or it waited 90 days.",
  status: 404,
};

/**
 * Answers a request with an invite, e-mailed to its address, and removes the request. The invite
 * is the admin's own, from no supply. As with any invite the admin makes, its link is in the
 * message only, unless the mail service does not take the message: then the answer has it, once.
 */
export async function approveRequest(
  env: Env,
  actor: Actor,
  id: string,
): Promise<CreatedInvite | NotInvited> {
  const at = now();
  const request = await env.DB.prepare("SELECT email FROM invite_requests WHERE id = ?")
    .bind(id)
    .first<{ email: string }>();
  if (!request) return GONE;
  const { memberCeiling } = await memberLimits(env.DB);
  const made: NewInvite = {
    id: newId(),
    token: randomToken(),
    email: request.email,
    note: null,
    expiresAt: at + INVITE_MS,
    by: actor.id,
    fromSupply: false,
  };
  const waits: Condition = {
    sql: "EXISTS (SELECT 1 FROM invite_requests WHERE id = ?)",
    binds: [id],
  };
  const when = [waits, roomFor(memberCeiling, at), unknownAddress(request.email, at)];
  // One batch: the record first, while the request still waits; then the invite, on the same
  // conditions; then the request goes, only when its invite was made.
  const [, inserted] = await env.DB.batch([
    auditRecord(
      env.DB,
      actor,
      "request.approve",
      made.id,
      // Ids and times only: neither the address nor the line its sender wrote (decision 800).
      { after: { request: id, expiresAt: made.expiresAt } },
      at,
      allOf(when),
    ),
    await inviteInsert(env.DB, made, at, when),
    env.DB.prepare(
      "DELETE FROM invite_requests WHERE id = ? AND EXISTS (SELECT 1 FROM invites WHERE id = ?)",
    ).bind(id, made.id),
  ]);
  if (inserted?.meta.changes !== 1) {
    const still = await env.DB.prepare(`SELECT 1 AS waits WHERE ${waits.sql}`)
      .bind(...waits.binds)
      .first<{ waits: number }>();
    if (!still) return GONE;
    return (await whyNot(env.DB, request.email, at)) === "known"
      ? {
          error:
            "This address already has an account or an open invite, so no invite was made. Decline the request.",
          status: 409,
          why: "known",
        }
      : {
          error: `The ceiling of ${memberCeiling} members is reached, counting open invites. Raise it under Invites to approve more.`,
          status: 409,
          why: "full",
        };
  }
  const mailed = await mailInvite(env, { ...made, email: request.email }, actor.name || null);
  // As for any invite whose message was not taken: the admin is shown the link, and the log says so.
  if (!mailed) await auditRecord(env.DB, actor, "invite.unsent", made.id).run();
  const created = await inviteById(env.DB, made.id);
  return { invite: created as Invite, link: mailed ? null : inviteLink(env, made.token) };
}

/** The ids of a form with several ticked: each once, no more than can wait. */
const ticked = (ids: unknown): string[] =>
  Array.isArray(ids)
    ? [...new Set(ids.filter((id): id is string => typeof id === "string"))].slice(
        0,
        REQUESTS_WAITING_MAX,
      )
    : [];

/**
 * Approves several requests (#757), one after the other and each as `approveRequest` does, with
 * its own record. What the ceiling leaves no room for still waits.
 */
export async function approveRequests(
  env: Env,
  actor: Actor,
  ids: unknown,
): Promise<RequestsApproved> {
  const answer: RequestsApproved = { invited: [], gone: 0 };
  for (const id of ticked(ids)) {
    const request = await env.DB.prepare("SELECT email FROM invite_requests WHERE id = ?")
      .bind(id)
      .first<{ email: string }>();
    const made = request ? await approveRequest(env, actor, id) : GONE;
    if (!request || made === GONE) answer.gone++;
    else answer.invited.push(outcomeOf(request.email, made));
  }
  return answer;
}

/** Removes several requests, each with its own record. Nothing is sent to their addresses. */
export async function declineRequests(
  db: D1Database,
  actor: Actor,
  ids: unknown,
): Promise<{ declined: number }> {
  let declined = 0;
  for (const id of ticked(ids)) if (!("error" in (await declineRequest(db, actor, id)))) declined++;
  return { declined };
}

/** Removes a request. Nothing is sent to its address. */
export async function declineRequest(
  db: D1Database,
  actor: Actor,
  id: string,
): Promise<{ ok: true } | Problem> {
  const at = now();
  const [, removed] = await db.batch([
    auditRecord(db, actor, "request.decline", id, {}, at, {
      sql: "EXISTS (SELECT 1 FROM invite_requests WHERE id = ?)",
      binds: [id],
    }),
    db.prepare("DELETE FROM invite_requests WHERE id = ?").bind(id),
  ]);
  return removed?.meta.changes === 1 ? { ok: true } : GONE;
}

/** Opens the form on the landing page, or closes it: a closed form takes no request. */
export async function setRequestsOpen(
  db: D1Database,
  actor: Actor,
  open: boolean,
): Promise<{ open: boolean }> {
  const at = now();
  await db.batch([
    auditRecord(
      db,
      actor,
      "requests.set",
      null,
      { beforeSql: settingsBefore({ open: { key: OPEN_KEY, unset: true } }), after: { open } },
      at,
    ),
    db
      .prepare(
        `INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(OPEN_KEY, open ? "1" : "0", at),
  ]);
  return { open };
}

/** Deletes the requests that waited 90 days unanswered. Part of the cron step `removals`. */
export async function expireRequests(db: D1Database, at = now()): Promise<number> {
  const gone = await db
    .prepare("DELETE FROM invite_requests WHERE created_at <= ?")
    .bind(at - REQUEST_MS)
    .run();
  return gone.meta.changes ?? 0;
}
