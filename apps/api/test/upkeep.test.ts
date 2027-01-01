/** The Librarian's upkeep of the library itself: merging duplicates and growing the link catalogue (decision 201). */
import { env } from "cloudflare:test";
import { Activity, ItemHighlights, RelationType, SaveResponse } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { startProcessing } from "../src/actions";
import { sameAddress } from "../src/agent/suggest";
import { duplicateGroups } from "../src/agent/tools";
import { activeRelationTypes } from "../src/connect";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { LibrarianActions } from "../src/librarian";
import { Library } from "../src/library";
import { call, createUser, drainQueue, resetModels, testEnv } from "./helpers";
import { article, clearQueue, highlightPassage, saveAndProcess } from "./intelligence";

beforeEach(() => {
  resetModels();
  clearQueue();
});

const PAGE = article("Backpressure", [
  "Backpressure lets a slow consumer tell a fast producer to wait instead of dropping messages.",
  "Without it, queues grow until memory runs out and the whole system falls over at once.",
]);

const saveOnly = async (cookie: string, url: string, html: string) =>
  SaveResponse.parse(
    await (
      await call("/items", { method: "POST", cookie, body: JSON.stringify({ url, html }) })
    ).json(),
  ).id;

const undo = async (cookie: string, id: string) => {
  const response = await call(`/activity/${id}/undo`, { method: "POST", cookie });
  expect(response.status).toBe(200);
  return Activity.parse(await response.json());
};
const highlightsOf = async (cookie: string, itemId: string) =>
  ItemHighlights.parse(await (await call(`/items/${itemId}/highlights`, { cookie })).json());

describe("merging duplicate items", () => {
  it("finds an article saved twice and merges its highlights, notes and Collections, undoably", async () => {
    const { id: userId, cookie } = await createUser();
    // A save never makes a second item for a page (#340), so the copy is one from before that:
    // it is made past the save route.
    const kept = await saveOnly(cookie, "https://www.example.com/backpressure/", PAGE);
    const library = new Library(env.DB, userId);
    const dup = (await library.createItem("https://example.com/backpressure?utm_source=feed#top"))
      .id;
    expect(await startProcessing(testEnv, library, dup, PAGE)).toBeNull();
    await drainQueue();
    expect(sameAddress("https://www.example.com/backpressure/")).toBe(
      sameAddress("https://example.com/backpressure?utm_source=feed#top"),
    );
    const groups = await duplicateGroups(env.DB, userId);
    expect(groups.map((g) => g.map((i) => i.id))).toContainEqual([kept, dup]);

    const { highlight, note } = await highlightPassage(
      cookie,
      dup,
      "tell a fast producer to wait",
      "The core idea",
    );
    const collection = (await (
      await call("/collections", {
        method: "POST",
        cookie,
        body: JSON.stringify({ name: "Systems" }),
      })
    ).json()) as { id: string };
    await call(`/collections/${collection.id}/items`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ itemId: dup }),
    });

    const actions = new LibrarianActions(env.DB, userId);
    const merged = await actions.mergeItems(dup, kept, "The same article saved twice.");
    if (!("ok" in merged)) throw new Error(merged.error);
    expect((await call(`/items/${dup}`, { cookie })).status).toBe(404);
    const after = await highlightsOf(cookie, kept);
    expect(after.highlights.map((h) => [h.id, h.quote, h.position !== null])).toEqual([
      [highlight.id, "tell a fast producer to wait", true],
    ]);
    expect(after.notes.map((n) => n.id)).toEqual([note?.id]);
    const members = async (itemId: string) =>
      (
        (await (await call(`/items/${itemId}/collections`, { cookie })).json()) as {
          collectionIds: string[];
        }
      ).collectionIds;
    expect(await members(kept)).toEqual([collection.id]);

    await undo(cookie, merged.activityId);
    expect((await call(`/items/${dup}`, { cookie })).status).toBe(200);
    expect((await highlightsOf(cookie, dup)).highlights.map((h) => h.id)).toEqual([highlight.id]);
    expect((await highlightsOf(cookie, kept)).highlights).toEqual([]);
    expect(await members(kept)).toEqual([]);
  });

  it("keeps the Encyclopedia whole: pages cite the kept item, the merged item's source page retires (#262)", async () => {
    const { id: userId, cookie } = await createUser();
    const kept = await saveOnly(cookie, "https://www.example.com/flow/", PAGE);
    const dup = await saveOnly(cookie, "https://example.com/flow?ref=x", PAGE);
    await drainQueue();
    const { note } = await highlightPassage(cookie, dup, "tell a fast producer to wait", "Valves");
    const pages = new EncyclopediaActions(env.DB, userId);
    const created = await pages.createPage({
      kind: "concept",
      title: "Flow control",
      summary: "Slowing a producer down.",
      body: `A slow consumer can tell a fast producer to wait [item:${dup}]. The owner calls it a valve [note:${note?.id}].`,
      reason: "test",
    });
    if ("error" in created) throw new Error(created.error);
    const untouched = await pages.createPage({
      kind: "concept",
      title: "Backpressure",
      summary: "Telling a producer to wait.",
      body: `Backpressure tells a fast producer to wait [item:${dup}].`,
      reason: "test",
    });
    if ("error" in untouched) throw new Error(untouched.error);
    const citedItem = () =>
      env.DB.prepare(
        "SELECT item_id FROM page_citations WHERE user_id = ? AND target_type = 'note' AND target_id = ? ORDER BY revision DESC",
      )
        .bind(userId, note?.id)
        .first<{ item_id: string }>();
    const source = await pages.pages.sourcePageOf(dup);
    expect(source?.status).toBe("active");

    const merged = await new LibrarianActions(env.DB, userId).mergeItems(dup, kept, "Twice.");
    if (!("ok" in merged)) throw new Error(merged.error);
    const page = await pages.pages.row(created.pageId);
    expect(page?.body).toContain(`[item:${kept}]`);
    expect(page?.body).not.toContain(dup);
    // The page can still be revised.
    expect(
      await pages.writeSection({
        pageId: created.pageId,
        heading: "Why",
        text: `Queues grow until memory runs out [item:${kept}].`,
        reason: "test",
      }),
    ).toMatchObject({ ok: true });
    expect((await pages.pages.row(source?.id ?? ""))?.status).toBe("retired");
    const indexed = () =>
      env.DB.prepare(
        "SELECT item_id FROM search_index WHERE user_id = ? AND kind = 'note' AND target_id = ?",
      )
        .bind(userId, note?.id)
        .first<{ item_id: string }>();
    expect((await indexed())?.item_id).toBe(kept);
    expect((await citedItem())?.item_id).toBe(kept);
    // The re-pointed page is a revision of the merge itself.
    const revision = await env.DB.prepare(
      "SELECT activity_id FROM page_revisions WHERE page_id = ? AND cause = 'merge'",
    )
      .bind(created.pageId)
      .first<{ activity_id: string }>();
    expect(revision?.activity_id).toBe(merged.activityId);

    await undo(cookie, merged.activityId);
    expect((await pages.pages.row(source?.id ?? ""))?.status).toBe("active");
    expect((await indexed())?.item_id).toBe(dup);
    // Undo puts a page not revised since and the note's citations back on the merged item (#262);
    // the page revised after the merge keeps its later revision, citing the kept item.
    expect((await pages.pages.row(untouched.pageId))?.body).toContain(`[item:${dup}]`);
    const revisedSince = (await pages.pages.row(created.pageId))?.body ?? "";
    expect(revisedSince).toContain("Queues grow until memory runs out");
    expect(revisedSince).toContain(`[item:${kept}]`);
    expect((await citedItem())?.item_id).toBe(dup);
  });

  it("refuses when a highlight is not in the kept item", async () => {
    const { id: userId, cookie } = await createUser();
    const kept = await saveAndProcess(
      cookie,
      "https://example.com/other",
      article("Other", ["A different article about tomatoes and gardens."]),
    );
    const dup = await saveAndProcess(cookie, "https://example.com/backpressure", PAGE);
    await highlightPassage(cookie, dup, "tell a fast producer to wait");
    const result = await new LibrarianActions(env.DB, userId).mergeItems(dup, kept, "Looks alike.");
    expect(result).toMatchObject({ error: expect.stringContaining("is not in the kept item") });
    expect((await call(`/items/${dup}`, { cookie })).status).toBe(200);
  });
});

describe("the link catalogue", () => {
  it("gains a type the Librarian adds, used by new links, and undo retires it", async () => {
    const { id: userId, cookie } = await createUser();
    const actions = new LibrarianActions(env.DB, userId);
    const added = await actions.addRelationType(
      "refines",
      "refines",
      "A narrows or sharpens B's claim without contradicting it",
      "Many recent links explain one passage as a narrower version of another.",
    );
    if (!("ok" in added)) throw new Error(added.error);
    expect((await activeRelationTypes(env.DB, userId)).map((t) => t.key)).toContain("refines");
    const listed = (await (await call("/relation-types", { cookie })).json()) as {
      relationTypes: unknown[];
    };
    const types = listed.relationTypes.map((t) => RelationType.parse(t));
    expect(types.find((t) => t.key === "refines")).toMatchObject({
      addedBy: "librarian",
      status: "active",
    });
    // Another user's catalogue is unchanged; the same name cannot be added twice.
    const other = await createUser();
    expect((await activeRelationTypes(env.DB, other.id)).map((t) => t.key)).not.toContain(
      "refines",
    );
    expect(
      await actions.addRelationType("sharpens", "Refines", "A sharpens B, again", "Dup."),
    ).toMatchObject({
      error: expect.any(String),
    });
    expect(await actions.addRelationType("Bad Key", "bad", "A is bad for B", "No.")).toMatchObject({
      error: expect.any(String),
    });

    await undo(cookie, added.activityId);
    expect((await activeRelationTypes(env.DB, userId)).map((t) => t.key)).not.toContain("refines");
  });
});
