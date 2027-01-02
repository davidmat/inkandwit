import { env } from "cloudflare:test";
import {
  Collection,
  CollectionDetail,
  CollectionList,
  ItemCollections,
  SaveResponse,
} from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { Collections } from "../src/collections";
import { call, createUser, queued } from "./helpers";

beforeEach(() => {
  queued.length = 0;
});

const json = (body: unknown) => ({ body: JSON.stringify(body) });

async function save(cookie: string, url: string) {
  const response = await call("/items", { method: "POST", cookie, ...json({ url }) });
  return SaveResponse.parse(await response.json()).id;
}

async function create(cookie: string, name: string) {
  const response = await call("/collections", { method: "POST", cookie, ...json({ name }) });
  return Collection.parse(await response.json());
}

describe("Collections end to end", () => {
  it("create, add, browse, remove an item, rename, flag not for publication, delete", async () => {
    const { cookie } = await createUser();
    const a = await save(cookie, "https://example.com/a");
    const b = await save(cookie, "https://example.com/b");
    const reading = await create(cookie, "Reading group");

    // Add (twice: the second changes nothing).
    for (const itemId of [a, b, a]) {
      const added = await call(`/collections/${reading.id}/items`, {
        method: "POST",
        cookie,
        ...json({ itemId }),
      });
      expect(added.status).toBe(204);
    }
    let detail = CollectionDetail.parse(
      await (await call(`/collections/${reading.id}`, { cookie })).json(),
    );
    expect(detail.items.map((i) => i.id)).toEqual([b, a]);

    // Remove one item: it leaves the Collection but stays in the library.
    expect(
      (await call(`/collections/${reading.id}/items/${a}`, { method: "DELETE", cookie })).status,
    ).toBe(204);
    expect(
      (await call(`/collections/${reading.id}/items/${a}`, { method: "DELETE", cookie })).status,
    ).toBe(404);
    detail = CollectionDetail.parse(
      await (await call(`/collections/${reading.id}`, { cookie })).json(),
    );
    expect(detail.items.map((i) => i.id)).toEqual([b]);
    expect((await call(`/items/${a}`, { cookie })).status).toBe(200);

    // Rename and mark not for publication.
    const patched = await call(`/collections/${reading.id}`, {
      method: "PATCH",
      cookie,
      ...json({ name: "Work reading", notForPublication: true }),
    });
    expect(Collection.parse(await patched.json())).toMatchObject({
      name: "Work reading",
      notForPublication: true,
    });
    const list = CollectionList.parse(await (await call("/collections", { cookie })).json());
    expect(list.collections).toEqual([
      expect.objectContaining({ id: reading.id, notForPublication: true }),
    ]);

    // A name another Collection has is refused.
    await create(cookie, "Other");
    expect(
      (
        await call(`/collections/${reading.id}`, {
          method: "PATCH",
          cookie,
          ...json({ name: "other" }),
        })
      ).status,
    ).toBe(409);

    // Delete: the Collection goes, its items stay, and they are no longer in it.
    expect((await call(`/collections/${reading.id}`, { method: "DELETE", cookie })).status).toBe(
      204,
    );
    expect((await call(`/collections/${reading.id}`, { cookie })).status).toBe(404);
    const memberships = ItemCollections.parse(
      await (await call(`/items/${b}/collections`, { cookie })).json(),
    );
    expect(memberships.collectionIds).toEqual([]);
    expect((await call(`/items/${b}`, { cookie })).status).toBe(200);
  });

  it("marks an item not for publication", async () => {
    const { cookie } = await createUser();
    const a = await save(cookie, "https://example.com/a");
    const response = await call(`/items/${a}`, {
      method: "PATCH",
      cookie,
      ...json({ notForPublication: true }),
    });
    expect(await response.json()).toMatchObject({ notForPublication: true });
    expect(await (await call(`/items/${a}`, { cookie })).json()).toMatchObject({
      notForPublication: true,
    });
  });

  it("says how many items each Collection holds, those in Deleted not counted (#389)", async () => {
    const { cookie } = await createUser();
    const [a, b, c] = [
      await save(cookie, "https://example.com/count-a"),
      await save(cookie, "https://example.com/count-b"),
      await save(cookie, "https://example.com/count-c"),
    ];
    const full = await create(cookie, "Counted");
    await create(cookie, "Counted, empty");
    for (const itemId of [a, b, c])
      await call(`/collections/${full.id}/items`, { method: "POST", cookie, ...json({ itemId }) });
    const counts = async () => {
      const list = CollectionList.parse(await (await call("/collections", { cookie })).json());
      return Object.fromEntries(list.collections.map((each) => [each.name, each.itemCount]));
    };
    expect(await counts()).toEqual({ Counted: 3, "Counted, empty": 0 });

    // One leaves the Collection and one goes to Deleted: the page shows one row, and so does the count.
    await call(`/collections/${full.id}/items/${a}`, { method: "DELETE", cookie });
    expect((await call(`/items/${b}`, { method: "DELETE", cookie })).status).toBe(204);
    expect(await counts()).toEqual({ Counted: 1, "Counted, empty": 0 });
    const detail = CollectionDetail.parse(
      await (await call(`/collections/${full.id}`, { cookie })).json(),
    );
    expect(detail.items.map((i) => i.id)).toEqual([c]);

    // Another member's Collection of the same name is counted by itself.
    const other = await createUser("Counting too");
    await create(other.cookie, "Counted");
    const theirs = CollectionList.parse(
      await (await call("/collections", { cookie: other.cookie })).json(),
    );
    expect(theirs.collections.map((each) => each.itemCount)).toEqual([0]);
  });

  it("counts only for the page that shows the number: a save and a tool get the plain list (#389)", async () => {
    const { id, cookie } = await createUser();
    const item = await save(cookie, "https://example.com/plain-list");
    const first = await create(cookie, "Plain, first");
    const second = await create(cookie, "Plain, second");
    await call(`/collections/${second.id}/items`, {
      method: "POST",
      cookie,
      ...json({ itemId: item }),
    });
    const collections = new Collections(env.DB, id);
    const [plain, counted] = [await collections.list(), await collections.listWithCounts()];
    // The same Collections in the same order, and the count only where it was asked for.
    expect(plain.map((each) => each.id)).toEqual(counted.map((each) => each.id));
    expect(new Set(plain.map((each) => each.id))).toEqual(new Set([first.id, second.id]));
    for (const each of plain) expect(each).not.toHaveProperty("itemCount");
    expect(Object.fromEntries(counted.map((each) => [each.name, each.itemCount]))).toEqual({
      "Plain, first": 0,
      "Plain, second": 1,
    });
  });

  it("keeps other users out", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const collection = await create(alice.cookie, "Private");
    const bobsItem = await save(bob.cookie, "https://example.com/b");
    expect((await call(`/collections/${collection.id}`, { cookie: bob.cookie })).status).toBe(404);
    expect(
      (
        await call(`/collections/${collection.id}/items`, {
          method: "POST",
          cookie: bob.cookie,
          ...json({ itemId: bobsItem }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(`/collections/${collection.id}`, {
          method: "PATCH",
          cookie: bob.cookie,
          ...json({ notForPublication: true }),
        })
      ).status,
    ).toBe(404);
    expect(
      (await call(`/collections/${collection.id}`, { method: "DELETE", cookie: bob.cookie }))
        .status,
    ).toBe(404);
  });
});

describe("suggested Collections (decision 200)", () => {
  const add = (cookie: string, collectionId: string, itemId: string) =>
    call(`/collections/${collectionId}/items`, { method: "POST", cookie, ...json({ itemId }) });

  it("suggest by shared Topics, by site and by name, never one holding the item", async () => {
    const { id: userId, cookie } = await createUser();
    const rustBook = await create(cookie, "Rust reading");
    for (const path of ["ch1", "ch2"])
      await add(cookie, rustBook.id, await save(cookie, `https://doc.rust-lang.org/book/${path}`));
    const ownership = await create(cookie, "Ownership essays");
    const memory = await create(cookie, "Memory");
    const tagged = await save(cookie, "https://example.org/gc");
    await add(cookie, memory.id, tagged);
    await create(cookie, "Gardening");

    const item = await save(cookie, "https://doc.rust-lang.org/book/ch4");
    // The new item and the Memory Collection's item share a Topic.
    const at = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO topics (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'Memory management', ?, ?)",
      ).bind(`t-${userId}`, userId, at, at),
      ...[item, tagged].map((itemId) =>
        env.DB.prepare(
          "INSERT INTO item_topics (id, user_id, item_id, topic_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).bind(`it-${itemId}`, userId, itemId, `t-${userId}`, at, at),
      ),
    ]);

    const ask = async (query: string) =>
      CollectionList.parse(await (await call(`/collections?${query}`, { cookie })).json());
    const title = encodeURIComponent("Understanding Ownership");
    const list = await ask(`for=${item}&title=${title}`);
    expect(list.suggested).toEqual([ownership.id, memory.id, rustBook.id]);
    expect(list.collections).toHaveLength(4);
    // Without an item there are no suggestions; once the item is in one, that one is not offered.
    expect((await ask("")).suggested).toEqual([]);
    await add(cookie, ownership.id, item);
    expect((await ask(`for=${item}&title=${title}`)).suggested).toEqual([memory.id, rustBook.id]);
  });
});

describe("a removed Collection comes back (#876)", () => {
  const restore = (cookie: string, id: string) =>
    call(`/collections/${id}/restore`, { method: "POST", cookie });
  const itemsOf = async (cookie: string, id: string) =>
    CollectionDetail.parse(await (await call(`/collections/${id}`, { cookie })).json()).items.map(
      (item) => item.id,
    );

  it("with the items it held when it was removed, and none taken out before", async () => {
    const { id: userId, cookie } = await createUser();
    const talk = await create(cookie, "Talk: calm software");
    const [a, b, c] = [
      await save(cookie, "https://example.com/one"),
      await save(cookie, "https://example.com/two"),
      await save(cookie, "https://example.com/three"),
    ];
    for (const itemId of [a, b, c])
      await call(`/collections/${talk.id}/items`, { method: "POST", cookie, ...json({ itemId }) });
    await call(`/collections/${talk.id}/items/${b}`, { method: "DELETE", cookie });
    await new Promise((resolve) => setTimeout(resolve, 2));
    const held = await itemsOf(cookie, talk.id);
    await call(`/collections/${talk.id}`, { method: "DELETE", cookie });

    const response = await restore(cookie, talk.id);
    expect(response.status).toBe(200);
    expect(Collection.parse(await response.json()).name).toBe("Talk: calm software");
    expect(await itemsOf(cookie, talk.id)).toEqual(held);
    expect(held).toHaveLength(2);
    // A device that follows the change log has them again too: the last change of each is no
    // delete.
    const { results } = await env.DB.prepare(
      `SELECT entity, op, fields FROM changes WHERE user_id = ? AND entity IN ('collection', 'collection_item')
       ORDER BY cursor DESC LIMIT 3`,
    )
      .bind(userId)
      .all<{ entity: string; op: string; fields: string }>();
    expect(results.map((row) => `${row.entity} ${row.op}`).sort()).toEqual([
      "collection upsert",
      "collection_item upsert",
      "collection_item upsert",
    ]);
    expect(
      results
        .filter((row) => row.entity === "collection_item")
        .map((row) => JSON.parse(row.fields).itemId)
        .sort(),
    ).toEqual([a, c].sort());
    // Pressed twice: there is nothing removed any more.
    expect((await restore(cookie, talk.id)).status).toBe(404);
  });

  it("not under a name another Collection took since, and not for another member", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const first = await create(alice.cookie, "Later");
    await call(`/collections/${first.id}`, { method: "DELETE", cookie: alice.cookie });
    expect((await restore(bob.cookie, first.id)).status).toBe(404);
    await create(alice.cookie, "later");
    const taken = await restore(alice.cookie, first.id);
    expect(taken.status).toBe(409);
    expect(await taken.json()).toEqual({ error: "another Collection has that name" });
  });
});
