/**
 * What the Librarian does by itself costs nothing on a day with nothing to do (decision 990,
 * issue #437). Models are nearly all of what a member costs and the scheduled runs most of that
 * (docs/scaling.md), so a run nobody asked for starts only when there is new material for it or
 * the member has been here lately. Runs a member asks for (Chat, a comment, a draft) and what a
 * save sets off (the pipeline, a compile) are not held by any of this.
 */
import { ENTRY_LIFETIME_MS } from "../periodicals";
import { registerOf } from "../store/database";
import { now } from "../util";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** A member is here lately when a session of theirs was checked in the last three days. */
export const SEEN_WITHIN_MS = 3 * DAY;
/** `users.seen_at` is written at most this often per member. */
export const SEEN_STEP_MS = HOUR;
/**
 * New feed entries are read at most this often (decision 1820): once the oldest has waited this
 * long or `FEEDS_GATHERED` have come in, and never again within it. Most of what a reading costs is
 * the same for three entries as for forty, and nothing downstream is hourly.
 */
export const FEEDS_EVERY_MS = 6 * HOUR;
/** As many new entries as fill a reading are not kept waiting. */
const FEEDS_GATHERED = 25;
/** With no new material, upkeep's rotating slice is looked at once a week, not daily. */
export const SLICE_EVERY_MS = 7 * DAY;

/** SQL: this account's member was seen after the bound parameter. */
export const seenSql = (alias: string) => `COALESCE(${alias}.seen_at, 0) > ?`;

/**
 * SQL: this member has feed entries to be read now: one has waited `FEEDS_EVERY_MS`, or enough
 * have gathered. An entry is kept for a set time from the moment it came in, so its age is asked
 * of `expires_at`, which the index `entries_waiting` is sorted by. `owner` is the account's id and
 * `at` the time, as SQL.
 */
export const feedsGathered = (owner: string, at: string) => {
  const waiting = `FROM entries e WHERE e.user_id = ${owner} AND e.state = 'unread'
    AND e.deleted_at IS NULL AND e.expires_at > ${at}`;
  return `(EXISTS (SELECT 1 ${waiting} AND e.expires_at <= ${at} + ${ENTRY_LIFETIME_MS - FEEDS_EVERY_MS})
    OR (SELECT COUNT(*) FROM (SELECT 1 ${waiting} LIMIT ${FEEDS_GATHERED})) = ${FEEDS_GATHERED})`;
};

/** The reading's operation: its quarter of the day, so a trigger delivered twice is one run. */
export function feedsSlot(at: number): string {
  const time = new Date(at);
  return `periodicals:${time.toISOString().slice(0, 10)}:${Math.floor(time.getUTCHours() / 6)}`;
}

/** Notes that the member's feeds were read: the next reading is `FEEDS_EVERY_MS` later. */
export async function noteFeedsRead(db: D1Database, userId: string, at: number): Promise<void> {
  await registerOf(db)
    .prepare("UPDATE users SET librarian_feeds_at = ? WHERE id = ?")
    .bind(at + FEEDS_EVERY_MS, userId)
    .run();
}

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
