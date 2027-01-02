import { describe, expect, it } from "vitest";
import {
  type Checked,
  connectorFor,
  connectorList,
  readFields,
  recognise,
  registerConnector,
  SOURCE_FAILURES,
  SourceError,
  type SourceIo,
  type SourceState,
} from "../src";
import {
  type FeedCursor,
  feedConnector,
  MAX_FEED_BYTES,
  MAX_JSON_BYTES,
} from "../src/feed/connector";
import type { FeedItem } from "../src/feed/parse";
import { counterConnector } from "../src/testing";
import { boundHtml, HTML_CHARS } from "../src/text";
import { fixture, fixtureBytes } from "./fixtures";

interface Served {
  status?: number;
  body?: string | Uint8Array<ArrayBuffer>;
  headers?: Record<string, string>;
}

/** A stand-in for the internet: answers by address, records every request. */
function web(routes: Record<string, Served | ((request: Request) => Served)>) {
  const requests: Request[] = [];
  const io: SourceIo = {
    now: Date.UTC(2026, 11, 8),
    async fetch(input, init) {
      const request = new Request(input, init);
      requests.push(request);
      const route = routes[request.url];
      if (!route) return new Response("not found", { status: 404 });
      const served = typeof route === "function" ? route(request) : route;
      const response = new Response(served.status === 304 ? null : (served.body ?? ""), {
        status: served.status ?? 200,
        headers: served.headers ?? {},
      });
      Object.defineProperty(response, "url", { value: request.url });
      return response;
    },
  };
  return { io, requests };
}

const utf8 = (text: string) => new TextEncoder().encode(text);
const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

const FEED = "https://fieldnotes.example.org/feed/";

function source(cursor: FeedCursor | null = null, address = FEED): SourceState<FeedCursor> {
  return { address, settings: {}, cursor };
}

async function checkAndMap(state: SourceState<FeedCursor>, io: SourceIo) {
  const checked = await feedConnector.check(state, io);
  const entries = checked.unchanged
    ? []
    : checked.raw.flatMap((raw) => feedConnector.map(raw, state) ?? []);
  return { checked, entries, cursor: feedConnector.cursor(state.cursor, checked, entries) };
}

describe("feed connector", () => {
  it("checks, maps and reports validators as the cursor", async () => {
    const { io } = web({
      [FEED]: {
        body: fixture("wordpress-rss2.xml"),
        headers: { ETag: '"v1"', "Last-Modified": "Fri, 04 Dec 2026 09:12:44 GMT" },
      },
    });
    const { checked, entries, cursor } = await checkAndMap(source(), io);
    expect(checked).toMatchObject({ unchanged: false, title: "Field Notes on Software" });
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      key: "https://fieldnotes.example.org/?p=2201",
      url: "https://fieldnotes.example.org/2026/12/queues-beat-cron/",
      author: "Ana Lima",
    });
    expect(entries[0]?.summary?.length).toBeLessThanOrEqual(400);
    expect(cursor).toMatchObject({ etag: '"v1"', lastModified: "Fri, 04 Dec 2026 09:12:44 GMT" });
    expect(cursor.hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("sends the cursor's validators and treats 304 as unchanged", async () => {
    const { io, requests } = web({
      [FEED]: (request) =>
        request.headers.get("If-None-Match") === '"v1"' ? { status: 304 } : { status: 500 },
    });
    const cursor: FeedCursor = { etag: '"v1"', lastModified: "Fri, 04 Dec 2026 09:12:44 GMT" };
    const { checked, cursor: next } = await checkAndMap(source(cursor), io);
    expect(checked).toEqual({ unchanged: true });
    expect(next).toEqual(cursor);
    expect(requests[0]?.headers.get("If-Modified-Since")).toBe("Fri, 04 Dec 2026 09:12:44 GMT");
  });

  it("recognises an unchanged body when the server ignores validators", async () => {
    const { io } = web({ [FEED]: { body: fixture("wordpress-rss2.xml") } });
    const first = await checkAndMap(source(), io);
    const second = await checkAndMap(source(first.cursor), io);
    expect(second.checked).toEqual({ unchanged: true });
  });

  it("follows the feed a site's page names, and reports the new address", async () => {
    const SITE = "https://fieldnotes.example.org/";
    const { io } = web({
      [SITE]: { body: fixture("site-page.html"), headers: { "Content-Type": "text/html" } },
      [FEED]: { body: fixture("wordpress-rss2.xml") },
    });
    const { checked, entries } = await checkAndMap(source(null, SITE), io);
    expect(checked).toMatchObject({ unchanged: false, address: FEED });
    expect(entries).toHaveLength(2);
  });

  it("recognises a feed, a page that names one, and a page that names none (decision 851)", async () => {
    const SITE = "https://fieldnotes.example.org/";
    const { io } = web({
      [SITE]: { body: fixture("site-page.html"), headers: { "Content-Type": "text/html" } },
      [FEED]: { body: fixture("wordpress-rss2.xml") },
      "https://x.example.com/": { body: fixture("page-without-feed.html") },
    });
    expect(await recognise(FEED, io)).toMatchObject({
      kind: "feed",
      label: "Feed",
      settings: { address: FEED },
      self: true,
    });
    expect(await recognise(SITE, io)).toEqual({
      kind: "feed",
      label: "Feed",
      settings: { address: FEED },
      title: "Field Notes on Software",
      self: false,
    });
    expect(await recognise("https://x.example.com/", io)).toBeNull();
    // An address that does not answer is nothing to subscribe to, not an error.
    expect(await recognise("https://gone.example.com/", io)).toBeNull();
    expect(await recognise("http://127.0.0.1/feed", io)).toBeNull();
  });

  it("keeps a page's feed when its title has an entity that names no character", async () => {
    const SITE = "https://odd.example.org/";
    const page = fixture("site-page.html").replace(
      /<title>[^<]*<\/title>/i,
      "<title>Notes &#x110000; &#55296; &amp; more</title>",
    );
    const { io } = web({
      [SITE]: { body: page, headers: { "Content-Type": "text/html" } },
      [`${SITE}feed/`]: { body: fixture("wordpress-rss2.xml") },
    });
    expect(await recognise(SITE, io)).toMatchObject({
      settings: { address: `${SITE}feed/` },
      title: "Notes \uFFFD \uFFFD & more",
      self: false,
    });
  });

  it("says when a page names no feed, and that checking again will not help", async () => {
    const { io } = web({ "https://x.example.com/": { body: fixture("page-without-feed.html") } });
    const error = await feedConnector
      .check(source(null, "https://x.example.com/"), io)
      .catch((e) => e);
    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ message: SOURCE_FAILURES.page, retry: false });
  });

  it.each([
    [500, "The site answered with an error.", true],
    [404, "There is no feed at this address.", true],
    [410, "There is no feed at this address.", false],
  ])("reports HTTP %i", async (status, message, retry) => {
    const { io } = web({ [FEED]: { status, body: "nope" } });
    await expect(feedConnector.check(source(), io)).rejects.toMatchObject({ message, retry });
  });

  it("reports an unreachable feed", async () => {
    const down: SourceIo = {
      now: 0,
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    };
    await expect(feedConnector.check(source(), down)).rejects.toThrow("The site did not answer.");
  });

  const long = (entry: string, close: string, size = 20_000_000) =>
    `${entry.repeat(Math.ceil(size / entry.length))}${close}`;
  it.each([
    [
      "RSS",
      `<rss version="2.0"><channel><title>Long</title>${long(
        `<item><guid>a</guid><link>https://x.example.com/a</link><description>${"word ".repeat(2000)}</description></item>`,
        "</channel></rss>",
      )}`,
    ],
    [
      "Atom",
      `<feed xmlns="http://www.w3.org/2005/Atom"><title>Long</title>${long(
        `<entry><id>a</id><link href="https://x.example.com/a"/><summary>${"word ".repeat(2000)}</summary></entry>`,
        "</feed>",
      )}`,
    ],
  ])(
    "reads the first entries of 20 MB of %s, each of them whole",
    async (_format, body) => {
      const { io } = web({ [FEED]: { body } });
      const checked = await feedConnector.check(source(), io);
      if (checked.unchanged) throw new Error("unchanged");
      expect(checked.title).toBe("Long");
      expect(checked.raw.length).toBeGreaterThan(400);
      expect(new Set(checked.raw.map((i) => i.summary?.length))).toEqual(new Set([9999]));
    },
    30_000,
  );

  it("refuses only a JSON Feed past its limit", async () => {
    const json = (size: number) =>
      JSON.stringify({ title: "J", items: [{ id: "1", content_text: "x".repeat(size) }] });
    const { io } = web({ [FEED]: { body: json(MAX_FEED_BYTES + 1000) } });
    await expect(feedConnector.check(source(), io)).resolves.toMatchObject({ title: "J" });
    const larger = web({ [FEED]: { body: json(MAX_JSON_BYTES) } });
    await expect(feedConnector.check(source(), larger.io)).rejects.toThrow(SOURCE_FAILURES.size);
  });

  it("keeps the time a feed asks for, and the place it moved to for good", async () => {
    const asks = web({ [FEED]: { status: 429, headers: { "Retry-After": "86400" } } });
    await expect(feedConnector.check(source(), asks.io)).rejects.toMatchObject({
      message: SOURCE_FAILURES.busy,
      waitMs: 86_400_000,
    });
    const to = "https://new.example.com/feed";
    for (const [status, address] of [
      [301, to],
      [302, undefined],
    ] as const) {
      const { io } = web({
        [FEED]: { status, headers: { Location: to } },
        [to]: { body: fixtureBytes("latin1.xml") },
      });
      const checked = await feedConnector.check(source(), io);
      expect(checked.address).toBe(address);
      if (checked.unchanged) throw new Error("unchanged");
      const again = await feedConnector.check(source(checked.marker), io);
      expect(again).toEqual({ unchanged: true, ...(address ? { address } : {}) });
    }
  });

  it("writes every reason as a sentence of the app's", () => {
    for (const sentence of Object.values(SOURCE_FAILURES)) {
      expect(sentence).toMatch(/^[A-Z][^.:()\d]+\.$/);
    }
  });

  const utf16 = (text: string, big: boolean) => {
    const bytes = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++)
      new DataView(bytes.buffer).setUint16(i * 2, text.charCodeAt(i), !big);
    return bytes;
  };
  const cafe = (charset: string) =>
    `<?xml version="1.0" encoding="${charset}"?><rss><channel><title>Café</title></channel></rss>`;
  it.each([
    ["a header that is wrong", latin1(cafe("ISO-8859-1")), "text/xml; charset=utf-8"],
    ["another header that is wrong", utf8(cafe("UTF-8")), "text/xml; charset=ISO-8859-1"],
    ["UTF-16", utf16(`\ufeff${cafe("UTF-16")}`, false), "text/xml"],
    ["UTF-16, the other way round", utf16(`\ufeff${cafe("UTF-16")}`, true), "text/xml"],
    ["UTF-16 without its mark", utf16(cafe("UTF-16"), false), "text/xml"],
  ])("reads the letters of a feed with %s", async (_what, body, type) => {
    const { io } = web({ [FEED]: { body, headers: { "Content-Type": type } } });
    await expect(feedConnector.check(source(), io)).resolves.toMatchObject({ title: "Café" });
  });

  it("decodes the charset the XML declaration names", async () => {
    const { io } = web({ [FEED]: { body: fixtureBytes("latin1.xml") } });
    const { checked, entries } = await checkAndMap(source(), io);
    expect(checked).toMatchObject({ title: "Café Latin" });
    expect(entries[0]?.title).toBe("Crème brûlée");
  });

  it("keeps items without an address, and keys items by guid, then address", () => {
    const state = source();
    const item = (over: Partial<FeedItem>): FeedItem => ({
      id: null,
      url: "https://x.example.com/a",
      elsewhere: null,
      title: null,
      author: null,
      published: null,
      updated: null,
      summary: null,
      content: null,
      html: null,
      fullContent: false,
      image: null,
      enclosures: [],
      kind: "full",
      ...over,
    });
    expect(feedConnector.map(item({ url: null }), state)).toBeNull();
    const site = "https://x.example.com/";
    const post = { url: null, elsewhere: site };
    expect(feedConnector.map(item({ ...post, id: "g1" }), state)).toMatchObject({
      key: "g1",
      url: site,
    });
    const [one, two] = ["One", "Two"].map((summary) =>
      feedConnector.map(item({ ...post, summary }), state),
    );
    expect(one?.key).not.toBe(two?.key);
    expect(feedConnector.map(item({ id: "g1" }), state)?.key).toBe("g1");
    expect(feedConnector.map(item({}), state)?.key).toBe("https://x.example.com/a");
    expect(feedConnector.map(item({ id: "x".repeat(400) }), state)?.key).toMatch(/^hash:/);
    // Without a summary, the start of the content stands in for one.
    const long = "word ".repeat(200);
    expect(feedConnector.map(item({ content: long }), state)?.summary).toMatch(/…$/);
  });

  it("prepares the address from the form", () => {
    expect(feedConnector.prepare({ address: "https://x.example.com/feed#top" })).toEqual({
      address: "https://x.example.com/feed",
      settings: {},
    });
  });
});

describe("connector framework", () => {
  it("lists the feed connector with its subscription form", () => {
    expect(connectorList()).toEqual([
      {
        kind: "feed",
        label: "Feed",
        description: expect.any(String),
        fields: [expect.objectContaining({ name: "address", type: "url", required: true })],
        listFormat: { name: "OPML", accept: expect.stringContaining(".opml") },
        finds: "feeds",
        makes: "feed",
      },
    ]);
    expect(connectorFor("feed")).toBeDefined();
    expect(connectorFor("nope")).toBeUndefined();
  });

  it("checks form values against the connector's fields", () => {
    const feed = connectorFor("feed");
    if (!feed) throw new Error("no feed connector");
    expect(readFields(feed, {})).toBe("Feed or site address is required");
    expect(readFields(feed, { address: "not an address" })).toBe(
      "Feed or site address must be a web address",
    );
    expect(readFields(feed, { address: " example.com/feed ", extra: "dropped" })).toEqual({
      address: "https://example.com/feed",
    });
    expect(readFields(feed, { address: "ftp://example.com/feed" })).toBe(
      "Feed or site address must be a web address",
    );
    expect(readFields(feed, { address: "feed://example.com/rss" })).toEqual({
      address: "https://example.com/rss",
    });
    expect(readFields(feed, { address: "feed:http://example.com/rss" })).toEqual({
      address: "http://example.com/rss",
    });
    // A private address is not a web address a feed can be read from (#248).
    for (const address of ["http://192.168.1.4/feed", "http://localhost:8080/rss", "intranet/feed"])
      expect(readFields(feed, { address })).toBe("Feed or site address must be a web address");
  });

  it("refuses a feed that redirects to a private address, without fetching it (#248)", async () => {
    const { io, requests } = web({
      [FEED]: { status: 302, headers: { Location: "http://169.254.169.254/latest" } },
    });
    await expect(feedConnector.check(source(), io)).rejects.toMatchObject({ retry: false });
    expect(requests.map((r) => r.url)).toEqual([FEED]);
    expect(requests[0]?.redirect).toBe("manual");
  });

  it("stops reading a feed sent without its length once it passes the limit (#248)", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(64 * 1024).fill(32));
      },
    });
    const io: SourceIo = { now: 0, fetch: async () => new Response(endless) };
    await expect(feedConnector.check(source(), io)).rejects.toThrow(SOURCE_FAILURES.page);
    expect(pulled * 64 * 1024).toBeLessThan(MAX_FEED_BYTES + 256 * 1024);
  });

  it("takes a new connector without any other change, and its cursor moves on", async () => {
    const unregister = registerConnector(counterConnector);
    try {
      const counter = connectorFor("counter");
      expect(connectorList().map((c) => c.kind)).toEqual(["feed", "counter"]);
      if (!counter) throw new Error("not registered");
      const settings = readFields(counter, { base: "https://count.example.com" });
      if (typeof settings === "string") throw new Error(settings);
      const prepared = counter.prepare(settings);
      let state: SourceState<unknown> = { ...prepared, cursor: null };
      const keys: string[] = [];
      for (let i = 0; i < 3; i++) {
        const checked = (await counter.check(state, { now: 0, fetch })) as Checked<unknown>;
        const entries = checked.unchanged
          ? []
          : checked.raw.flatMap((raw) => counter.map(raw, state) ?? []);
        keys.push(...entries.map((e) => e.key));
        state = { ...state, cursor: counter.cursor(state.cursor, checked, entries) };
      }
      expect(keys).toEqual(["1", "2", "3"]);
      expect(state.cursor).toEqual({ last: 3 });
    } finally {
      unregister();
    }
    expect(connectorFor("counter")).toBeUndefined();
  });
});

describe("entry HTML size", () => {
  it("cuts a huge entry's HTML at the end of a block, and drops one with no block end", () => {
    const paragraph = `<p>${"word ".repeat(200)}</p>`;
    const huge = paragraph.repeat(Math.ceil((HTML_CHARS * 1.5) / paragraph.length));
    const cut = boundHtml(huge);
    expect(cut?.length).toBeLessThanOrEqual(HTML_CHARS);
    expect(cut?.endsWith("</p>")).toBe(true);
    expect(boundHtml(`<p>${"x".repeat(HTML_CHARS + 10)}`)).toBeNull();
    expect(boundHtml(paragraph)).toBe(paragraph);
  });
});
