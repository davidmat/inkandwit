import { type Change, ChangePage, type Item, SaveResponse } from "@library/schema";
import { describe, expect, it } from "vitest";
import { ARTICLE, call, createUser, drainQueue, queued } from "./helpers";

/** What a syncing client does: pull pages from cursor zero and apply each change per field. */
async function replay(cookie: string, pageSize: number) {
  const state = new Map<string, Record<string, unknown>>();
  let cursor = 0;
  const seen: Change[] = [];
  for (;;) {
    const page = ChangePage.parse(
      await (await call(`/changes?cursor=${cursor}&limit=${pageSize}`, { cookie })).json(),
    );
    for (const change of page.changes) {
      seen.push(change);
      const key = `${change.entity}:${change.id}`;
      if (change.op === "delete") state.delete(key);
      else state.set(key, { ...state.get(key), ...change.fields });
    }
    cursor = page.cursor;
    if (!page.more) break;
  }
  return { state, seen, cursor };
}

describe("change log", () => {
  it("lets a client rebuild every item from cursor zero", async () => {
    const { cookie } = await createUser();
    queued.length = 0;
    for (const path of ["a", "b", "c"]) {
      await call("/items", {
        method: "POST",
        cookie,
        body: JSON.stringify({ url: `https://example.com/${path}`, html: ARTICLE }),
      });
    }
    await drainQueue();
    // One more item that is still waiting for its snapshot.
    const pending = SaveResponse.parse(
      await (
        await call("/items", {
          method: "POST",
          cookie,
          body: JSON.stringify({ url: "https://example.com/d" }),
        })
      ).json(),
    );

    const { state, seen } = await replay(cookie, 2); // small pages exercise paging
    const cursors = seen.map((c) => c.cursor);
    expect(cursors).toEqual([...cursors].sort((a, b) => a - b));
    expect(new Set(cursors).size).toBe(cursors.length);

    const { items } = (await (await call("/items", { cookie })).json()) as { items: Item[] };
    expect(items).toHaveLength(4);
    for (const item of items) {
      const { id, ...fields } = item;
      expect(state.get(`item:${id}`), item.url).toEqual(fields);
    }
    expect(state.get(`item:${pending.id}`)).toMatchObject({ status: "queued" });

    // Every snapshot and content row also arrived through the log.
    const kinds = [...state.keys()].map((key) => key.split(":")[0]);
    expect(kinds.filter((k) => k === "snapshot")).toHaveLength(3);
    expect(kinds.filter((k) => k === "content")).toHaveLength(3);
    for (const [key, fields] of state) {
      if (key.startsWith("content:"))
        expect(fields).toMatchObject({ extractor: { name: "defuddle" } });
    }
  });

  it("returns only changes after the cursor", async () => {
    const { cookie } = await createUser();
    queued.length = 0;
    await call("/items", {
      method: "POST",
      cookie,
      body: JSON.stringify({ url: "https://example.com/first" }),
    });
    const { cursor } = await replay(cookie, 100);
    await call("/items", {
      method: "POST",
      cookie,
      body: JSON.stringify({ url: "https://example.com/second" }),
    });
    const page = ChangePage.parse(
      await (await call(`/changes?cursor=${cursor}`, { cookie })).json(),
    );
    // The item, and its source page in the Encyclopedia (decision 214).
    expect(page.changes.map((c) => c.entity).sort()).toEqual(["item", "page"]);
    expect(page.changes.find((c) => c.entity === "item")?.fields).toMatchObject({
      url: "https://example.com/second",
    });
  });

  it("writes a change row in the same transaction as every mutation of a synced table", async () => {
    // Guard against new write paths that skip the log: each statement that changes a synced table
    // must sit in a batch with a changeRow().
    const sources: Record<string, string> = import.meta.glob(
      // The migrations as text are no source of the app.
      ["../src/**/*.ts", "!../src/store/schema.gen.ts"],
      {
        query: "?raw",
        import: "default",
        eager: true,
      },
    );
    expect(Object.keys(sources).length).toBeGreaterThan(3);
    for (const [file, text] of Object.entries(sources)) {
      const writes =
        text.match(
          /(INSERT INTO|UPDATE) (items|snapshots|contents|highlights|notes|collections|collection_items|renditions|tags|item_tags|topics|item_topics|links|concept_pages|pages|page_kinds|page_links|page_comments|activities|cards|acquisitions|memberships|interests|owner_memories)\b/g,
        ) ?? [];
      // Server-side columns no client syncs: the Collection chips' order, who set an item's
      // queue flag and type, when upkeep last checked a page, which changes card reported an
      // activity, an Acquisition's claim while it is being accepted (issue #88), how many
      // vectors an item's text has (decision 1855), and when the Librarian was last asked about a
      // comment (decision 1836), which is read with its page.
      const serverOnly =
        text.match(
          /UPDATE (items|collections|pages|activities|acquisitions|page_comments) SET (used_at|type_settled|queued_by|checked_at|card_id|claimed_at|passages|rested_at|tried_at = \?, tries) = [^,]*? WHERE/g,
        ) ?? [];
      // Changes no row: where it finds one it breaks its batch, NULL being refused there
      // (`contentUnchanged` and `placesUnchanged` in library.ts, `topicsKnown` in enrichment.ts).
      const checks = text.match(/UPDATE (contents SET blocks|items SET url) = NULL WHERE/g) ?? [];
      if (writes.length === 0) continue;
      expect(file).toMatch(
        /(library|highlights|collections|enrichment|connect|knowledge|media|documents|librarian|activity|bulletin|cards|membership|deletion|retention|captures|touch|memories|passages|x-compliance|encyclopedia\/\w+)\.ts$/,
      );
      // `changeRowRead` records a row that was changed in SQL, read in the same batch, and a
      // sweep over many rows writes their change rows in SQL too.
      expect(
        text.match(/changeRow(Read)?\(|INSERT INTO changes/g)?.length ?? 0,
        file,
      ).toBeGreaterThanOrEqual(writes.length - serverOnly.length - checks.length);
    }
  });
});
