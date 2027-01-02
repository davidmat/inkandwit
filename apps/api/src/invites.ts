/**
 * Invitations (milestone 19, criterion 7; decision 808; docs/accounts.md). An admin invites by
 * address without limit, in the portal (`createInvite` in `admin.ts`). A member invites from a
 * supply the admin sets and tops up, as early Gmail did, through the routes here. Both are
 * e-mailed, work once and for 14 days, can be withdrawn, and record who sent them; none is made
 * once members and open invitations reach the ceiling.
 *
 * A member's supply is a count, not a stock of rows: what is left is `users.invites_granted` less
 * the member's invitations that were used or are still open, so one that expires or is withdrawn
 * comes back by itself. A member never sees a link: it exists only in the e-mail, which is how
 * the new account's address is known to be its member's.
 */
import {
  INVITATIONS_A_DAY,
  INVITE_DAYS,
  INVITES_LEFT_MAX,
  type MyInvite,
  type MyInviteState,
  type MyInvites,
  SendInvite,
  UNUSED_INVITE_DAYS,
} from "@library/schema";
import { Hono } from "hono";
import { type Actor, auditRecord, type Condition } from "./admin-audit";
import { type AppEnv, bearer, sessionClient } from "./auth";
import { CONFIRMED, memberLimits, OPEN_INVITE, roomFor, unknownAddress } from "./limits";
import { alreadyMemberMail, inviteMail, sendMail } from "./mail";
import { newId, now, randomToken, sha256Hex } from "./util";

export const INVITE_MS = INVITE_DAYS * 86_400_000;

/** The link of an invite. The token is in the fragment, so it never reaches a server log. */
export const inviteLink = (env: Pick<Env, "WEB_ORIGIN">, token: string) =>
  new URL(`/register#invite=${token}`, env.WEB_ORIGIN).toString();

/** A member's invitations that count against their supply: used ones and open ones. */
const HELD =
  "created_by = ? AND from_supply = 1 AND user_id IS NULL AND revoked_at IS NULL AND (used_at IS NOT NULL OR expires_at > ?)";

const DAY_MS = 86_400_000;

/** A member's invitations of the last 24 hours, whatever became of them. */
const SENT_TODAY = "created_by = ? AND from_supply = 1 AND user_id IS NULL AND created_at > ?";

/**
 * True while the member has sent fewer invitations in a day than one day allows. One that was
 * withdrawn is back in the supply and still counts here: the supply bounds how many people a
 * member brings in, this bounds how many messages a member has the app send.
 */
const notTooManyToday = (userId: string, at: number): Condition => ({
  sql: `(SELECT COUNT(*) FROM invites WHERE ${SENT_TODAY}) < ?`,
  binds: [userId, at - DAY_MS, INVITATIONS_A_DAY],
});

/** True while the member has no open invitation of their own to this address. */
const notInvitedByMe = (userId: string, email: string, at: number): Condition => ({
  sql: `NOT EXISTS (SELECT 1 FROM invites WHERE created_by = ? AND email = ? AND ${OPEN_INVITE} AND expires_at > ?)`,
  binds: [userId, email, at],
});

/** True while the member has an invitation left. */
const supplyOf = (userId: string, at: number): Condition => ({
  sql: `(SELECT COUNT(*) FROM invites WHERE ${HELD}) < (SELECT invites_granted FROM users WHERE id = ?)`,
  binds: [userId, at, userId],
});

export interface NewInvite {
  id: string;
  token: string;
  email: string | null;
  note: string | null;
  expiresAt: number;
  /** The account that makes it. */
  by: string;
  /** Whether it comes out of that member's supply. */
  fromSupply: boolean;
}

/** The statement that writes an invite, only while every condition holds. */
export async function inviteInsert(
  db: D1Database,
  invite: NewInvite,
  at: number,
  when: Condition[],
): Promise<D1PreparedStatement> {
  return db
    .prepare(
      `INSERT INTO invites (id, token_hash, note, email, from_supply, created_at, expires_at, created_by)
       SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${when.map((c) => `(${c.sql})`).join(" AND ") || "1"}`,
    )
    .bind(
      invite.id,
      await sha256Hex(invite.token),
      invite.note,
      invite.email,
      invite.fromSupply ? 1 : 0,
      at,
      invite.expiresAt,
      invite.by,
      ...when.flatMap((c) => c.binds),
    );
}

/** The conditions as one, for a record written only when the invite is. */
export const allOf = (when: Condition[]): Condition => ({
  sql: when.map((c) => `(${c.sql})`).join(" AND ") || "1",
  binds: when.flatMap((c) => c.binds),
});

/**
 * E-mails an invite's link to its address and records that the message was taken. False when the
 * mail service did not take it.
 */
export async function mailInvite(
  env: Env,
  invite: Pick<NewInvite, "id" | "token" | "expiresAt"> & { email: string },
  from: string | null,
  /** The address has an account already: it gets a notice in place of the link. */
  member = false,
): Promise<boolean> {
  const mail = member
    ? alreadyMemberMail(invite.email, from)
    : inviteMail(invite.email, inviteLink(env, invite.token), invite.expiresAt, from);
  const { sent } = await sendMail(env, mail);
  if (sent)
    await env.DB.prepare("UPDATE invites SET sent_at = ? WHERE id = ?")
      .bind(now(), invite.id)
      .run();
  return sent;
}

/** Why an invite could not be made, asked after the statement that would have made it. */
export async function whyNot(
  db: D1Database,
  email: string | null,
  at: number,
): Promise<"known" | "full"> {
  if (email) {
    const known = unknownAddress(email, at);
    const free = await db
      .prepare(`SELECT 1 AS free WHERE ${known.sql}`)
      .bind(...known.binds)
      .first<{ free: number }>();
    if (!free) return "known";
  }
  return "full";
}

type Row = {
  id: string;
  email: string | null;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  revoked_at: number | null;
};

function stateOf(row: Row, at: number): MyInviteState {
  if (row.used_at !== null) return "used";
  if (row.revoked_at !== null) return "withdrawn";
  return row.expires_at > at ? "open" : "expired";
}

/**
 * Deletes the invites nobody used, 30 days after they expired or were withdrawn, with the
 * addresses they were for (decision 812). Part of the cron step `removals`. An invite that was
 * used stays: it is how its member joined. A supply counts only open and used invitations, so
 * nothing a member has left changes.
 */
export async function forgetUnusedInvites(db: D1Database, at = now()): Promise<number> {
  const gone = await db
    .prepare("DELETE FROM invites WHERE used_at IS NULL AND (expires_at <= ?1 OR revoked_at <= ?1)")
    .bind(at - UNUSED_INVITE_DAYS * 86_400_000)
    .run();
  return gone.meta.changes ?? 0;
}

/** The member's invitations, newest first, and how many more they can send. */
export async function myInvites(db: D1Database, userId: string): Promise<MyInvites> {
  const at = now();
  const [{ results }, supply] = await Promise.all([
    db
      .prepare(
        `SELECT id, email, created_at, expires_at, used_at, revoked_at FROM invites
         WHERE created_by = ? AND from_supply = 1 AND user_id IS NULL
         ORDER BY created_at DESC, id LIMIT 100`,
      )
      .bind(userId)
      .all<Row>(),
    db
      .prepare(
        `SELECT u.invites_granted AS granted,
           (SELECT COUNT(*) FROM invites WHERE ${HELD}) AS held
         FROM users u WHERE u.id = ?`,
      )
      .bind(userId, at, userId)
      .first<{ granted: number; held: number }>(),
  ]);
  return {
    invites: results.map(
      (row): MyInvite => ({
        id: row.id,
        email: row.email ?? "",
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        state: stateOf(row, at),
      }),
    ),
    left: Math.max(0, (supply?.granted ?? 0) - (supply?.held ?? 0)),
  };
}

type Refused = { error: string; status: 400 | 404 | 409 | 429 | 503 };

/** Sends one invitation from the member's supply. Nothing is used up unless the mail was taken. */
export async function sendInvite(
  env: Env,
  userId: string,
  input: unknown,
): Promise<MyInvites | Refused> {
  const body = SendInvite.safeParse(input);
  if (!body.success) return { error: "That is not an e-mail address.", status: 400 };
  const { email } = body.data;
  const at = now();
  const { memberCeiling } = await memberLimits(env.DB);
  const invite: NewInvite = {
    id: newId(),
    token: randomToken(),
    email,
    note: null,
    expiresAt: at + INVITE_MS,
    by: userId,
    fromSupply: true,
  };
  const made = await (
    await inviteInsert(env.DB, invite, at, [
      supplyOf(userId, at),
      notTooManyToday(userId, at),
      roomFor(memberCeiling, at),
      notInvitedByMe(userId, email, at),
    ])
  ).run();
  if (made.meta.changes !== 1) {
    if ((await myInvites(env.DB, userId)).left === 0)
      return { error: "You have no invitations left.", status: 409 };
    const today = await env.DB.prepare(`SELECT COUNT(*) AS n FROM invites WHERE ${SENT_TODAY}`)
      .bind(userId, at - DAY_MS)
      .first<{ n: number }>();
    if ((today?.n ?? 0) >= INVITATIONS_A_DAY)
      return {
        error: "You have sent as many invitations as one day allows. Try again tomorrow.",
        status: 429,
      };
    const mine = notInvitedByMe(userId, email, at);
    const fresh = await env.DB.prepare(`SELECT 1 AS fresh WHERE ${mine.sql}`)
      .bind(...mine.binds)
      .first<{ fresh: number }>();
    return fresh
      ? { error: "There is no room for new members just now.", status: 409 }
      : { error: "You have already invited this address.", status: 409 };
  }
  const [sender, member] = await Promise.all([
    env.DB.prepare("SELECT name FROM users WHERE id = ?").bind(userId).first<{ name: string }>(),
    env.DB.prepare(`SELECT 1 AS member FROM users WHERE email = ? AND ${CONFIRMED}`)
      .bind(email)
      .first<{ member: number }>(),
  ]);
  // An address that has an account is answered like any other, so that inviting tells a member
  // nothing about who else is one: the invitation is kept and counted, and a message goes to the
  // address. That message is a notice, and the invitation's link is one nobody holds.
  if (!(await mailInvite(env, { ...invite, email }, sender?.name ?? null, member != null))) {
    // Not sent: the invitation never existed, and the member's supply is as it was.
    await env.DB.prepare("DELETE FROM invites WHERE id = ? AND created_by = ? AND used_at IS NULL")
      .bind(invite.id, userId)
      .run();
    return {
      error: "The invitation could not be sent just now. None was used up. Try again later.",
      status: 503,
    };
  }
  return myInvites(env.DB, userId);
}

/** Withdraws an invitation the member sent, so it no longer works and returns to the supply. */
export async function withdrawInvite(
  db: D1Database,
  userId: string,
  id: string,
): Promise<MyInvites | Refused> {
  const withdrawn = await db
    .prepare(
      `UPDATE invites SET revoked_at = ?
       WHERE id = ? AND created_by = ? AND from_supply = 1 AND ${OPEN_INVITE}`,
    )
    .bind(now(), id, userId)
    .run();
  if (withdrawn.meta.changes !== 1) {
    const found = await db
      .prepare("SELECT used_at FROM invites WHERE id = ? AND created_by = ? AND from_supply = 1")
      .bind(id, userId)
      .first<{ used_at: number | null }>();
    if (!found) return { error: "not found", status: 404 };
    if (found.used_at !== null)
      return { error: "This invitation has already been used.", status: 409 };
  }
  return myInvites(db, userId);
}

/**
 * An admin sets how many invitations a member can still send. What is left is a count, so the
 * supply becomes what the member holds (used and open invitations) plus that number. The audit
 * record is in the same batch.
 */
export async function setInvitesLeft(
  db: D1Database,
  actor: Actor,
  id: string,
  left: number,
): Promise<{ left: number } | { error: string; status: 400 | 404 }> {
  if (typeof id !== "string" || !Number.isInteger(left) || left < 0 || left > INVITES_LEFT_MAX)
    return {
      error: `A member can have from 0 to ${INVITES_LEFT_MAX} invitations left.`,
      status: 400,
    };
  const at = now();
  const [, changed] = await db.batch([
    auditRecord(
      db,
      actor,
      "member.invites",
      id,
      {
        beforeSql: {
          sql: `(SELECT json_object('left', MAX(0, u.invites_granted
                   - (SELECT COUNT(*) FROM invites WHERE ${HELD}))) FROM users u WHERE u.id = ?)`,
          binds: [id, at, id],
        },
        after: { left },
      },
      at,
      { sql: "EXISTS (SELECT 1 FROM users WHERE id = ? AND removal_at IS NULL)", binds: [id] },
    ),
    db
      .prepare(
        `UPDATE users SET invites_granted = (SELECT COUNT(*) FROM invites WHERE ${HELD}) + ?, updated_at = ?
         WHERE id = ? AND removal_at IS NULL`,
      )
      .bind(id, at, left, at, id),
  ]);
  if (changed?.meta.changes !== 1) return { error: "no such member", status: 404 };
  return { left };
}

export const invites = new Hono<AppEnv>();

invites.get("/", async (c) => c.json(await myInvites(c.env.DB, c.var.userId)));

invites.post("/", async (c) => {
  // The web app's own session and the iPhone app's send mail in a member's name (decision 1452),
  // never the extension's token.
  const token = bearer(c.req.header("Authorization"));
  if (token && sessionClient(token) !== "app")
    return c.json({ error: "Invite people in the web app, in Membership." }, 403);
  const sent = await sendInvite(c.env, c.var.userId, await c.req.json().catch(() => null));
  if ("error" in sent) return c.json({ error: sent.error }, sent.status);
  return c.json(sent, 201);
});

invites.delete("/:id", async (c) => {
  const left = await withdrawInvite(c.env.DB, c.var.userId, c.req.param("id"));
  if ("error" in left) return c.json({ error: left.error }, left.status);
  return c.json(left);
});
