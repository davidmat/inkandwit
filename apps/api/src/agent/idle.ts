/**
 * What the Librarian does by itself costs nothing on a day with nothing to do (decision 990,
 * issue #437). Models are nearly all of what a member costs and the scheduled runs most of that
 * (docs/scaling.md), so a run nobody asked for starts only when there is new material for it or
 * the member has been here lately. Runs a member asks for (Chat, a comment, a draft) and what a
 * save sets off (the pipeline, a compile) are not held by any of this.
 */
import { registerOf } from "../store/database";
import { now } from "../util";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** A member is here lately when a session of theirs was checked in the last three days. */
export const SEEN_WITHIN_MS = 3 * DAY;
/** `users.seen_at` is written at most this often per member. */
export const SEEN_STEP_MS = HOUR;
/** With no new material, upkeep's rotating slice is looked at once a week, not daily. */
export const SLICE_EVERY_MS = 7 * DAY;

/** SQL: this account's member was seen after the bound parameter. */
export const seenSql = (alias: string) => `COALESCE(${alias}.seen_at, 0) > ?`;

/**
 * Notes that a member is here, at most once in `SEEN_STEP_MS`: `seenAt` is what the session check
 * just read, so a member who was seen within the hour costs no write.
 */
export async function noteSeen(
  db: D1Database,
  userId: string,
  seenAt: number | null,
  at = now(),
): Promise<void> {
  if (seenAt !== null && seenAt > at - SEEN_STEP_MS) return;
  await db
    .prepare("UPDATE users SET seen_at = ? WHERE id = ? AND COALESCE(seen_at, 0) < ?")
    .bind(at, userId, at - SEEN_STEP_MS)
    .run();
}

/** Whether the member was seen in the last `SEEN_WITHIN_MS`. */
export async function seenLately(db: D1Database, userId: string, at = now()): Promise<boolean> {
  // Asked with the member's library, wherever it is: the account's row is the register's.
  const row = await registerOf(db)
    .prepare(`SELECT 1 AS seen FROM users u WHERE u.id = ? AND ${seenSql("u")}`)
    .bind(userId, at - SEEN_WITHIN_MS)
    .first<{ seen: number }>();
  return row !== null;
}

/**
 * Whether the member added anything to the library after `since`: an item, a highlight or
 * capture, or a note. What the Librarian writes (pages, cards, tags) is not material, so a run
 * never earns the next one by its own work: no tool of the Librarian's makes an item, since a pick
 * of its own is a suggestion until the member takes it (`acquire.ts` is called by the member's
 * routes, their cards and their own assistants only). Each is asked by when it was made, never by when it
 * last changed: the Librarian changes a member's rows too (merging two items moves their notes
 * and highlights), and a note has no column that says who changed it.
 */
export async function newMaterialSince(
  db: D1Database,
  userId: string,
  since: number,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM items WHERE user_id = ?1 AND deleted_at IS NULL AND created_at > ?2)
         OR EXISTS (SELECT 1 FROM highlights WHERE user_id = ?1 AND deleted_at IS NULL AND created_at > ?2)
         OR EXISTS (SELECT 1 FROM notes WHERE user_id = ?1 AND deleted_at IS NULL AND created_at > ?2) AS found`,
    )
    .bind(userId, since)
    .first<{ found: number }>();
  return row?.found === 1;
}
