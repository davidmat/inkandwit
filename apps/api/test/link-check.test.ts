/**
 * Add asks what each pasted link is before it saves (decision 851): a feed to subscribe to, a page
 * that names one, or a page. The links are read and nothing is kept.
 */
import { env } from "cloudflare:test";
import { LinkChecks } from "@library/schema";
import { afterEach, describe, expect, it } from "vitest";
import { useLinkWeb } from "../src/link-check";
import { call, createUser } from "./helpers";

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
