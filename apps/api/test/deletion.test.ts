import { env } from "cloudflare:test";
import { contentText, describe as describeSpan } from "@library/reader/text";
import {
  ChangePage,
  EmptiedDeleted,
  Item,
  ItemContent,
  ItemHighlights,
  ItemList,
  SearchResponse,
} from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { Deletion } from "../src/deletion";
import { call, createUser, resetModels, vectors } from "./helpers";
import { article, clearQueue, highlightPassage, saveAndProcess } from "./intelligence";

beforeEach(() => {
  resetModels();
  clearQueue();
});

const PAGE = article("Tide pools", [
  "Tide pools hold anemones, crabs and small fish that survive between the waves at low tide.",
  "A second paragraph about periwinkles grazing on algae across the wet rocks of the shore.",
]);
const QUOTE = "Tide pools hold anemones, crabs and small fish";

const remove = (cookie: string, id: string, permanently = false) =>
  call(`/items/${id}${permanently ? "?permanently=true" : ""}`, { method: "DELETE", cookie });

async function list(cookie: string, view?: string) {
  const response = await call(`/items${view ? `?view=${view}` : ""}`, { cookie });
  return ItemList.parse(await response.json()).items.map((i) => i.id);
}

async function searchIds(cookie: string, q: string) {
  const body = SearchResponse.parse(await (await call(`/search?q=${q}`, { cookie })).json());
  return body.results.map((r) => r.itemId);
}

async function replay(cookie: string) {
  const state = new Map<string, Record<string, unknown>>();
  let cursor = 0;
  for (;;) {
    const page = ChangePage.parse(
      await (await call(`/changes?cursor=${cursor}`, { cookie })).json(),
    );
    for (const change of page.changes) {
      const key = `${change.entity}:${change.id}`;
      if (change.op === "delete") state.delete(key);
      else state.set(key, { ...state.get(key), ...change.fields });
    }
    cursor = page.cursor;
    if (!page.more) break;
  }
  return state;
}

describe("deleting an item", () => {
  it("moves it to Deleted with its highlights and notes, out of the library and search", async () => {
    const { cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://example.com/tide-pools", PAGE);
    const { highlight, note } = await highlightPassage(cookie, id, QUOTE, "Visit at low tide");
    expect(await searchIds(cookie, "anemones")).toContain(id);
    const content = ItemContent.parse(
      await (await call(`/items/${id}/content`, { cookie })).json(),
    );
    const text = contentText(content.blocks);
    const start = text.indexOf("periwinkles grazing on algae");
    const selector = describeSpan(text, { start, end: start + 28 });

    expect((await remove(cookie, id)).status).toBe(204);
    expect(await list(cookie)).not.toContain(id);
    expect(await list(cookie, "deleted")).toEqual([id]);
    expect((await call(`/items/${id}`, { cookie })).status).toBe(404);
    // Its text is not served, and it takes no new highlights (#255).
    expect((await call(`/items/${id}/content`, { cookie })).status).toBe(404);
    const late = await call(`/items/${id}/highlights`, {
      method: "POST",
      cookie,
      body: JSON.stringify(selector),
    });
    expect(late.status).toBe(404);
    expect(await searchIds(cookie, "anemones")).toEqual([]);
    const rows = await env.DB.prepare(
      "SELECT (SELECT deleted_at FROM highlights WHERE id = ?) AS h, (SELECT deleted_at FROM notes WHERE id = ?) AS n",
    )
      .bind(highlight.id, note?.id)
      .first<{ h: number | null; n: number | null }>();
    expect(rows?.h).not.toBeNull();
    expect(rows?.n).not.toBeNull();
    // A synced client drops the item and its highlight.
    const state = await replay(cookie);
    expect(state.has(`item:${id}`)).toBe(false);
    expect(state.has(`highlight:${highlight.id}`)).toBe(false);
    // Deleting twice finds nothing to delete.
    expect((await remove(cookie, id)).status).toBe(404);
  });

  it("restores the item with what was deleted with it, but not what was removed before", async () => {
    const { cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://example.com/tide-pools", PAGE);
    const kept = await highlightPassage(cookie, id, QUOTE, "Visit at low tide");
    const earlier = await highlightPassage(cookie, id, "periwinkles grazing on algae");
    await call(`/highlights/${earlier.highlight.id}`, { method: "DELETE", cookie });

    await remove(cookie, id);
    const response = await call(`/items/${id}/restore`, { method: "POST", cookie });
    expect(response.status).toBe(200);
    expect(Item.parse(await response.json()).id).toBe(id);
    expect(await list(cookie)).toContain(id);
    expect(await list(cookie, "deleted")).toEqual([]);
    const highlights = ItemHighlights.parse(
      await (await call(`/items/${id}/highlights`, { cookie })).json(),
    );
    expect(highlights.highlights.map((h) => h.id)).toEqual([kept.highlight.id]);
    expect(await searchIds(cookie, "anemones")).toContain(id);
    const state = await replay(cookie);
    expect(state.get(`item:${id}`)).toMatchObject({ url: "https://example.com/tide-pools" });
    expect(state.get(`highlight:${kept.highlight.id}`)).toMatchObject({ quote: QUOTE });
    expect(state.has(`highlight:${earlier.highlight.id}`)).toBe(false);
    expect((await call(`/items/${id}/restore`, { method: "POST", cookie })).status).toBe(409);
  });

  it("restores an item with many highlights in few statements, each in the change log", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/many-highlights", PAGE);
    await env.DB.prepare(
      `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at)
       SELECT ?2 || '-' || key, ?1, ?2, 'It’s "passage" ' || key, '', '', 1, 1
       FROM json_each(?3)`,
    )
      .bind(id, itemId, JSON.stringify(Array.from({ length: 1_200 }, () => 0)))
      .run();
    await remove(cookie, itemId);
    const restoration = await new Deletion(env.DB, id).restoration(itemId);
    if (typeof restoration === "string") throw new Error(restoration);
    expect(restoration.statements.length).toBeLessThan(20);
    expect((await call(`/items/${itemId}/restore`, { method: "POST", cookie })).status).toBe(200);
    const state = await replay(cookie);
    const back = [...state].filter(([key]) => key.startsWith(`highlight:${itemId}-`));
    expect(back).toHaveLength(1_200);
    expect(state.get(`highlight:${itemId}-7`)).toMatchObject({ quote: 'It’s "passage" 7', itemId });
    expect(state.get(`item:${itemId}`)).toMatchObject({ title: "Tide pools" });
  });

  it("deletes permanently only from Deleted, removing rows, stored files and vectors", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://example.com/tide-pools", PAGE);
    const { highlight } = await highlightPassage(cookie, id, QUOTE, "Visit at low tide");
    const prefix = `snapshots/${userId}/${id}/`;
    expect((await env.SNAPSHOTS.list({ prefix })).objects.length).toBeGreaterThan(0);
    expect([...vectors.vectors.keys()].some((k) => k.endsWith(`|item:${id}`))).toBe(true);

    // A highlight the owner was asked about has a recall schedule, which goes with it.
    await env.DB.prepare(
      "INSERT INTO recall (id, user_id, highlight_id, due_at, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 0)",
    )
      .bind(`recall-${highlight.id}`, userId, highlight.id)
      .run();

    expect((await remove(cookie, id, true)).status).toBe(409);
    await remove(cookie, id);
    expect((await remove(cookie, id, true)).status).toBe(204);

    expect(await list(cookie, "deleted")).toEqual([]);
    const recall = await env.DB.prepare("SELECT COUNT(*) AS n FROM recall WHERE highlight_id = ?")
      .bind(highlight.id)
      .first<{ n: number }>();
    expect(recall?.n).toBe(0);
    for (const table of ["items", "highlights", "notes", "contents", "snapshots", "renditions"]) {
      const column = table === "items" ? "id" : "item_id";
      const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`)
        .bind(id)
        .first<{ n: number }>();
      expect(row?.n, table).toBe(0);
    }
    expect((await env.SNAPSHOTS.list({ prefix })).objects).toEqual([]);
    expect(
      [...vectors.vectors.keys()].some(
        (k) => k.endsWith(`|item:${id}`) || k.endsWith(`|highlight:${highlight.id}`),
      ),
    ).toBe(false);
    // The change log keeps that they were deleted, but not what they held.
    const { results } = await env.DB.prepare(
      "SELECT fields FROM changes WHERE user_id = ? AND entity_id IN (?, ?)",
    )
      .bind(userId, id, highlight.id)
      .all<{ fields: string }>();
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.fields === "{}")).toBe(true);
    const state = await replay(cookie);
    expect(state.has(`item:${id}`)).toBe(false);
    expect((await call(`/items/${id}/restore`, { method: "POST", cookie })).status).toBe(404);
  });

  it("cannot touch another user's item", async () => {
    const owner = await createUser();
    const other = await createUser();
    const id = await saveAndProcess(owner.cookie, "https://example.com/tide-pools", PAGE);
    expect((await remove(other.cookie, id)).status).toBe(404);
    await remove(owner.cookie, id);
    expect(await list(other.cookie, "deleted")).toEqual([]);
    expect(
      (await call(`/items/${id}/restore`, { method: "POST", cookie: other.cookie })).status,
    ).toBe(404);
    expect((await remove(other.cookie, id, true)).status).toBe(404);
    expect(await list(owner.cookie, "deleted")).toEqual([id]);
  });
});

describe("Deleted, when much waits there (#875)", () => {
  /** Items straight in Deleted: `count` of them, one a second, the first at `from`. */
  async function waiting(userId: string, count: number, from = 1_000_000) {
    const row = env.DB.prepare(
      `INSERT INTO items (id, user_id, type, url, status, shelf, created_at, updated_at, deleted_at)
       VALUES (?, ?, 'article', ?, 'ready', 'reading', 1, 1, ?)`,
    );
    const ids = Array.from({ length: count }, (_, i) => `${userId}-${i}`);
    for (let i = 0; i < count; i += 50)
      await env.DB.batch(
        ids
          .slice(i, i + 50)
          .map((id, j) => row.bind(id, userId, `https://example.com/${id}`, from + (i + j) * 1000)),
      );
    return ids;
  }
  const empty = async (cookie: string, upTo: number) => {
    const response = await call("/deleted/empty", {
      method: "POST",
      cookie,
      body: JSON.stringify({ upTo }),
    });
    expect(response.status).toBe(200);
    return EmptiedDeleted.parse(await response.json()).left;
  };

  it("is read to its end a page at a time, each item with when it was deleted", async () => {
    const { id, cookie } = await createUser();
    const ids = await waiting(id, 450);
    const seen: Item[] = [];
    let before: string | null = null;
    let pages = 0;
    do {
      const page: ItemList = ItemList.parse(
        await (
          await call(`/items?view=deleted&limit=200${before ? `&before=${before}` : ""}`, {
            cookie,
          })
        ).json(),
      );
      seen.push(...page.items);
      before = page.next;
      pages++;
    } while (before);
    expect(pages).toBe(3);
    expect(seen.map((item) => item.id)).toEqual([...ids].reverse());
    expect(seen[0]?.deletedAt).toBe(1_000_000 + 449_000);
    expect((await call("/items?view=deleted&before=nonsense", { cookie })).status).toBe(400);
  });

  it("is emptied in parts, up to what the member was shown and never another's", async () => {
    const alice = await createUser();
    const bob = await createUser();
    await waiting(alice.id, 60);
    await waiting(bob.id, 2);
    // Deleted after Alice looked: it stays.
    const late = `${alice.id}-late`;
    await env.DB.prepare(
      `INSERT INTO items (id, user_id, type, url, status, shelf, created_at, updated_at, deleted_at)
       VALUES (?, ?, 'article', 'https://example.com/late', 'ready', 'reading', 1, 1, 9000000)`,
    )
      .bind(late, alice.id)
      .run();
    const upTo = 1_000_000 + 59_000;
    const first = await empty(alice.cookie, upTo);
    // A part of them: what is left is still there, and is said.
    expect(first).toBeGreaterThanOrEqual(10);
    expect(await list(alice.cookie, "deleted")).toHaveLength(first + 1);
    let left = first;
    for (let i = 0; left && i < 60; i++) left = await empty(alice.cookie, upTo);
    expect(left).toBe(0);
    expect(await list(alice.cookie, "deleted")).toEqual([late]);
    expect(await list(bob.cookie, "deleted")).toHaveLength(2);
    expect(
      (await call("/deleted/empty", { method: "POST", cookie: alice.cookie, body: "{}" })).status,
    ).toBe(400);
  });
});
