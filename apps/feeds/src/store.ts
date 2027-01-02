/** The feeds and their entries in D1. */
import type {
  FeedPageEntry,
  FeedProblem,
  FeedRecipe,
  MadeFeed,
  ManagedFeed,
  ManagedFeedDetail,
} from "@library/schema";
import { pageKey, TRACKING, withoutTrailingSlashes } from "@library/schema/urls";
import type { WrittenFeed } from "@library/sources/recipe";

/** In a list's own links this names the place a link stood in, and not what it leads to. */
const SLOT = /^ref$/i;

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** A page is read again after one to twenty-four hours. */
export const MIN_INTERVAL_MS = HOUR;
export const MAX_INTERVAL_MS = DAY;
export const FIRST_INTERVAL_MS = 3 * HOUR;
/** A feed nobody has read for this long rests: its page is left alone until it is read again. */
export const REST_AFTER_MS = 30 * DAY;
/** A feed that was made and never read was only a preview, and goes. */
export const UNREAD_LIFETIME_MS = 2 * DAY;
/** And one nobody has read for a year goes: whoever follows its address gets a 404 then. */
export const FORGET_AFTER_MS = 365 * DAY;
/** A recipe that has found nothing for this long is broken, and a new one may be written. */
export const BROKEN_AFTER_MS = 3 * DAY;
/** A feed that has failed for this long is told to the admin. */
export const AILING_AFTER_MS = 7 * DAY;
/** New recipes the app has written by itself in a day, and how long before it tries one again. */
export const REPAIRS_A_DAY = 5;
export const REPAIR_AGAIN_MS = 7 * DAY;
/**
 * Feeds that are read there may be, so what this Worker asks of the web in a day has an end. One
 * that rests asks nothing of it, and does not count.
 */
export const MAX_FEEDS = 1_000;
/**
 * Previews kept: feeds made and not read yet. They are counted apart, and the oldest makes way, so
 * nobody who only looks can use up the feeds everyone shares.
 */
export const MAX_PREVIEWS = 200;
/** A preview this new never makes way: the member it was made for may still be looking at it. */
export const PREVIEW_HOLD_MS = HOUR / 2;
/** Entries kept of one feed, the newest ones. */
export const KEEP_ENTRIES = 100;
/** Entries a feed serves. */
export const SERVE_ENTRIES = 50;
const LATEST = 3;

export interface FeedRow {
  id: string;
  page_url: string;
  title: string;
  recipe: string;
  paused: number;
  created_at: number;
  changed_at: number;
  interval_ms: number;
  next_run_at: number;
  last_run_at: number | null;
  last_found: number | null;
  failures: number;
  failing_since: number | null;
  problem: FeedProblem | null;
  own_feed: string | null;
  etag: string | null;
  last_modified: string | null;
  last_read_at: number | null;
  repair_at: number | null;
}

interface EntryRow {
  url: string;
  title: string;
  summary: string | null;
  published: number;
}

export const feedAddress = (origin: string, id: string) => `${origin}/${id}.atom`;
export const recipeOf = (row: FeedRow): FeedRecipe => JSON.parse(row.recipe) as FeedRecipe;

export function feedById(db: D1Database, id: string): Promise<FeedRow | null> {
  return db.prepare("SELECT * FROM feeds WHERE id = ?").bind(id).first<FeedRow>();
}

/** An address without the parameters that only say where its link was clicked. */
export function withoutTracking(address: string, marks = TRACKING): string {
  const url = new URL(address);
  const extra = [...url.searchParams.keys()].filter((name) => marks.test(name));
  // Written anew only when something goes, since that changes how the rest is escaped.
  for (const name of extra) url.searchParams.delete(name);
  return url.href;
}

/** What two addresses of one piece share: an entry is known by this, and served as first seen. */
export const entryKey = (address: string) => pageKey(withoutTracking(address, SLOT));

/** The ways one page is written: with and without TLS, and with and without a slash at its end. */
function spellings(pageUrl: string): string[] {
  const url = new URL(pageUrl);
  const path = withoutTrailingSlashes(url.pathname);
  const ends = path ? [path, `${path}/`] : ["/"];
  return ["https:", "http:"].flatMap((scheme) =>
    ends.map((end) => `${scheme}//${url.host}${end}${url.search}`),
  );
}

export function feedOfPage(db: D1Database, pageUrl: string): Promise<FeedRow | null> {
  return db
    .prepare(
      `SELECT * FROM feeds WHERE page_url IN (SELECT value FROM json_each(?2))
       ORDER BY page_url <> ?1, created_at LIMIT 1`,
    )
    .bind(pageUrl, JSON.stringify(spellings(pageUrl)))
    .first<FeedRow>();
}

/** Whether a feed's recipe has found nothing for days, on a page that could be read. */
export const broken = (row: FeedRow, at: number) =>
  (row.problem === "empty" || row.problem === "recipe") &&
  (row.failing_since ?? at) <= at - BROKEN_AFTER_MS;

/** The entries first seen last, by their date: a new one is served however old its date is. */
export async function entriesOf(db: D1Database, id: string, limit: number): Promise<EntryRow[]> {
  const { results } = await db
    .prepare(
      `SELECT url, title, summary, published FROM
         (SELECT *, COALESCE(first_seen, published) AS first FROM entries WHERE feed_id = ?
          ORDER BY first DESC, url LIMIT ?)
       ORDER BY published DESC, first DESC, url`,
    )
    .bind(id, limit)
    .all<EntryRow>();
  return results;
}

/** Whether there are as many feeds that somebody reads as there may be. */
export async function isFull(db: D1Database, at: number): Promise<boolean> {
  const read = await db
    .prepare("SELECT COUNT(*) AS n FROM feeds WHERE last_read_at > ?")
    .bind(at - REST_AFTER_MS)
    .first<number>("n");
  return (read ?? 0) >= MAX_FEEDS;
}

/**
 * Makes a feed. The page may have got one a moment ago: that one is the page's feed then. Older
 * previews make way only for a feed that was made, not for one refused or already there.
 */
export async function insertFeed(
  db: D1Database,
  input: { pageUrl: string; title: string; recipe: FeedRecipe },
  at: number,
): Promise<FeedRow | null> {
  const there = await feedOfPage(db, input.pageUrl);
  if (there) return there;
  const id = crypto.randomUUID().replace(/-/g, "");
  const crowded = `SELECT id FROM feeds WHERE last_read_at IS NULL AND id <> ?1
    AND created_at <= ?3 AND EXISTS (SELECT 1 FROM feeds WHERE id = ?1) ORDER BY created_at DESC, id LIMIT -1 OFFSET ?2`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO feeds (id, page_url, title, recipe, created_at, changed_at, interval_ms, next_run_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM feeds WHERE last_read_at > ?) < ?
       ON CONFLICT(page_url) DO NOTHING`,
      )
      .bind(
        id,
        input.pageUrl,
        input.title,
        JSON.stringify(input.recipe),
        at,
        at,
        FIRST_INTERVAL_MS,
        at + FIRST_INTERVAL_MS,
        at - REST_AFTER_MS,
        MAX_FEEDS,
      ),
    db
      .prepare(`DELETE FROM entries WHERE feed_id IN (${crowded})`)
      .bind(id, MAX_PREVIEWS - 1, at - PREVIEW_HOLD_MS),
    db
      .prepare(`DELETE FROM feeds WHERE id IN (${crowded})`)
      .bind(id, MAX_PREVIEWS - 1, at - PREVIEW_HOLD_MS),
  ]);
  return feedOfPage(db, input.pageUrl);
}

/**
 * Keeps what a read found. An entry seen before keeps its date, whatever the page shows now, so
 * no reader takes it for new; one whose page shows no date gets the time it was first seen, a
 * second apart in the page's order. One whose address was only dressed differently is the one seen
 * before, under the address it had. Answers whether something new came.
 */
export async function keepEntries(
  db: D1Database,
  id: string,
  onPage: FeedPageEntry[],
  at: number,
): Promise<{ added: number; changed: boolean }> {
  const { results } = await db
    .prepare("SELECT url, title, summary FROM entries WHERE feed_id = ? ORDER BY first_seen DESC")
    .bind(id)
    .all<{ url: string; title: string; summary: string | null }>();
  const known = new Map(results.map((row) => [row.url, row]));
  const seen = new Map(results.map((row) => [entryKey(row.url), row.url]));
  const distinct = new Map<string, FeedPageEntry>();
  for (const entry of onPage) {
    const url = known.has(entry.url) ? entry.url : (seen.get(entryKey(entry.url)) ?? entry.url);
    const key = known.has(url) ? url : entryKey(url);
    if (!distinct.has(key)) distinct.set(key, { ...entry, url });
  }
  const found = [...distinct.values()];
  const added = found.filter((entry) => !known.has(entry.url)).length;
  const changed = found.some((entry) => {
    const row = known.get(entry.url);
    return !row || row.title !== entry.title || row.summary !== entry.summary;
  });
  const rows = found.map((entry, i) => ({
    url: entry.url,
    title: entry.title,
    summary: entry.summary,
    published: Math.min(entry.published ?? at - i * 1000, at),
    shown: entry.published === null ? 0 : 1,
    first: at - i,
  }));
  await db.batch([
    db
      .prepare(
        `INSERT INTO entries (feed_id, url, title, summary, published, shown, seen_at, first_seen)
         SELECT ?1, value ->> 'url', value ->> 'title', value ->> 'summary', value ->> 'published', value ->> 'shown', ?2, value ->> 'first'
         FROM json_each(?3) WHERE true
         ON CONFLICT(feed_id, url) DO UPDATE SET
           title = excluded.title, summary = excluded.summary, seen_at = excluded.seen_at`,
      )
      .bind(id, at, JSON.stringify(rows)),
    // An entry still on the page is never dropped, or it would come back as new at the next read.
    db
      .prepare(
        `DELETE FROM entries WHERE feed_id = ?1 AND seen_at < ?2 AND url NOT IN
           (SELECT url FROM entries WHERE feed_id = ?1
            ORDER BY COALESCE(first_seen, published) DESC, url LIMIT ?3)`,
      )
      .bind(id, at, KEEP_ENTRIES),
  ]);
  return { added, changed };
}

/** Gives a broken feed a new recipe. Its address and its entries stay as they are. */
export async function mendFeed(
  db: D1Database,
  row: FeedRow,
  recipe: FeedRecipe,
  found: FeedPageEntry[],
  at: number,
): Promise<void> {
  await keepEntries(db, row.id, found, at);
  await db
    .prepare(
      `UPDATE feeds SET recipe = ?1, changed_at = ?2, last_run_at = ?2, next_run_at = ?3,
         interval_ms = ?4, last_found = ?5, failures = 0, failing_since = NULL, problem = NULL,
         etag = NULL, last_modified = NULL WHERE id = ?6`,
    )
    .bind(
      JSON.stringify(recipe),
      at,
      at + FIRST_INTERVAL_MS,
      FIRST_INTERVAL_MS,
      found.length,
      row.id,
    )
    .run();
}

/**
 * Drops what only the recipe before found: entries whose links are still on the page and which
 * the new recipe leaves out. A piece that has left the page is not among them, and stays.
 */
export async function dropMistaken(
  db: D1Database,
  id: string,
  found: FeedPageEntry[],
  linked: string[],
): Promise<void> {
  const right = new Set(found.map((entry) => entryKey(entry.url)));
  const wrong = new Set(linked.map(entryKey).filter((key) => !right.has(key)));
  const { results } = await db
    .prepare("SELECT url FROM entries WHERE feed_id = ?")
    .bind(id)
    .all<{ url: string }>();
  const gone = results.map((row) => row.url).filter((url) => wrong.has(entryKey(url)));
  if (gone.length)
    await db
      .prepare("DELETE FROM entries WHERE feed_id = ? AND url IN (SELECT value FROM json_each(?))")
      .bind(id, JSON.stringify(gone))
      .run();
}

/**
 * How many feeds that somebody reads have failed for a week, and one whose recipe is broken. The
 * statement that picks it marks it, so that a second call picks another, and a day has its most.
 */
export async function ailing(
  db: D1Database,
  at: number,
): Promise<{ failing: number; repair: string | null }> {
  const read = "paused = 0 AND last_read_at > ?1";
  const [failing, repair] = await db.batch<{ n?: number; id?: string }>([
    db
      .prepare(`SELECT COUNT(*) AS n FROM feeds WHERE ${read} AND failing_since <= ?2`)
      .bind(at - REST_AFTER_MS, at - AILING_AFTER_MS),
    db
      .prepare(
        `UPDATE feeds SET repair_at = ?2 WHERE id = (
           SELECT id FROM feeds WHERE ${read} AND problem IN ('empty', 'recipe')
             AND failing_since <= ?3 AND (repair_at IS NULL OR repair_at <= ?4)
           ORDER BY repair_at IS NOT NULL, failing_since, id LIMIT 1)
         AND (SELECT COUNT(*) FROM feeds WHERE repair_at > ?5) < ?6
         RETURNING id`,
      )
      .bind(
        at - REST_AFTER_MS,
        at,
        at - BROKEN_AFTER_MS,
        at - REPAIR_AGAIN_MS,
        at - DAY,
        REPAIRS_A_DAY,
      ),
  ]);
  return { failing: failing?.results[0]?.n ?? 0, repair: repair?.results[0]?.id ?? null };
}

export async function removeFeed(db: D1Database, id: string): Promise<boolean> {
  const [, gone] = await db.batch([
    db.prepare("DELETE FROM entries WHERE feed_id = ?").bind(id),
    db.prepare("DELETE FROM feeds WHERE id = ?").bind(id),
  ]);
  return (gone?.meta.changes ?? 0) > 0;
}

export const resting = (row: FeedRow, at: number) =>
  (row.last_read_at ?? row.created_at) <= at - REST_AFTER_MS;

export function managed(row: FeedRow, origin: string, at: number): ManagedFeed {
  return {
    id: row.id,
    address: feedAddress(origin, row.id),
    title: row.title,
    pageUrl: row.page_url,
    state: row.paused ? "paused" : resting(row, at) ? "resting" : "active",
    createdAt: row.created_at,
    lastRunAt: row.last_run_at,
    nextRunAt: row.next_run_at,
    lastFound: row.last_found,
    failingSince: row.failing_since,
    problem: row.problem,
    ownFeed: row.own_feed,
    lastReadAt: row.last_read_at,
  };
}

export async function detail(
  db: D1Database,
  row: FeedRow,
  origin: string,
  at: number,
): Promise<ManagedFeedDetail> {
  return {
    ...managed(row, origin, at),
    recipe: recipeOf(row),
    entries: await entriesOf(db, row.id, SERVE_ENTRIES),
  };
}

export async function made(db: D1Database, row: FeedRow, origin: string): Promise<MadeFeed> {
  const latest = await entriesOf(db, row.id, LATEST);
  return {
    id: row.id,
    address: feedAddress(origin, row.id),
    title: row.title,
    pageUrl: row.page_url,
    latest: latest.map((entry) => ({ title: entry.title, publishedAt: entry.published })),
  };
}

export async function written(db: D1Database, row: FeedRow, origin: string): Promise<WrittenFeed> {
  return {
    id: `${origin}/${row.id}`,
    title: row.title,
    siteUrl: row.page_url,
    updated: row.changed_at,
    entries: await entriesOf(db, row.id, SERVE_ENTRIES),
  };
}
