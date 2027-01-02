/** Reading the page of a feed again: the schedule, and what a read changes. */
import type { FeedProblem } from "@library/schema";
import {
  MIN_PAGE_ENTRIES,
  type PageEntry,
  pageAddresses,
  pageFeeds,
  type Recipe,
  runRecipe,
} from "@library/sources/recipe";
import { PageError, ROBOTS_LIFETIME_MS, readPage } from "./page";
import {
  dropMistaken,
  type FeedRow,
  FORGET_AFTER_MS,
  keepEntries,
  MAX_INTERVAL_MS,
  MIN_INTERVAL_MS,
  REST_AFTER_MS,
  recipeOf,
  UNREAD_LIFETIME_MS,
} from "./store";

/** Feeds read in one scheduled run, and how many of them side by side. */
export const RUN_LIMIT = 60;
/** And of those that failed last time, which are read after them and never in their place. */
export const FAILING_LIMIT = 20;
const AT_ONCE = 6;

/** When a feed is read again after a failure: twice as long after each, up to a day. */
const WAIT_SQL = `MIN(${MAX_INTERVAL_MS}, interval_ms * (1 << MIN(failures, 5)))`;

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
 * of the app's own too. `fresh` reads the page whole even when it has not changed, and `corrected`
 * says that the recipe is new.
 */
export async function runFeed(
  db: D1Database,
  row: FeedRow,
  at: number,
  { fresh = false, corrected = false } = {},
) {
  let problem: FeedProblem | null = null;
  try {
    const validators = { etag: row.etag, lastModified: row.last_modified };
    const page = await readPage(db, row.page_url, fresh || row.problem ? null : validators, at);
    if (page === "unchanged") return await settle(db, row, at, { added: 0 });
    const found = cook(page.html, page.url, recipeOf(row));
    const { added, changed } = await keepEntries(db, row.id, found, at);
    if (corrected) await dropMistaken(db, row.id, found, pageAddresses(page.html, page.url));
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
  // By the feed as it was before the read: the scheduled run has counted this failure already.
  const wait = Math.min(MAX_INTERVAL_MS, row.interval_ms * 2 ** Math.min(row.failures, 5));
  await db
    .prepare(
      `UPDATE feeds SET last_run_at = ?1, next_run_at = ?2, failures = ?3, failing_since = ?4,
         problem = ?5, last_found = CASE WHEN ?5 = 'empty' THEN 0 ELSE last_found END
       WHERE id = ?6`,
    )
    .bind(at, at + wait, row.failures + 1, row.failing_since ?? at, problem, row.id)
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

/**
 * The scheduled run: previews nobody took and a robots.txt past its day go, with feeds nobody has
 * read for a year, and the feeds that are due are read.
 */
export async function runDue(
  db: D1Database,
  at: number,
): Promise<{ read: number; dropped: number }> {
  const unread = "((last_read_at IS NULL AND created_at < ?1) OR last_read_at < ?2)";
  const ages = [at - UNREAD_LIFETIME_MS, at - FORGET_AFTER_MS] as const;
  const [, dropped] = await db.batch([
    db
      .prepare(`DELETE FROM entries WHERE feed_id IN (SELECT id FROM feeds WHERE ${unread})`)
      .bind(...ages),
    db.prepare(`DELETE FROM feeds WHERE ${unread}`).bind(...ages),
    // A robots.txt older than its day is never looked at again.
    db.prepare("DELETE FROM robots WHERE read_at <= ?").bind(at - ROBOTS_LIFETIME_MS),
  ]);
  const due = (failing: string) =>
    `SELECT id FROM (SELECT id FROM feeds
       WHERE paused = 0 AND next_run_at <= ?1 AND last_read_at > ?2 AND failures ${failing}
       ORDER BY next_run_at LIMIT ${failing === "= 0" ? RUN_LIMIT : FAILING_LIMIT})`;
  const picked = `id IN (${due("= 0")} UNION ALL ${due("> 0")})`;
  const bounds = [at, at - REST_AFTER_MS] as const;
  // A feed is held for its read by counting the read as failed before it begins. One that never
  // comes back, because the platform ended the run, has then backed off and says that it fails,
  // and does not stand first in line again at the next run. A read that works clears it.
  const [taken] = await db.batch<FeedRow>([
    db
      .prepare(`SELECT * FROM feeds WHERE ${picked} ORDER BY failures > 0, next_run_at`)
      .bind(...bounds),
    db
      .prepare(
        `UPDATE feeds SET next_run_at = ?1 + ${WAIT_SQL}, failures = failures + 1,
           failing_since = COALESCE(failing_since, ?1), problem = COALESCE(problem, 'failed')
         WHERE ${picked}`,
      )
      .bind(...bounds),
  ]);
  const results = taken?.results ?? [];
  const waiting = [...results];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let row = waiting.shift(); row; row = waiting.shift())
        await runFeed(db, row, at).catch((error) =>
          // What came of it could not be kept: it stays counted as failed, and is tried again.
          console.error("feed run not kept", row?.id, (error as Error).name),
        );
    }),
  );
  return { read: results.length, dropped: dropped?.meta.changes ?? 0 };
}
