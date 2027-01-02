import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import type { FeedPageEntry, FeedRecipe } from "@library/schema";
import { parseFeed } from "@library/sources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { FeedsService } from "../src";
import { MAX_ROBOTS, ROBOTS_LIFETIME_MS, useWeb } from "../src/page";
import { RUN_LIMIT, runDue } from "../src/run";
import {
  feedById,
  MAX_FEEDS,
  MAX_INTERVAL_MS,
  MAX_PREVIEWS,
  PREVIEW_HOLD_MS,
  REST_AFTER_MS,
  UNREAD_LIFETIME_MS,
} from "../src/store";

const T0 = Date.UTC(2026, 11, 22, 12);
const HOUR = 3600_000;
const RECIPE: FeedRecipe = { entry: "li", link: "a", title: null, date: "time", summary: null };

/** The web: what each address answers, and what was asked of it. */
let site: Record<string, (init?: RequestInit) => Response>;
let asked: { url: string; headers: Headers }[];

const html = (rows: [path: string, title: string, date?: string][], head = "") =>
  new Response(
    `<!doctype html><html><head><title>News</title>${head}</head><body><ul>${rows
      .map(([p, t, d]) => `<li><a href="${p}">${t}</a>${d ? `<time>${d}</time>` : ""}</li>`)
      .join("")}</ul></body></html>`,
    { headers: { "Content-Type": "text/html", ETag: '"v1"' } },
  );

const service = () => new FeedsService(createExecutionContext(), env);

async function get(path: string, headers: Record<string, string> = {}) {
  const ctx = createExecutionContext();
  const answer = await worker.fetch(
    new Request(`http://localhost:8793${path}`, { headers }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return answer;
}

/** Makes a feed as the API does: the page is opened, and a recipe's entries come with it. */
async function make(pageUrl: string, entries: FeedPageEntry[]) {
  const made = await service().make({ pageUrl, title: "News", recipe: RECIPE, entries });
  if ("problem" in made) throw new Error(made.problem);
  return made;
}
const entry = (url: string, title: string, published: number | null = null): FeedPageEntry => ({
  url,
  title,
  published,
  summary: null,
});
const items = async (id: string) => {
  const feed = parseFeed(
    await (await get(`/${id}.atom`)).text(),
    `http://localhost:8793/${id}.atom`,
  );
  if (feed.format === "html") throw new Error("no feed");
  return feed.items.map((i) => [i.url, i.title, i.published]);
};

beforeEach(async () => {
  site = {};
  asked = [];
  vi.useFakeTimers({ now: T0, toFake: ["Date"] });
  await env.DB.batch(["entries", "feeds", "robots"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  useWeb(async (url, init) => {
    asked.push({ url, headers: new Headers(init?.headers) });
    return site[url]?.(init) ?? new Response("none", { status: 404 });
  });
});
afterEach(() => {
  useWeb(null);
  vi.useRealTimers();
});

it("has its headers on every answer (decision 1085)", async () => {
  for (const path of ["/health", "/", "/feeds/none.xml"]) {
    const { headers } = await get(path);
    expect(headers.get("Content-Security-Policy"), path).toContain("default-src 'none'");
    expect(headers.get("X-Content-Type-Options"), path).toBe("nosniff");
    expect(headers.get("Strict-Transport-Security"), path).toBeTruthy();
  }
});

describe("how many feeds there may be", () => {
  /** Feeds made one after another, read or not. */
  const fill = (n: number, readAt: number | null) =>
    env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
       INSERT INTO feeds (id, page_url, title, recipe, created_at, changed_at, interval_ms, next_run_at, last_read_at)
       SELECT 'f' || i, 'https://many.example/' || i, 'Many', '{}', ?2 + i, ?2, 1, ?2, ?3 FROM n`,
    )
      .bind(n, T0 - HOUR, readAt)
      .run();
  const count = () => env.DB.prepare("SELECT COUNT(*) AS n FROM feeds").first("n");

  it("lets the oldest preview go for a new one, so previews never use the feeds up", async () => {
    await fill(MAX_FEEDS, null);
    const made = await make("https://a.example/news", [entry("https://a.example/1", "One", T0)]);
    expect(made.latest).toHaveLength(1);
    expect(await count()).toBe(MAX_PREVIEWS);
    expect(await feedById(env.DB, "f1")).toBeNull();
    expect(await feedById(env.DB, `f${MAX_FEEDS}`)).not.toBeNull();
  });

  it("makes no more once there are as many read ones as there may be, and drops none", async () => {
    await fill(MAX_FEEDS, T0);
    site["https://a.example/news"] = () => html([["/1", "One"]]);
    // Said when the page is opened, before anybody pays for its recipe.
    expect(await service().open("https://a.example/news")).toEqual({ problem: "full" });
    // A feed there is can still be had.
    expect(await service().open("https://many.example/1")).toHaveProperty("feed");
    expect(
      await service().make({
        pageUrl: "https://a.example/news",
        title: "News",
        recipe: RECIPE,
        entries: [],
      }),
    ).toEqual({ problem: "full" });
    expect(await count()).toBe(MAX_FEEDS);
  });

  it("keeps a preview somebody may still be looking at, however many there are", async () => {
    await fill(MAX_PREVIEWS + 5, null);
    await env.DB.prepare("UPDATE feeds SET created_at = ?")
      .bind(T0 - PREVIEW_HOLD_MS + 1)
      .run();
    await make("https://a.example/news", []);
    expect(await count()).toBe(MAX_PREVIEWS + 6);
  });

  it("drops no preview for a feed that was refused or is already there", async () => {
    await fill(MAX_PREVIEWS + 5, null);
    await make("https://many.example/1", []);
    expect(await count()).toBe(MAX_PREVIEWS + 5);
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
       INSERT INTO feeds (id, page_url, title, recipe, created_at, changed_at, interval_ms, next_run_at, last_read_at)
       SELECT 'r' || i, 'https://read.example/' || i, 'Read', '{}', ?2, ?2, 1, ?2, ?2 FROM n`,
    )
      .bind(MAX_FEEDS, T0)
      .run();
    await expect(make("https://a.example/news", [])).rejects.toThrow("full");
    expect(await count()).toBe(MAX_FEEDS + MAX_PREVIEWS + 5);
  });
});

describe("opening a page", () => {
  it("answers the page, and later the feed made for it, without reading it again", async () => {
    site["https://a.example/news"] = () => html([["/1", "One"]]);
    expect(await service().open(" https://a.example/news#top ")).toMatchObject({
      page: { url: "https://a.example/news", title: "News" },
    });
    const made = await make("https://a.example/news", [entry("https://a.example/1", "One", T0)]);
    asked = [];
    expect(await service().open("https://a.example/news")).toEqual({ feed: made });
    expect(asked).toEqual([]);
    expect(made).toMatchObject({
      title: "News",
      address: `http://localhost:8793/${made.id}.atom`,
      latest: [{ title: "One", publishedAt: T0 }],
    });
    // A second maker gets the first one's feed.
    expect((await make("https://a.example/news", [])).id).toBe(made.id);
  });

  it.each([
    ["not an address", "news", "address"],
    ["a private host", "http://127.0.0.1/", "address"],
    ["a name and password", "https://me:secret@a.example/", "address"],
    ["a page that is gone", "https://a.example/none", "gone"],
    ["a refusal", "https://a.example/refused", "refused"],
    ["a failing server", "https://a.example/down", "unreachable"],
    ["something else than a page", "https://a.example/data", "no-page"],
  ])("says what is wrong with %s", async (_what, address, problem) => {
    site["https://a.example/refused"] = () => new Response("", { status: 403 });
    site["https://a.example/down"] = () => new Response("", { status: 502 });
    site["https://a.example/data"] = () => Response.json({});
    expect(await service().open(address)).toEqual({ problem });
  });

  it("honours robots.txt, read once a day, and takes a failing one for a no", async () => {
    site["https://a.example/robots.txt"] = () => new Response("User-agent: *\nDisallow: /private");
    site["https://a.example/private"] = () => html([["/1", "One"]]);
    site["https://a.example/news"] = () => html([["/1", "One"]]);
    expect(await service().open("https://a.example/private")).toEqual({ problem: "robots" });
    expect(asked.map((a) => a.url)).toEqual(["https://a.example/robots.txt"]);
    expect(await service().open("https://a.example/news")).toHaveProperty("page");
    expect(asked.filter((a) => a.url.endsWith("robots.txt"))).toHaveLength(1);
    site["https://b.example/robots.txt"] = () => new Response("", { status: 503 });
    site["https://b.example/news"] = () => html([["/1", "One"]]);
    expect(await service().open("https://b.example/news")).toEqual({ problem: "unreachable" });
  });

  it("keeps of a long robots.txt what is about this robot, and obeys it (#823)", async () => {
    const kept = () =>
      env.DB.prepare("SELECT body FROM robots WHERE origin = 'https://a.example'").first<string>(
        "body",
      );
    const others = "User-agent: other\nDisallow: /a-path-for-another-robot\n".repeat(9_000);
    expect(others.length).toBeGreaterThan(450_000);
    site["https://a.example/robots.txt"] = () =>
      new Response(`${others}User-agent: *\nDisallow: /private\n`);
    site["https://a.example/news"] = () => html([["/1", "One"]]);
    expect(await service().open("https://a.example/private")).toEqual({ problem: "robots" });
    expect(await service().open("https://a.example/news")).toHaveProperty("page");
    expect((await kept())?.length).toBeLessThan(100);

    // More rules for everybody than are kept: taken to allow nothing, for a day.
    vi.setSystemTime(T0 + ROBOTS_LIFETIME_MS);
    const many = Array.from({ length: 2_000 }, (_, i) => `Disallow: /closed-${i}`).join("\n");
    site["https://a.example/robots.txt"] = () => new Response(`User-agent: *\n${many}`);
    expect(await service().open("https://a.example/news")).toEqual({ problem: "robots" });
    expect((await kept())?.length).toBeLessThan(100);
  });

  it("lets a robots.txt go after its day, and keeps no more sites than it may (#823)", async () => {
    const count = () => env.DB.prepare("SELECT COUNT(*) AS n FROM robots").first<number>("n");
    await env.DB.prepare(
      `INSERT INTO robots (origin, body, read_at)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
       SELECT 'https://' || i || '.example', '', ?2 - i FROM n`,
    )
      .bind(MAX_ROBOTS, T0)
      .run();
    for (const name of ["a", "b"]) {
      site[`https://${name}.example/news`] = () => html([["/1", "One"]]);
      expect(await service().open(`https://${name}.example/news`)).toHaveProperty("page");
    }
    expect(await count()).toBe(MAX_ROBOTS);
    const gone = await env.DB.prepare("SELECT 1 FROM robots WHERE origin IN (?, ?)")
      .bind(`https://${MAX_ROBOTS}.example`, `https://${MAX_ROBOTS - 1}.example`)
      .all();
    expect(gone.results).toEqual([]);

    // All but the two just read are a day old by now.
    await runDue(env.DB, T0 + ROBOTS_LIFETIME_MS - 1);
    expect(await count()).toBe(2);
    await runDue(env.DB, T0 + ROBOTS_LIFETIME_MS);
    expect(await count()).toBe(0);
  });

  it("tells the size of its database", async () => {
    expect(await service().size()).toBeGreaterThan(0);
  });

  it("asks the robots.txt of the site a page moved to, before the page itself", async () => {
    site["https://a.example/news"] = () => Response.redirect("https://c.example/closed", 301);
    site["https://c.example/closed"] = () => html([["/1", "One"]]);
    site["https://c.example/robots.txt"] = () =>
      new Response("User-agent: LibraryBot\nDisallow: /");
    expect(await service().open("https://a.example/news")).toEqual({ problem: "robots" });
    expect(asked.map((a) => a.url)).toEqual([
      "https://a.example/robots.txt",
      "https://a.example/news",
      "https://c.example/robots.txt",
    ]);
  });
});

describe("a feed", () => {
  it("reads as Atom and as JSON Feed, unlisted, and answers conditional requests", async () => {
    const { id } = await make("https://a.example/news", [
      entry("https://a.example/2", "Two & more", T0 - HOUR),
      entry("https://a.example/1", "One", T0 - 2 * HOUR),
    ]);
    for (const [format, type] of [
      ["atom", "application/atom+xml"],
      ["json", "application/feed+json"],
    ]) {
      const answer = await get(`/${id}.${format}`);
      expect(answer.headers.get("Content-Type")).toContain(type);
      expect(answer.headers.get("X-Robots-Tag")).toBe("noindex");
      const feed = parseFeed(await answer.text(), "http://localhost:8793/");
      expect(feed).toMatchObject({
        title: "News",
        items: [{ url: "https://a.example/2", title: "Two & more" }, { title: "One" }],
      });
      const etag = answer.headers.get("ETag") ?? "";
      expect((await get(`/${id}.${format}`, { "If-None-Match": `W/${etag}` })).status).toBe(304);
    }
    expect((await get(`/${"0".repeat(32)}.atom`)).status).toBe(404);
    expect((await get("/")).status).toBe(404);
  });

  it("keeps an entry's identity and date from read to read, also without a date", async () => {
    const { id } = await make("https://a.example/news", [
      entry("https://a.example/2", "Two"),
      entry("https://a.example/1", "One"),
    ]);
    const first = await items(id);
    expect(first.map((i) => i[2])).toEqual([T0, T0 - 1000]);
    vi.setSystemTime(T0 + 5 * HOUR);
    site["https://a.example/news"] = () =>
      html([
        ["/3", "Three", "December 21, 2026"],
        ["/2", "Two, corrected", "December 1, 2026"],
        ["/1", "One"],
      ]);
    await service().run(id);
    expect(await items(id)).toEqual([
      ["https://a.example/2", "Two, corrected", T0],
      ["https://a.example/1", "One", T0 - 1000],
      ["https://a.example/3", "Three", Date.UTC(2026, 11, 21)],
    ]);
  });
});

describe("the scheduled run", () => {
  const page = "https://a.example/news";
  const start = async () => {
    const { id } = await make(page, [entry("https://a.example/1", "One", T0)]);
    await get(`/${id}.atom`);
    return id;
  };

  it("reads what is due, conditionally, and settles on how often", async () => {
    const id = await start();
    site[page] = () =>
      html([
        ["/1", "One"],
        ["/2", "Two"],
      ]);
    expect(await runDue(env.DB, T0 + HOUR)).toMatchObject({ read: 0 });
    expect(await runDue(env.DB, T0 + 3 * HOUR)).toMatchObject({ read: 1 });
    expect(await feedById(env.DB, id)).toMatchObject({ last_found: 2, interval_ms: 1.5 * HOUR });
    site[page] = (init) => {
      expect(new Headers(init?.headers).get("If-None-Match")).toBe('"v1"');
      return new Response(null, { status: 304 });
    };
    let at = T0 + 3 * HOUR;
    for (let i = 0; i < 20; i++) {
      at = (await feedById(env.DB, id))?.next_run_at ?? 0;
      await get(`/${id}.atom`);
      await runDue(env.DB, at);
    }
    expect(await feedById(env.DB, id)).toMatchObject({
      interval_ms: MAX_INTERVAL_MS,
      last_found: 2,
      failures: 0,
      changed_at: T0 + 3 * HOUR,
    });
  });

  it("backs off while the page fails, says when its recipe finds nothing, and recovers", async () => {
    const id = await start();
    site[page] = () => new Response("", { status: 500 });
    await runDue(env.DB, T0 + 3 * HOUR);
    const failed = await feedById(env.DB, id);
    expect(failed).toMatchObject({ problem: "unreachable", failing_since: T0 + 3 * HOUR });
    site[page] = () => html([]);
    await runDue(env.DB, failed?.next_run_at ?? 0);
    const empty = await feedById(env.DB, id);
    expect(empty).toMatchObject({
      problem: "empty",
      failures: 2,
      last_found: 0,
      failing_since: T0 + 3 * HOUR,
    });
    expect((empty?.next_run_at ?? 0) - (failed?.next_run_at ?? 0)).toBe(6 * HOUR);
    // What the feed had stays in it.
    expect(await items(id)).toHaveLength(1);
    site[page] = () =>
      html(
        [
          ["/1", "One"],
          ["/2", "Two"],
        ],
        '<link rel="alternate" type="application/rss+xml" href="/feed.xml">',
      );
    await runDue(env.DB, empty?.next_run_at ?? 0);
    expect((await service().list())[0]).toMatchObject({
      problem: null,
      failingSince: null,
      lastFound: 2,
      ownFeed: "https://a.example/feed.xml",
    });
  });

  it("backs off for a fault of its own too, and logs no address", async () => {
    const id = await start();
    site[page] = () => html([["/1", "One"]]);
    await env.DB.prepare("UPDATE feeds SET recipe = 'no recipe' WHERE id = ?").bind(id).run();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await runDue(env.DB, T0 + 3 * HOUR);
      expect(logged.mock.calls).toEqual([["feed run failed", id, "SyntaxError"]]);
    } finally {
      logged.mockRestore();
    }
    const row = await feedById(env.DB, id);
    expect(row).toMatchObject({ problem: "failed", failures: 1, failing_since: T0 + 3 * HOUR });
    expect(row?.next_run_at).toBe(T0 + 6 * HOUR);
  });

  it("counts a read that never came back as failed, and reads the healthy feeds first", async () => {
    const stuck = await make("https://a.example/stuck", []);
    await get(`/${stuck.id}.atom`);
    let end = () => {};
    const never = new Promise<Response>((_, fail) => {
      end = () => fail(new Error("the run was ended"));
    });
    site["https://a.example/stuck"] = (() => never) as unknown as () => Response;
    const at = T0 + 48 * HOUR;
    vi.setSystemTime(at);
    const run = runDue(env.DB, at);
    // While the page is out: what the feed says if the platform ends the run now.
    await vi.waitFor(() => expect(asked.some((a) => a.url.endsWith("/stuck"))).toBe(true));
    const held = await feedById(env.DB, stuck.id);
    expect(held).toMatchObject({ failures: 1, problem: "failed", failing_since: at });
    expect(held?.next_run_at).toBeGreaterThanOrEqual(at + HOUR);
    end();
    await run;
    // The failure that did come back is the same one, not a second.
    expect(await feedById(env.DB, stuck.id)).toMatchObject({
      failures: 1,
      problem: "unreachable",
    });

    // Due the longest, and still behind every feed that works.
    await env.DB.prepare("UPDATE feeds SET next_run_at = 0").run();
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
       INSERT INTO feeds (id, page_url, title, recipe, created_at, changed_at, interval_ms, next_run_at, last_read_at)
       SELECT 'h' || i, 'https://a.example/h' || i, 'H', '{}', ?2, ?2, 1, 1, ?2 FROM n`,
    )
      .bind(RUN_LIMIT, Date.now())
      .run();
    asked = [];
    expect((await runDue(env.DB, Date.now())).read).toBe(RUN_LIMIT + 1);
    const pages = asked.map((a) => a.url).filter((u) => !u.endsWith("robots.txt"));
    expect(pages).toHaveLength(RUN_LIMIT + 1);
    expect(pages.indexOf("https://a.example/stuck")).toBe(RUN_LIMIT);
  });

  it("leaves paused and resting feeds alone, and drops previews nobody took", async () => {
    const id = await start();
    const { id: unread } = await make("https://a.example/other", [
      entry("https://a.example/9", "Nine"),
    ]);
    site[page] = () =>
      html([
        ["/1", "One"],
        ["/2", "Two"],
      ]);
    await service().setPaused(id, true);
    expect(await runDue(env.DB, T0 + 4 * HOUR)).toEqual({ read: 0, dropped: 0 });
    await service().setPaused(id, false);
    const late = T0 + REST_AFTER_MS + HOUR;
    vi.setSystemTime(late);
    expect(await runDue(env.DB, late)).toEqual({ read: 0, dropped: 1 });
    expect(await feedById(env.DB, unread)).toBeNull();
    expect((await service().list())[0]?.state).toBe("resting");
    // Read again, it is due again.
    await get(`/${id}.atom`);
    expect(await runDue(env.DB, late)).toMatchObject({ read: 1 });
    expect((await service().list())[0]?.state).toBe("active");
    expect(UNREAD_LIFETIME_MS).toBeLessThan(REST_AFTER_MS);
  });
});

describe("what a feed holds (#1171, #1172, #1174)", () => {
  const page = "https://a.example/news";
  const rows = (...given: [string, string, string?][]) => {
    site[page] = () => html(given);
  };

  it("serves a piece that is new on the page however old its date is", async () => {
    const old = Array.from({ length: 50 }, (_, i) =>
      entry(`https://a.example/${i}`, `Paper ${i}`, T0 - (i + 1) * 24 * HOUR),
    );
    const { id } = await make(page, old);
    vi.setSystemTime(T0 + 5 * HOUR);
    rows(["/late", "A late one", "October 1, 2026"], ["/0", "Paper 0"]);
    await service().run(id);
    const served = await items(id);
    expect(served).toHaveLength(50);
    expect(served.at(-1)).toEqual(["https://a.example/late", "A late one", Date.UTC(2026, 9, 1)]);
  });

  it("keeps the page's order among pieces of one day", async () => {
    const day = "December 20, 2026";
    const { id } = await make(page, []);
    rows(["/b", "First", day], ["/a", "Second", day], ["/c", "Third", day]);
    await service().run(id);
    expect((await items(id)).map((i) => i[1])).toEqual(["First", "Second", "Third"]);
  });

  it("knows a piece again when only its address was dressed differently", async () => {
    const { id } = await make(page, []);
    rows(
      ["/a?utm_source=home&utm_medium=list", "A"],
      ["/b/", "B"],
      ["http://a.example/c", "C"],
      ["/d?ref=slot1", "D"],
    );
    await service().run(id);
    const first = await items(id);
    expect(first).toHaveLength(4);
    vi.setSystemTime(T0 + 5 * HOUR);
    rows(
      ["/a?utm_source=front", "A"],
      ["/b", "B"],
      ["https://a.example/c", "C"],
      ["/d?ref=slot2", "D"],
    );
    await service().run(id);
    expect(await items(id)).toEqual(first);
  });

  it("has one feed for a page, however its address is written", async () => {
    const { id } = await make(page, []);
    for (const other of [`${page}?utm_source=mail`, `${page}/`, "http://a.example/news"]) {
      expect(await service().known(other), other).toMatchObject({ feed: { id } });
      expect((await make(other, [])).id, other).toBe(id);
    }
    expect(await service().known(`${page}?page=2`)).toBeNull();
    expect(asked).toEqual([]);
  });

  it("drops what only the recipe before found, and keeps what has left the page", async () => {
    const { id } = await make(page, [
      entry("https://a.example/1", "One"),
      entry("https://a.example/about", "About"),
      entry("https://a.example/gone", "An older piece"),
    ]);
    site[page] = () =>
      new Response(
        `<html><body><nav><a href="/about">About</a></nav><ul><li class="p"><a href="/1">One</a></li>
         <li class="p"><a href="/2">Two</a></li></ul></body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    await service().change(id, { title: "", recipe: { ...RECIPE, entry: "li.p" } });
    expect((await items(id)).map((i) => i[1]).sort()).toEqual(["An older piece", "One", "Two"]);
  });

  it("lets a resting feed make room, and forgets one nobody has read for a year", async () => {
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
       INSERT INTO feeds (id, page_url, title, recipe, created_at, changed_at, interval_ms, next_run_at, last_read_at)
       SELECT 'f' || i, 'https://many.example/' || i, 'Many', '{}', ?2, ?2, 1, ?2, ?2 FROM n`,
    )
      .bind(MAX_FEEDS, T0 - 330 * 24 * HOUR)
      .run();
    rows(["/1", "One"]);
    expect(await service().open(page)).toHaveProperty("page");
    await make(page, []);
    expect(await runDue(env.DB, T0)).toEqual({ read: 0, dropped: 0 });
    expect(await runDue(env.DB, T0 + 36 * 24 * HOUR)).toMatchObject({ dropped: MAX_FEEDS + 1 });
  });
});

describe("a feed whose page was laid out anew (#1167)", () => {
  const page = "https://a.example/news";
  const DAY = 24 * HOUR;
  const anew = `<html><body><article><h2><a href="/1">One</a></h2></article>
    <article><h2><a href="/2">Two</a></h2></article></body></html>`;
  const NEW: FeedRecipe = { entry: "article", link: "a", title: null, date: null, summary: null };
  /** A feed somebody reads, whose recipe has found nothing since the first scheduled run. */
  async function lost() {
    const { id } = await make(page, [entry("https://a.example/1", "One", T0 - DAY)]);
    await get(`/${id}.atom`);
    site[page] = () => new Response(anew, { headers: { "Content-Type": "text/html" } });
    vi.setSystemTime(T0 + 3 * HOUR);
    await runDue(env.DB, Date.now());
    expect(await feedById(env.DB, id)).toMatchObject({ problem: "empty" });
    return id;
  }

  it("is mended for who asks next: the same address, and the dates it had", async () => {
    const id = await lost();
    // A page may be down for a day: the feed is given as it is until the recipe is surely broken.
    expect(await service().known(page)).toMatchObject({ feed: { id } });
    vi.setSystemTime(T0 + 4 * DAY);
    expect(await service().known(page)).toBeNull();
    const opened = await service().open(page);
    expect(opened).toMatchObject({ page: { url: page }, repairs: id });
    const mended = await service().make({
      pageUrl: page,
      title: "Another name",
      recipe: NEW,
      entries: [entry("https://a.example/1", "One"), entry("https://a.example/2", "Two")],
      repairs: id,
    });
    expect(mended).toMatchObject({ id, title: "News" });
    expect(await items(id)).toEqual([
      ["https://a.example/2", "Two", T0 + 4 * DAY - 1000],
      ["https://a.example/1", "One", T0 - DAY],
    ]);
    expect(await service().feed(id)).toMatchObject({ problem: null, recipe: NEW, lastFound: 2 });
    expect(await service().known(page)).toMatchObject({ feed: { id } });
    // And it goes on being read with the new recipe.
    await runDue(env.DB, T0 + 5 * DAY);
    expect(await feedById(env.DB, id)).toMatchObject({ problem: null, last_found: 2 });
  });

  it("is named once a week for the app to mend, and told once it has failed for a week", async () => {
    const id = await lost();
    expect(await service().ailing()).toEqual({ failing: 0, repair: null });
    vi.setSystemTime(T0 + 4 * DAY);
    expect(await service().ailing()).toEqual({ failing: 0, repair: id });
    expect(await service().ailing()).toEqual({ failing: 0, repair: null });
    vi.setSystemTime(T0 + 12 * DAY);
    expect(await service().ailing()).toEqual({ failing: 1, repair: id });
    // One that is paused, or that nobody reads, is nobody's trouble.
    await service().setPaused(id, true);
    vi.setSystemTime(T0 + 25 * DAY);
    expect(await service().ailing()).toEqual({ failing: 0, repair: null });
    expect(await service().known(page)).toEqual({ problem: "paused" });
    expect(await service().open(page)).toEqual({ problem: "paused" });
  });
});

describe("managing a feed", () => {
  it("previews and changes a recipe, and removes the feed", async () => {
    const page = "https://a.example/news";
    const { id } = await make(page, [entry("https://a.example/1", "One", T0)]);
    site[page] = () =>
      html([
        ["/1", "One"],
        ["/2", "Two"],
      ]);
    const api = service();
    expect(await api.preview(id, RECIPE)).toMatchObject({
      entries: [{ title: "One" }, { title: "Two" }],
    });
    expect(await api.preview(id, { ...RECIPE, entry: ".none" })).toEqual({ problem: "empty" });
    expect(await api.preview(id, { ...RECIPE, entry: "li[" })).toEqual({ problem: "recipe" });
    expect(await api.page(id)).toMatchObject({ page: { url: page } });
    asked = [];
    expect(await api.change(id, { title: "Renamed", recipe: RECIPE })).toMatchObject({
      title: "Renamed",
    });
    expect(asked).toEqual([]);
    const changed = await api.change(id, { title: "", recipe: { ...RECIPE, date: null } });
    expect(changed).toMatchObject({ title: "Renamed", lastFound: 2, recipe: { date: null } });
    expect(changed?.entries).toHaveLength(2);
    expect(await api.remove(id)).toBe(true);
    expect(await api.remove(id)).toBe(false);
    expect([
      await api.feed(id),
      await api.page(id),
      await api.run(id),
      await api.preview(id, RECIPE),
    ]).toEqual([null, null, null, null]);
    expect((await get(`/${id}.atom`)).status).toBe(404);
  });
});
