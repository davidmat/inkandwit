import { env } from "cloudflare:test";
import { type Collection, type Item, type ItemUpdate, type Note, SyncPage } from "@library/schema";
import { describe, expect, it } from "vitest";
import { Collections } from "../src/collections";
import { deleteItem } from "../src/encyclopedia/items";
import { Highlights } from "../src/highlights";
import { Library } from "../src/library";
import { LOG_PAGE, madeAt, WHOLE_PAGE } from "../src/sync";
import { call, createUser } from "./helpers";

const HOUR = 3600_000;

async function page(cookie: string, cursor?: string): Promise<SyncPage> {
  const query = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  const response = await call(`/sync${query}`, { cookie });
  expect(response.status).toBe(200);
  return SyncPage.parse(await response.json());
}

/** A phone: what it holds after it applied each page it was given. */
class Phone {
  items = new Map<string, SyncPage["items"][number]>();
  highlights = new Map<string, SyncPage["highlights"][number]>();
  notes = new Map<string, SyncPage["notes"][number]>();
  collections = new Map<string, SyncPage["collections"][number]>();
  filed = new Map<string, SyncPage["collectionItems"][number]>();
  sources = new Map<string, SyncPage["sources"][number]>();
  entries = new Map<string, SyncPage["entries"][number]>();
  texts = new Map<string, number>();
  cursor: string | undefined;

  constructor(readonly cookie: string) {}

  apply(page: SyncPage) {
    for (const item of page.items) this.items.set(item.id, item);
    for (const highlight of page.highlights) this.highlights.set(highlight.id, highlight);
    for (const note of page.notes) this.notes.set(note.id, note);
    for (const collection of page.collections) this.collections.set(collection.id, collection);
    for (const filed of page.collectionItems) this.filed.set(filed.id, filed);
    for (const source of page.sources) this.sources.set(source.id, source);
    for (const entry of page.entries) this.entries.set(entry.id, entry);
    for (const text of page.texts) this.texts.set(text.itemId, text.updatedAt);
    for (const { entity, id } of page.gone)
      ({
        item: this.items,
        highlight: this.highlights,
        note: this.notes,
        collection: this.collections,
        collection_item: this.filed,
        source: this.sources,
        entry: this.entries,
      })[entity].delete(id);
    this.cursor = page.cursor;
  }

  async sync() {
    for (let more = true; more; ) {
      const next = await page(this.cookie, this.cursor);
      this.apply(next);
      more = next.more;
    }
  }
}

async function readyItem(library: Library, name: string) {
  const item = await library.createItem(`https://example.com/${name}/${crypto.randomUUID()}`);
  await library.recordContent(item.id, {
    blocks: [{ type: "paragraph", content: [{ text: "A sentence to mark." }] }],
    extractor: { name: "test", version: "1" },
    quality: 1,
    trace: [],
    title: name,
    author: null,
    language: "en",
  });
  return item.id;
}

const mark = (highlights: Highlights, itemId: string, note?: string) =>
  highlights.create(
    itemId,
    { quote: "sentence", prefix: "A ", suffix: " to", position: { start: 2, end: 10 } },
    note,
  );

const send = (cookie: string, method: string, path: string, body?: unknown, age?: number) =>
  call(path, {
    method,
    cookie,
    headers: age === undefined ? {} : { "Change-Age": String(age) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

describe("GET /sync (decision 1105)", () => {
  it("gives a new phone the whole library, and then only what changed", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const highlights = new Highlights(env.DB, user.id);
    const [kept, moved, deleted] = [
      await readyItem(library, "kept"),
      await readyItem(library, "moved"),
      await readyItem(library, "deleted"),
    ];
    const { highlight, note } = await mark(highlights, kept, "Mine");
    const lost = await mark(highlights, deleted);

    const phone = new Phone(user.cookie);
    const first = await page(user.cookie);
    expect([first.first, first.last, first.more]).toEqual([true, false, true]);
    await phone.sync();
    expect([...phone.items.keys()].sort()).toEqual([kept, moved, deleted].sort());
    expect(phone.items.get(kept)).toEqual(await library.getItem(kept));
    expect(phone.highlights.get(highlight.id)).toEqual(highlight);
    expect(phone.notes.get(note?.id as string)).toEqual(note);
    expect(phone.texts.size).toBe(3);

    const still = await page(user.cookie, phone.cursor);
    expect(still).toEqual({
      items: [],
      texts: [],
      highlights: [],
      notes: [],
      collections: [],
      collectionItems: [],
      sources: [],
      entries: [],
      gone: [],
      first: false,
      last: false,
      cursor: phone.cursor,
      more: false,
    });

    await library.moveToShelf(moved, "done");
    await deleteItem(env.DB, user.id, deleted);
    const changed = await page(user.cookie, phone.cursor);
    expect(changed.items.map((item) => [item.id, item.shelf])).toEqual([[moved, "done"]]);
    expect(changed.gone).toEqual(
      expect.arrayContaining([
        { entity: "item", id: deleted },
        { entity: "highlight", id: lost.highlight.id },
      ]),
    );
    // Read twice, a page says the same and leaves the phone as it was.
    phone.apply(changed);
    phone.apply(await page(user.cookie, `log.${phone.cursor?.split(".")[1]}`));
    phone.apply(changed);
    expect([...phone.items.keys()].sort()).toEqual([kept, moved].sort());
    expect(phone.highlights.has(lost.highlight.id)).toBe(false);

    await call(`/items/${deleted}/restore`, { method: "POST", cookie: user.cookie });
    await phone.sync();
    expect(phone.items.has(deleted)).toBe(true);
    expect(phone.highlights.has(lost.highlight.id)).toBe(true);
  });

  it("goes through a library and a log of more than one page, and misses nothing between", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    // Many saved in one moment, as an import does: the place in the list is the time and the id.
    const at = Date.now() - HOUR;
    await env.DB.prepare(
      `INSERT INTO items (id, user_id, type, url, status, shelf, shelf_changed_at, touched_at, created_at, updated_at)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?3)
       SELECT ?1 || '-' || i, ?1, 'article', 'https://example.com/' || i, 'ready', 'reading', ?2, ?2, ?2, ?2 FROM n`,
    )
      .bind(user.id, at, WHOLE_PAGE + 40)
      .run();
    const phone = new Phone(user.cookie);
    phone.apply(await page(user.cookie));
    expect(phone.items.size).toBe(WHOLE_PAGE);
    // While the first reading goes on: a save, a move of what was read, and one of what was not.
    const saved = await library.createItem("https://example.com/meanwhile");
    const read = [...phone.items.keys()][0] as string;
    await library.moveToShelf(read, "stacks");
    await deleteItem(env.DB, user.id, [...phone.items.keys()][1] as string);
    await phone.sync();
    expect(phone.items.size).toBe(WHOLE_PAGE + 40);
    expect(phone.items.has(saved.id)).toBe(true);
    expect(phone.items.get(read)?.shelf).toBe("stacks");

    await env.DB.prepare(
      `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
       SELECT ?1, 'card', 'c' || i, 'upsert', '{}', 1 FROM n`,
    )
      .bind(user.id, LOG_PAGE + 5)
      .run();
    await library.moveToShelf(read, "done");
    const next = await page(user.cookie, phone.cursor);
    expect(next.more).toBe(true);
    phone.apply(next);
    await phone.sync();
    expect(phone.items.get(read)?.shelf).toBe("done");
  });

  it("says when a text was written again, and begins again on a cursor it does not know", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const id = await readyItem(library, "again");
    const phone = new Phone(user.cookie);
    await phone.sync();
    await env.DB.prepare("UPDATE contents SET updated_at = 5 WHERE item_id = ?").bind(id).run();
    await env.DB.prepare(
      "INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at) VALUES (?, 'content', ?, 'upsert', '{}', 5)",
    )
      .bind(user.id, id)
      .run();
    await phone.sync();
    expect(phone.texts.get(id)).toBe(5);
    for (const cursor of ["12", "log.x", "whole.1.card.5.a", "store:7"])
      expect((await page(user.cookie, cursor)).first).toBe(true);
  });

  it("gives the Collections and what is in them, and says what left them (decision 1580)", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const collections = new Collections(env.DB, user.id);
    const [a, b] = [await readyItem(library, "a"), await readyItem(library, "b")];
    const { collection } = await collections.create("Talks");
    await collections.addItem(collection.id, a);
    await collections.addItem(collection.id, b);

    const phone = new Phone(user.cookie);
    await phone.sync();
    expect([...phone.collections.values()]).toEqual([collection]);
    const inIt = () => [...phone.filed.values()].map((filed) => filed.itemId).sort();
    expect(inIt()).toEqual([a, b].sort());
    expect([...phone.filed.values()].every((f) => f.collectionId === collection.id)).toBe(true);

    await collections.removeItem(collection.id, a);
    await collections.update(collection.id, { name: "Talks I gave" });
    await phone.sync();
    expect(phone.collections.get(collection.id)?.name).toBe("Talks I gave");
    expect(inIt()).toEqual([b]);

    await collections.remove(collection.id);
    await phone.sync();
    expect([phone.collections.size, phone.filed.size]).toEqual([0, 0]);
  });

  it("holds nothing of another member, whatever cursor is asked", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const id = await readyItem(new Library(env.DB, alice.id), "private");
    await mark(new Highlights(env.DB, alice.id), id, "Hers");
    const hers = new Collections(env.DB, alice.id);
    await hers.addItem((await hers.create("Hers")).collection.id, id);
    const theirs = await page(alice.cookie);
    for (const cursor of [
      undefined,
      "log.0",
      theirs.cursor,
      "whole.0.item.9007199254740991.",
      "whole.0.collection.9007199254740991.",
      "whole.0.collection_item.9007199254740991.",
    ]) {
      const answer = await page(bob.cookie, cursor);
      expect([answer.items, answer.texts, answer.highlights, answer.notes, answer.gone]).toEqual([
        [],
        [],
        [],
        [],
        [],
      ]);
      expect([answer.collections, answer.collectionItems]).toEqual([[], []]);
    }
  });
});

describe("the last write of a field wins, by when it was made (decision 1106)", () => {
  it("a move made offline does not undo a later one, and undoes an earlier one", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const id = await readyItem(library, "move");
    await library.moveToShelf(id, "done");
    const late = await send(user.cookie, "PUT", `/items/${id}/shelf`, { shelf: "stacks" }, HOUR);
    expect(((await late.json()) as Item).shelf).toBe("done");
    expect((await library.getItem(id))?.shelf).toBe("done");

    // Two phones offline: the earlier move arrives first, and the later one is still the later one.
    await env.DB.prepare("UPDATE items SET shelf_changed_at = 1 WHERE id = ?").bind(id).run();
    await send(user.cookie, "PUT", `/items/${id}/shelf`, { shelf: "stacks" }, 2 * HOUR);
    await send(user.cookie, "PUT", `/items/${id}/shelf`, { shelf: "reference" }, HOUR);
    expect((await library.getItem(id))?.shelf).toBe("reference");
    await send(user.cookie, "PUT", `/items/${id}/shelf`, { shelf: "stacks" }, 2 * HOUR);
    expect((await library.getItem(id))?.shelf).toBe("reference");
  });

  it("a member's move stands over one the app made meanwhile", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const id = await readyItem(library, "aged");
    await env.DB.batch(library.shelfStatements(id, "stacks", "system", Date.now()));
    await send(user.cookie, "PUT", `/items/${id}/shelf`, { shelf: "done" }, HOUR);
    expect((await library.getItem(id))?.shelf).toBe("done");
  });

  it("a place in a text sent late does not undo a later one", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const id = await readyItem(library, "place");
    const place = (offset: number, age: number) =>
      send(user.cookie, "PUT", `/items/${id}/progress`, { offset, fraction: offset / 100 }, age);
    await place(20, 2 * HOUR);
    await place(60, HOUR);
    await place(40, 90 * 60_000);
    expect((await library.getItem(id))?.readingOffset).toBe(60);
    await place(10, 0);
    expect((await library.getItem(id))?.readingOffset).toBe(10);
  });

  it("a note edited offline keeps a later edit, and one added and edited offline keeps the edit", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const id = await readyItem(library, "note");
    const added = await send(
      user.cookie,
      "POST",
      "/notes",
      { targetType: "item", targetId: id, body: "First" },
      2 * HOUR,
    );
    const note = (await added.json()) as Note;
    const edit = async (body: string, age: number) =>
      (
        (await (
          await send(user.cookie, "PATCH", `/notes/${note.id}`, { body }, age)
        ).json()) as Note
      ).body;
    expect(await edit("Second", HOUR)).toBe("Second");
    expect(await edit("Before the second", 90 * 60_000)).toBe("Second");
    expect(await edit("Third", 0)).toBe("Third");
  });

  it("a flag set offline does not undo a later choice, and says nothing of the other one", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const id = await readyItem(library, "flags");
    const set = async (body: ItemUpdate, age: number) => {
      const item = (await (
        await send(user.cookie, "PATCH", `/items/${id}`, body, age)
      ).json()) as Item;
      expect(await library.getItem(id)).toEqual(item);
      return [item.notForPublication, item.doNotProcess];
    };
    expect(await set({ notForPublication: true }, HOUR)).toEqual([true, false]);
    expect(await set({ notForPublication: false }, 2 * HOUR)).toEqual([true, false]);
    expect(await set({ doNotProcess: true }, 2 * HOUR)).toEqual([true, true]);
    // Of two sent together, the one that was set again since stays.
    expect(await set({ notForPublication: false, doNotProcess: false }, 90 * 60_000)).toEqual([
      true,
      false,
    ]);
    expect(await set({ notForPublication: false }, 0)).toEqual([false, false]);
  });

  it("a Collection's name and flag set offline do not undo a later choice (decision 1581)", async () => {
    const user = await createUser();
    const collections = new Collections(env.DB, user.id);
    const { collection } = await collections.create("First");
    const set = async (body: object, age: number) => {
      const answer = await send(user.cookie, "PATCH", `/collections/${collection.id}`, body, age);
      const now = (await answer.json()) as Collection;
      expect(await collections.get(collection.id)).toEqual(now);
      return [now.name, now.notForPublication];
    };
    expect(await set({ name: "Second" }, HOUR)).toEqual(["Second", false]);
    expect(await set({ name: "Before it" }, 2 * HOUR)).toEqual(["Second", false]);
    expect(await set({ notForPublication: true }, 2 * HOUR)).toEqual(["Second", true]);
    // Two of one phone, a moment apart, whose first took longer on its way.
    expect(await set({ name: "Third" }, 1000)).toEqual(["Third", true]);
    expect(await set({ name: "Fourth" }, 2000)).toEqual(["Fourth", true]);
  });

  it("an item put in or taken out offline does not undo a later choice (decision 1581)", async () => {
    const user = await createUser();
    const collections = new Collections(env.DB, user.id);
    const id = await readyItem(new Library(env.DB, user.id), "filed");
    const { collection } = await collections.create("Talks");
    const items = `/collections/${collection.id}/items`;
    const add = (age?: number) => send(user.cookie, "POST", items, { itemId: id }, age);
    const take = (age?: number) => send(user.cookie, "DELETE", `${items}/${id}`, undefined, age);
    const isIn = async () => (await collections.ofItem(id)).length === 1;

    await add();
    const phone = new Phone(user.cookie);
    await phone.sync();
    // Taken out before it was put in elsewhere: it stays, and the log says so once more.
    const before = phone.cursor;
    expect((await take(HOUR)).status).toBe(204);
    expect(await isIn()).toBe(true);
    expect((await page(user.cookie, before)).collectionItems.map((f) => f.itemId)).toEqual([id]);

    // Put in once more, as after an Undo on the phone: the log says that it is in it.
    const again = (await page(user.cookie, before)).cursor;
    await add();
    expect((await page(user.cookie, again)).collectionItems).toHaveLength(1);

    await take();
    expect((await add(HOUR)).status).toBe(204);
    expect(await isIn()).toBe(false);
    await add(1000);
    expect(await isIn()).toBe(true);

    // Put in offline two hours ago and taken out an hour ago, both sent now.
    const { collection: other } = await collections.create("Later");
    const there = `/collections/${other.id}/items`;
    await send(user.cookie, "POST", there, { itemId: id }, 2 * HOUR);
    await send(user.cookie, "DELETE", `${there}/${id}`, undefined, HOUR);
    expect(await collections.ofItem(id)).toEqual([collection.id]);
  });

  it("takes an age it cannot read as none, and a very long one as a year", () => {
    expect(madeAt(undefined, 5000)).toBe(5000);
    expect(madeAt("-3", 5000)).toBe(5000);
    expect(madeAt("soon", 5000)).toBe(5000);
    expect(madeAt("1000", 5000)).toBe(4000);
    expect(madeAt("999999999999999", 0)).toBe(-365 * 24 * HOUR);
  });

  it("a deletion sent twice after a restore elsewhere deletes once", async () => {
    const user = await createUser();
    const library = new Library(env.DB, user.id);
    const id = await readyItem(library, "twice");
    const remove = () =>
      call(`/items/${id}`, {
        method: "DELETE",
        cookie: user.cookie,
        headers: { "Idempotency-Key": "phone-1" },
      });
    expect((await remove()).status).toBe(204);
    await call(`/items/${id}/restore`, { method: "POST", cookie: user.cookie });
    expect((await remove()).status).toBe(204);
    expect(await library.getItem(id)).not.toBeNull();
  });
});
