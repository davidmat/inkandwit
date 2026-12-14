import { env } from "cloudflare:test";
import {
  type Block,
  type Change,
  ChangePage,
  Collection,
  CollectionList,
  Item,
  ItemCollections,
  ItemHighlights,
  SaveResponse,
} from "@library/schema";
import { describe, expect, it } from "vitest";
import { allowedOrigins } from "../src/auth";
import { Library } from "../src/library";
import { call, createUser, drainQueue } from "./helpers";

const EXTENSION = env.EXTENSION_ORIGINS.split(",")[0] as string;
const json = (body: unknown) => ({ body: JSON.stringify(body) });

async function save(cookie: string, url: string, html?: string) {
  const response = await call("/items", {
    method: "POST",
    cookie,
    headers: { Origin: EXTENSION },
    ...json(html ? { url, html } : { url }),
  });
  return { status: response.status, body: SaveResponse.parse(await response.json()) };
}

async function item(cookie: string, id: string) {
  return Item.parse(await (await call(`/items/${id}`, { cookie })).json());
}

describe("requests from the Chrome extension", () => {
  it("accepts changes from the extension's origin and refuses other origins", async () => {
    const { cookie } = await createUser();
    const ok = await call("/items", {
      method: "POST",
      cookie,
      headers: { Origin: EXTENSION },
      ...json({ url: "https://example.com/a" }),
    });
    expect(ok.status).toBe(202);
    const other = await call("/items", {
      method: "POST",
      cookie,
      headers: { Origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
      ...json({ url: "https://example.com/a" }),
    });
    expect(other.status).toBe(403);
  });

  it("accepts the Chrome Web Store item's origin only when its ID is configured", () => {
    const base = { WEB_ORIGIN: "https://library.test", EXTENSION_ORIGINS: EXTENSION };
    const store = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
    expect(allowedOrigins({ ...base, EXTENSION_STORE_ID: "" }).has(store)).toBe(false);
    expect(allowedOrigins(base).has(store)).toBe(false);
    const configured = allowedOrigins({
      ...base,
      EXTENSION_STORE_ID: " abcdefghijklmnopabcdefghijklmnop ",
    });
    expect(configured.has(store)).toBe(true);
    expect(configured.has(EXTENSION)).toBe(true);
    // Anything that is not an extension ID adds nothing.
    expect(allowedOrigins({ ...base, EXTENSION_STORE_ID: "https://evil.test" }).size).toBe(2);
  });
});

describe("item types", () => {
  it("makes a YouTube page a video item and an X post a tweet item when saved", async () => {
    const { cookie } = await createUser();
    const video = await save(cookie, "https://www.youtube.com/watch?v=abcDEF12345");
    expect(video.body.type).toBe("video");
    expect((await item(cookie, video.body.id)).type).toBe("video");
    const tweet = await save(cookie, "https://x.com/adalovelace/status/1900000000000000001");
    expect(tweet.body.type).toBe("tweet");
    const article = await save(cookie, "https://example.com/post");
    expect(article.body.type).toBe("article");
  });

  it("extracts a captured YouTube page as a video with its title and channel", async () => {
    const { cookie } = await createUser();
    // The rendered watch page after navigating from another video (the head is stale).
    const html = `<html><head><meta name="title" content="Another video"></head><body>
      <ytd-watch-flexy video-id="zyx98765432"><ytd-watch-metadata>
      <h1><yt-formatted-string>Designing Data-Intensive Applications, a review</yt-formatted-string></h1>
      <div id="owner"><ytd-channel-name><a href="/@bookclub">Book Club</a></ytd-channel-name></div>
      <ytd-text-inline-expander id="description-inline-expander"><yt-attributed-string>Part one.</yt-attributed-string></ytd-text-inline-expander>
      </ytd-watch-metadata></ytd-watch-flexy></body></html>`;
    const { body } = await save(cookie, "https://www.youtube.com/watch?v=zyx98765432", html);
    await drainQueue();
    const saved = await item(cookie, body.id);
    expect(saved).toMatchObject({
      type: "video",
      status: "ready",
      title: "Designing Data-Intensive Applications, a review",
      author: "Book Club",
    });
  });

  it("logs the type in the change log", async () => {
    const { cookie } = await createUser();
    const { body } = await save(cookie, "https://youtu.be/abcDEF12345");
    const page = ChangePage.parse(await (await call("/changes?cursor=0", { cookie })).json());
    const created = page.changes.find((change: Change) => change.id === body.id);
    expect(created?.fields.type).toBe("video");
  });
});

describe("Collections for the save confirmation", () => {
  it("creates, lists by recent use, and sets the Collections of an item", async () => {
    const { cookie } = await createUser();
    const create = async (name: string) => {
      const response = await call("/collections", { method: "POST", cookie, ...json({ name }) });
      return { status: response.status, body: Collection.parse(await response.json()) };
    };
    const reading = await create("Reading group");
    expect(reading.status).toBe(201);
    const again = await create("reading GROUP");
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(reading.body.id);
    const work = await create("Work");

    const { body: saved } = await save(cookie, "https://example.com/collected");
    const put = async (collectionIds: string[]) =>
      call(`/items/${saved.id}/collections`, { method: "PUT", cookie, ...json({ collectionIds }) });
    expect((await put([work.body.id])).status).toBe(200);
    const list = CollectionList.parse(await (await call("/collections", { cookie })).json());
    expect(list.collections.map((collection) => collection.name)).toEqual([
      "Work",
      "Reading group",
    ]);

    await put([reading.body.id]);
    const now = ItemCollections.parse(
      await (await call(`/items/${saved.id}/collections`, { cookie })).json(),
    );
    expect(now.collectionIds).toEqual([reading.body.id]);

    const page = ChangePage.parse(await (await call("/changes?cursor=0", { cookie })).json());
    const memberships = page.changes.filter((change) => change.entity === "collection_item");
    expect(memberships.map((change) => change.op)).toEqual(["upsert", "upsert", "delete"]);
  });

  it("refuses another user's Collection", async () => {
    const owner = await createUser();
    const other = await createUser();
    const theirs = Collection.parse(
      await (
        await call("/collections", {
          method: "POST",
          cookie: other.cookie,
          ...json({ name: "Theirs" }),
        })
      ).json(),
    );
    const { body: saved } = await save(owner.cookie, "https://example.com/mine");
    const response = await call(`/items/${saved.id}/collections`, {
      method: "PUT",
      cookie: owner.cookie,
      ...json({ collectionIds: [theirs.id] }),
    });
    expect(response.status).toBe(404);
  });
});

describe("highlights made on the live page", () => {
  const BLOCKS: Block[] = [
    { type: "heading", level: 1, content: [{ text: "Live pages" }] },
    { type: "paragraph", content: [{ text: "The first paragraph ends here." }] },
    { type: "paragraph", content: [{ text: "The second paragraph starts here and goes on." }] },
    { type: "code", language: "py", text: "def f():\n    return 1" },
  ];

  async function ready(userId: string) {
    const library = new Library(env.DB, userId);
    const created = await library.createItem("https://example.com/live");
    await library.recordContent(created.id, {
      blocks: BLOCKS,
      extractor: { name: "test", version: "1" },
      quality: 1,
      trace: [],
      title: "Live pages",
      author: null,
      language: "en",
    });
    return created.id;
  }

  it("finds a selection whose whitespace differs from the content and stores the content's text", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await ready(userId);
    // How a browser reports a selection across two paragraphs and into the code block.
    const response = await call(`/items/${itemId}/highlights`, {
      method: "POST",
      cookie,
      headers: { Origin: EXTENSION },
      ...json({
        quote:
          "ends here.\n\n  The second paragraph starts here and goes on.\n\ndef f():\n return 1",
        prefix: "The first paragraph ",
        suffix: "",
      }),
    });
    expect(response.status).toBe(201);
    const listed = ItemHighlights.parse(
      await (await call(`/items/${itemId}/highlights`, { cookie })).json(),
    );
    expect(listed.highlights[0]?.quote).toBe(
      "ends here.\nThe second paragraph starts here and goes on.\ndef f():\n    return 1",
    );
  });

  it("says when the item is still being processed", async () => {
    const { cookie } = await createUser();
    const { body } = await save(cookie, "https://example.com/not-yet");
    const response = await call(`/items/${body.id}/highlights`, {
      method: "POST",
      cookie,
      ...json({ quote: "anything" }),
    });
    expect(response.status).toBe(409);
  });
});
