/**
 * Issue #261: what is deleted leaves no vectors, links, search entries or notes behind, and an
 * agent's change undone is removed the way the owner removes it.
 */
import { env } from "cloudflare:test";
import { SearchResponse } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { memoryRunNotes } from "../src/agent/run-notes";
import { librarianTools, type ToolHost } from "../src/agent/tools";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { syncTopicPages } from "../src/encyclopedia/compile";
import { keywordHits } from "../src/search";
import { newId } from "../src/util";
import { call, createUser, drainQueue, resetModels, testEnv, vectors } from "./helpers";
import { article, clearQueue, highlightPassage, saveAndProcess } from "./intelligence";

const pond = article("Ponds in winter", [
  "Ponds freeze from the top down, because ice is lighter than the water under it.",
  "Fish slow down and gather in the deepest part of the pond, where the water stays warmest.",
  "Under the ice, plants still make a little oxygen whenever enough light comes through.",
]);

// The test files share one runtime and one queue: start from an empty one, as the other files
// do, so a draining test does not work through what an earlier file left queued.
beforeEach(() => {
  resetModels();
  clearQueue();
});

const hasVector = (kind: string, id: string) =>
  [...vectors.vectors.keys()].some((key) => key.endsWith(`|${kind}:${id}`));

describe("a deleted highlight (#261)", () => {
  it("takes its vectors, its note's and its links with it", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pond-highlight", pond);
    const { highlight, note } = await highlightPassage(
      cookie,
      itemId,
      "Fish slow down",
      "Like people in winter",
    );
    await drainQueue();
    expect(hasVector("highlight", highlight.id)).toBe(true);
    const relation = await env.DB.prepare(
      "SELECT id FROM relation_types WHERE user_id IS NULL AND key <> 'links_to' LIMIT 1",
    ).first<{ id: string }>();
    const linkId = newId();
    const at = Date.now();
    await env.DB.prepare(
      `INSERT INTO links (id, user_id, source_type, source_id, target_type, target_id, relation_type_id, explanation, evidence, confidence, decided_by, created_at, updated_at)
       VALUES (?, ?, 'item', ?, 'highlight', ?, ?, 'About the same pond.', '{"source":"a","target":"b"}', 0.9, 'decision', ?, ?)`,
    )
      .bind(linkId, userId, itemId, highlight.id, relation?.id, at, at)
      .run();

    expect((await call(`/highlights/${highlight.id}`, { method: "DELETE", cookie })).status).toBe(
      204,
    );
    expect(hasVector("highlight", highlight.id)).toBe(false);
    if (note) expect(hasVector("note", note.id)).toBe(false);
    const link = await env.DB.prepare("SELECT deleted_at FROM links WHERE id = ?")
      .bind(linkId)
      .first<{ deleted_at: number | null }>();
    expect(link?.deleted_at).not.toBeNull();
    const change = await env.DB.prepare(
      "SELECT op FROM changes WHERE user_id = ? AND entity = 'link' AND entity_id = ?",
    )
      .bind(userId, linkId)
      .first<{ op: string }>();
    expect(change?.op).toBe("delete");
  });
});

describe("a highlight an agent made, undone (#261)", () => {
  it("takes its links with it, as the owner's delete does", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pond-undo", pond);
    const made = await call(`/webmcp/items/${itemId}/highlights`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ quote: "Fish slow down", reason: "Asked in the browser" }),
    });
    expect(made.status).toBe(201);
    const { highlight } = (await made.json()) as { highlight: { id: string } };
    const relation = await env.DB.prepare(
      "SELECT id FROM relation_types WHERE user_id IS NULL AND key <> 'links_to' LIMIT 1",
    ).first<{ id: string }>();
    const linkId = newId();
    const at = Date.now();
    await env.DB.prepare(
      `INSERT INTO links (id, user_id, source_type, source_id, target_type, target_id, relation_type_id, explanation, evidence, confidence, decided_by, created_at, updated_at)
       VALUES (?, ?, 'highlight', ?, 'item', ?, ?, 'About the same pond.', '{"source":"a","target":"b"}', 0.9, 'decision', ?, ?)`,
    )
      .bind(linkId, userId, highlight.id, itemId, relation?.id, at, at)
      .run();
    const activity = await env.DB.prepare(
      "SELECT id FROM activities WHERE user_id = ? AND undo LIKE ? ORDER BY created_at DESC LIMIT 1",
    )
      .bind(userId, `%${highlight.id}%`)
      .first<{ id: string }>();
    expect(activity).not.toBeNull();
    const undone = await call(`/activity/${activity?.id}/undo`, { method: "POST", cookie });
    expect(undone.status).toBe(200);
    const link = await env.DB.prepare("SELECT deleted_at FROM links WHERE id = ?")
      .bind(linkId)
      .first<{ deleted_at: number | null }>();
    expect(link?.deleted_at).not.toBeNull();
    const change = await env.DB.prepare(
      "SELECT op FROM changes WHERE user_id = ? AND entity = 'link' AND entity_id = ?",
    )
      .bind(userId, linkId)
      .first<{ op: string }>();
    expect(change?.op).toBe("delete");
  });
});

describe("a highlight deleted while meaning-based search is down (#261)", () => {
  it("is still deleted, with a 204", async () => {
    const { cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pond-down", pond);
    const { highlight } = await highlightPassage(cookie, itemId, "Ponds freeze");
    const deleteByIds = vectors.deleteByIds;
    vectors.deleteByIds = async () => {
      throw new Error("Vectorize is down");
    };
    try {
      const deleted = await call(`/highlights/${highlight.id}`, { method: "DELETE", cookie });
      expect(deleted.status).toBe(204);
    } finally {
      vectors.deleteByIds = deleteByIds;
    }
    const row = await env.DB.prepare("SELECT deleted_at FROM highlights WHERE id = ?")
      .bind(highlight.id)
      .first<{ deleted_at: number | null }>();
    expect(row?.deleted_at).not.toBeNull();
  });
});

describe("a page no longer active, while meaning-based search is down (#261)", () => {
  it("is let go without an error, so a page tool that already acted does not fail", async () => {
    const { id: userId } = await createUser();
    const { embedPage } = await import("../src/encyclopedia/embed");
    const deleteByIds = vectors.deleteByIds;
    vectors.deleteByIds = async () => {
      throw new Error("Vectorize is down");
    };
    try {
      await expect(embedPage(testEnv, userId, newId())).resolves.toBeUndefined();
    } finally {
      vectors.deleteByIds = deleteByIds;
    }
  });
});

describe("keyword search (#261)", () => {
  it("leaves out an item in Deleted, its highlights and notes, and finds them again on restore", async () => {
    const { cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pond-search", pond);
    await highlightPassage(cookie, itemId, "Fish slow down", "Herons wait for them");
    const found = async (q: string) =>
      SearchResponse.parse(await (await call(`/search?q=${q}`, { cookie })).json()).results.length;
    expect(await found("herons")).toBeGreaterThan(0);
    expect(await found("oxygen")).toBeGreaterThan(0);
    expect((await call(`/items/${itemId}`, { method: "DELETE", cookie })).status).toBe(204);
    expect(await found("herons")).toBe(0);
    expect(await found("oxygen")).toBe(0);
    expect((await call(`/items/${itemId}/restore`, { method: "POST", cookie })).status).toBe(200);
    expect(await found("herons")).toBeGreaterThan(0);
  });
});

describe("a note on the source page of an item in Deleted (#261)", () => {
  it("is left out of search with the item, and found again on restore", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pond-page-note", pond);
    const sourcePage = await new EncyclopediaActions(env.DB, userId).pages.sourcePageOf(itemId);
    if (!sourcePage) throw new Error("no source page");
    const made = await call("/notes", {
      method: "POST",
      cookie,
      body: JSON.stringify({ targetType: "page", targetId: sourcePage.id, body: "cormorant" }),
    });
    expect(made.status).toBe(201);
    const found = async () =>
      SearchResponse.parse(await (await call("/search?q=cormorant", { cookie })).json()).results
        .length;
    expect(await found()).toBe(1);
    expect((await call(`/items/${itemId}`, { method: "DELETE", cookie })).status).toBe(204);
    expect(await found()).toBe(0);
    // Left out of the keyword pool itself, so it never takes a place a live match needs.
    expect(await keywordHits(env.DB, userId, "cormorant", undefined, 50)).toEqual([]);
    expect((await call(`/items/${itemId}/restore`, { method: "POST", cookie })).status).toBe(200);
    expect(await found()).toBe(1);
  });
});

describe("pages retired outside the Librarian's page tools (#261)", () => {
  const setVectors = (userId: string, pageId: string) => {
    for (const kind of ["page", "concept_page"])
      vectors.vectors.set(`${userId}|${kind}:${pageId}`, { id: `${kind}:${pageId}`, values: [1] });
  };
  const hasPageVector = (userId: string, pageId: string) =>
    ["page", "concept_page"].some((kind) => vectors.vectors.has(`${userId}|${kind}:${pageId}`));

  it("a Topic's page retired with its Topic loses its vectors", async () => {
    const { id: userId } = await createUser();
    const topicId = newId();
    const at = Date.now();
    await env.DB.prepare(
      "INSERT INTO topics (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'Ponds', ?, ?)",
    )
      .bind(topicId, userId, at, at)
      .run();
    await syncTopicPages(env.DB, userId, testEnv.VECTORS);
    const page = await env.DB.prepare("SELECT id FROM pages WHERE user_id = ? AND topic_id = ?")
      .bind(userId, topicId)
      .first<{ id: string }>();
    if (!page) throw new Error("no Topic page");
    setVectors(userId, page.id);
    await env.DB.prepare("UPDATE topics SET deleted_at = ? WHERE id = ?").bind(at, topicId).run();
    await syncTopicPages(env.DB, userId, testEnv.VECTORS);
    expect(hasPageVector(userId, page.id)).toBe(false);
  });

  it("a duplicate's source page, retired by merge_items, loses its vectors", async () => {
    const { id: userId, cookie } = await createUser();
    const kept = await saveAndProcess(cookie, "https://example.com/pond-kept", pond);
    const dup = await saveAndProcess(cookie, "https://example.com/pond-dup", pond);
    const source = await new EncyclopediaActions(env.DB, userId).pages.sourcePageOf(dup);
    if (!source) throw new Error("no source page");
    setVectors(userId, source.id);
    const host: ToolHost = {
      env: () => testEnv,
      userId: () => userId,
      run: () => null,
      notes: memoryRunNotes(),
    };
    const merge = librarianTools(host).find((t) => t.name === "merge_items");
    await merge?.execute(
      { fromItemId: dup, intoItemId: kept, reason: "Twice." } as never,
      { conversationId: "c" } as never,
      {} as never,
    );
    const page = await env.DB.prepare("SELECT status FROM pages WHERE id = ?")
      .bind(source.id)
      .first<{ status: string }>();
    expect(page?.status).toBe("retired");
    expect(hasPageVector(userId, source.id)).toBe(false);
  });
});

describe("deleting an item for good (#261)", () => {
  it("also deletes the owner's notes on its source page", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pond-purge", pond);
    const sourcePage = await new EncyclopediaActions(env.DB, userId).pages.sourcePageOf(itemId);
    if (!sourcePage) throw new Error("no source page");
    const made = await call("/notes", {
      method: "POST",
      cookie,
      body: JSON.stringify({ targetType: "page", targetId: sourcePage.id, body: "kingfisher" }),
    });
    expect(made.status).toBe(201);
    expect((await call(`/items/${itemId}`, { method: "DELETE", cookie })).status).toBe(204);
    expect(
      (await call(`/items/${itemId}?permanently=true`, { method: "DELETE", cookie })).status,
    ).toBe(204);
    const left = await env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM notes WHERE user_id = ?1) AS notes,
         (SELECT COUNT(*) FROM search_index WHERE user_id = ?1 AND kind = 'note') AS indexed`,
    )
      .bind(userId)
      .first();
    expect(left).toEqual({ notes: 0, indexed: 0 });
  });
});
