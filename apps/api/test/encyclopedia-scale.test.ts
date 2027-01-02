/**
 * Milestone 12: the Encyclopedia at the scale it is built for (decision 217: up to about 10,000
 * articles). One account with 10,000 items, their source pages and 10,000 written pages; every
 * run and every read the web app makes stays bounded.
 */
import { env } from "cloudflare:test";
import { EncyclopediaIndex, PageList, SearchResponse } from "@library/schema";
import { describe, expect, it } from "vitest";
import { MAX_TURNS } from "../src/agent/host";
import {
  CHANGED_PER_UPKEEP,
  compilePrompt,
  ITEMS_PER_COMPILE,
  PAGE_READS_PER_RUN,
  PAGES_PER_COMPILE,
  planCompile,
  planUpkeep,
  SLICE_PER_UPKEEP,
} from "../src/encyclopedia/compile";
import { call, createUser } from "./helpers";

const N = 10_000;

/**
 * Fills an account with N items, their source pages, N written pages citing them, and marks.
 * Its source pages are written: the test files share one database, and ten thousand that wait to
 * be would keep `backfillSourcePages` from every other file's.
 */
async function fill(userId: string) {
  const at = Date.now() - 3600_000;
  const seq = `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < ${N})`;
  await env.DB.batch([
    env.DB.prepare(
      `${seq} INSERT INTO items (id, user_id, type, url, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at)
       SELECT ?1 || '-i' || n, ?1, 'article', 'https://scale.example/' || n, 'Article ' || n || ' about subject ' || (n % 500), 'ready', 'reading', ?2, ?2, ?2 + n, ?2 + n FROM seq`,
    ).bind(userId, at),
    env.DB.prepare(
      `${seq} INSERT INTO pages (id, user_id, kind, title, body, revision, item_id, created_at, updated_at)
       SELECT ?1 || '-s' || n, ?1, 'source', 'Article ' || n,
         'Article ' || n || ' explains a subject [item:' || ?1 || '-i' || n || '].', 1, ?1 || '-i' || n, ?2, ?2 FROM seq`,
    ).bind(userId, at),
    env.DB.prepare(
      `${seq} INSERT INTO pages (id, user_id, kind, title, summary, body, revision, created_at, updated_at)
       SELECT ?1 || '-p' || n, ?1, CASE n % 4 WHEN 0 THEN 'concept' WHEN 1 THEN 'technology' WHEN 2 THEN 'organisation' ELSE 'person' END,
         'Subject ' || n, 'An overview of subject ' || n,
         'Subject ' || n || ' is described in the library [item:' || ?1 || '-i' || n || '].', 1, ?2, ?2 + n FROM seq`,
    ).bind(userId, at),
    env.DB.prepare(
      `${seq} INSERT INTO page_citations (id, user_id, page_id, revision, target_type, target_id, item_id, created_at)
       SELECT ?1 || '-c' || n, ?1, ?1 || '-p' || n, 1, 'item', ?1 || '-i' || n, ?1 || '-i' || n, ?2 FROM seq`,
    ).bind(userId, at),
    env.DB.prepare(
      `${seq} INSERT INTO search_index (title, body, user_id, kind, target_id, item_id)
       SELECT 'Subject ' || n, 'Subject ' || n || ' is described in the library', ?1, 'page', ?1 || '-p' || n, NULL FROM seq`,
    ).bind(userId),
    env.DB.prepare(
      `${seq} INSERT INTO search_index (title, body, user_id, kind, target_id, item_id)
       SELECT 'Article ' || n || ' about subject ' || (n % 500), 'https://scale.example/' || n, ?1, 'item', ?1 || '-i' || n, ?1 || '-i' || n FROM seq`,
    ).bind(userId),
    env.DB.prepare(
      `INSERT INTO search_entries (entry, user_id, kind, target_id, item_id)
       SELECT rowid, user_id, kind, target_id, COALESCE(item_id, '') FROM search_index WHERE user_id = ?1`,
    ).bind(userId),
    env.DB.prepare(
      `${seq} INSERT INTO renditions (id, user_id, item_id, kind, generator, status, data, created_at, updated_at)
       SELECT ?1 || '-r' || n, ?1, ?1 || '-i' || n, 'summary', 'summarise@1', 'ready', json_quote('Article ' || n || ' explains subject ' || (n % 500) || '.'), ?2, ?2 FROM seq`,
    ).bind(userId, at),
    // A burst of activity: 500 items with new material waiting.
    env.DB.prepare(
      `${seq} INSERT INTO encyclopedia_pending (id, user_id, target_type, target_id, reason, created_at)
       SELECT ?1 || '-m' || n, ?1, 'item', ?1 || '-i' || n, 'saved', ?2 FROM seq WHERE n <= 500`,
    ).bind(userId, at),
  ]);
}

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now();
  const value = await work();
  return { value, ms: performance.now() - start };
}

describe("the Encyclopedia at 10,000 pages", () => {
  it("keeps every run and every read bounded", { timeout: 120_000 }, async () => {
    const { id, cookie } = await createUser();
    await fill(id);
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM pages WHERE user_id = ? AND kind <> 'source'",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(count?.n).toBe(N);

    // A compile takes a bounded slice of the waiting material and the pages it touches.
    const compile = await timed(() => planCompile(env.DB, id));
    expect(compile.value.items.length).toBeLessThanOrEqual(ITEMS_PER_COMPILE);
    expect(compile.value.items.length).toBeGreaterThan(0);
    expect(compile.value.pages.length).toBeLessThanOrEqual(PAGES_PER_COMPILE);
    expect(compile.value.pendingIds.length).toBe(compile.value.items.length);
    expect(compile.ms).toBeLessThan(5_000);

    // One new item, in a library of 10,000: the run is shown one item and a bounded set of pages,
    // and each run has at most MAX_TURNS model calls and PAGE_READS_PER_RUN page reads.
    await env.DB.prepare("UPDATE encyclopedia_pending SET taken_at = 1 WHERE user_id = ?")
      .bind(id)
      .run();
    await env.DB.prepare(
      "UPDATE encyclopedia_pending SET taken_at = NULL WHERE user_id = ? AND target_id = ?",
    )
      .bind(id, `${id}-i42`)
      .run();
    const one = await planCompile(env.DB, id);
    expect(one.items.map((i) => i.id)).toEqual([`${id}-i42`]);
    expect(one.pages.length).toBeLessThanOrEqual(PAGES_PER_COMPILE);
    expect(compilePrompt(one).length).toBeLessThan(8_000);
    expect(MAX_TURNS).toBeLessThanOrEqual(16);
    expect(PAGE_READS_PER_RUN).toBeLessThanOrEqual(16);

    // Upkeep reads what changed plus a rotating slice, never the whole Encyclopedia.
    const upkeep = await timed(() => planUpkeep(env.DB, id, 0));
    expect(upkeep.value.pages.length).toBeLessThanOrEqual(CHANGED_PER_UPKEEP + SLICE_PER_UPKEEP);
    const next = await planUpkeep(env.DB, id, Date.now());
    const first = new Set(upkeep.value.pages.map((p) => p.id));
    expect(next.pages.some((p) => !first.has(p.id))).toBe(true); // the slice moves on
    expect(upkeep.ms).toBeLessThan(5_000);

    // The reads the web app makes.
    const home = await timed(async () =>
      EncyclopediaIndex.parse(await (await call("/encyclopedia", { cookie })).json()),
    );
    expect(home.value.total).toBeGreaterThanOrEqual(N);
    expect(home.value.recent.length).toBeLessThanOrEqual(20);
    expect(home.ms).toBeLessThan(5_000);

    const list = await timed(async () =>
      PageList.parse(await (await call("/pages?kind=concept", { cookie })).json()),
    );
    expect(list.value.pages.length).toBeLessThanOrEqual(100);
    expect(list.ms).toBeLessThan(5_000);

    const search = await timed(async () =>
      SearchResponse.parse(await (await call("/search?q=subject&kind=page", { cookie })).json()),
    );
    expect(search.value.results.length).toBeGreaterThan(0);
    expect(search.ms).toBeLessThan(5_000);
  });
});
