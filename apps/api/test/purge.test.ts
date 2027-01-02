/**
 * Deleting for good finishes what it started (#826, decision 1516), a restore and the deleting of
 * a Collection tell the devices in the batch that makes the change (#827), and a capture's room
 * follows its picture (#828).
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { Collections } from "../src/collections";
import { Deletion, finishPurges, PURGE_LEFT_AFTER_MS } from "../src/deletion";
import { Library } from "../src/library";
import { createCapture } from "../src/media-captures";
import { ORPHAN_AFTER_MS, orphansAmong } from "../src/orphans";
import { useStoreBindings } from "../src/store/member-store";
import { memberEnv } from "../src/store/remote";
import { memberUpkeep, TICK_MS } from "../src/store/upkeep";
import { call, createUser, resetModels, testEnv, vectors } from "./helpers";
import { article, clearQueue, highlightPassage, saveAndProcess } from "./intelligence";
import { moveToStore } from "./store-copy";

beforeEach(() => {
  resetModels();
  clearQueue();
});

const PAGE = article("Salt marshes", [
  "Salt marshes slow the tide down and keep the mud that it carries with it.",
  "Redshanks nest in the longer grass, above the line that the spring tides reach.",
]);
const later = () => Date.now() + PURGE_LEFT_AFTER_MS + 1000;

async function deletedItem() {
  const user = await createUser();
  const id = await saveAndProcess(user.cookie, "https://example.com/salt-marshes", PAGE);
  const { highlight, note } = await highlightPassage(
    user.cookie,
    id,
    "Salt marshes slow the tide down",
    "As at home",
  );
  expect((await call(`/items/${id}`, { method: "DELETE", cookie: user.cookie })).status).toBe(204);
  return { ...user, item: id, highlight: highlight.id, note: note?.id as string };
}
type Deleted = Awaited<ReturnType<typeof deletedItem>>;

const purge = ({ cookie, item }: Deleted) =>
  call(`/items/${item}?permanently=true`, { method: "DELETE", cookie });

/** What is left of an item: its rows, its vectors and its files. */
async function left({ id, item, highlight }: Deleted) {
  const rows = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM items WHERE id = ?1) + (SELECT COUNT(*) FROM highlights WHERE item_id = ?1)
       + (SELECT COUNT(*) FROM contents WHERE item_id = ?1) AS n`,
  )
    .bind(item)
    .first<number>("n");
  const held = [...vectors.vectors.keys()].filter(
    (key) => key.endsWith(`:${item}`) || key.endsWith(`:${highlight}`),
  );
  const files = (await env.SNAPSHOTS.list({ prefix: `snapshots/${id}/${item}/` })).objects;
  return { rows: rows as number, vectors: held.length, files: files.length };
}
const NOTHING = { rows: 0, vectors: 0, files: 0 };

/** Meaning-based search is down until the test ends, or until the function it gives is called. */
function vectorsDown() {
  const { deleteByIds } = vectors;
  const up = () => {
    vectors.deleteByIds = deleteByIds;
  };
  vectors.deleteByIds = async () => {
    throw new Error("Vectorize is down");
  };
  onTestFinished(up);
  return up;
}

describe("deleting for good, when a part of it fails", () => {
  it("loses nothing that leads to what is left, and is finished by asking again", async () => {
    const it = await deletedItem();
    const before = await left(it);
    expect(Math.min(before.rows, before.vectors, before.files)).toBeGreaterThan(0);
    const up = vectorsDown();
    expect((await purge(it)).status).toBe(204);
    expect(await left(it)).toEqual(before);
    // It is on its way out: Deleted does not show it, and it does not come back.
    const shown = await (await call("/items?view=deleted", { cookie: it.cookie })).json();
    expect(shown).toMatchObject({ items: [] });
    const counts = await (await call("/shelves", { cookie: it.cookie })).json();
    expect(counts).toMatchObject({ all: 0, deleted: 0 });
    const restored = await call(`/items/${it.item}/restore`, { method: "POST", cookie: it.cookie });
    expect(restored.status).toBe(404);
    up();
    expect((await purge(it)).status).toBe(204);
    expect(await left(it)).toEqual(NOTHING);
  });

  it("is finished by the schedule once no request can be at work on it", async () => {
    const it = await deletedItem();
    const SNAPSHOTS = new Proxy(env.SNAPSHOTS, {
      get(target, key) {
        if (key === "list")
          return async () => {
            throw new Error("R2 is down");
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    expect(await new Deletion(env.DB, it.id).purge({ ...testEnv, SNAPSHOTS }, it.item)).toBe(
      "going",
    );
    expect((await left(it)).rows).toBeGreaterThan(0);
    await finishPurges(testEnv);
    expect((await left(it)).rows).toBeGreaterThan(0);
    // A library on its way into its store is left as it is.
    const store = (flag: string) =>
      env.DB.prepare("UPDATE users SET store = ? WHERE id = ?").bind(flag, it.id).run();
    await store("moving");
    await finishPurges(testEnv, later());
    expect((await left(it)).rows).toBeGreaterThan(0);
    await store("shared");
    expect((await finishPurges(testEnv, later())).purged).toBe(1);
    expect(await left(it)).toEqual(NOTHING);
    expect((await finishPurges(testEnv, later())).purged).toBe(0);
  });

  it("is finished behind more that cannot be than one run takes", async () => {
    const it = await deletedItem();
    const waiting = await createUser();
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET store = 'moving' WHERE id = ?").bind(waiting.id),
      env.DB.prepare("UPDATE items SET purging_at = 2 WHERE id = ?").bind(it.item),
      ...Array.from({ length: 25 }, (_, n) =>
        env.DB.prepare(
          "INSERT INTO items (id, user_id, url, status, deleted_at, purging_at, created_at, updated_at) VALUES (?, ?, ?, 'ready', 1, 1, 1, 1)",
        ).bind(`${waiting.id}-${n}`, waiting.id, `https://example.com/${waiting.id}/${n}`),
      ),
    ]);
    let purged = 0;
    for (let run = 0; run < 30 && !purged; run++) {
      const done = await finishPurges(testEnv, later());
      purged = done.purged;
      expect(done.left).toBe(26 - purged);
    }
    expect(await left(it)).toEqual(NOTHING);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM items WHERE user_id = ?").bind(waiting.id),
      env.DB.prepare("UPDATE users SET store = 'shared' WHERE id = ?").bind(waiting.id),
    ]);
  });
});

describe("deleting for good in a member's own store", () => {
  it("is finished by the store, which stays awake until it is", async () => {
    const it = await deletedItem();
    useStoreBindings(() => ({
      AI: testEnv.AI,
      VECTORS: testEnv.VECTORS,
      INGEST: testEnv.INGEST,
    }));
    onTestFinished(() => useStoreBindings(null));
    await moveToStore(it.id);
    const own = await memberEnv(testEnv, it.id);
    const rows = () =>
      own.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE id = ?")
        .bind(it.item)
        .first<number>("n");
    const up = vectorsDown();
    expect((await purge(it)).status).toBe(204);
    expect(await rows()).toBe(1);
    const at = later();
    expect(await memberUpkeep(own, it.id, at)).toBe(at + TICK_MS);
    expect(await rows()).toBe(1);
    up();
    await memberUpkeep(own, it.id, at);
    expect(await rows()).toBe(0);
    expect((await left(it)).vectors).toBe(0);
    expect((await left(it)).files).toBe(0);
  });
});

describe("a file no item leads to", () => {
  const file = (userId: string, item: string, ageMs: number) => ({
    key: `media/${userId}/${item}/original`,
    uploaded: new Date(Date.now() - ageMs),
  });
  const OLD = ORPHAN_AFTER_MS + 1000;
  const among = (userId: string, files: ReturnType<typeof file>[]) =>
    orphansAmong(testEnv, userId, files, Date.now()).then((found) => [...found]);

  it("is found once it is a day old, and no file of an item is", async () => {
    const { id, cookie } = await createUser();
    const item = await saveAndProcess(cookie, "https://example.com/has-files", PAGE);
    const lost = file(id, "gone", OLD);
    const page = { ...lost, key: `incoming/${id}/gone-too.html` };
    expect(
      await among(id, [file(id, item, OLD), lost, page, file(id, "just-saved", 1000)]),
    ).toEqual([lost.key, page.key]);
    // One in Deleted still has its files.
    await call(`/items/${item}`, { method: "DELETE", cookie });
    expect(await among(id, [file(id, item, OLD)])).toEqual([]);
  });

  it("is left where the library itself looks lost", async () => {
    const { id, cookie } = await createUser();
    // No item at all: its files may be all that is left.
    expect(await among(id, [file(id, "gone", OLD)])).toEqual([]);
    const item = await saveAndProcess(cookie, "https://example.com/the-one-left", PAGE);
    const many = Array.from({ length: 11 }, (_, n) => file(id, `gone-${n}`, OLD));
    expect(await among(id, [file(id, item, OLD), ...many])).toEqual([]);
  });

  it("is looked for where the library lives, and not while it moves", async () => {
    const { id, cookie } = await createUser();
    const item = await saveAndProcess(cookie, "https://example.com/moved-with-files", PAGE);
    const files = [file(id, item, OLD), file(id, "gone", OLD)];
    await env.DB.prepare("UPDATE users SET store = 'moving' WHERE id = ?").bind(id).run();
    expect(await among(id, files)).toEqual([]);
    await env.DB.prepare("UPDATE users SET store = 'shared' WHERE id = ?").bind(id).run();
    useStoreBindings(() => ({
      AI: testEnv.AI,
      VECTORS: testEnv.VECTORS,
      INGEST: testEnv.INGEST,
    }));
    onTestFinished(() => useStoreBindings(null));
    await moveToStore(id);
    // The rows the move left behind in the database say nothing any more.
    const own = (await memberEnv(testEnv, id)).DB;
    expect(
      await own.prepare("SELECT id FROM items WHERE user_id = ?").bind(id).all(),
    ).toMatchObject({ results: [{ id: item }] });
    expect(await among(id, files)).toEqual([files[1]?.key]);
  });
});

/** The database, telling the size of each batch, which fails when it is told to. */
function batches(fail = false) {
  const sizes: number[] = [];
  const db = new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          sizes.push(statements.length);
          if (fail) throw new Error("D1 is unavailable");
          return target.batch(statements);
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db, sizes };
}

describe("the change log", () => {
  it("names what a restore brought back, in the batch that brings it", async () => {
    const it = await deletedItem();
    const cursor = async () =>
      (await env.DB.prepare("SELECT MAX(cursor) AS at FROM changes WHERE user_id = ?")
        .bind(it.id)
        .first<number>("at")) as number;
    const from = await cursor();
    const broken = batches(true);
    await expect(new Deletion(broken.db, it.id).restore(it.item)).rejects.toThrow("unavailable");
    expect(await cursor()).toBe(from);

    const { db, sizes } = batches();
    const item = await new Deletion(db, it.id).restore(it.item);
    expect(sizes).toHaveLength(1);
    const { results } = await env.DB.prepare(
      "SELECT entity, entity_id AS id, op, fields FROM changes WHERE user_id = ? AND cursor > ? ORDER BY cursor",
    )
      .bind(it.id, from)
      .all<{ entity: string; id: string; op: string; fields: string }>();
    expect(results.map(({ entity, id, op }) => [entity, id, op])).toEqual([
      ["item", it.item, "upsert"],
      ["highlight", it.highlight, "upsert"],
      ["note", it.note, "upsert"],
    ]);
    const { id: _, ...fields } = item as unknown as Record<string, unknown>;
    expect(JSON.parse(results[0]?.fields ?? "")).toMatchObject({
      title: fields.title,
      updatedAt: fields.updatedAt,
    });
    expect(JSON.parse(results[1]?.fields ?? "")).toMatchObject({
      itemId: it.item,
      quote: "Salt marshes slow the tide down",
      mediaKey: null,
    });
    expect(JSON.parse(results[2]?.fields ?? "")).toMatchObject({ body: "As at home" });
  });

  it("costs the deleting of a Collection as many statements, whatever its size", async () => {
    const { id, cookie } = await createUser();
    const items = [];
    for (const name of ["one", "two", "three"])
      items.push(await saveAndProcess(cookie, `https://example.com/in-collection-${name}`, PAGE));
    const sizes = [];
    for (const held of [items.slice(0, 1), items]) {
      const { collection } = await new Collections(env.DB, id).create(`Holds ${held.length}`);
      for (const itemId of held)
        await call(`/collections/${collection.id}/items`, {
          method: "POST",
          cookie,
          body: JSON.stringify({ itemId }),
        });
      const counted = batches();
      expect(await new Collections(counted.db, id).remove(collection.id)).toBe(true);
      sizes.push(counted.sizes);
      const { results } = await env.DB.prepare(
        `SELECT c.op FROM changes c JOIN collection_items m ON m.id = c.entity_id
         WHERE c.user_id = ? AND m.collection_id = ? AND c.entity = 'collection_item' AND c.op = 'delete'
           AND m.deleted_at IS NOT NULL`,
      )
        .bind(id, collection.id)
        .all();
      expect(results).toHaveLength(held.length);
    }
    expect(sizes[0]).toEqual(sizes[1]);
  });
});

describe("the room a capture takes", () => {
  const request = {
    kind: "image" as const,
    source: "https://example.com/img/marsh.png",
    image: {
      mediaType: "image/png" as const,
      data: btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4)),
    },
  };
  const stored = async (userId: string) =>
    (await env.DB.prepare(
      "SELECT measured_bytes + delta_bytes AS n FROM member_storage WHERE user_id = ?",
    )
      .bind(userId)
      .first<number>("n")) ?? 0;

  it("is given back when it is deleted, and was never taken when it was not kept", async () => {
    const { id, cookie } = await createUser();
    const item = await saveAndProcess(
      cookie,
      "https://example.com/marsh-picture",
      PAGE.replace("</article>", '<img src="/img/marsh.png" alt="A marsh"></article>'),
    );
    const before = await stored(id);
    const captures = async () =>
      (await env.SNAPSHOTS.list({ prefix: `captures/${id}/${item}/` })).objects.length;

    const { db } = batches(true);
    await expect(
      createCapture({ ...testEnv, DB: db }, new Library(env.DB, id), item, request as never),
    ).rejects.toThrow("unavailable");
    expect(await captures()).toBe(0);
    expect(await stored(id)).toBe(before);

    const { highlight } = await createCapture(
      testEnv,
      new Library(env.DB, id),
      item,
      request as never,
    );
    expect(await captures()).toBe(1);
    expect(await stored(id)).toBe(before + 12);
    await call(`/highlights/${highlight.id}`, { method: "DELETE", cookie });
    expect(await captures()).toBe(0);
    expect(await stored(id)).toBe(before);
  });
});
