/**
 * Milestone 11: shelves, owner moves, progress for every type, Up next and aging into the Archive
 * (decisions 205 to 208, 219, 220).
 */
import { env } from "cloudflare:test";
import { contentText } from "@library/reader/text";
import { ActivityList, type Block, Item, ItemList, ShelfCounts, UpNext } from "@library/schema";
import { describe, expect, it, vi } from "vitest";
import { LibrarianActions } from "../src/librarian";
import { Library } from "../src/library";
import { Members } from "../src/membership";
import { AGE_PER_REVIEW, dailyReview } from "../src/review";
import { newId } from "../src/util";
import { call, createUser, settleBackground } from "./helpers";

const DAY = 24 * 3600_000;
const migrations: Record<string, string> = import.meta.glob("../migrations/0015_shelves.sql", {
  query: "?raw",
  import: "default",
  eager: true,
});

async function json<T>(path: string, cookie: string, schema: { parse(v: unknown): T }) {
  const response = await call(path, { cookie });
  expect(response.status, path).toBe(200);
  return schema.parse(await response.json());
}

function send(path: string, cookie: string, method: string, body?: unknown) {
  return call(path, {
    method,
    cookie,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** An item stored directly, as it would be after processing. */
async function addItem(
  userId: string,
  title: string,
  options: {
    type?: string;
    shelf?: string;
    ageDays?: number;
    touchedDaysAgo?: number;
    triage?: number;
    url?: string;
  } = {},
): Promise<string> {
  const id = newId();
  const at = Date.now() - (options.ageDays ?? 0) * DAY;
  const touched = Date.now() - (options.touchedDaysAgo ?? options.ageDays ?? 0) * DAY;
  await env.DB.prepare(
    `INSERT INTO items (id, user_id, type, url, title, site, status, shelf, shelf_changed_at, touched_at, triage_score, enrichment, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'example.com', 'ready', ?, ?, ?, ?, 'done', ?, ?)`,
  )
    .bind(
      id,
      userId,
      options.type ?? "article",
      options.url ?? `https://example.com/${id}`,
      title,
      options.shelf ?? "reading",
      at,
      touched,
      options.triage ?? null,
      at,
      at,
    )
    .run();
  return id;
}

const row = (id: string) =>
  env.DB.prepare("SELECT shelf, shelf_changed_by, touched_at FROM items WHERE id = ?")
    .bind(id)
    .first<{ shelf: string; shelf_changed_by: string; touched_at: number }>();

describe("the shelf migration", () => {
  it("places every existing item on exactly one shelf", async () => {
    const { id: userId } = await createUser();
    const insert = (
      title: string,
      fields: {
        type?: string;
        queued: number;
        queuedBy: string;
        dismissed: number;
        progress: string;
      },
    ) =>
      env.DB.prepare(
        `INSERT INTO items (id, user_id, type, url, title, status, queued, queued_by, dismissed, progress, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
        .bind(
          newId(),
          userId,
          fields.type ?? "article",
          `https://example.com/${title}`,
          title,
          fields.queued,
          fields.queuedBy,
          fields.dismissed,
          fields.progress,
          Date.now(),
          Date.now(),
        )
        .first<{ id: string }>();
    const cases = {
      queued: await insert("queued", {
        queued: 1,
        queuedBy: "system",
        dismissed: 0,
        progress: "unread",
      }),
      started: await insert("started", {
        queued: 1,
        queuedBy: "owner",
        dismissed: 0,
        progress: "in_progress",
      }),
      finished: await insert("finished", {
        queued: 1,
        queuedBy: "system",
        dismissed: 0,
        progress: "done",
      }),
      dismissed: await insert("dismissed", {
        queued: 0,
        queuedBy: "owner",
        dismissed: 1,
        progress: "unread",
      }),
      dismissedRead: await insert("dismissed-read", {
        queued: 0,
        queuedBy: "owner",
        dismissed: 1,
        progress: "done",
      }),
      repo: await insert("repo", {
        type: "repo",
        queued: 0,
        queuedBy: "system",
        dismissed: 0,
        progress: "unread",
      }),
      reference: await insert("reference", {
        queued: 0,
        queuedBy: "system",
        dismissed: 0,
        progress: "unread",
      }),
      unqueued: await insert("unqueued", {
        queued: 0,
        queuedBy: "owner",
        dismissed: 0,
        progress: "unread",
      }),
    };
    // Run the migration's placement again on this user's rows only (tests share one database).
    const sql = Object.values(migrations)[0] ?? "";
    const update = /UPDATE items SET[\s\S]*?queue_rank = NULL;/.exec(sql)?.[0];
    expect(update).toBeTruthy();
    await env.DB.prepare(
      (update as string).replace("queue_rank = NULL;", "queue_rank = NULL WHERE user_id = ?"),
    )
      .bind(userId)
      .run();
    const shelves = Object.fromEntries(
      await Promise.all(
        Object.entries(cases).map(async ([name, c]) => [name, (await row(c?.id ?? ""))?.shelf]),
      ),
    );
    expect(shelves).toEqual({
      queued: "reading",
      started: "reading",
      finished: "done",
      dismissed: "stacks",
      dismissedRead: "stacks",
      repo: "reference",
      reference: "reference",
      unqueued: "stacks",
    });
  });
});

describe("shelves", () => {
  it("puts a saved repo or tool on Reference and anything else on Reading", async () => {
    const { cookie } = await createUser();
    const save = async (url: string) =>
      ((await (await send("/items", cookie, "POST", { url })).json()) as { id: string }).id;
    const repo = await save("https://github.com/acme/widget");
    const article = await save("https://blog.example/post");
    expect((await json(`/items/${repo}`, cookie, Item)).shelf).toBe("reference");
    expect(await json(`/items/${article}`, cookie, Item)).toMatchObject({
      shelf: "reading",
      shelfChangedBy: "system",
    });

    // The owner moves items between the two.
    const moved = await send(`/items/${repo}/shelf`, cookie, "PUT", { shelf: "reading" });
    expect(Item.parse(await moved.json())).toMatchObject({
      shelf: "reading",
      shelfChangedBy: "owner",
    });
    await send(`/items/${article}/shelf`, cookie, "PUT", { shelf: "reference" });
    expect((await json(`/items/${article}`, cookie, Item)).shelf).toBe("reference");
    expect((await send(`/items/${article}/shelf`, cookie, "PUT", { shelf: "queue" })).status).toBe(
      400,
    );
  });

  it("lists each view newest save first, with All including Done, and counts them", async () => {
    const { id: userId, cookie } = await createUser();
    const older = await addItem(userId, "Older", { ageDays: 3 });
    const newer = await addItem(userId, "Newer", { ageDays: 1 });
    const tool = await addItem(userId, "A tool", { type: "tool", shelf: "reference" });
    const done = await addItem(userId, "Finished", { shelf: "done", ageDays: 2 });
    const stacked = await addItem(userId, "Archived", { shelf: "stacks", ageDays: 0.5 });
    const ids = async (query: string) =>
      (await json(`/items${query}`, cookie, ItemList)).items.map((i) => i.id);
    expect(await ids("?shelf=reading")).toEqual([newer, older]);
    expect(await ids("?shelf=reference")).toEqual([tool]);
    expect(await ids("?shelf=stacks")).toEqual([stacked]);
    expect(await ids("")).toEqual([tool, stacked, newer, done, older]);
    // The other way round, a page at a time, on a shelf and in All (#877).
    expect(await ids("?shelf=reading&order=oldest")).toEqual([older, newer]);
    expect(await ids("?order=newest")).toEqual([tool, stacked, newer, done, older]);
    const oldest = await json("/items?order=oldest&limit=2", cookie, ItemList);
    expect(oldest.items.map((i) => i.id)).toEqual([older, done]);
    expect(await ids(`?order=oldest&before=${oldest.next}`)).toEqual([newer, stacked, tool]);
    expect((await call("/items?order=title", { cookie })).status).toBe(400);
    // The All view's filters (issue #91): one type, and one shelf with it.
    expect(await ids("?type=tool")).toEqual([tool]);
    expect(await ids("?type=article&shelf=done")).toEqual([done]);
    expect((await call("/items?type=podcast", { cookie })).status).toBe(400);
    const collection = (await (
      await call("/collections", { method: "POST", cookie, body: JSON.stringify({ name: "Kept" }) })
    ).json()) as { id: string };
    await call(`/collections/${collection.id}/items`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ itemId: older }),
    });
    expect(await ids(`?collection=${collection.id}`)).toEqual([older]);
    expect(await ids(`?collection=${collection.id}&shelf=done`)).toEqual([]);
    // A deleted Collection filters to nothing, even if its links were left behind (PR 104 review).
    await env.DB.prepare("UPDATE collections SET deleted_at = ? WHERE id = ?")
      .bind(Date.now(), collection.id)
      .run();
    expect(await ids(`?collection=${collection.id}`)).toEqual([]);
    expect(await json("/shelves", cookie, ShelfCounts)).toEqual({
      reading: 2,
      reference: 1,
      stacks: 1,
      done: 1,
      all: 5,
      deleted: 0,
    });
    expect((await call("/items?shelf=queue", { cookie })).status).toBe(400);
  });

  it("counts what waits in Deleted apart, so an emptied library is not a new one (decision 848)", async () => {
    const { id: userId, cookie } = await createUser();
    const nothing = { reading: 0, reference: 0, stacks: 0, done: 0, all: 0 };
    // A new member's library holds nothing at all: the web app welcomes them.
    expect(await json("/shelves", cookie, ShelfCounts)).toEqual({ ...nothing, deleted: 0 });
    const first = await addItem(userId, "Read once");
    const second = await addItem(userId, "Kept to look up", { shelf: "reference" });
    expect((await send(`/items/${first}`, cookie, "DELETE")).status).toBe(204);
    expect(await json("/shelves", cookie, ShelfCounts)).toEqual({
      ...nothing,
      reference: 1,
      all: 1,
      deleted: 1,
    });
    // Everything in Deleted: no view counts it, and it is still there to restore.
    expect((await send(`/items/${second}`, cookie, "DELETE")).status).toBe(204);
    expect(await json("/shelves", cookie, ShelfCounts)).toEqual({ ...nothing, deleted: 2 });
    // Deleted for good, the library holds nothing again.
    for (const id of [first, second]) {
      expect((await send(`/items/${id}?permanently=true`, cookie, "DELETE")).status).toBe(204);
    }
    expect(await json("/shelves", cookie, ShelfCounts)).toEqual({ ...nothing, deleted: 0 });
  });

  it("makes Done and Archive owner actions that can be undone", async () => {
    const { id: userId, cookie } = await createUser();
    const item = await addItem(userId, "Something to read", { touchedDaysAgo: 10 });
    const done = Item.parse(
      await (await send(`/items/${item}/shelf`, cookie, "PUT", { shelf: "done" })).json(),
    );
    expect(done).toMatchObject({ shelf: "done", shelfChangedBy: "owner" });
    // Undo is moving it back.
    await send(`/items/${item}/shelf`, cookie, "PUT", { shelf: "reading" });
    expect((await json(`/items/${item}`, cookie, Item)).shelf).toBe("reading");

    const archived = Item.parse(
      await (await send(`/items/${item}/shelf`, cookie, "PUT", { shelf: "stacks" })).json(),
    );
    expect(archived.shelf).toBe("stacks");
    await send(`/items/${item}/shelf`, cookie, "PUT", { shelf: "reading" });
    expect((await json(`/items/${item}`, cookie, Item)).shelf).toBe("reading");

    // Each move is a behaviour event and a touch; none is an agent action.
    const { results } = await env.DB.prepare(
      "SELECT kind FROM events WHERE target_id = ? ORDER BY created_at, rowid",
    )
      .bind(item)
      .all<{ kind: string }>();
    expect(results.map((r) => r.kind)).toEqual(["done", "returned", "archived", "returned"]);
    expect((await row(item))?.touched_at).toBeGreaterThan(Date.now() - DAY);
    expect((await json("/activity", cookie, ActivityList)).activities).toEqual([]);
    expect((await send("/items/nope/shelf", cookie, "PUT", { shelf: "done" })).status).toBe(404);
  });

  it("is never changed by reading to the end", async () => {
    const { id: userId, cookie } = await createUser();
    const library = new Library(env.DB, userId);
    const item = await library.createItem("https://example.com/long-read");
    for (const fraction of [0.5, 0.99, 1]) {
      const saved = await send(`/items/${item.id}/progress`, cookie, "PUT", {
        offset: 100,
        fraction,
      });
      expect(Item.parse(await saved.json()).shelf).toBe("reading");
    }
    expect(await json(`/items/${item.id}`, cookie, Item)).toMatchObject({
      shelf: "reading",
      progress: "finished",
    });
  });
});

describe("progress", () => {
  it("is recorded for articles, EPUBs, PDFs, video and audio", async () => {
    const { id: userId, cookie } = await createUser();
    const put = async (id: string, body: unknown) =>
      Item.parse(await (await send(`/items/${id}/progress`, cookie, "PUT", body)).json());
    const article = await addItem(userId, "Article");
    const epub = await addItem(userId, "Book", { type: "epub" });
    const pdf = await addItem(userId, "Paper", { type: "pdf" });
    const video = await addItem(userId, "Talk", { type: "video" });
    const audio = await addItem(userId, "Episode", { type: "audio" });
    expect(await put(article, { offset: 400, fraction: 0.3 })).toMatchObject({
      readingOffset: 400,
      readingFraction: 0.3,
      progress: "in_progress",
    });
    expect(await put(epub, { offset: 9000, fraction: 0.6 })).toMatchObject({
      readingOffset: 9000,
      readingFraction: 0.6,
    });
    expect(await put(pdf, { offset: 1200, page: 4, fraction: 0.4 })).toMatchObject({
      page: 4,
      readingFraction: 0.4,
    });
    expect(await put(video, { position: 754.5, fraction: 0.25 })).toMatchObject({
      mediaPosition: 754.5,
      readingFraction: 0.25,
      progress: "in_progress",
    });
    expect(await put(audio, { position: 30, fraction: 0.01 })).toMatchObject({
      mediaPosition: 30,
    });
    // Each is kept, and shown on Library rows (the list carries it).
    const listed = await json("/items?shelf=reading", cookie, ItemList);
    expect(Object.fromEntries(listed.items.map((i) => [i.title, i.readingFraction]))).toEqual({
      Article: 0.3,
      Book: 0.6,
      Paper: 0.4,
      Talk: 0.25,
      Episode: 0.01,
    });
  });
});

describe("Up next", () => {
  /** What the owner said they care about, as the profile keeps it. */
  const interest = (userId: string, kind: string, key: string, weight: number) =>
    env.DB.prepare(
      "INSERT INTO interests (id, user_id, kind, key, learned, correction, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)",
    )
      .bind(newId(), userId, kind, key, weight, Date.now(), Date.now())
      .run();
  const read = (id: string, fraction: number) =>
    env.DB.prepare("UPDATE items SET progress = 'in_progress', reading_fraction = ? WHERE id = ?")
      .bind(fraction, id)
      .run();

  it("shows the five highest-ranked Reading items with a reason each", async () => {
    const { id: userId, cookie } = await createUser();
    const ids: string[] = [];
    for (let i = 0; i < 10; i++)
      ids.push(await addItem(userId, `Item ${i}`, { triage: i / 10, ageDays: 5 }));
    await addItem(userId, "A reference", { shelf: "reference", triage: 1 });
    await addItem(userId, "Archived", { shelf: "stacks", triage: 1 });
    await send(`/items/${ids[4]}/progress`, cookie, "PUT", { offset: 10, fraction: 0.4 });

    const next = await json("/up-next", cookie, UpNext);
    expect(next.entries).toHaveLength(5);
    expect(next.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(next.entries.every((e) => e.item.shelf === "reading")).toBe(true);
    for (const entry of next.entries) expect(entry.reason.length).toBeGreaterThan(5);
    // Having started it lifts an item over better-rated ones it would otherwise follow.
    expect(next.entries.map((e) => e.item.title)).toEqual([
      "Item 9",
      "Item 8",
      "Item 4",
      "Item 7",
      "Item 6",
    ]);
    expect(next.entries.find((e) => e.item.id === ids[4])?.reason).toMatch(/40% through/);
  });

  it("is a choice from the shelf: at most half of it, and nothing from a shelf of one (#365)", async () => {
    const { id: userId, cookie } = await createUser();
    const titles = async () =>
      (await json("/up-next", cookie, UpNext)).entries.map((e) => e.item.title);
    await addItem(userId, "The only one", { triage: 0.9 });
    expect(await titles()).toEqual([]);
    await addItem(userId, "Second", { triage: 0.5 });
    await addItem(userId, "Third", { triage: 0.4 });
    expect(await titles()).toEqual(["The only one"]);
    await addItem(userId, "Fourth", { triage: 0.7 });
    expect(await titles()).toEqual(["The only one", "Fourth"]);
    // A resurfaced archived item is not on the list beside it, so it takes no place from the shelf.
    const back = await addItem(userId, "Back again", { shelf: "stacks", triage: 0.2 });
    await env.DB.prepare("UPDATE items SET resurfaced_at = ? WHERE id = ?")
      .bind(Date.now(), back)
      .run();
    expect((await titles()).sort()).toEqual(["Back again", "Fourth", "The only one"]);
  });

  it("counts an item as started from a tenth on, like its row (#365)", async () => {
    const { id: userId, cookie } = await createUser();
    const opened = await addItem(userId, "Only opened", { triage: 0.5, ageDays: 5 });
    const started = await addItem(userId, "Really started", { triage: 0.5, ageDays: 5 });
    await addItem(userId, "Untouched", { triage: 0.6, ageDays: 5 });
    for (let i = 0; i < 3; i++) await addItem(userId, `Other ${i}`, { triage: 0.1, ageDays: 5 });
    await read(opened, 0.04);
    await read(started, 0.1);

    const next = await json("/up-next", cookie, UpNext);
    expect(next.entries.map((e) => e.item.title)).toEqual([
      "Really started",
      "Untouched",
      "Only opened",
    ]);
    expect(next.entries[0]?.reason).toBe("You are 10% through it.");
    // One glance is not a start: nothing about 4%, and no lift over a better-rated item.
    expect(next.entries[2]?.reason).toBe("Next on your Reading shelf.");
  });

  it("says why a started item is worth going on with, not only how far the owner is (#365)", async () => {
    const { id: userId, cookie } = await createUser();
    const at = Date.now();
    const add = async (title: string, over: { triage?: number; url?: string; author?: string }) => {
      const id = await addItem(userId, title, {
        triage: over.triage ?? 0.5,
        ageDays: 5,
        ...(over.url ? { url: over.url } : {}),
      });
      if (over.author)
        await env.DB.prepare("UPDATE items SET author = ? WHERE id = ?")
          .bind(over.author, id)
          .run();
      return id;
    };
    const onTopic = await add("On a Topic", {});
    const byAuthor = await add("By an author", { author: "Ursula Franklin" });
    const onSite = await add("On a site", { url: "https://calm.example/essay" });
    const rated = await add("Rated", { triage: 0.9 });
    const nearly = await add("Nearly through", {});
    const plain = await add("Plain", { triage: 0.4 });
    for (let i = 0; i < 6; i++) await addItem(userId, `Other ${i}`, { triage: 0.1, ageDays: 5 });

    const topic = newId();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO topics (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'Calm software', ?, ?)",
      ).bind(topic, userId, at, at),
      env.DB.prepare(
        "INSERT INTO item_topics (id, user_id, item_id, topic_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(newId(), userId, onTopic, topic, at, at),
    ]);
    await interest(userId, "topic", "Calm software", 0.9);
    await interest(userId, "author", "Ursula Franklin", 0.8);
    await interest(userId, "site", "calm.example", 0.7);
    await read(onTopic, 0.37);
    await read(byAuthor, 0.5);
    await read(onSite, 0.25);
    await read(rated, 0.6);
    await read(nearly, 0.82);
    await read(plain, 0.3);

    const reasons = new Map(
      (await json("/up-next", cookie, UpNext)).entries.map((e) => [e.item.title, e.reason]),
    );
    // Five started items, five reasons: each says what the progress bar beside it cannot.
    expect(Object.fromEntries(reasons)).toEqual({
      "On a Topic": "37% in, and it matches your Topic Calm software.",
      "By an author": "50% in, and it matches Ursula Franklin's writing.",
      "On a site": "25% in, and it matches what you read on calm.example.",
      Rated: "60% in, and rated highly relevant when you saved it.",
      "Nearly through": "82% in: nearly finished.",
    });
    expect(new Set(reasons.values()).size).toBeGreaterThanOrEqual(3);
    // The sixth started item has nothing more to say for itself, and says so plainly.
    expect(reasons.has("Plain")).toBe(false);
  });

  it("is re-ranked after the Library changes, and ranking writes no Bulletin entry", async () => {
    const { id: userId, cookie } = await createUser();
    const top = await addItem(userId, "Top", { triage: 0.9 });
    await addItem(userId, "Second", { triage: 0.5 });
    for (let i = 0; i < 3; i++)
      await addItem(userId, `Other ${i}`, { triage: 0.3 - i / 10, ageDays: 5 });
    const titles = async () =>
      (await json("/up-next", cookie, UpNext)).entries.map((e) => e.item.title);
    expect(await titles()).toEqual(["Top", "Second"]);

    await send(`/items/${top}/shelf`, cookie, "PUT", { shelf: "stacks" });
    expect(await titles()).toEqual(["Second", "Other 0"]);
    await addItem(userId, "New and important", { triage: 1 });
    expect(await titles()).toEqual(["New and important", "Second"]);

    const count = (table: string) =>
      env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
        .bind(userId)
        .first<{ n: number }>();
    expect(await count("cards")).toEqual({ n: 0 });
    expect(await count("activities")).toEqual({ n: 0 });
  });
});

describe("aging into the Archive", () => {
  it("moves Reading items untouched for 30 days, started or not, with an activity record and undo", async () => {
    const { id: userId, cookie } = await createUser();
    const untouched = await addItem(userId, "Never opened", { ageDays: 31 });
    const started = await addItem(userId, "Started long ago", { ageDays: 60 });
    await env.DB.prepare(
      "UPDATE items SET progress = 'in_progress', reading_fraction = 0.3 WHERE id = ?",
    )
      .bind(started)
      .run();
    const recent = await addItem(userId, "Saved last week", { ageDays: 7 });
    const reference = await addItem(userId, "A tool", {
      type: "tool",
      shelf: "reference",
      ageDays: 400,
    });

    const result = await dailyReview(env.DB, userId);
    expect(result.moved.map((m) => m.title).sort()).toEqual(["Never opened", "Started long ago"]);
    expect(await row(untouched)).toMatchObject({ shelf: "stacks", shelf_changed_by: "librarian" });
    expect(await row(started)).toMatchObject({ shelf: "stacks" });
    expect(await row(recent)).toMatchObject({ shelf: "reading" });
    // Reference items never age.
    expect(await row(reference)).toMatchObject({ shelf: "reference" });

    const log = await json("/activity", cookie, ActivityList);
    const record = log.activities.find((a) => a.targetId === untouched);
    expect(record).toMatchObject({ action: "move_to_stacks", role: "librarian" });
    expect(record?.reason).toMatch(/30 days/);
    const undone = await send(`/activity/${record?.id}/undo`, cookie, "POST");
    expect(undone.status).toBe(200);
    expect(await row(untouched)).toMatchObject({ shelf: "reading" });
  });

  it("counts only the owner's actions as a touch", async () => {
    const { id: userId, cookie } = await createUser();
    const library = new Library(env.DB, userId);
    const blocks: Block[] = [
      { type: "paragraph", content: [{ text: "A passage worth keeping for later." }] },
    ];
    const make = async (title: string) => {
      const item = await library.createItem(`https://example.com/${title}`);
      await library.recordContent(item.id, {
        blocks,
        extractor: { name: "test", version: "1" },
        quality: 1,
        trace: [],
        title,
        author: null,
        language: "en",
      });
      await env.DB.prepare("UPDATE items SET touched_at = ?, created_at = ? WHERE id = ?")
        .bind(Date.now() - 40 * DAY, Date.now() - 40 * DAY, item.id)
        .run();
      return item.id;
    };
    const opened = await make("opened");
    const readFurther = await make("read-further");
    const highlighted = await make("highlighted");
    const noted = await make("noted");
    const collected = await make("collected");
    const rankedOnly = await make("ranked-only");

    await send(`/items/${opened}/opened`, cookie, "POST");
    await send(`/items/${readFurther}/progress`, cookie, "PUT", { offset: 5, fraction: 0.2 });
    const text = contentText(blocks);
    await send(`/items/${highlighted}/highlights`, cookie, "POST", {
      quote: "worth keeping",
      prefix: text.slice(0, text.indexOf("worth")),
      suffix: "",
    });
    await send("/notes", cookie, "POST", {
      targetType: "item",
      targetId: noted,
      body: "Read soon.",
    });
    const collection = (await (
      await send("/collections", cookie, "POST", { name: "Later" })
    ).json()) as {
      id: string;
    };
    await send(`/collections/${collection.id}/items`, cookie, "POST", { itemId: collected });
    await settleBackground();
    // Being shown in Up next is not a touch.
    const next = await json("/up-next", cookie, UpNext);
    expect(next.entries.map((e) => e.item.id)).toContain(rankedOnly);

    const result = await dailyReview(env.DB, userId);
    expect(result.moved.map((m) => m.itemId)).toEqual([rankedOnly]);
    for (const id of [opened, readFurther, highlighted, noted, collected])
      expect(await row(id), id).toMatchObject({ shelf: "reading" });
  });

  it("ages at most a batch per review and comes back on the next check for the rest (issue #88)", async () => {
    const { id: userId } = await createUser();
    for (let i = 0; i <= AGE_PER_REVIEW; i++) await addItem(userId, `Old ${i}`, { ageDays: 40 });
    const at = Date.now();
    const first = await dailyReview(env.DB, userId, { at });
    expect(first.moved).toHaveLength(AGE_PER_REVIEW);
    const due = await env.DB.prepare("SELECT librarian_review_at AS t FROM users WHERE id = ?")
      .bind(userId)
      .first<{ t: number }>();
    expect(due?.t).toBe(at);
    const second = await dailyReview(env.DB, userId, { at });
    expect(second.moved).toHaveLength(1);
  });

  it("waits a day after a full batch whose items failed to move, so it cannot loop (PR 101 review)", async () => {
    const { id: userId } = await createUser();
    for (let i = 0; i < AGE_PER_REVIEW; i++) await addItem(userId, `Stuck ${i}`, { ageDays: 40 });
    const spy = vi
      .spyOn(LibrarianActions.prototype, "ageToStacks")
      .mockResolvedValue({ error: "failed" });
    try {
      const at = Date.now();
      const result = await dailyReview(env.DB, userId, { at });
      expect(result.moved).toHaveLength(0);
      const due = await env.DB.prepare("SELECT librarian_review_at AS t FROM users WHERE id = ?")
        .bind(userId)
        .first<{ t: number }>();
      expect(due?.t).toBe(at + DAY);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("resurfacing", () => {
  it("brings a related archived item to Up next after Done, and opening it returns it to Reading", async () => {
    const { id: userId, cookie } = await createUser();
    const finished = await addItem(userId, "Queues in practice");
    const related = await addItem(userId, "Backpressure explained", { shelf: "stacks" });
    const unrelated = await addItem(userId, "Gardening", { shelf: "stacks" });
    const relation = await env.DB.prepare(
      "SELECT id FROM relation_types WHERE user_id IS NULL AND key <> 'links_to' LIMIT 1",
    ).first<{ id: string }>();
    await env.DB.prepare(
      `INSERT INTO links (id, user_id, source_type, source_id, target_type, target_id, relation_type_id, explanation, evidence, confidence, decided_by, created_at, updated_at)
       VALUES (?, ?, 'item', ?, 'item', ?, ?, 'Both are about queues.', '{}', 0.9, 'decision', ?, ?)`,
    )
      .bind(newId(), userId, finished, related, relation?.id, Date.now(), Date.now())
      .run();

    await send(`/items/${finished}/shelf`, cookie, "PUT", { shelf: "done" });
    await settleBackground();
    expect((await json(`/items/${related}`, cookie, Item)).resurfaced).toBe(true);
    expect((await json(`/items/${unrelated}`, cookie, Item)).resurfaced).toBe(false);
    const next = await json("/up-next", cookie, UpNext);
    const entry = next.entries.find((e) => e.item.id === related);
    expect(entry?.reason).toMatch(/Back from the Archive/);
    const log = await json("/activity", cookie, ActivityList);
    expect(log.activities.find((a) => a.targetId === related)?.action).toBe("resurface");

    const opened = Item.parse(
      await (await send(`/items/${related}/opened`, cookie, "POST")).json(),
    );
    expect(opened).toMatchObject({ shelf: "reading", resurfaced: false });
    expect(await row(related)).toMatchObject({ shelf: "reading", shelf_changed_by: "owner" });
    // Opening an archived item that was not resurfaced leaves it where it is.
    await send(`/items/${unrelated}/opened`, cookie, "POST");
    expect(await row(unrelated)).toMatchObject({ shelf: "stacks" });
  });
});

describe("the interest profile", () => {
  it("counts Done strongly, Archive as a negative and aging as a weak one", async () => {
    const { id: userId, cookie } = await createUser();
    const site = (name: string) => `https://${name}.example/post`;
    const done = await addItem(userId, "Loved", { url: site("loved") });
    const archived = await addItem(userId, "Not for me", { url: site("archived") });
    const aged = await addItem(userId, "Never got to it", { url: site("aged"), ageDays: 31 });
    await send(`/items/${done}/shelf`, cookie, "PUT", { shelf: "done" });
    await send(`/items/${archived}/shelf`, cookie, "PUT", { shelf: "stacks" });
    await settleBackground();
    await dailyReview(env.DB, userId);
    expect(await row(aged)).toMatchObject({ shelf: "stacks" });

    const members = new Members(env.DB, userId);
    await members.relearn();
    const weights = Object.fromEntries(
      (await members.interests()).filter((i) => i.kind === "site").map((i) => [i.key, i.learned]),
    );
    // Done is a strong positive, Archive a clear negative and aging a weak one.
    expect(weights["loved.example"]).toBeGreaterThan(weights["aged.example"] ?? 0);
    expect(weights["aged.example"]).toBeGreaterThan(weights["archived.example"] ?? 0);
    expect(weights["archived.example"]).toBeLessThan(0);
  });
});
