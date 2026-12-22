/** The feeds and their entries in D1. */
import type {
  FeedPageEntry,
  FeedProblem,
  FeedRecipe,
  MadeFeed,
  ManagedFeed,
  ManagedFeedDetail,
} from "@library/schema";
import type { WrittenFeed } from "@library/sources/recipe";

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
/** Feeds that are read there may be, so what this Worker asks of the web in a day has an end. */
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

export function feedOfPage(db: D1Database, pageUrl: string): Promise<FeedRow | null> {
  return db.prepare("SELECT * FROM feeds WHERE page_url = ?").bind(pageUrl).first<FeedRow>();
}

export async function entriesOf(db: D1Database, id: string, limit: number): Promise<EntryRow[]> {
  const { results } = await db
    .prepare(
      "SELECT url, title, summary, published FROM entries WHERE feed_id = ? ORDER BY published DESC, url LIMIT ?",
    )
    .bind(id, limit)
    .all<EntryRow>();
  return results;
}

/** Whether there are as many feeds that somebody reads as there may be. */
export async function isFull(db: D1Database): Promise<boolean> {
  const read = await db
    .prepare("SELECT COUNT(*) AS n FROM feeds WHERE last_read_at IS NOT NULL")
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
  const id = crypto.randomUUID().replace(/-/g, "");
  const crowded = `SELECT id FROM feeds WHERE last_read_at IS NULL AND id <> ?1
    AND created_at <= ?3 AND EXISTS (SELECT 1 FROM feeds WHERE id = ?1) ORDER BY created_at DESC, id LIMIT -1 OFFSET ?2`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO feeds (id, page_url, title, recipe, created_at, changed_at, interval_ms, next_run_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM feeds WHERE last_read_at IS NOT NULL) < ?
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
 * second apart in the page's order. Answers whether something new came.
 */
export async function keepEntries(
  db: D1Database,
  id: string,
  found: FeedPageEntry[],
  at: number,
): Promise<{ added: number; changed: boolean }> {
  const { results } = await db
    .prepare("SELECT url, title, summary FROM entries WHERE feed_id = ?")
    .bind(id)
    .all<{ url: string; title: string; summary: string | null }>();
  const known = new Map(results.map((row) => [row.url, row]));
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
  }));
  await db.batch([
    db
      .prepare(
        `INSERT INTO entries (feed_id, url, title, summary, published, shown, seen_at)
         SELECT ?1, value ->> 'url', value ->> 'title', value ->> 'summary', value ->> 'published', value ->> 'shown', ?2
         FROM json_each(?3) WHERE true
         ON CONFLICT(feed_id, url) DO UPDATE SET
           title = excluded.title, summary = excluded.summary, seen_at = excluded.seen_at`,
      )
      .bind(id, at, JSON.stringify(rows)),
    // An entry still on the page is never dropped, or it would come back as new at the next read.
    db
      .prepare(
        `DELETE FROM entries WHERE feed_id = ?1 AND seen_at < ?2 AND url NOT IN
           (SELECT url FROM entries WHERE feed_id = ?1 ORDER BY published DESC, url LIMIT ?3)`,
      )
      .bind(id, at, KEEP_ENTRIES),
  ]);
  return { added, changed };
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
