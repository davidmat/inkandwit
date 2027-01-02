/**
 * Add asks what each pasted link is before it saves (decision 851): a feed to subscribe to, a page
 * that names one, or a page. The links are read and nothing is kept.
 */
import { env } from "cloudflare:test";
import { LinkChecks, SaveResponse, SourceDiscovery } from "@library/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { switchKey } from "../src/integrations/gateway";
import { DISCOVER_MS, useLinkWeb } from "../src/link-check";
import { call, createUser, withPortalSetting } from "./helpers";

const FIXTURES = import.meta.glob("../../../packages/sources/test/fixtures/*", {
  query: "?raw",
  import: "default",
  eager: true,
});

function fixture(name: string): string {
  const text = FIXTURES[`../../../packages/sources/test/fixtures/${name}`];
  if (text === undefined) throw new Error(`no fixture ${name}`);
  return text;
}

const SITE = "https://fieldnotes.example.org/";
const FEED = "https://fieldnotes.example.org/feed/";
const ARTICLE = "https://plain.example.com/2026/an-essay";

const WEB: Record<string, string> = {
  [SITE]: fixture("site-page.html"),
  [FEED]: fixture("wordpress-rss2.xml"),
  [ARTICLE]: fixture("page-without-feed.html"),
};

afterEach(() => useLinkWeb(null));

async function check(cookie: string, urls: string[]) {
  const response = await call("/links/check", {
    method: "POST",
    cookie,
    body: JSON.stringify({ urls }),
  });
  expect(response.status).toBe(200);
  return LinkChecks.parse(await response.json()).links;
}

describe("checking links before Add saves them (decision 851)", () => {
  it("tells a feed, a site that names one and a page apart, and keeps nothing", async () => {
    const asked: string[] = [];
    useLinkWeb(async (input) => {
      asked.push(input);
      const body = WEB[input];
      return body === undefined
        ? new Response("not found", { status: 404 })
        : new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    });
    const { id, cookie } = await createUser();
    const links = await check(cookie, [FEED, SITE, ARTICLE, "https://gone.example.com/"]);
    expect(links).toEqual([
      {
        url: FEED,
        source: expect.objectContaining({ kind: "feed", settings: { address: FEED }, self: true }),
      },
      {
        url: SITE,
        source: {
          kind: "feed",
          label: "Feed",
          title: "Field Notes on Software",
          settings: { address: FEED },
          self: false,
        },
      },
      { url: ARTICLE, source: null },
      { url: "https://gone.example.com/", source: null },
    ]);
    expect(asked).toEqual([FEED, SITE, ARTICLE, "https://gone.example.com/"]);
    // Nothing was saved or subscribed to.
    for (const table of ["items", "sources"]) {
      const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
        .bind(id)
        .first<{ n: number }>();
      expect(row?.n, table).toBe(0);
    }
  });

  it("answers a link that does not answer as a page, and never reads a private address", async () => {
    const asked: string[] = [];
    useLinkWeb(async (input) => {
      asked.push(input);
      throw new Error("unreachable");
    });
    const { cookie } = await createUser();
    expect(await check(cookie, ["https://down.example.com/feed", "http://127.0.0.1/feed"])).toEqual(
      [
        { url: "https://down.example.com/feed", source: null },
        { url: "http://127.0.0.1/feed", source: null },
      ],
    );
    expect(asked).toEqual(["https://down.example.com/feed"]);
  });

  it("names the member's own item for a page they keep, and never another member's (#881)", async () => {
    useLinkWeb(async () => new Response("not found", { status: 404 }));
    const alice = await createUser();
    const bob = await createUser();
    const save = async () =>
      SaveResponse.parse(
        await (
          await call("/items", {
            method: "POST",
            cookie: alice.cookie,
            body: JSON.stringify({ url: ARTICLE }),
          })
        ).json(),
      );
    const first = await save();
    expect(first.keptBefore).toBeUndefined();
    expect(await save()).toEqual({ ...first, keptBefore: true });
    await call(`/items/${first.id}/shelf`, {
      method: "PUT",
      cookie: alice.cookie,
      body: JSON.stringify({ shelf: "stacks" }),
    });
    expect(await check(alice.cookie, [ARTICLE, SITE])).toEqual([
      { url: ARTICLE, source: null, kept: { id: first.id, title: null, shelf: "stacks" } },
      { url: SITE, source: null },
    ]);
    expect(await check(bob.cookie, [ARTICLE])).toEqual([{ url: ARTICLE, source: null }]);
    // One that failed is read again when it is saved again, so it is not called kept.
    await env.DB.prepare("UPDATE items SET status = 'failed' WHERE id = ?").bind(first.id).run();
    expect(await check(alice.cookie, [ARTICLE])).toEqual([{ url: ARTICLE, source: null }]);
  });

  it("reads each link with a signal that ends when its check ends, so no fetch stays open", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    useLinkWeb(async (input, init) => {
      signals.push(init?.signal);
      return new Response(WEB[input] ?? "", { headers: { "content-type": "text/html" } });
    });
    const { cookie } = await createUser();
    await check(cookie, [ARTICLE]);
    expect(signals.length).toBeGreaterThan(0);
    for (const signal of signals) expect(signal?.aborted).toBe(true);
  });

  it("refuses more than twenty links, and anything but web addresses", async () => {
    const { cookie } = await createUser();
    const many = Array.from({ length: 21 }, (_, i) => `https://example.com/${i}`);
    for (const urls of [many, ["ftp://example.com/feed"], []]) {
      const response = await call("/links/check", {
        method: "POST",
        cookie,
        body: JSON.stringify({ urls }),
      });
      expect(response.status).toBe(400);
    }
  });

  it("needs a session", async () => {
    const response = await call("/links/check", {
      method: "POST",
      body: JSON.stringify({ urls: [FEED] }),
    });
    expect(response.status).toBe(401);
  });
});

describe("finding a site's sources before subscribing (decision 1010)", () => {
  const COMMENTS = "https://fieldnotes.example.org/comments/feed/";
  const settings = (address: string) => ({ kind: "feed", settings: { address } });
  const send = (path: string, cookie: string, body: unknown) =>
    call(path, { method: "POST", cookie, body: JSON.stringify(body) });

  async function discover(cookie: string, address: string) {
    const response = await send("/sources/discover", cookie, settings(address));
    expect(response.status).toBe(200);
    return SourceDiscovery.parse(await response.json());
  }

  function serve(web: Record<string, string>) {
    useLinkWeb(async (input) =>
      web[input] === undefined
        ? new Response("not found", { status: 404 })
        : new Response(web[input]),
    );
  }

  it("offers what a site names, says what the member follows already, and keeps nothing", async () => {
    serve({ ...WEB, [COMMENTS]: fixture("github-atom.xml") });
    const { id, cookie } = await createUser();
    const other = await createUser();
    // Another member's subscription is never this member's.
    expect((await send("/sources", other.cookie, settings(FEED))).status).toBe(201);
    const before = await discover(cookie, "fieldnotes.example.org");
    expect(before.problem).toBeNull();
    expect(before.sources.map((s) => [s.settings.address, s.self, s.sourceId])).toEqual([
      [FEED, false, null],
      [COMMENTS, false, null],
    ]);
    expect(before.sources[0]).toMatchObject({ detail: "RSS", title: expect.any(String) });
    expect(before.sources[0]?.latest.length).toBeGreaterThan(0);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?")
      .bind(id)
      .first<{ n: number }>();
    expect(count?.n).toBe(0);

    // What it offered subscribes as it is, and is then known as followed.
    const chosen = before.sources[0];
    const made = await send("/sources", cookie, { kind: "feed", settings: chosen?.settings });
    expect(made.status).toBe(201);
    const { id: sourceId } = (await made.json()) as { id: string };
    const after = await discover(cookie, SITE);
    expect(after.sources.map((s) => s.sourceId)).toEqual([sourceId, null]);
  });

  it("leads a podcast app's address to the show's own feed (#1168)", async () => {
    const feed = "https://shows.example.org/show.xml";
    const show = "https://podcasts.apple.com/us/podcast/the-show/id123456789";
    const directory = "https://itunes.apple.com/lookup?id=123456789&entity=podcast";
    const asked: string[] = [];
    useLinkWeb(async (input) => {
      asked.push(input);
      if (input === feed) return new Response(fixture("wordpress-rss2.xml"));
      if (input === directory)
        return Response.json({ results: [{ collectionId: 123456789, feedUrl: feed }] });
      return new Response("<!doctype html><html><head><title>A show</title></head></html>");
    });
    const { cookie } = await createUser();
    for (const address of [
      show,
      `${show}?i=1000600000000`,
      "https://overcast.fm/itunes123456789",
    ]) {
      const { sources, problem } = await discover(cookie, address);
      expect(problem, address).toBeNull();
      expect(sources, address).toMatchObject([{ settings: { address: feed }, sourceId: null }]);
      expect(sources[0]?.latest.length).toBeGreaterThan(0);
    }
    // In Add it stays a page that can be saved, with its feed beside it.
    expect(await check(cookie, [`${show}?i=1000600000000`])).toMatchObject([
      { source: { settings: { address: feed }, self: false } },
    ]);
    // Switched off, the address is looked at like any other.
    asked.length = 0;
    await withPortalSetting(switchKey("podcasts"), "0", async () => {
      expect((await discover(cookie, show)).sources).toEqual([]);
    });
    expect(asked).toContain(show);
    expect(asked).not.toContain(directory);
  });

  it("answers a feed's own address as the source itself", async () => {
    serve(WEB);
    const { cookie } = await createUser();
    const { sources } = await discover(cookie, FEED);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ self: true, settings: { address: FEED } });
  });

  it("says why an address could not be read, and refuses one that is no web address", async () => {
    serve(WEB);
    const { cookie } = await createUser();
    expect(await discover(cookie, "https://gone.example.com/")).toEqual({
      sources: [],
      problem: "There is no page at this address.",
    });
    for (const address of ["http://127.0.0.1/feed", "nonsense"]) {
      const response = await send("/sources/discover", cookie, settings(address));
      expect(response.status).toBe(422);
    }
    const unknown = await send("/sources/discover", cookie, { kind: "nope", settings: {} });
    expect(unknown.status).toBe(422);
  });

  it("says that a look was cut short when it had found nothing by then", async () => {
    let waiting = () => {};
    const slow = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      useLinkWeb((input, init) => {
        if (input === SITE) return Promise.resolve(new Response(WEB[SITE] ?? ""));
        waiting();
        const signal = init?.signal as AbortSignal;
        return new Promise((_, reject) => {
          if (signal.aborted) reject(signal.reason);
          signal.addEventListener("abort", () => reject(signal.reason));
        });
      });
      const { cookie } = await createUser();
      const answer = discover(cookie, SITE);
      await slow;
      vi.advanceTimersByTime(DISCOVER_MS);
      expect(await answer).toEqual({ sources: [], problem: "The site took too long to answer." });
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers with what it found when its time is up, and leaves no fetch open", async () => {
    const signals: AbortSignal[] = [];
    let waiting = () => {};
    const slow = new Promise<void>((resolve) => {
      waiting = resolve;
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      useLinkWeb((input, init) => {
        const signal = init?.signal as AbortSignal;
        signals.push(signal);
        if (input !== COMMENTS) return Promise.resolve(new Response(WEB[input] ?? ""));
        waiting();
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        );
      });
      const { cookie } = await createUser();
      const answer = discover(cookie, SITE);
      await slow;
      vi.advanceTimersByTime(DISCOVER_MS);
      expect((await answer).sources.map((s) => s.settings.address)).toEqual([FEED]);
      for (const signal of signals) expect(signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
