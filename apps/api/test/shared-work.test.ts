import { env } from "cloudflare:test";
import { ItemContent, SaveResponse, sharedAddress, sharedKey } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeEpub } from "../../../packages/extractor/test/make-epub";
import { picturesOf } from "../src/body-media";
import { Library } from "../src/library";
import { useSharedWork } from "../src/shared-work";
import { ARTICLE, call, createUser, drainQueue, noFetch, queued, resetModels } from "./helpers";
import type { FakeGateway } from "./models";
import { StandInShared } from "./shared";

const save = (cookie: string, body: unknown) =>
  call("/items", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const saved = async (cookie: string, body: unknown) =>
  SaveResponse.parse(await (await save(cookie, body)).json()).id;
const text = async (cookie: string, id: string) =>
  JSON.stringify(
    ItemContent.parse(await (await call(`/items/${id}/content`, { headers: { cookie } })).json())
      .blocks,
  );

let shared: StandInShared;
beforeEach(() => {
  queued.length = 0;
  shared = new StandInShared();
  useSharedWork(shared);
});
afterEach(() => {
  useSharedWork(null);
  queued.length = 0;
});

describe("a public page is read once for everybody (decision 999)", () => {
  it("makes no fetch for a second member who saves the same address", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    const url = `https://example.com/shared-${crypto.randomUUID().slice(0, 8)}`;
    const fetchPage = vi.fn(async () => ARTICLE);
    const first = await saved(alice.cookie, { url });
    await drainQueue({ fetchPage });
    expect(fetchPage).toHaveBeenCalledTimes(1);

    // A tracking parameter the library drops makes no other page of it.
    const second = await saved(bob.cookie, { url: `${url}?utm_source=mail` });
    await drainQueue({ fetchPage });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(await text(bob.cookie, second)).toBe(await text(alice.cookie, first));
    expect(await new Library(env.DB, bob.id).origin(second)).toBe("fetched");
  });

  it("reads an address whose fragment chooses the page for its member alone", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    const site = `https://routes-${crypto.randomUUID().slice(0, 8)}.example/`;
    const fetchPage = vi.fn(async (url: string) =>
      ARTICLE.replace("Paragraph 1 of", `This is ${url} and`),
    );
    const first = await saved(alice.cookie, { url: `${site}#/one` });
    const second = await saved(bob.cookie, { url: `${site}#/two` });
    // Another page of the site is another item of the same member, too.
    const third = await saved(alice.cookie, { url: `${site}#/three` });
    await drainQueue({ fetchPage });
    expect(fetchPage.mock.calls.map(([url]) => url).sort()).toEqual(
      [`${site}#/one`, `${site}#/two`, `${site}#/three`].sort(),
    );
    expect(await text(alice.cookie, first)).toContain("#/one");
    expect(await text(bob.cookie, second)).toContain("#/two");
    expect(await text(alice.cookie, third)).toContain("#/three");
    expect(await new Library(env.DB, alice.id).origin(first)).toBe("private");
    expect(shared.calls).toEqual([]);
  });

  it("reads a page for everybody at its address without the place on it", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    const url = `https://example.com/shared-${crypto.randomUUID().slice(0, 8)}`;
    const fetchPage = vi.fn(async (_url: string) => ARTICLE);
    await saved(alice.cookie, { url: `${url}#section` });
    await drainQueue({ fetchPage });
    await saved(bob.cookie, { url });
    await drainQueue({ fetchPage });
    expect(fetchPage.mock.calls.map(([asked]) => asked)).toEqual([url]);
  });

  it("is given a hash and never the address", async () => {
    const { cookie } = await createUser();
    const url = "https://example.com/shared-hashed";
    await saved(cookie, { url });
    await drainQueue({ fetchPage: async () => ARTICLE });
    const key = await sharedKey("fetch", sharedAddress(url) ?? "");
    expect(shared.calls.filter(([, kind]) => kind === "fetch")).toEqual([
      ["find", "fetch", key],
      ["keep", "fetch", key],
    ]);
    expect(shared.calls.every(([, , hash]) => /^[0-9a-f]{64}$/.test(hash))).toBe(true);
    expect(JSON.stringify(shared.calls)).not.toContain("example.com");
  });

  it("keeps each member's own copy: deleting one, or the shared page running out, changes no other", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    const url = "https://example.com/shared-copies";
    const first = await saved(alice.cookie, { url });
    await drainQueue({ fetchPage: async () => ARTICLE });
    const second = await saved(bob.cookie, { url });
    await drainQueue({
      fetchPage: async () => {
        throw new Error("fetched twice");
      },
    });
    const before = await text(bob.cookie, second);
    await call(`/items/${first}`, { method: "DELETE", headers: { cookie: alice.cookie } });
    shared.kept.clear();
    expect(await text(bob.cookie, second)).toBe(before);
  });

  it("saves the page all the same when shared work is away", async () => {
    const { cookie } = await createUser();
    shared.away = true;
    const fetchPage = vi.fn(async () => ARTICLE);
    const id = await saved(cookie, { url: "https://example.com/shared-away" });
    await drainQueue({ fetchPage });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(await text(cookie, id)).toContain("saving things");
  });

  it.each(["off", "failed"] as const)("does not keep a read whose browser was %s", async (why) => {
    const { id: userId, cookie } = await createUser();
    const id = await saved(cookie, { url: `https://example.com/shared-unrendered-${why}` });
    await drainQueue({
      fetchPage: async (_url, unrendered) => {
        await unrendered?.(why);
        return ARTICLE;
      },
    });
    // Only the switch has a moment after which the page is worth trying again by itself.
    const job = await env.DB.prepare(
      "SELECT unrendered_at FROM jobs WHERE user_id = ? AND item_id = ? AND stage = 'snapshot'",
    )
      .bind(userId, id)
      .first<{ unrendered_at: number | null }>();
    expect(job?.unrendered_at !== null).toBe(why === "off");
    expect(shared.calls.filter(([, kind]) => kind === "fetch").map(([name]) => name)).toEqual([
      "find",
    ]);
  });
});

describe("a read that was not the page is nobody else's (decision 1510)", () => {
  /** A block page inside the site's own menus: the words of it show once it is extracted. */
  const BLOCKED = `<html><head><title>Your access has been blocked</title></head><body><nav>${"<a href='/x'>Politics</a> ".repeat(200)}</nav><main><article><h1>Your access has been blocked</h1><p>Our site's security protections triggered a block. If you think this was in error, email us. Please include how you got to this webpage and the Cloudflare Ray ID located at the bottom of the page.</p><p>If you would like to inquire about permission to access our content, email us as well.</p><p>Cloudflare Ray ID: a73045cafb6e5e16</p></article></main></body></html>`;
  const status = async (cookie: string, id: string) =>
    ((await (await call(`/items/${id}`, { cookie })).json()) as { status: string }).status;

  it("forgets a block page extraction found, so a Retry and the next save read anew", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    const url = "https://example-news.com/shared-blocked";
    const first = await saved(alice.cookie, { url });
    await drainQueue({ fetchPage: async () => BLOCKED });
    expect(await status(alice.cookie, first)).toBe("failed");
    expect(shared.kept.size).toBe(0);

    const second = await saved(bob.cookie, { url });
    const again = vi.fn(async () => ARTICLE);
    await drainQueue({ fetchPage: again });
    expect(again).toHaveBeenCalledTimes(1);
    expect(await status(bob.cookie, second)).toBe("ready");

    shared.kept.clear();
    await saved(alice.cookie, { url });
    await drainQueue({ fetchPage: again });
    expect(again).toHaveBeenCalledTimes(2);
    expect(await status(alice.cookie, first)).toBe("ready");
  });

  it("gives nobody a bot check that was kept", async () => {
    const { cookie } = await createUser();
    const url = "https://example.com/shared-wall";
    const key = await sharedKey("fetch", sharedAddress(url) ?? "");
    await shared.keep(
      "fetch",
      key,
      key,
      "<html><head><title>Just a moment...</title></head><body><script src='/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1'></script></body></html>",
    );
    const id = await saved(cookie, { url });
    const read = vi.fn(async () => ARTICLE);
    await drainQueue({ fetchPage: read });
    expect(read).toHaveBeenCalledTimes(1);
    expect(await status(cookie, id)).toBe("ready");
    expect(shared.kept.get(`fetch/${key}`)?.value).toBe(ARTICLE);
  });

  it("asks nothing for a block page the member's own browser sent", async () => {
    const { cookie } = await createUser();
    await saved(cookie, { url: "https://example-news.com/shared-blocked-sent", html: BLOCKED });
    await drainQueue();
    expect(shared.calls).toEqual([]);
  });

  it("asks nothing for an address with a port, or without https", async () => {
    const { id: userId, cookie } = await createUser();
    for (const url of ["https://example.com:8443/shared-port", "http://example.com/shared-plain"]) {
      const id = await saved(cookie, { url });
      await drainQueue({ fetchPage: async () => ARTICLE });
      expect(await new Library(env.DB, userId).origin(id)).toBe("private");
    }
    expect(shared.calls).toEqual([]);
  });
});

describe("a public page is extracted once for everybody (decision 999)", () => {
  const repair = () => vi.fn(async ({ html }: { html: string; url: string }) => html);

  it("does the work once, and gives the second member the same page", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    const url = "https://example.com/shared-extracted";
    const first = await saved(alice.cookie, { url });
    await drainQueue({ fetchPage: async () => ARTICLE });
    expect(shared.calls.map(([name, kind]) => `${name} ${kind}`)).toEqual([
      "find fetch",
      "keep fetch",
      "find extract",
      "keep extract",
      "find gist",
      "keep gist",
      "find embed",
      "keep embed",
    ]);
    shared.calls.length = 0;
    const second = await saved(bob.cookie, { url });
    await drainQueue();
    expect(shared.calls.map(([name, kind]) => `${name} ${kind}`)).toEqual([
      "find fetch",
      "find extract",
      "find gist",
      "find embed",
    ]);
    expect(await text(bob.cookie, second)).toBe(await text(alice.cookie, first));
    const item = async (cookie: string, id: string) =>
      (await (await call(`/items/${id}`, { headers: { cookie } })).json()) as { title: string };
    expect((await item(bob.cookie, second)).title).toBe((await item(alice.cookie, first)).title);
  });

  it("reads the page again for an address written another way, whose links are read against it", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    await saved(alice.cookie, { url: "https://example.com/shared-written" });
    await drainQueue({ fetchPage: async () => ARTICLE });
    shared.calls.length = 0;
    await saved(bob.cookie, { url: "https://example.com/shared-written?utm_source=mail" });
    await drainQueue();
    expect(shared.calls.map(([name, kind]) => `${name} ${kind}`)).toEqual([
      "find fetch",
      "find extract",
      "keep extract",
      // The summary's call names the address as it was written, so it is asked again; the
      // vector is made from the title, the summary and the text, which are the same.
      "find gist",
      "keep gist",
      "find embed",
    ]);
  });

  it("keeps a page read with repair apart from one read without", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    const url = "https://example.com/shared-repair";
    const used = repair();
    await saved(alice.cookie, { url });
    await drainQueue({ fetchPage: async () => ARTICLE, repair: used });
    // A member who asked for no processing is given no page a model worked on.
    const kept = await saved(bob.cookie, { url });
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?1").bind(kept).run();
    shared.calls.length = 0;
    await drainQueue();
    expect(shared.calls.map(([name, kind]) => `${name} ${kind}`)).toEqual([
      "find fetch",
      "find extract",
      "keep extract",
    ]);
  });

  it("does the work again when what was kept cannot be read", async () => {
    const { cookie } = await createUser();
    const url = "https://example.com/shared-broken";
    await saved(cookie, { url });
    await drainQueue({ fetchPage: async () => ARTICLE });
    for (const [place, entry] of shared.kept) if (place.startsWith("extract/")) entry.value = "{";
    const other = await createUser();
    const id = await saved(other.cookie, { url });
    await drainQueue();
    expect(await text(other.cookie, id)).toContain("saving things");
  });

  it("keeps no post on X, whose copies X's own rules decide about", async () => {
    const { cookie } = await createUser();
    await saved(cookie, { url: "https://x.com/someone/status/1234567890123456789" });
    await drainQueue({ fetchPage: async () => ARTICLE });
    expect(shared.calls).toEqual([]);
  });
});

describe("a public page is summarised once for everybody (decisions 999 and 1003)", () => {
  it("asks the model for the summary once, and for each member's own line each time", async () => {
    const gateway = resetModels();
    const [alice, bob] = [await createUser(), await createUser()];
    // What the library says about Bob: it may reach his own line, and nothing that is kept.
    const at = Date.now();
    await env.DB.prepare(
      "INSERT INTO topics (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'Beekeeping', ?, ?)",
    )
      .bind(crypto.randomUUID(), bob.id, at, at)
      .run();
    const url = "https://example.com/shared-summarised";
    const first = await saved(alice.cookie, { url });
    await drainQueue({ fetchPage: async () => ARTICLE });
    expect(gateway.summaries()).toHaveLength(1);
    expect(gateway.callsFor("summarise")).toHaveLength(2);
    expect(gateway.callsFor("embed")).toHaveLength(1);

    const second = await saved(bob.cookie, { url });
    await drainQueue();
    // No summary and no vector is made again; the line addressed to Bob is.
    expect(gateway.summaries()).toHaveLength(1);
    expect(gateway.callsFor("embed")).toHaveLength(1);
    expect(gateway.callsFor("summarise")).toHaveLength(3);
    const summary = async (cookie: string, id: string) =>
      (
        (await (await call(`/items/${id}/enrichment`, { headers: { cookie } })).json()) as {
          summary: string;
        }
      ).summary;
    expect(await summary(bob.cookie, second)).toBe(await summary(alice.cookie, first));
    expect(await summary(bob.cookie, second)).toBeTruthy();
    // Nothing of a member is in what is kept.
    const kept = JSON.stringify([...shared.kept.values()].map((entry) => entry.value));
    expect(kept).not.toContain("whyItMatters");
    expect(kept).not.toContain("Beekeeping");
    expect(kept).not.toContain(alice.id);
    expect(kept).not.toContain(bob.id);
  });

  it("asks again for the member when what was kept is not a summary", async () => {
    const gateway = resetModels();
    const [alice, bob] = [await createUser(), await createUser()];
    const url = "https://example.com/shared-badly-kept";
    await saved(alice.cookie, { url });
    await drainQueue({ fetchPage: async () => ARTICLE });
    const [place] = [...shared.kept.keys()].filter((key) => key.startsWith("gist/"));
    const entry = shared.kept.get(place ?? "");
    expect(entry).toBeDefined();
    if (entry) entry.value = JSON.stringify({ gist: "of another shape" });
    const second = await saved(bob.cookie, { url });
    await drainQueue();
    expect(gateway.summaries()).toHaveLength(2);
    const enrichment = (await (
      await call(`/items/${second}/enrichment`, { headers: { cookie: bob.cookie } })
    ).json()) as { summary: string };
    expect(enrichment.summary).toBeTruthy();
  });

  it("summarises for the member alone a page their browser sent", async () => {
    const gateway = resetModels();
    const [alice, bob] = [await createUser(), await createUser()];
    const url = "https://example.com/shared-not-summarised";
    await saved(alice.cookie, { url });
    await drainQueue({ fetchPage: async () => ARTICLE });
    await saved(bob.cookie, { url, html: ARTICLE });
    shared.calls.length = 0;
    await drainQueue();
    expect(gateway.summaries()).toHaveLength(2);
    expect(gateway.callsFor("embed")).toHaveLength(2);
    expect(shared.calls).toEqual([]);
  });
});

describe("what is not public never asks shared work", () => {
  it.each([
    [
      "a page the member's browser sent",
      { url: "https://example.com/private-browser", html: ARTICLE },
    ],
    ["an address with a query string", { url: "https://example.com/private-doc?token=abc" }],
    [
      "an address with a made-up id in its path",
      { url: "https://example.com/d/1aBcD3fGh1jKlmN0pQrStUvWxYz012345/edit" },
    ],
    ["an address with a name in it", { url: "https://reader@example.com/private-named" }],
  ])("%s", async (_name, body) => {
    const { id: userId, cookie } = await createUser();
    const id = await saved(cookie, body);
    await drainQueue({ fetchPage: async () => ARTICLE });
    expect(shared.calls).toEqual([]);
    expect(shared.kept.size).toBe(0);
    expect(await new Library(env.DB, userId).origin(id)).toBe("private");
  });

  it("a page first read by our servers, then sent by the member's browser", async () => {
    const { id: userId, cookie } = await createUser();
    const url = "https://example.com/private-later";
    const id = await saved(cookie, { url });
    await drainQueue({ fetchPage: async () => ARTICLE });
    shared.calls.length = 0;
    await saved(cookie, {
      url,
      html: ARTICLE.replace("saving things", "saving things, signed in"),
    });
    await drainQueue({
      fetchPage: async () => {
        throw new Error("fetched for a page the browser sent");
      },
    });
    expect(shared.calls).toEqual([]);
    expect(await new Library(env.DB, userId).origin(id)).toBe("private");
  });

  // Every stage that would ask for a public page runs here, and none asks.
  it("a page the member's browser sent, with a figure and a recording in it", async () => {
    const gateway = resetModels();
    gateway.description = "A line falls from ninety to twelve.";
    const { cookie } = await createUser();
    const words = (said: string) =>
      `<p>${said} This paragraph has words enough to be read as a part of an ordinary article.</p>`;
    const html = `<!doctype html><html lang="en"><head><title>A walk</title></head><body><article>
      <h1>A walk</h1>${words("Before it.")}
      <figure><img src="https://cdn.example/private-count.png" alt=""><figcaption>Figure 1: the count</figcaption></figure>
      <audio controls src="https://cdn.example/private-walk.mp3"></audio>
      ${words("After it.")}${words("The end of it.")}</article></body></html>`;
    const id = await saved(cookie, { url: "https://example.com/private-walk", html });
    const outcomes = await drainQueue({
      ...noFetch,
      fetchFile: async (address: string) => {
        const sound = address.endsWith(".mp3");
        const bytes = sound
          ? new TextEncoder().encode("We walked up to the tarn before the light went.")
          : new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
        return new Response(bytes, {
          headers: {
            "Content-Type": sound ? "audio/mpeg" : "image/png",
            "Content-Length": String(bytes.byteLength),
          },
        });
      },
    });
    const stages = outcomes.map((outcome) => outcome.body.stage);
    for (const stage of ["snapshot", "extract", "picture", "media", "enrich"])
      expect(stages).toContain(stage);
    expect(gateway.callsFor("describe").length).toBeGreaterThan(0);
    expect(gateway.callsFor("transcribe").length).toBeGreaterThan(0);
    expect(await text(cookie, id)).toContain("walked up to the tarn");
    expect(shared.calls).toEqual([]);
    expect(shared.kept.size).toBe(0);
  });

  it("a picture the member captured from a public page, and what they noted on it", async () => {
    const gateway = resetModels();
    gateway.description = "Three boxes joined by arrows.";
    const { cookie } = await createUser();
    const picture = "https://cdn.example/shared-captured.png";
    const html = `<!doctype html><html lang="en"><head><title>Stages</title></head><body><article>
      <h1>Stages</h1><p>Every saved page passes through a queue of stages, and each can be tried again.</p>
      <figure><img src="${picture}" alt="The stages"><figcaption>The three stages</figcaption></figure>
      <p>The snapshot is kept, so extraction can run again later with a better extractor.</p>
      <p>A third paragraph gives the page words enough to be read as an article.</p></article></body></html>`;
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const deps = {
      ...noFetch,
      fetchPage: async () => html,
      fetchFile: async () =>
        new Response(bytes, {
          headers: { "Content-Type": "image/png", "Content-Length": String(bytes.byteLength) },
        }),
    };
    // The page itself is public, and its work is shared.
    const id = await saved(cookie, { url: "https://example.com/shared-captured" });
    await drainQueue(deps);
    expect(shared.kept.size).toBeGreaterThan(0);
    shared.calls.length = 0;
    const before = JSON.stringify([...shared.kept]);
    const described = gateway.callsFor("describe").length;

    // The capture is the member's: what they chose, and their words about it.
    const made = await call(`/items/${id}/captures`, {
      method: "POST",
      cookie,
      body: JSON.stringify({
        kind: "image",
        source: picture,
        alt: "The stages",
        image: { mediaType: "image/png", data: btoa(String.fromCharCode(...bytes)) },
        note: "CAPTURE-NOTE for the architecture page.",
      }),
    });
    expect(made.status).toBe(201);
    await drainQueue(deps);
    expect(gateway.callsFor("describe").length).toBeGreaterThan(described);
    expect(shared.calls).toEqual([]);
    expect(JSON.stringify([...shared.kept])).toBe(before);
    expect(before).not.toContain("CAPTURE-NOTE");
  });

  it("a book the member gave, with a figure in it", async () => {
    const gateway = resetModels();
    gateway.description = "A plate of a mill.";
    const { id: userId, cookie } = await createUser();
    const book = makeEpub(
      [
        {
          file: "one.xhtml",
          html: `<h1>One</h1><p>A chapter of a book, with words enough to be read as one.</p><figure><img src="../images/cover.jpg" alt=""/><figcaption>Plate 1</figcaption></figure>`,
        },
      ],
      { title: "Plates", author: "Ann Author", language: "en" },
    );
    const upload = await call("/uploads?name=private-plates.epub", {
      method: "POST",
      cookie,
      body: book,
      headers: {
        "Content-Type": "application/epub+zip",
        "Content-Length": String(book.byteLength),
      },
    });
    const { id } = SaveResponse.parse(await upload.json());
    const outcomes = await drainQueue();
    expect(outcomes.map((outcome) => outcome.body.stage)).toEqual([
      "snapshot",
      "extract",
      "picture",
      "enrich",
    ]);
    expect(gateway.callsFor("describe").length).toBeGreaterThan(0);
    expect(shared.calls).toEqual([]);
    expect(shared.kept.size).toBe(0);
    expect(await new Library(env.DB, userId).origin(id)).toBe("private");
  });
});

describe("what a public page shows and plays is described and heard once (decision 999)", () => {
  let gateway: FakeGateway;
  beforeEach(() => {
    gateway = resetModels();
    gateway.description = "A line falls from ninety to twelve.";
  });

  const para = (words: string) =>
    `<p>${words} This paragraph has words enough to be read as a part of an ordinary article.</p>`;
  const page = (body: string) =>
    `<!doctype html><html lang="en"><head><title>A count</title></head><body><article><h1>A count</h1>
     ${para("Before it.")}${body}${para("After it.")}${para("The end of it.")}</article></body></html>`;
  const PICTURE = "https://cdn.example/shared-count.png";
  const FIGURE = page(
    `<figure><img src="${PICTURE}" alt=""><figcaption>Figure 1: the count</figcaption></figure>`,
  );
  const png = async () =>
    new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]), {
      headers: { "Content-Type": "image/png" },
    });
  const described = async (cookie: string, id: string) =>
    picturesOf(
      ItemContent.parse(await (await call(`/items/${id}/content`, { headers: { cookie } })).json())
        .blocks,
    ).map((block) => block.description);
  const kinds = (name: string) =>
    shared.calls.filter(([call]) => call === name).map(([, kind]) => kind);

  it("describes a figure once for two members, and again for a page a browser sent", async () => {
    const [alice, bob, carol] = [await createUser(), await createUser(), await createUser()];
    const url = "https://example.com/shared-figure";
    const deps = { ...noFetch, fetchPage: async () => FIGURE, fetchFile: png };
    const first = await saved(alice.cookie, { url });
    await drainQueue(deps);
    expect(gateway.callsFor("describe")).toHaveLength(1);
    expect(kinds("keep")).toContain("describe");

    const second = await saved(bob.cookie, { url });
    await drainQueue(deps);
    expect(gateway.callsFor("describe")).toHaveLength(1);
    expect(await described(bob.cookie, second)).toEqual(await described(alice.cookie, first));
    expect(await described(bob.cookie, second)).toEqual(["A line falls from ninety to twelve."]);

    // What a member's own browser showed asks nothing and is told nothing.
    shared.calls.length = 0;
    const own = await saved(carol.cookie, { url, html: FIGURE });
    await drainQueue(deps);
    expect(gateway.callsFor("describe")).toHaveLength(2);
    expect(await described(carol.cookie, own)).toEqual(["A line falls from ninety to twelve."]);
    expect(shared.calls).toEqual([]);
  });

  it("keeps no description of a model that said nothing", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    const url = "https://example.com/shared-figure-unsaid";
    const deps = { ...noFetch, fetchPage: async () => FIGURE, fetchFile: png };
    gateway.description = "  ";
    await saved(alice.cookie, { url });
    await drainQueue(deps);
    expect(kinds("find")).toContain("describe");
    expect(kinds("keep")).not.toContain("describe");

    gateway.description = "A line falls from ninety to twelve.";
    const asked = gateway.callsFor("describe").length;
    const second = await saved(bob.cookie, { url });
    await drainQueue(deps);
    expect(gateway.callsFor("describe")).toHaveLength(asked + 1);
    expect(await described(bob.cookie, second)).toEqual(["A line falls from ninety to twelve."]);
  });

  const VIDEO = `https://www.youtube.com/watch?v=sh${crypto.randomUUID().slice(0, 6)}`;
  const VIDEO_PAGE = `<!doctype html><html><head><title>A talk - YouTube</title>
    <meta property="og:title" content="A talk"></head><body><ytd-watch-metadata><h1>A talk</h1>
    <div id="description">How a library keeps saving fast.</div></ytd-watch-metadata></body></html>`;

  it("watches a video once for two members", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    const deps = { ...noFetch, fetchPage: async () => VIDEO_PAGE };
    const first = await saved(alice.cookie, { url: VIDEO });
    await drainQueue(deps);
    expect(kinds("keep")).toContain("transcript");
    // The item's visual pass asks the video model too, and is each member's own.
    const said = (calls = gateway.callsFor("watch")) =>
      calls.filter((call) => JSON.stringify(call.body).includes("Transcribe everything")).length;
    expect(said()).toBe(1);

    const second = await saved(bob.cookie, { url: VIDEO });
    await drainQueue(deps);
    expect(said()).toBe(1);
    expect(await text(bob.cookie, second)).toBe(await text(alice.cookie, first));
    expect(await text(bob.cookie, second)).toContain("Transcript");
  });

  it("keeps no transcript a model broke off", async () => {
    const { cookie } = await createUser();
    gateway.transcriptBreaks = true;
    const url = `https://www.youtube.com/watch?v=br${crypto.randomUUID().slice(0, 6)}`;
    await saved(cookie, { url });
    await drainQueue({ ...noFetch, fetchPage: async () => VIDEO_PAGE });
    expect(kinds("find")).toContain("transcript");
    expect(kinds("keep")).not.toContain("transcript");
  });

  it("hears a recording in a page once for two members", async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    const url = "https://example.com/shared-heard";
    const HEARD = page(`<audio controls src="https://cdn.example/shared-walk.mp3"></audio>`);
    const asked: string[] = [];
    const deps = {
      ...noFetch,
      fetchPage: async () => HEARD,
      fetchFile: async (address: string) => {
        asked.push(address);
        const bytes = new TextEncoder().encode("We walked up to the tarn before the light went.");
        return new Response(bytes, {
          headers: { "Content-Type": "audio/mpeg", "Content-Length": String(bytes.byteLength) },
        });
      },
    };
    const first = await saved(alice.cookie, { url });
    await drainQueue(deps);
    const heard = gateway.callsFor("transcribe").length;
    expect(heard).toBeGreaterThan(0);
    expect(asked).toHaveLength(1);

    const second = await saved(bob.cookie, { url });
    await drainQueue(deps);
    // Neither the file nor the model is asked a second time.
    expect(gateway.callsFor("transcribe")).toHaveLength(heard);
    expect(asked).toHaveLength(1);
    expect(await text(bob.cookie, second)).toBe(await text(alice.cookie, first));
    expect(await text(bob.cookie, second)).toContain("walked up to the tarn");
  });
});
