/** Reading the page of a feed again: the schedule, and what a read changes. */
import type { FeedProblem } from "@library/schema";
import {
  MIN_PAGE_ENTRIES,
  type PageEntry,
  pageFeeds,
  type Recipe,
  runRecipe,
} from "@library/sources/recipe";
import { PageError, ROBOTS_LIFETIME_MS, readPage } from "./page";
import {
  type FeedRow,
  keepEntries,
  MAX_INTERVAL_MS,
  MIN_INTERVAL_MS,
  REST_AFTER_MS,
  recipeOf,
  UNREAD_LIFETIME_MS,
} from "./store";

/** Feeds read in one scheduled run, and how many of them side by side. */
export const RUN_LIMIT = 60;
const AT_ONCE = 6;
/** A read holds its feed this long, so two runs never read one page together. */
const LEASE_MS = 10 * 60_000;

/** What a recipe finds; throws `PageError` when that is nothing, or it cannot be read. */
export function cook(html: string, url: string, recipe: Recipe): PageEntry[] {
  let found: PageEntry[];
  try {
    found = runRecipe(html, url, recipe);
  } catch {
    throw new PageError("recipe");
  }
  if (found.length < MIN_PAGE_ENTRIES) throw new PageError("empty");
  return found;
}

/**
 * Reads one feed's page now and keeps what came of it. Every failure is kept with the feed, one
 * of the app's own too: a feed that fails without a trace would be read again at every lease's end.
 */
export async function runFeed(db: D1Database, row: FeedRow, at: number, fresh = false) {
  let problem: FeedProblem | null = null;
  try {
    const validators = { etag: row.etag, lastModified: row.last_modified };
    const page = await readPage(db, row.page_url, fresh || row.problem ? null : validators, at);
    if (page === "unchanged") return await settle(db, row, at, { added: 0 });
    const found = cook(page.html, page.url, recipeOf(row));
    const { added, changed } = await keepEntries(db, row.id, found, at);
    return await settle(db, row, at, {
      added,
      changed,
      found: found.length,
      etag: page.etag,
      lastModified: page.lastModified,
      ownFeed: pageFeeds(page.html, page.url)[0] ?? null,
    });
  } catch (error) {
    problem = error instanceof PageError ? error.problem : "failed";
    // The feed's id and never its page's address: logs name no page a member asked for.
    if (problem === "failed") console.error("feed run failed", row.id, (error as Error).name);
  }
  // Twice as long after each failure, up to a day.
  const wait = Math.min(MAX_INTERVAL_MS, row.interval_ms * 2 ** Math.min(row.failures, 5));
  await db
    .prepare(
      `UPDATE feeds SET last_run_at = ?1, next_run_at = ?2, failures = failures + 1,
         failing_since = COALESCE(failing_since, ?1), problem = ?3,
         last_found = CASE WHEN ?3 = 'empty' THEN 0 ELSE last_found END
       WHERE id = ?4`,
    )
    .bind(at, at + wait, problem, row.id)
    .run();
}

/** A read that worked: the page is read sooner when it had something new, and later when not. */
async function settle(
  db: D1Database,
  row: FeedRow,
  at: number,
  read: {
    added: number;
    changed?: boolean;
    found?: number;
    etag?: string | null;
    lastModified?: string | null;
    ownFeed?: string | null;
  },
) {
  const interval = Math.round(
    Math.min(
      MAX_INTERVAL_MS,
      Math.max(MIN_INTERVAL_MS, row.interval_ms * (read.added > 0 ? 0.5 : 1.25)),
    ),
  );
  const whole = read.found !== undefined;
  await db
    .prepare(
      `UPDATE feeds SET last_run_at = ?, next_run_at = ?, interval_ms = ?, failures = 0,
         failing_since = NULL, problem = NULL, changed_at = ?, last_found = ?, etag = ?,
         last_modified = ?, own_feed = ?
       WHERE id = ?`,
    )
    .bind(
      at,
      at + interval,
      interval,
      read.changed ? at : row.changed_at,
      whole ? (read.found ?? null) : row.last_found,
      whole ? (read.etag ?? null) : row.etag,
      whole ? (read.lastModified ?? null) : row.last_modified,
      whole ? (read.ownFeed ?? null) : row.own_feed,
      row.id,
    )
    .run();
}

/** The scheduled run: previews nobody took and a robots.txt past its day go, and the feeds that are due are read. */
export async function runDue(
  db: D1Database,
  at: number,
): Promise<{ read: number; dropped: number }> {
  const unread = "last_read_at IS NULL AND created_at < ?";
  const [, dropped] = await db.batch([
    db
      .prepare(`DELETE FROM entries WHERE feed_id IN (SELECT id FROM feeds WHERE ${unread})`)
      .bind(at - UNREAD_LIFETIME_MS),
    db.prepare(`DELETE FROM feeds WHERE ${unread}`).bind(at - UNREAD_LIFETIME_MS),
    // A robots.txt older than its day is never looked at again.
    db.prepare("DELETE FROM robots WHERE read_at <= ?").bind(at - ROBOTS_LIFETIME_MS),
  ]);
  const { results } = await db
    .prepare(
      `UPDATE feeds SET next_run_at = ?1 WHERE id IN
         (SELECT id FROM feeds WHERE paused = 0 AND next_run_at <= ?2 AND last_read_at > ?3
          ORDER BY next_run_at LIMIT ?4)
       RETURNING *`,
    )
    .bind(at + LEASE_MS, at, at - REST_AFTER_MS, RUN_LIMIT)
    .all<FeedRow>();
  const waiting = [...results];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let row = waiting.shift(); row; row = waiting.shift())
        await runFeed(db, row, at).catch((error) =>
          // Not even the failure could be kept: the next run after the lease tries again.
          console.error("feed run not kept", row?.id, (error as Error).name),
        );
    }),
  );
  return { read: results.length, dropped: dropped?.meta.changes ?? 0 };
}
