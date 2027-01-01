/**
 * Pausing and removing members (milestone 19, criteria 11 and 12; docs/accounts.md).
 *
 * An account is open, paused, or leaving. Paused: every door refuses it (the web app's session,
 * the extension's, a connector's token) and nothing runs for it in the background (no agent run,
 * feed check, push or pipeline stage), while its library stays as it is, so resuming restores all
 * of it. Leaving: paused, with the time from which the `removals` step deletes everything of it
 * (`account-removal.ts`); until then the removal can be undone. The admin pauses, resumes, removes
 * and restores in the portal; a member can delete their own account, and take that back by
 * signing in. An admin's account can be neither paused nor removed.
 */

import { type MemberChange, type MemberState, REMOVAL_GRACE_DAYS } from "@library/schema";
import { contactOf } from "./account-email";
import { type Actor, auditRecord, type Condition } from "./admin-audit";
import { accountClosedMail, sendMail, supportPage, type WayChange, waysChangedMail } from "./mail";
import { registerOf } from "./store/database";
import { now } from "./util";

/** How long a removal can be undone before the account is deleted. */
export const REMOVAL_GRACE_MS = REMOVAL_GRACE_DAYS * 86_400_000;

/**
 * Whether work may run for this account: it exists and is not paused. Background work asks this
 * before it starts; a door asks it with its own statement.
 */
export async function accountOpen(given: D1Database, userId: string): Promise<boolean> {
  // The register's, wherever the caller's library is (decision 1007).
  const db = registerOf(given);
  const row = await db
    .prepare("SELECT 1 AS open FROM users WHERE id = ? AND paused_at IS NULL")
    .bind(userId)
    .first<{ open: number }>();
  return row !== null;
}

/** Whether the account is staying: it exists and is not being removed. It may be paused. */
export async function accountKept(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS kept FROM users WHERE id = ? AND removal_at IS NULL")
    .bind(userId)
    .first<{ kept: number }>();
  return row !== null;
}

/**
 * SQL for a statement over every account: true when the account `column` names is open. Rows of
 * a paused account are left where they are, and are taken up again once it is resumed.
 */
export const accountOpenSql = (column: string) =>
  `EXISTS (SELECT 1 FROM users WHERE users.id = ${column} AND users.paused_at IS NULL)`;

/**
 * `accountOpenSql` for a statement on a library's database, wherever the library is. A member's
 * store has no accounts: what works there for its member (the store's alarm) has asked the
 * register whether the account is open before it starts, so the statement asks nothing. In the
 * database it also leaves out a member whose library is in a store or on its way there: rows of
 * theirs that are still here while they are moved (#560) are nobody's work.
 */
export const accountOpenIn = (db: D1Database, column: string) =>
  registerOf(db) === db
    ? `EXISTS (SELECT 1 FROM users WHERE users.id = ${column} AND users.paused_at IS NULL
        AND users.store = 'shared')`
    : "1 = 1";

interface AccountRow {
  admin: number;
  paused_at: number | null;
  paused_by: "admin" | "member" | null;
  removal_at: number | null;
}

export function stateOf(row: Pick<AccountRow, "paused_at" | "removal_at">): MemberState {
  return row.removal_at !== null ? "leaving" : row.paused_at !== null ? "paused" : "open";
}

/** A change that was refused, with the status a route answers it with. */
export type MemberProblem = { error: string; status: 404 | 409 };

const account = (db: D1Database, id: string) =>
  db
    .prepare("SELECT admin, paused_at, paused_by, removal_at FROM users WHERE id = ?")
    .bind(id)
    .first<AccountRow>();

/**
 * What each change does, as one conditional update. `when` is the state the change applies to,
 * so two presses at once make one change and one record.
 */
function changeOf(
  change: MemberChange,
  at: number,
): { set: Condition; when: Condition; after: MemberState; refused: string } {
  switch (change) {
    case "pause":
      return {
        set: { sql: "paused_at = ?, paused_by = 'admin'", binds: [at] },
        when: { sql: "paused_at IS NULL AND admin = 0", binds: [] },
        after: "paused",
        refused: "This account is already paused.",
      };
    case "resume":
      return {
        set: { sql: "paused_at = NULL, paused_by = NULL", binds: [] },
        when: { sql: "paused_at IS NOT NULL AND removal_at IS NULL", binds: [] },
        after: "open",
        refused: "This account is not paused.",
      };
    case "remove":
      return {
        set: {
          sql: "paused_at = COALESCE(paused_at, ?), paused_by = 'admin', removal_at = ?",
          binds: [at, at + REMOVAL_GRACE_MS],
        },
        when: { sql: "removal_at IS NULL AND admin = 0", binds: [] },
        after: "leaving",
        refused: "This account is already being removed.",
      };
    case "restore":
      return {
        set: { sql: "paused_at = NULL, paused_by = NULL, removal_at = NULL", binds: [] },
        // Only while the removal can be undone: from its time on, deleting may have begun.
        when: { sql: "removal_at > ?", binds: [at] },
        after: "open",
        refused: "This account is not being removed, or its removal has already begun.",
      };
  }
}

export interface MemberChanged {
  state: MemberState;
  /** When the account is deleted, for one that is leaving. */
  removalAt: number | null;
}

/**
 * An admin's change to a member's account, with its audit record in the same batch, written only
 * when the change is made (decision 775). An admin's account is neither paused nor removed.
 */
export async function changeMember(
  db: D1Database,
  actor: Actor,
  change: MemberChange,
  id: string,
): Promise<MemberChanged | MemberProblem> {
  const before = await account(db, id);
  if (!before) return { error: "no such member", status: 404 };
  if (before.admin === 1 && (change === "pause" || change === "remove"))
    return { error: "An admin's account cannot be paused or removed.", status: 409 };
  const at = now();
  const { set, when, after, refused } = changeOf(change, at);
  const removalAt = change === "remove" ? at + REMOVAL_GRACE_MS : null;
  const [, changed] = await db.batch([
    // First, while the account is still in the state the change applies to.
    auditRecord(
      db,
      actor,
      `member.${change}`,
      id,
      {
        // The state as the record is written: an account can be paused between the read above
        // and its removal.
        beforeSql: {
          sql: `(SELECT json_object('state', CASE WHEN removal_at IS NOT NULL THEN 'leaving'
                   WHEN paused_at IS NOT NULL THEN 'paused' ELSE 'open' END) FROM users WHERE id = ?)`,
          binds: [id],
        },
        after: { state: after, ...(removalAt ? { removalAt } : {}) },
      },
      at,
      {
        sql: `EXISTS (SELECT 1 FROM users WHERE id = ? AND ${when.sql})`,
        binds: [id, ...when.binds],
      },
    ),
    db
      .prepare(`UPDATE users SET ${set.sql}, updated_at = ? WHERE id = ? AND ${when.sql}`)
      .bind(...set.binds, at, id, ...when.binds),
  ]);
  if (changed?.meta.changes !== 1) return { error: refused, status: 409 };
  return { state: after, removalAt };
}

/**
 * A member deletes their own account: it is paused at once and deleted after the grace period.
 * Not for an admin, whose account holds the app's settings.
 */
export async function leave(
  db: D1Database,
  userId: string,
): Promise<{ removalAt: number } | MemberProblem> {
  const at = now();
  const left = await db
    .prepare(
      `UPDATE users SET paused_at = ?, paused_by = 'member', removal_at = ?, updated_at = ?
       WHERE id = ? AND paused_at IS NULL AND admin = 0`,
    )
    .bind(at, at + REMOVAL_GRACE_MS, at, userId)
    .run();
  if (left.meta.changes === 1) return { removalAt: at + REMOVAL_GRACE_MS };
  const found = await account(db, userId);
  if (!found) return { error: "no such member", status: 404 };
  return {
    error:
      found.admin === 1
        ? "An admin's account cannot be deleted here."
        : "This account is already closed.",
    status: 409,
  };
}

/**
 * A member who deleted their own account takes that back, which they do by signing in before the
 * time has come. An account the admin paused or removed is the admin's to reopen.
 */
export async function stay(db: D1Database, userId: string): Promise<boolean> {
  const at = now();
  const kept = await db
    .prepare(
      `UPDATE users SET paused_at = NULL, paused_by = NULL, removal_at = NULL, updated_at = ?
       WHERE id = ? AND paused_by = 'member' AND removal_at > ?`,
    )
    .bind(at, userId, at)
    .run();
  return kept.meta.changes === 1;
}

/** A day as a person reads it, such as "8 January 2027": these sentences are shown as they are. */
const DAY = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const day = (at: number) => DAY.format(at);

/**
 * What a closed account's own member is told at sign-in, after their passkey was accepted. 409
 * is the one case they can change themselves: they deleted the account, and can still keep it.
 */
export async function closedAccount(
  env: Pick<Env, "DB" | "SITE_ORIGIN">,
  userId: string,
): Promise<{ message: string; status: 403 | 409 }> {
  const closed = await closedState(env.DB, userId);
  const help = supportPage(env.SITE_ORIGIN).replace("https://", "");
  if (closed.how === "deleted")
    return {
      message: `You deleted this account. It will be gone for good on ${day(closed.until)}. Until then you can keep it.`,
      status: 409,
    };
  if (closed.how === "closed")
    return {
      message: `This account was closed and will be deleted on ${day(closed.until)}. If that is a mistake, get help at ${help}.`,
      status: 403,
    };
  return {
    message: `This account is paused. Get help at ${help}.`,
    status: 403,
  };
}

/**
 * How an account that is not open is closed: its member deleted it and can still keep it, it is
 * closed and will be deleted, or it is paused. A sign-in with Google comes back to the web app
 * through an address, which carries this and the day, and the app says it in its own words.
 */
export async function closedState(
  db: D1Database,
  userId: string,
): Promise<{ how: "deleted" | "closed"; until: number } | { how: "paused" }> {
  const row = await account(db, userId);
  if (row?.removal_at && row.paused_by === "member" && row.removal_at > now())
    return { how: "deleted", until: row.removal_at };
  if (row?.removal_at) return { how: "closed", until: row.removal_at };
  return { how: "paused" };
}

/**
 * Writes to a member whose account was closed, at their verified address: by whom, until when it
 * can be undone, and how. An account without such an address gets no message, and a message that
 * is not taken changes nothing: the account is closed either way.
 */
export async function tellClosed(
  env: Env,
  userId: string,
  by: "admin" | "member",
  removalAt: number,
): Promise<void> {
  const to = await contactOf(env.DB, userId);
  if (to) await sendMail(env, accountClosedMail(to, by, removalAt, env.SITE_ORIGIN));
}

/** Tells the account's address that a way to sign in was added or removed (decision 814). */
export async function tellWays(env: Env, userId: string, change: WayChange): Promise<void> {
  const to = await contactOf(env.DB, userId);
  if (to) await sendMail(env, waysChangedMail(to, change, env.SITE_ORIGIN));
}
