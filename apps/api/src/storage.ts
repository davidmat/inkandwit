/**
 * What a member stores (milestone 19, issue #427; decisions 767 and 870). The owner pays for the
 * files too, so the admin sets how much one member may keep (`storageGb` in fair use), and at it a
 * new large file waits. Saving a link always goes on: a page's saved copy and its text are small,
 * and a library never refuses to save (decision 767).
 *
 * - **The number is measured, not counted.** Only a saved copy has its size in the database, so
 *   the schedule's step `storage` lists each account's files in R2 a day apart and keeps the sum
 *   (`measureStorage`). An account with many files is measured over several runs.
 * - **Between two measurements** the row carries what is known to have changed since
 *   (`delta_bytes`): a large file that came is added where it is kept (`holdRoom`,
 *   `keepWithRoom`), and the files of an item deleted for good are taken off (`addStored`). So
 *   the limit holds at once, and deleting makes room at once. The next measurement puts right
 *   whatever those missed: the small files nothing holds room for (a page's saved copy, a
 *   book's pictures), and a file that came or went while the files were being listed. It also
 *   deletes what no item leads to any more (`orphans.ts`, decision 1516).
 * - **Four doors ask**: an upload, a file behind a link (a PDF, an EPUB, a recording), the audio a
 *   transcript is made from, and a capture's picture. Each answers with the same line, `NO_ROOM`,
 *   which names no amount: a member is shown none (decision 840).
 */

import { FILE_PREFIXES } from "./account-removal";
import { storageLimitBytes } from "./fair-use";
import { orphansAmong } from "./orphans";
import { Told } from "./reasons";
import { registerOf } from "./store/database";
import { now } from "./util";

/** What a member is told where a file finds no room: no amount, and what makes room. */
export const NO_ROOM =
  "The library has no room for more files. Deleting some permanently makes room, and links still save as always.";

/** Thrown where a fetched file finds no room. A stage that meets it fails at once, with the line. */
export class NoRoom extends Told {
  constructor() {
    super(NO_ROOM);
    this.name = "NoRoom";
  }
}

/**
 * Holds room for a file that is about to be kept: its bytes are added to what the account stores,
 * only while that is under the limit. The look and the adding are one statement, so files that
 * come at once (several queue consumers, two uploads) cannot each see the same room, as files
 * that looked first and were counted after could. False: no room, and nothing was added.
 *
 * Room is given while the account is under the limit, whatever the file's size, so the last file
 * can pass the limit by its own size and no more: a member is never told that a file is too large
 * for what is left, which would name the amount.
 */
export async function holdRoom(
  given: D1Database,
  userId: string,
  bytes: number,
  at = now(),
): Promise<boolean> {
  // The register's, wherever the caller's library is (decision 1007).
  const db = registerOf(given);
  const limit = await storageLimitBytes(db);
  const held = await db
    .prepare(
      `INSERT INTO member_storage (user_id, delta_bytes, updated_at)
       SELECT ?1, ?2, ?3 WHERE ?4 > 0
       ON CONFLICT(user_id) DO UPDATE
         SET delta_bytes = delta_bytes + excluded.delta_bytes, updated_at = excluded.updated_at
         WHERE member_storage.measured_bytes + member_storage.delta_bytes < ?4`,
    )
    .bind(userId, Math.max(0, Math.round(bytes)), at, limit)
    .run();
  return held.meta.changes > 0;
}

/**
 * Adds to what the account stores, or takes off with a negative number: a file's real size once
 * it is known, a hold given back, the files of an item deleted for good. Never refused.
 */
export async function addStored(
  given: D1Database,
  userId: string,
  bytes: number,
  at = now(),
): Promise<void> {
  // The register's, wherever the caller's library is (decision 1007).
  const db = registerOf(given);
  const change = Math.round(bytes);
  if (!change) return;
  await db
    .prepare(
      `INSERT INTO member_storage (user_id, delta_bytes, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(user_id) DO UPDATE
         SET delta_bytes = delta_bytes + excluded.delta_bytes, updated_at = excluded.updated_at`,
    )
    .bind(userId, change, at)
    .run();
}

/** Deletes one of a member's files for good and takes its size off what the account stores. */
export async function deleteStored(
  env: Pick<Env, "DB" | "SNAPSHOTS">,
  userId: string,
  key: string,
): Promise<void> {
  const size = (await env.SNAPSHOTS.head(key))?.size ?? 0;
  await env.SNAPSHOTS.delete(key);
  // The file is gone either way: a count that could not be written waits for the measurement.
  await addStored(env.DB, userId, -size).catch(() => {});
}

/**
 * Keeps a file that was fetched for a member, if the account has room. The size the server gave
 * is held before a byte is stored; a server that gave none is held at nothing, which still asks
 * whether there is room, and the file is counted once it is stored. What was held for a file that
 * could not be stored is given back.
 */
export async function keepWithRoom(
  db: D1Database,
  userId: string,
  response: Response,
  store: () => Promise<{ size: number }>,
): Promise<{ size: number }> {
  const length = Number(response.headers.get("content-length") ?? Number.NaN);
  const declared = Number.isFinite(length) && length > 0 ? length : 0;
  if (!(await holdRoom(db, userId, declared))) {
    await response.body?.cancel().catch(() => {});
    throw new NoRoom();
  }
  try {
    const stored = await store();
    await addStored(db, userId, stored.size - declared);
    return stored;
  } catch (error) {
    await addStored(db, userId, -declared).catch(() => {});
    throw error;
  }
}

/** An account's files are measured this far apart. */
export const MEASURE_EVERY_MS = 86_400_000;
/**
 * Listings of R2 in one run, a thousand files each: well under what one invocation of the Worker
 * is allowed, which the schedule's other steps share. What is left waits for the next run. An
 * account takes five listings at least, one for each prefix, so a day's runs measure at most some
 * 1,900 accounts: past that the step belongs on the queue, with the other schedules (#441).
 */
export const LISTS_PER_RUN = 100;
/** Accounts looked at in one run. */
const ACCOUNTS_PER_RUN = 50;

/** Deletes the files no item leads to. What fails waits for the next day, and is counted until then. */
async function sweep(
  env: Parameters<typeof orphansAmong>[0] & Pick<Env, "SNAPSHOTS">,
  userId: string,
  objects: R2Object[],
  at: number,
): Promise<Set<string>> {
  try {
    const orphans = await orphansAmong(env, userId, objects, at);
    if (orphans.size) await env.SNAPSHOTS.delete([...orphans]);
    return orphans;
  } catch (error) {
    console.error("An account's files without an item could not be looked for", error);
    return new Set();
  }
}

type Due = {
  id: string;
  scan_started_at: number | null;
  scan_prefix: number | null;
  scan_after: string | null;
  scan_bytes: number | null;
  scan_files: number | null;
};

/**
 * The `storage` step: measures what the accounts keep in files, those never measured first, then
 * the ones measured longest ago, each a day apart. Every account is measured, a paused one and
 * one that waits its days before it is deleted too: their files are still kept. One whose
 * deletion has begun is left alone, so that no row is written for it while its rows go. `force`
 * is the admin's "Run now", which measures again whatever the day.
 *
 * A measurement that the run's listings do not finish is kept where it stands and taken up by the
 * next run. Two runs at once cannot both end one: each write names the place the run read, and a
 * run that finds the place moved leaves the account to the other.
 */
export async function measureStorage(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "MEMBER_STORE" | "ENVIRONMENT">,
  at = now(),
  force = false,
  lists = LISTS_PER_RUN,
): Promise<{
  measured: number;
  unfinished: number;
  waiting: number;
  files: number;
  orphans: number;
}> {
  const counts = { measured: 0, unfinished: 0, waiting: 0, files: 0, orphans: 0 };
  const { results } = await env.DB.prepare(
    `SELECT u.id, s.scan_started_at, s.scan_prefix, s.scan_after, s.scan_bytes, s.scan_files
     FROM users u LEFT JOIN member_storage s ON s.user_id = u.id
     WHERE (u.removal_at IS NULL OR u.removal_at > ?3)
       AND (s.scan_started_at IS NOT NULL OR s.measured_at IS NULL OR s.measured_at <= ?1)
     ORDER BY (s.scan_started_at IS NULL), COALESCE(s.measured_at, 0), u.id LIMIT ?2`,
  )
    .bind(force ? at : at - MEASURE_EVERY_MS, ACCOUNTS_PER_RUN, at)
    .all<Due>();
  let left = lists;
  for (const row of results) {
    if (left <= 0) {
      counts.waiting++;
      continue;
    }
    const fresh = row.scan_started_at === null;
    let startedAt = row.scan_started_at;
    if (startedAt === null) {
      // A new measurement. It remembers what had come and gone until now, and takes only that
      // much off at its end: a file that comes while the files are listed stays counted.
      const claimed = await env.DB.prepare(
        `INSERT INTO member_storage (user_id, scan_started_at, updated_at) VALUES (?1, ?2, ?2)
         ON CONFLICT(user_id) DO UPDATE
           SET scan_started_at = excluded.scan_started_at, scan_prefix = 0, scan_after = NULL,
               scan_bytes = 0, scan_files = 0, scan_delta = member_storage.delta_bytes,
               updated_at = excluded.updated_at
           WHERE member_storage.scan_started_at IS NULL`,
      )
        .bind(row.id, at)
        .run();
      // Another run began it a moment ago.
      if (!claimed.meta.changes) continue;
      startedAt = at;
    }
    // Where the measurement stands: at its start, or where an earlier run left it.
    const from: { prefix: number; after: string | null } = fresh
      ? { prefix: 0, after: null }
      : { prefix: row.scan_prefix ?? 0, after: row.scan_after };
    let { prefix, after } = from;
    let bytes = fresh ? 0 : (row.scan_bytes ?? 0);
    let files = fresh ? 0 : (row.scan_files ?? 0);
    while (prefix < FILE_PREFIXES.length && left > 0) {
      const listed = await env.SNAPSHOTS.list({
        prefix: `${FILE_PREFIXES[prefix]}/${row.id}/`,
        limit: 1000,
        ...(after ? { startAfter: after } : {}),
      });
      left--;
      const orphans = await sweep(env, row.id, listed.objects, at);
      counts.orphans += orphans.size;
      for (const object of listed.objects) if (!orphans.has(object.key)) bytes += object.size;
      files += listed.objects.length - orphans.size;
      counts.files += listed.objects.length;
      const last = listed.objects.at(-1);
      if (listed.truncated && last) after = last.key;
      else {
        prefix++;
        after = null;
      }
    }
    // Only the run that still holds the place it read writes: `IS` compares a missing key too.
    const mine = "user_id = ? AND scan_started_at = ? AND scan_prefix = ? AND scan_after IS ?";
    const place = [row.id, startedAt, from.prefix, from.after];
    if (prefix >= FILE_PREFIXES.length) {
      const ended = await env.DB.prepare(
        `UPDATE member_storage
         SET measured_bytes = ?, measured_at = ?, delta_bytes = delta_bytes - scan_delta,
             scan_started_at = NULL, scan_prefix = 0, scan_after = NULL, scan_bytes = 0,
             scan_files = 0, scan_delta = 0, updated_at = ?
         WHERE ${mine}`,
      )
        .bind(bytes, at, at, ...place)
        .run();
      if (ended.meta.changes) counts.measured++;
    } else {
      await env.DB.prepare(
        `UPDATE member_storage
         SET scan_prefix = ?, scan_after = ?, scan_bytes = ?, scan_files = ?, updated_at = ?
         WHERE ${mine}`,
      )
        .bind(prefix, after, bytes, files, at, ...place)
        .run();
      counts.unfinished++;
    }
  }
  return counts;
}
