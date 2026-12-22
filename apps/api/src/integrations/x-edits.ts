/**
 * Posts edited on X (milestone 19, criterion 16; decision 845). A post can be edited for a short
 * time after it is made, and each version has an id of its own. X's compliance check says
 * `rehydrate` for a kept post that has a newer version: the copy is stale and is to be read again.
 *
 * - The check's file is read for those ids when it is applied (`noteEdits`). A report is kept by
 *   the post's id. The older version's id stays in the copy and is asked about in every later
 *   check, where X may well report it again: a report already kept changes nothing, so a post is
 *   read again once for each edit.
 * - On every run of the cron step `x-compliance`, a few of the captures that hold a reported post
 *   are read again at the newest version of the post they were saved for (`rereadEditedPosts`),
 *   and the items made from them are captured again from the new copy. The read is the app's own
 *   upkeep: booked to no member, counted in the month for everyone, and it waits at the ceiling,
 *   at the day's limit of posts and while X is switched off.
 * - A whole thread replaces the kept copy, and the report is done with. Anything less leaves the
 *   copy as it is. A read X answered without a whole thread (a thread search that failed, a post
 *   X no longer gives) is tried once more, then given up, so that such a post is not asked for
 *   on every run. A read that was not made (the day's posts, the month's ceiling, a save reading
 *   the post just now) or that X did not answer (limited, down) is no try, and waits.
 *   A quoted post keeps the version that was quoted, as it does on X.
 */
import { integrationOn } from "./gateway";
import { type XApi, XPostUnavailable, xCapture } from "./x-api";
import { xUpkeep } from "./x-booking";
import { captureAgain, itemsOfPosts } from "./x-refresh";

/** Most reads of X in one run, as for Articles read again (`x-refresh.ts`). */
const READS_A_RUN = 3;
/** Most reports looked at in one run. */
const REPORTS_A_RUN = 20;
/** Reads X answered without a whole copy, after which a report is given up. */
export const TRIES = 2;

/** A kept capture and the posts it holds. */
interface Kept {
  /** The post it was saved for. */
  id: string;
  /** The thread's own posts. */
  thread: string[];
  /** Those and the posts they quote. */
  all: Set<string>;
}

/** Posts asked about in one statement: D1 binds at most a hundred values. */
const POSTS_A_STATEMENT = 50;

/**
 * The kept captures that hold one of these posts, quoted posts included. The table is everyone's
 * and only grows, and no index says which captures hold a post (it can be in several, and quoted
 * in others), so a statement reads the table through. It names the posts, so only the captures
 * that hold one come back to be read here, and a caller asks for all its posts at once, never
 * once a report.
 */
async function capturesHolding(db: D1Database, postIds: Iterable<string>): Promise<Kept[]> {
  // A post's id is digits. Anything else is no post, and would be a pattern of its own.
  const ids = [...new Set(postIds)].filter((id) => /^\d+$/.test(id));
  const found = new Map<string, Kept>();
  for (let from = 0; from < ids.length; from += POSTS_A_STATEMENT) {
    const asked = ids.slice(from, from + POSTS_A_STATEMENT);
    const captures = await db
      .prepare(
        `SELECT post_id, post_ids, all_ids FROM x_captures WHERE removed_at IS NULL
           AND (${asked.map(() => "all_ids LIKE ?").join(" OR ")})`,
      )
      // The ids are kept as a list of quoted ids, so the quotes end the id on both sides.
      .bind(...asked.map((id) => `%"${id}"%`))
      .all<{ post_id: string; post_ids: string; all_ids: string }>();
    for (const row of captures.results)
      found.set(row.post_id, {
        id: row.post_id,
        thread: JSON.parse(row.post_ids) as string[],
        all: new Set(JSON.parse(row.all_ids) as string[]),
      });
  }
  return [...found.values()];
}

/**
 * Keeps the reports of edited posts that a kept capture holds. Returns how many are new: a post
 * reported before stays as it is, read again or still waiting.
 */
export async function noteEdits(db: D1Database, ids: string[], now = Date.now()): Promise<number> {
  const reported = new Set(ids);
  const held = new Set(
    (await capturesHolding(db, reported)).flatMap((capture) =>
      [...capture.all].filter((id) => reported.has(id)),
    ),
  );
  if (!held.size) return 0;
  const results = await db.batch(
    [...held].map((id) =>
      db
        .prepare(
          "INSERT INTO x_edits (post_id, reported_at) VALUES (?, ?) ON CONFLICT (post_id) DO NOTHING",
        )
        .bind(id, now),
    ),
  );
  return results.reduce((sum, result) => sum + (result.meta.changes > 0 ? 1 : 0), 0);
}

/** What a read made for a report brought. */
type Brought =
  /** A whole thread, kept in the old copy's place. */
  | "whole"
  /** X was asked and answered, with less than a whole thread or with nothing: the copy stays. */
  | "short"
  /** No answer: the read was not made (the day's limit, the month's ceiling), or X was limited or down. */
  | "nothing";

/**
 * Reads again the captures that hold a post reported as edited. Safe to run twice: a report is
 * marked once it is done with, a capture being read is held by its claim, and what could not be
 * read now is tried on the next run.
 */
export async function rereadEditedPosts(
  env: Pick<Env, "DB" | "INGEST" | "WORKLOADS">,
  api: XApi,
  now = Date.now(),
): Promise<Record<string, number>> {
  // Switched off in the portal (decision 844): nothing is read from X, so the reports wait.
  if (!(await integrationOn(env.DB, "x"))) return {};
  const reports = await env.DB.prepare(
    "SELECT post_id, tries FROM x_edits WHERE read_at IS NULL ORDER BY reported_at LIMIT ?",
  )
    .bind(REPORTS_A_RUN)
    .all<{ post_id: string; tries: number }>();
  if (!reports.results.length) return {};
  // Asked once for the run, however many reports wait (they wait through every run for as long as
  // X is at a limit or does not answer). A copy read again in this run holds more ids than this
  // list says, which changes nothing: a report matched to it and one matched to no copy are both
  // done with.
  const kept = await capturesHolding(
    env.DB,
    reports.results.map((report) => report.post_id),
  );
  let edited = 0;
  let recaptured = 0;
  let reads = 0;
  // A capture that holds two reported posts is read once for both.
  const read = new Map<string, Brought>();
  for (const report of reports.results) {
    const brought = new Set<Brought>();
    for (const capture of kept.filter((row) => row.all.has(report.post_id))) {
      let result = read.get(capture.id);
      if (!result) {
        if (reads >= READS_A_RUN) {
          brought.add("nothing");
          continue;
        }
        reads++;
        const asked = api.requests;
        let answered = true;
        try {
          await xCapture(env.DB, api, `https://x.com/i/status/${capture.id}`, {
            reader: xUpkeep(env),
            edited: true,
            now,
          });
        } catch (error) {
          // X limited or down, or a save is reading the post just now: no answer to count. A post
          // X no longer shows is an answer, short of a whole copy.
          answered = error instanceof XPostUnavailable;
          console.error("Reading an edited X post again failed; trying on the next run", error);
        }
        const copy = await keptNow(env.DB, capture.id);
        result =
          copy?.fetched_at === now
            ? "whole"
            : answered && api.requests > asked
              ? "short"
              : "nothing";
        read.set(capture.id, result);
        if (copy && result === "whole") {
          edited++;
          // Every post of the thread, under the ids it had before and has now: a member may have
          // saved any of them.
          const ids = new Set([...capture.thread, ...copy.thread]);
          recaptured += await captureAgain(env, await itemsOfPosts(env.DB, [...ids]));
        }
      }
      brought.add(result);
    }
    if (brought.has("nothing")) continue;
    // Done with: every capture that holds it has a new copy (or none holds it any more). A read
    // X answered without a whole copy is tried once more on a later run, then given up, so a
    // thread X cannot give whole is not asked and paid for on every run.
    const tries = report.tries + (brought.has("short") ? 1 : 0);
    const done = !brought.has("short") || tries >= TRIES;
    await env.DB.prepare(
      "UPDATE x_edits SET tries = ?, read_at = ? WHERE post_id = ? AND read_at IS NULL",
    )
      .bind(tries, done ? now : null, report.post_id)
      .run();
  }
  return edited || recaptured ? { edited, recaptured } : {};
}

/** One kept capture as it is now, by its key: when it was read and its thread's posts. */
async function keptNow(
  db: D1Database,
  captureId: string,
): Promise<{ fetched_at: number; thread: string[] } | null> {
  const row = await db
    .prepare("SELECT fetched_at, post_ids FROM x_captures WHERE post_id = ? AND removed_at IS NULL")
    .bind(captureId)
    .first<{ fetched_at: number; post_ids: string }>();
  return row ? { fetched_at: row.fetched_at, thread: JSON.parse(row.post_ids) as string[] } : null;
}
