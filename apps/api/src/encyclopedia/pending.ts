/**
 * New material the Encyclopedia has not taken in yet (decision 214). Saving, highlighting, adding
 * a note or marking an item as read marks the item; the compile run starts once marks stop arriving
 * for a while (`SETTLE_MS`), so a burst of activity is one run, not one per item. Kept to plain
 * statements so any module that changes the library can add a mark in its own transaction.
 */
import { changeRow } from "../changes";
import { accountOpenIn } from "../members";
import { registerOf } from "../store/database";
import { newId } from "../util";
import { aboutLibraryIn } from "./text";

/** How long no new material must arrive before the compile run starts. */
export const SETTLE_MS = 10 * 60_000;

/** The statements that mark an item or a page as having new material, and note the activity. */
export function pendingStatements(
  db: D1Database,
  userId: string,
  targetType: "item" | "page",
  targetId: string,
  reason: string,
  at: number,
): D1PreparedStatement[] {
  // A page whose house-style rewrite is not done (decision 563) keeps that reason, even while a
  // run has it: the run's end clears it once the page passes (`giveBackUnfinishedStyle`).
  // The time of the activity is in the account's row, where the schedule looks for it. A
  // library in its member's store has no such row to write in the same batch: its mark is the
  // row of `encyclopedia_pending` alone, which the store hears and sets its alarm for
  // (`MemberStore.arm`), and the time is the mark's own (`memberSchedule`).
  const inDatabase = registerOf(db) === db;
  return [
    db
      .prepare(
        `INSERT INTO encyclopedia_pending (id, user_id, target_type, target_id, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id, target_type, target_id)
         DO UPDATE SET reason = CASE WHEN encyclopedia_pending.reason = 'style'
             THEN 'style' ELSE excluded.reason END,
           created_at = excluded.created_at, taken_at = NULL, given_back = 0`,
      )
      .bind(newId(), userId, targetType, targetId, reason, at),
    ...(inDatabase
      ? [db.prepare("UPDATE users SET encyclopedia_activity_at = ? WHERE id = ?").bind(at, userId)]
      : []),
  ];
}

/** A source page row for a new item (decision 214: every item gets one at save). */
export function sourcePageInsert(
  db: D1Database,
  userId: string,
  itemId: string,
  title: string,
  at: number,
): D1PreparedStatement[] {
  const id = newId();
  return [
    db
      .prepare(
        `INSERT INTO pages (id, user_id, kind, title, item_id, created_at, updated_at)
         VALUES (?, ?, 'source', ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .bind(id, userId, title, itemId, at, at),
    // Only when the insert took: a source page made first is not announced again (#262).
    changeRow(
      db,
      userId,
      "page",
      id,
      {
        kind: "source",
        title,
        itemId,
        status: "active",
        revision: 0,
        createdAt: at,
        updatedAt: at,
      },
      "upsert",
      { sql: "EXISTS (SELECT 1 FROM pages WHERE id = ?)", bind: [id] },
    ),
  ];
}

/** Marks what a compile run has taken in; new material on the same target marks it again. */
export async function takePending(
  db: D1Database,
  userId: string,
  ids: string[],
  at = Date.now(),
): Promise<void> {
  if (!ids.length) return;
  await db
    .prepare(
      `UPDATE encyclopedia_pending SET taken_at = ? WHERE user_id = ? AND id IN (${ids.map(() => "?").join(", ")})`,
    )
    .bind(at, userId, ...ids)
    .run();
}

/** How often one mark is given back before it stays taken, so a run that always fails stops. */
export const MAX_GIVE_BACKS = 3;

/**
 * Gives back what a compile run took in at `takenAt`, when the run failed or was cut off (issue
 * #142), at most `MAX_GIVE_BACKS` times per mark. A mark taken again or set again since then is
 * left alone. Returns how many marks stay taken because they reached the limit.
 */
export async function givePendingBack(
  db: D1Database,
  userId: string,
  ids: string[],
  takenAt: number,
  { count = true }: { count?: boolean } = {},
): Promise<{ givenBack: number; kept: number }> {
  if (!ids.length) return { givenBack: 0, kept: 0 };
  const marks = ids.map(() => "?").join(", ");
  // Material no run was started for goes back as it was, without counting against it.
  if (!count) {
    const result = await db
      .prepare(
        `UPDATE encyclopedia_pending SET taken_at = NULL WHERE user_id = ? AND taken_at = ? AND id IN (${marks})`,
      )
      .bind(userId, takenAt, ...ids)
      .run();
    return { givenBack: result.meta.changes ?? 0, kept: 0 };
  }
  const [given, kept] = await db.batch([
    db
      .prepare(
        `UPDATE encyclopedia_pending SET taken_at = NULL, given_back = given_back + 1
         WHERE user_id = ? AND taken_at = ? AND given_back < ? AND id IN (${marks})`,
      )
      .bind(userId, takenAt, MAX_GIVE_BACKS, ...ids),
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM encyclopedia_pending
         WHERE user_id = ? AND taken_at = ? AND given_back >= ? AND id IN (${marks})`,
      )
      .bind(userId, takenAt, MAX_GIVE_BACKS, ...ids),
  ]);
  return {
    givenBack: given?.meta.changes ?? 0,
    kept: (kept?.results[0] as { n: number } | undefined)?.n ?? 0,
  };
}

/**
 * A house-style mark (decision 563) is done only when its page no longer talks about the library.
 * After a compile run ends done, a mark whose page the run revised and that passes loses the reason
 * (`RESTYLED`); one whose page was not revised, or still fails, is given back (counted, so a page the Librarian cannot fix stops after
 * `MAX_GIVE_BACKS` runs), or, if new material marked the page again meanwhile, stays as it is.
 * Returns the pages left unfinished.
 */
export async function giveBackUnfinishedStyle(
  db: D1Database,
  userId: string,
  ids: string[],
  takenAt: number,
): Promise<string[]> {
  if (!ids.length) return [];
  const { results } = await db
    .prepare(
      `SELECT m.id, m.taken_at, p.id AS page_id, p.title, p.summary, p.body, p.generated_at FROM encyclopedia_pending m
       JOIN pages p ON p.id = m.target_id AND p.user_id = m.user_id
       WHERE m.user_id = ? AND m.reason = 'style' AND m.target_type = 'page'
         AND p.deleted_at IS NULL AND p.status = 'active'
         AND m.id IN (${ids.map(() => "?").join(", ")})`,
    )
    .bind(userId, ...ids)
    .all<{
      id: string;
      taken_at: number | null;
      page_id: string;
      title: string;
      summary: string | null;
      body: string;
      generated_at: number | null;
    }>();
  const fails = (r: { title: string; summary: string | null; body: string }) =>
    aboutLibraryIn(`# ${r.title}\n\n${r.summary ?? ""}\n\n${r.body}`).length > 0;
  // Done means rewritten by this run and passing; a page the run did not touch is not done, even
  // if the check sees nothing (the house style is more than the check can see).
  const rewritten = (r: { generated_at: number | null }) => (r.generated_at ?? 0) >= takenAt;
  const left = results.filter((r) => fails(r) || !rewritten(r));
  const done = results.filter((r) => !fails(r) && rewritten(r));
  if (done.length)
    await db
      .prepare(
        `UPDATE encyclopedia_pending SET reason = ? WHERE user_id = ? AND reason = 'style'
         AND id IN (${done.map(() => "?").join(", ")})`,
      )
      .bind(RESTYLED, userId, ...done.map((r) => r.id))
      .run();
  await givePendingBack(
    db,
    userId,
    left.filter((r) => r.taken_at === takenAt).map((r) => r.id),
    takenAt,
  );
  return left.map((r) => r.page_id);
}

/** The reason a house-style mark takes once its page passes, so a later mark is an ordinary one. */
export const RESTYLED = "restyled";

/** The marks one look of the backfill writes at a time, and how many times in one day's look. */
const BACKFILL_BATCH = 200;
const BACKFILL_BATCHES = 10;
const DAY_MS = 86_400_000;
/** The name the day's look is kept under in `job_runs`: no step's, so no page lists it. */
export const BACKFILL_LOOK = "encyclopedia.look";

/**
 * The backfill below, once a day: in the first run of the schedule that finds no look of the day
 * (in UTC) yet, or when the admin's "Run now" asks. Its statement reads every item of every
 * library to find one without a mark, and it has found none since the items of before the
 * Encyclopedia were marked, so a look at every run was a library's worth of rows every 15 minutes
 * for nothing (issue #531). A day's look marks up to 2,000 items; what is left waits a day.
 *
 * That the day was looked at is a row of `job_runs`, written once the look is through, so a look
 * that failed is made again at the next run and a run that starts late looks all the same (the
 * hour says nothing: the steps before this one may take minutes). Two runs at once may both look,
 * which marks nothing twice. The row has no end time, so the statistics count it as no run, and it
 * goes with the runs of its day.
 */
export async function backfillDaily(db: D1Database, at: number, force = false): Promise<number> {
  const day = at - (at % DAY_MS);
  if (!force) {
    const looked = await db
      .prepare("SELECT 1 FROM job_runs WHERE job = ? AND queued_at >= ? AND queued_at < ? LIMIT 1")
      .bind(BACKFILL_LOOK, day, day + DAY_MS)
      .first();
    if (looked) return 0;
  }
  let marked = 0;
  for (let batch = 0; batch < BACKFILL_BATCHES; batch++) {
    const found = await backfillPending(db, at);
    marked += found;
    if (found < BACKFILL_BATCH) break;
  }
  await db
    .prepare(
      `INSERT INTO job_runs (id, job, trigger, status, result, queued_at, started_at)
       VALUES (?, ?, 'cron', 'ok', ?, ?, ?)`,
    )
    .bind(newId(), BACKFILL_LOOK, JSON.stringify({ marked }), at, at)
    .run();
  return marked;
}

/**
 * Items saved before the Encyclopedia existed were never marked, so the compile run never took
 * them in (acceptance round 1: production had source pages but no concept page). Each look marks
 * a batch of items that have never had a mark, as if just saved; items saved since are marked by
 * the pipeline and are left alone.
 */
export async function backfillPending(
  db: D1Database,
  at: number,
  limit = BACKFILL_BATCH,
): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT i.user_id, i.id FROM items i
       WHERE i.deleted_at IS NULL AND i.status = 'ready' AND i.do_not_process = 0
         AND ${accountOpenIn(db, "i.user_id")}
         AND NOT EXISTS (SELECT 1 FROM encyclopedia_pending p
                         WHERE p.user_id = i.user_id AND p.target_type = 'item' AND p.target_id = i.id)
       LIMIT ?`,
    )
    .bind(limit)
    .all<{ user_id: string; id: string }>();
  if (!results.length) return 0;
  // A store has no account's row: its marks carry the time themselves, settled already.
  const inDatabase = registerOf(db) === db;
  const users = inDatabase ? [...new Set(results.map((r) => r.user_id))] : [];
  await db.batch([
    ...results.map((row) =>
      db
        .prepare(
          `INSERT INTO encyclopedia_pending (id, user_id, target_type, target_id, reason, created_at)
           VALUES (?, ?, 'item', ?, 'saved before the Encyclopedia', ?) ON CONFLICT DO NOTHING`,
        )
        .bind(newId(), row.user_id, row.id, inDatabase ? at : at - SETTLE_MS),
    ),
    // Settled already unless the owner is active right now, so the next schedule takes them in.
    ...users.map((userId) =>
      db
        .prepare(
          "UPDATE users SET encyclopedia_activity_at = COALESCE(encyclopedia_activity_at, ?) WHERE id = ?",
        )
        .bind(at - SETTLE_MS, userId),
    ),
  ]);
  return results.length;
}
