/**
 * Feeds, the feed reader (epic #152, docs/periodicals-reader.md): entries as blocks, the
 * page version on first opening, read state, updates in place, source settings and OPML.
 */
import { env } from "cloudflare:test";
import {
  type Entry,
  EntryContent,
  EntryList,
  EntrySaved,
  MarkedRead,
  Source,
  SourceImport,
  SourceList,
  SourcesChecked,
} from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENTRY_LIFETIME_MS, runSchedule } from "../src/periodicals";
import type { PipelineMessage } from "../src/pipeline";
import { call, createUser, drainQueue, noFetch, queued, resetModels, testEnv } from "./helpers";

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

/** Feeds and pages on the stand-in internet, by address. */
let web: Record<string, { status?: number; body?: string; type?: string }> = {};
let fetched: string[] = [];

async function serve(input: RequestInfo | URL, _init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  fetched.push(url);
  const page = web[url];
  if (!page) return new Response("not found", { status: 404 });
  return new Response(page.body ?? "", {
    status: page.status ?? 200,
    headers: { "Content-Type": page.type ?? "text/html; charset=utf-8" },
  });
}

const deps = { ...noFetch, fetchSource: (input: string, init?: RequestInit) => serve(input, init) };

beforeEach(() => {
  queued.length = 0;
  web = {};
  fetched = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(serve);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const HOSTILE = "https://hostile.example.com/feed";

const ARTICLE_PAGE = (
  words: number,
) => `<!doctype html><html lang="en"><head><title>The whole story</title></head>
<body><nav>Home About</nav><article><h1>The whole story</h1>
${Array.from({ length: 6 }, (_, i) => `<p>Paragraph ${i + 1}: ${Array.from({ length: Math.ceil(words / 6) }, (_, j) => `word${j}`).join(" ")}.</p>`).join("\n")}
<h2>Further</h2><ul><li>One point</li><li>Another point</li></ul>
</article><footer>Copyright</footer></body></html>`;

/** A feed of excerpts: openings of about 70 words that lead on to the page. */
function excerptFeed(address: string, count = 4): string {
  const items = Array.from(
    { length: count },
    (
      _,
      i,
    ) => `<item><title>Story ${i + 1}</title><link>${address.replace(/feed$/, "")}story-${i + 1}</link>
      <guid>story-${i + 1}</guid><pubDate>Mon, 0${i + 1} Dec 2026 10:00:00 GMT</pubDate>
      <description>${Array.from({ length: 70 }, (_, j) => `opening${j}`).join(" ")}…</description></item>`,
  );
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Excerpts</title><link>${address}</link>${items.join("")}</channel></rss>`;
}

async function subscribed(cookie: string, address: string, body: string): Promise<Source> {
  web[address] = { body, type: "application/rss+xml" };
  const response = await call("/sources", {
    method: "POST",
    cookie,
    body: JSON.stringify({ kind: "feed", settings: { address } }),
  });
  expect(response.status).toBe(201);
  const source = Source.parse(await response.json());
  await drainQueue(deps);
  return source;
}

async function entries(cookie: string, query = ""): Promise<Entry[]> {
  return EntryList.parse(await (await call(`/entries${query}`, { cookie })).json()).entries;
}

async function sources(cookie: string): Promise<Source[]> {
  return SourceList.parse(await (await call("/sources", { cookie })).json()).sources;
}

async function content(cookie: string, id: string, origin = "auto") {
  const response = await call(`/entries/${id}/content?origin=${origin}`, { cookie });
  return { status: response.status, body: (await response.json()) as unknown };
}

async function read(cookie: string, id: string, isRead: boolean) {
  return call(`/entries/${id}/read`, {
    method: "POST",
    cookie,
    body: JSON.stringify({ read: isRead }),
  });
}

describe("an entry as blocks", () => {
  it("keeps headings, lists, links, images, code with its language and math", async () => {
    const { cookie } = await createUser();
    await subscribed(cookie, HOSTILE, fixture("hostile-rss.xml"));
    const first = (await entries(cookie, "?view=all")).find(
      (e) => e.title === "Everything a reader must survive",
    );
    expect(first).toMatchObject({
      readAt: null,
      contentKind: "full",
      sourceTitle: "Hostile Example",
    });
    const { status, body } = await content(cookie, first?.id ?? "");
    expect(status).toBe(200);
    const served = EntryContent.parse(body);
    expect(served.origin).toBe("feed");
    expect(served.blocks.map((b) => b.type)).toEqual(
      expect.arrayContaining(["heading", "paragraph", "list", "code", "image"]),
    );
    expect(served.blocks).toContainEqual({ type: "code", language: "rust", text: "fn main() {}" });
    const json = JSON.stringify(served);
    expect(json).toContain('"math"');
    expect(json).toContain("https://hostile.example.com/relative");
    expect(json).toContain("https://hostile.example.com/posts/images/figure.png");
  });

  it("never sends feed HTML: scripts, handlers, forms and frames have no block", async () => {
    const { cookie } = await createUser();
    await subscribed(cookie, HOSTILE, fixture("hostile-rss.xml"));
    for (const entry of await entries(cookie)) {
      const { body } = await content(cookie, entry.id, "feed");
      const json = JSON.stringify(body);
      expect(json).not.toMatch(/<script|<form|<iframe|<object|onclick|onmouseover|javascript:/i);
      expect(json).not.toMatch(/alert|steal|evil\.example|tracker\.example|password/);
      // Every block is a canonical block: the answer parses against the schema.
      EntryContent.parse(body);
    }
    // Nor is feed HTML stored anywhere.
    const { results } = await env.DB.prepare(
      "SELECT blocks FROM entry_contents c JOIN entries e ON e.id = c.entry_id JOIN sources s ON s.id = e.source_id WHERE s.address = ?",
    )
      .bind(HOSTILE)
      .all<{ blocks: string }>();
    expect(results.length).toBeGreaterThan(0);
    for (const row of results) expect(row.blocks).not.toMatch(/<script|onclick|<iframe/);
  });
});

describe("the full article", () => {
  it("opens an excerpt as its page, extracted without a model, and stores it", async () => {
    const gateway = resetModels();
    const { cookie } = await createUser();
    const address = "https://excerpts.example.com/feed";
    await subscribed(cookie, address, excerptFeed(address));
    const list = await entries(cookie);
    expect(list.every((e) => e.contentKind === "excerpt")).toBe(true);
    const entry = list.find((e) => e.title === "Story 1");
    web["https://excerpts.example.com/story-1"] = { body: ARTICLE_PAGE(400) };
    const opened = EntryContent.parse((await content(cookie, entry?.id ?? "")).body);
    expect(opened).toMatchObject({ origin: "page", page: "ready", feed: true, pageError: null });
    expect(opened.words).toBeGreaterThan(300);
    // The page's own title heading is not repeated: the reader shows the title above.
    expect(opened.blocks[0]).not.toMatchObject({ type: "heading", level: 1 });
    expect(JSON.stringify(opened.blocks)).not.toContain("Copyright");
    expect(gateway.calls).toEqual([]);
    // Later openings read the stored version; the page is fetched once.
    const pageFetches = () => fetched.filter((u) => u.endsWith("/story-1")).length;
    expect(pageFetches()).toBe(1);
    await content(cookie, entry?.id ?? "");
    expect(pageFetches()).toBe(1);
    // The toggle shows the feed's version of the same entry.
    const feed = EntryContent.parse((await content(cookie, entry?.id ?? "", "feed")).body);
    expect(feed).toMatchObject({ origin: "feed", page: "ready" });
    expect(feed.words).toBeLessThan(100);
  });

  it("keeps the feed's version with the reason when the page cannot be read, and remembers it", async () => {
    const { cookie } = await createUser();
    const address = "https://broken.example.com/feed";
    await subscribed(cookie, address, excerptFeed(address));
    const [entry] = await entries(cookie);
    web[entry?.url ?? ""] = { status: 503, body: "down" };
    const first = EntryContent.parse((await content(cookie, entry?.id ?? "")).body);
    expect(first).toMatchObject({
      origin: "feed",
      page: "failed",
      pageError: "The page answered 503",
    });
    expect(first.words).toBeGreaterThan(50);
    const tries = fetched.filter((u) => u === entry?.url).length;
    const again = EntryContent.parse((await content(cookie, entry?.id ?? "", "page")).body);
    expect(again).toMatchObject({ origin: "feed", page: "failed" });
    expect(fetched.filter((u) => u === entry?.url).length).toBe(tries);
  });

  it("never shows a site's block page as the entry's text (#694)", async () => {
    const { cookie } = await createUser();
    const address = "https://blocking.example.com/feed";
    await subscribed(cookie, address, excerptFeed(address));
    const [entry] = await entries(cookie);
    web[entry?.url ?? ""] = {
      body: "<html><body><h1>Your access has been blocked</h1><p>Cloudflare Ray ID: a73045cafb6e5e16</p></body></html>",
    };
    const shown = EntryContent.parse((await content(cookie, entry?.id ?? "")).body);
    expect(shown).toMatchObject({
      origin: "feed",
      pageError: "The site answered with a bot check instead of the page",
    });
  });

  it("refuses pages on private hosts and pages with less to read than the feed", async () => {
    const { cookie } = await createUser();
    const address = "https://local.example.com/feed";
    const body = excerptFeed(address).replace(
      "https://local.example.com/story-1",
      "http://127.0.0.1/story-1",
    );
    await subscribed(cookie, address, body);
    const list = await entries(cookie);
    const local = list.find((e) => e.url === "http://127.0.0.1/story-1");
    const shown = EntryContent.parse((await content(cookie, local?.id ?? "")).body);
    expect(shown).toMatchObject({ origin: "feed", pageError: "The page is not on a public host" });
    expect(fetched).not.toContain("http://127.0.0.1/story-1");
    const thin = list.find((e) => e.title === "Story 2");
    web[thin?.url ?? ""] = { body: ARTICLE_PAGE(12) };
    const kept = EntryContent.parse((await content(cookie, thin?.id ?? "")).body);
    expect(kept.origin).toBe("feed");
    expect(kept.pageError).toMatch(/less to read|no article/);
  });

  it("shows a shorter page when it is asked for, though the rule keeps the feed's (PR 157 review)", async () => {
    const { cookie } = await createUser();
    const address = "https://short.example.com/feed";
    await subscribed(cookie, address, excerptFeed(address, 1));
    const [entry] = await entries(cookie);
    web["https://short.example.com/story-1"] = { body: ARTICLE_PAGE(48) };
    const auto = EntryContent.parse((await content(cookie, entry?.id ?? "")).body);
    expect(auto).toMatchObject({ origin: "feed", page: "ready" });
    expect(auto.pageError).toMatch(/less to read/);
    const asked = EntryContent.parse((await content(cookie, entry?.id ?? "", "page")).body);
    expect(asked).toMatchObject({ origin: "page", page: "ready", pageError: null });
    expect(asked.words).toBeLessThan(auto.words);
  });

  it("opens what the source's content setting says first", async () => {
    const { cookie } = await createUser();
    const address = "https://setting.example.com/feed";
    const source = await subscribed(cookie, address, excerptFeed(address));
    const [entry] = await entries(cookie);
    web[entry?.url ?? ""] = { body: ARTICLE_PAGE(400) };
    const patch = await call(`/sources/${source.id}`, {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ content: "feed" }),
    });
    expect(Source.parse(await patch.json()).content).toBe("feed");
    expect(EntryContent.parse((await content(cookie, entry?.id ?? "")).body)).toMatchObject({
      origin: "feed",
      page: "possible",
    });
    expect(fetched).not.toContain(entry?.url);
    await call(`/sources/${source.id}`, {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ content: "page" }),
    });
    expect(EntryContent.parse((await content(cookie, entry?.id ?? "")).body).origin).toBe("page");
    // A full entry under `auto` opens as the feed sent it.
    const hostile = await subscribed(cookie, HOSTILE, fixture("hostile-rss.xml"));
    const [full] = await entries(cookie, `?source=${hostile.id}`);
    expect(EntryContent.parse((await content(cookie, full?.id ?? "")).body).origin).toBe("feed");
  });
});

describe("read state", () => {
  it("marks read and unread, with views and counts that follow", async () => {
    const { cookie } = await createUser();
    const source = await subscribed(cookie, HOSTILE, fixture("hostile-rss.xml"));
    expect((await sources(cookie))[0]?.unreadCount).toBe(2);
    const [first, second] = await entries(cookie, "?view=unread");
    const marked = await read(cookie, first?.id ?? "", true);
    expect(marked.status).toBe(200);
    expect(((await marked.json()) as Entry).readAt).toBeGreaterThan(0);
    expect((await entries(cookie, "?view=unread")).map((e) => e.id)).toEqual([second?.id]);
    expect(await entries(cookie, "?view=all")).toHaveLength(2);
    expect((await sources(cookie))[0]?.unreadCount).toBe(1);
    await read(cookie, first?.id ?? "", false);
    expect(await entries(cookie, "?view=unread")).toHaveLength(2);
    // Mark all as read takes only what had arrived when the list was loaded.
    const before = Math.min(first?.createdAt ?? 0, second?.createdAt ?? 0) - 1;
    const none = await call("/entries/read", {
      method: "POST",
      cookie,
      body: JSON.stringify({ source: source.id, before }),
    });
    expect(MarkedRead.parse(await none.json()).marked).toBe(0);
    const all = await call("/entries/read", {
      method: "POST",
      cookie,
      body: JSON.stringify({ source: source.id, before: Date.now() }),
    });
    expect(MarkedRead.parse(await all.json()).marked).toBe(2);
    expect(await entries(cookie, "?view=unread")).toEqual([]);
    expect((await sources(cookie))[0]?.unreadCount).toBe(0);
    // Read state is in the change log for clients that sync.
    const { results } = await env.DB.prepare(
      "SELECT fields FROM changes WHERE entity = 'entry' AND entity_id = ? ORDER BY rowid",
    )
      .bind(first?.id)
      .all<{ fields: string }>();
    expect(results.some((r) => "readAt" in JSON.parse(r.fields))).toBe(true);
  });

  it("marks the entries it is given, and takes that back, unless one was marked since", async () => {
    const { cookie } = await createUser();
    await subscribed(cookie, HOSTILE, fixture("hostile-rss.xml"));
    const [first, second] = await entries(cookie);
    const ids = [first?.id ?? "", second?.id ?? ""];
    const these = async (body: object, age?: number) => {
      const answer = await call("/entries/read", {
        method: "POST",
        cookie,
        headers: age === undefined ? {} : { "Change-Age": String(age) },
        body: JSON.stringify(body),
      });
      return answer.ok ? MarkedRead.parse(await answer.json()).marked : answer.status;
    };
    const unread = async () => (await entries(cookie, "?view=unread")).map((e) => e.id);
    expect(await these({ ids: [...ids, ids[0], "nobody's"], read: true })).toBe(2);
    expect(await unread()).toEqual([]);
    const { results } = await env.DB.prepare(
      "SELECT fields FROM changes WHERE entity = 'entry' AND entity_id = ? ORDER BY rowid DESC LIMIT 1",
    )
      .bind(first?.id)
      .all<{ fields: string }>();
    expect(JSON.parse(results[0]?.fields ?? "{}").readAt).toBeGreaterThan(0);
    // One that was made before and is sent late undoes nothing.
    expect(await these({ ids, read: false }, 60_000)).toBe(0);
    expect(await unread()).toEqual([]);
    expect(await these({ ids: [ids[1]], read: false })).toBe(1);
    expect(await unread()).toEqual([ids[1]]);
    expect(await these({ ids: [], read: true })).toBe(400);
    expect(await these({ ids: Array(501).fill("a"), read: true })).toBe(400);
    expect(await these({ ids })).toBe(400);
  });

  it("marks a saved entry read and shows it in Saved; the Librarian's state is untouched", async () => {
    const { cookie } = await createUser();
    await subscribed(cookie, HOSTILE, fixture("hostile-rss.xml"));
    const [entry] = await entries(cookie);
    await read(cookie, entry?.id ?? "", true);
    const after = await entries(cookie);
    expect(after.find((e) => e.id === entry?.id)?.state).toBe("unread");
    const saved = EntrySaved.parse(
      await (await call(`/entries/${entry?.id}/save`, { method: "POST", cookie })).json(),
    );
    expect(saved.entry.readAt).not.toBeNull();
    expect((await entries(cookie, "?view=saved")).map((e) => e.id)).toEqual([entry?.id]);
  });

  it("marks all as read within a folder", async () => {
    const { cookie } = await createUser();
    const a = await subscribed(cookie, HOSTILE, fixture("hostile-rss.xml"));
    await subscribed(cookie, "https://cafe.example.com/feed", fixture("malformed-entities.xml"));
    await call(`/sources/${a.id}`, {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ folder: "Security" }),
    });
    expect(await entries(cookie, "?folder=Security")).toHaveLength(2);
    await call("/entries/read", {
      method: "POST",
      cookie,
      body: JSON.stringify({ folder: "Security", before: Date.now() }),
    });
    const unread = await entries(cookie, "?view=unread");
    expect(unread.length).toBeGreaterThan(0);
    expect(unread.every((e) => e.sourceId !== a.id)).toBe(true);
  });
});

describe("a changed entry", () => {
  it("is updated in place and keeps its read state", async () => {
    const { cookie } = await createUser();
    const address = "https://changing.example.com/feed";
    const source = await subscribed(cookie, address, excerptFeed(address, 2));
    const entry = (await entries(cookie)).find((e) => e.title === "Story 2");
    await read(cookie, entry?.id ?? "", true);
    web[address] = {
      body: excerptFeed(address, 2).replace(
        "<title>Story 2</title>",
        "<title>Story 2, corrected</title>",
      ),
      type: "application/rss+xml",
    };
    await call(`/sources/${source.id}/check`, { method: "POST", cookie });
    await drainQueue(deps);
    const after = await entries(cookie);
    expect(after).toHaveLength(2);
    const changed = after.find((e) => e.id === entry?.id);
    expect(changed?.title).toBe("Story 2, corrected");
    expect(changed?.readAt).toBe(entry?.readAt ?? changed?.readAt);
    expect(changed?.readAt).not.toBeNull();
    expect(changed?.updatedAt).toBeGreaterThan(entry?.updatedAt ?? 0);
  });

  it("takes an older entry's content quietly, and ignores markup that changes on every fetch", async () => {
    const { cookie } = await createUser();
    const address = "https://quiet.example.com/feed";
    const source = await subscribed(cookie, address, excerptFeed(address, 1));
    const [entry] = await entries(cookie);
    // Stored before content hashes existed.
    await env.DB.prepare("UPDATE entries SET content_hash = NULL WHERE id = ?")
      .bind(entry?.id)
      .run();
    const changeRows = async () =>
      (
        await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM changes WHERE entity = 'entry' AND entity_id = ?",
        )
          .bind(entry?.id)
          .first<{ n: number }>()
      )?.n;
    const before = await changeRows();
    // The feed now sends a counter in an address: the words are the same.
    for (const n of [7, 8]) {
      web[address] = {
        body: excerptFeed(address, 1).replace(
          "</description>",
          ` &lt;a href="https://quiet.example.com/?ref=${n}"&gt;&lt;/a&gt;</description>`,
        ),
        type: "application/rss+xml",
      };
      await call(`/sources/${source.id}/check`, { method: "POST", cookie });
      await drainQueue(deps);
    }
    const [after] = await entries(cookie);
    expect(after?.updatedAt).toBe(entry?.updatedAt);
    expect(await changeRows()).toBe(before);
  });

  it("reads its page again after the feed changes it (PR 157 review)", async () => {
    const { cookie } = await createUser();
    const address = "https://moving.example.com/feed";
    const source = await subscribed(cookie, address, excerptFeed(address, 1));
    const [entry] = await entries(cookie);
    web["https://moving.example.com/story-1"] = { body: ARTICLE_PAGE(400) };
    const first = EntryContent.parse((await content(cookie, entry?.id ?? "")).body);
    expect(first.origin).toBe("page");
    // The feed corrects the entry's address: the old page is not shown for the new one.
    web[address] = {
      body: excerptFeed(address, 1).replace("/story-1</link>", "/story-1-fixed</link>"),
      type: "application/rss+xml",
    };
    web["https://moving.example.com/story-1-fixed"] = {
      body: ARTICLE_PAGE(400).replace(/Paragraph/g, "Corrected"),
    };
    await call(`/sources/${source.id}/check`, { method: "POST", cookie });
    await drainQueue(deps);
    const again = EntryContent.parse((await content(cookie, entry?.id ?? "")).body);
    expect(again.origin).toBe("page");
    expect(JSON.stringify(again.blocks)).toContain("Corrected");
  });
});

describe("sources", () => {
  it("renames a source, gives back the feed's title, and files it in a folder", async () => {
    const { cookie } = await createUser();
    const source = await subscribed(cookie, HOSTILE, fixture("hostile-rss.xml"));
    const patch = (body: unknown) =>
      call(`/sources/${source.id}`, { method: "PATCH", cookie, body: JSON.stringify(body) });
    const renamed = Source.parse(await (await patch({ title: "Hostile", folder: "Tests" })).json());
    expect(renamed).toMatchObject({
      title: "Hostile",
      feedTitle: "Hostile Example",
      folder: "Tests",
      iconUrl: "https://hostile.example.com/icon.png",
    });
    expect((await entries(cookie))[0]?.sourceTitle).toBe("Hostile");
    const cleared = Source.parse(await (await patch({ title: "", folder: null })).json());
    expect(cleared).toMatchObject({ title: "Hostile Example", folder: null });
    expect((await patch({ content: "sometimes" })).status).toBe(400);
  });

  it("checks a folder's sources or all of them in one request, and not again a moment later", async () => {
    const { id: member, cookie } = await createUser();
    const names = ["a", "b", "c"];
    const at = Date.now();
    for (const name of names) {
      await testEnv.DB.prepare(
        "INSERT INTO sources (id, user_id, kind, address, settings, folder, last_checked_at, next_check_at, created_at, updated_at) VALUES (?, ?, 'feed', ?, '{}', ?, ?, ?, ?, ?)",
      )
        .bind(
          `${member}-${name}`,
          member,
          `https://${name}.example.org/feed`,
          name === "c" ? null : "Engineering",
          // The second was checked a minute ago, the others an hour ago.
          at - (name === "b" ? 60_000 : 3600_000),
          at,
          at,
          at,
        )
        .run();
    }
    const sent: PipelineMessage[] = [];
    const environment = {
      ...testEnv,
      INGEST: {
        async sendBatch(messages: Iterable<{ body: PipelineMessage }>) {
          for (const message of messages) sent.push(message.body);
        },
      } as unknown as Queue,
    };
    const check = async (body: unknown) => {
      const response = await call(
        "/sources/check",
        { method: "POST", cookie, body: JSON.stringify(body) },
        environment,
      );
      return { status: response.status, body: await response.json() };
    };
    expect(await check({ folder: "Engineering" })).toEqual({
      status: 202,
      body: { sources: [`${member}-a`] },
    });
    const all = await check({});
    expect(SourcesChecked.parse(all.body).sources.sort()).toEqual([`${member}-a`, `${member}-c`]);
    // One asked for by name is always checked.
    expect(await check({ source: `${member}-b` })).toMatchObject({
      status: 202,
      body: { sources: [`${member}-b`] },
    });
    expect((await check({ source: "nobody's" })).status).toBe(404);
    expect(sent).toHaveLength(4);
  });

  /** A member with sources and entries: `[id, source, title, read]`, the newest first. */
  async function shelf(
    sources: [id: string, title: string, folder: string | null][],
    entries: [id: string, source: string, title: string][],
  ) {
    const { id: member, cookie } = await createUser();
    const at = Date.now();
    await testEnv.DB.batch([
      ...sources.map(([id, title, folder]) =>
        testEnv.DB.prepare(
          "INSERT INTO sources (id, user_id, kind, address, title, settings, folder, next_check_at, created_at, updated_at) VALUES (?, ?, 'feed', ?, ?, '{}', ?, ?, ?, ?)",
        ).bind(`${member}-${id}`, member, `https://${id}.example.org/`, title, folder, at, at, at),
      ),
      ...entries.map(([id, source, title], i) =>
        testEnv.DB.prepare(
          "INSERT INTO entries (id, user_id, source_id, key, url, title, state, sort_at, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'https://example.org/', ?, 'unread', ?, ?, ?, ?)",
        ).bind(
          `${member}-${id}`,
          member,
          `${member}-${source}`,
          id,
          title,
          at - i,
          at + 86_400_000,
          at,
          at,
        ),
      ),
    ]);
    const send = async (path: string, body?: unknown) => {
      const response = await call(path, {
        cookie,
        ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    };
    const short = (id: string) => id.replace(`${member}-`, "");
    return { member, send, short, at };
  }

  it("renames a folder and takes it apart in one request (#914)", async () => {
    const { member, send } = await shelf(
      [
        ["a", "A", "Blogs"],
        ["b", "B", "Blogs"],
        ["c", "C", "News"],
      ],
      [],
    );
    const folders = async () =>
      Object.fromEntries(
        SourceList.parse((await send("/sources")).body).sources.map((s) => [s.title, s.folder]),
      );
    expect(await send("/sources/folder", { folder: "Blogs", name: "  Good   blogs " })).toEqual({
      status: 200,
      body: { sources: 2 },
    });
    expect(await folders()).toEqual({ A: "Good blogs", B: "Good blogs", C: "News" });
    const { results } = await testEnv.DB.prepare(
      "SELECT json_extract(fields, '$.folder') AS folder FROM changes WHERE user_id = ? AND entity = 'source'",
    )
      .bind(member)
      .all();
    expect(results).toEqual([{ folder: "Good blogs" }, { folder: "Good blogs" }]);
    expect((await send("/sources/folder", { folder: "Blogs", name: "X" })).status).toBe(404);
    expect((await send("/sources/folder", { folder: "Good blogs", name: null })).status).toBe(200);
    expect(await folders()).toEqual({ A: null, B: null, C: "News" });
  });

  it("names what Mark all as read took, so that it can be undone (#910)", async () => {
    const { send, short, at } = await shelf(
      [["a", "A", null]],
      [
        ["1", "a", "One"],
        ["2", "a", "Two"],
      ],
    );
    const marked = MarkedRead.parse((await send("/entries/read", { before: at + 1000 })).body);
    expect([marked.marked, marked.ids?.map(short).sort()]).toEqual([2, ["1", "2"]]);
    expect(EntryList.parse((await send("/entries?view=unread")).body).entries).toEqual([]);
    await send("/entries/read", { ids: marked.ids, read: false });
    expect(EntryList.parse((await send("/entries?view=unread")).body).entries).toHaveLength(2);
  });

  it("finds entries by the words of their title and source (#916)", async () => {
    const { send, short } = await shelf(
      [
        ["a", "Harbour Notes", null],
        ["b", "Élan", "Design"],
      ],
      [
        ["1", "a", "A LIBRARY by the sea"],
        ["2", "b", "The library of Ghent"],
        ["3", "b", "100% wool"],
        ["4", "a", "École and garden"],
      ],
    );
    const find = async (q: string, more = "") =>
      EntryList.parse((await send(`/entries?q=${encodeURIComponent(q)}${more}`)).body).entries.map(
        (e) => short(e.id),
      );
    expect(await find("library")).toEqual(["1", "2"]);
    // Each word, in the title or in the source's name, whatever its case.
    expect(await find("notes Library")).toEqual(["1"]);
    expect(await find("école")).toEqual(["4"]);
    expect(await find("élan")).toEqual(["2", "3"]);
    // Nothing in it is a pattern.
    expect(await find("0%")).toEqual(["3"]);
    expect(await find("li_rary")).toEqual([]);
    expect(await find("library", "&folder=Design")).toEqual(["2"]);
    // An empty search is the list.
    expect(await find("  ")).toHaveLength(4);
    const first = EntryList.parse((await send("/entries?q=library&limit=1")).body);
    expect(await find("library", `&limit=1&before=${first.next}`)).toEqual(["2"]);
  });

  it("imports a Feedbin OPML export with its folders, and exports it back", async () => {
    const { cookie } = await createUser();
    const opml = fixture("feedbin.opml");
    const response = await call("/sources/import?kind=feed", {
      method: "POST",
      cookie,
      body: opml,
      headers: { "Content-Type": "text/x-opml" },
    });
    expect(response.status).toBe(200);
    const report = SourceImport.parse(await response.json());
    expect(report.sources.map((s) => s.outcome)).toEqual(["added", "added", "added", "added"]);
    expect(queued.filter((m) => m.stage === "check")).toHaveLength(4);
    const list = await sources(cookie);
    expect(list.map((s) => [s.address, s.title, s.folder]).sort()).toEqual(
      [
        ["https://blog.cloudflare.com/rss/", "The Cloudflare Blog", "Engineering"],
        ["https://daringfireball.net/feeds/main", "Daring Fireball", null],
        ["https://jvns.ca/atom.xml", "Julia's blog", "Engineering"],
        ["https://simonwillison.net/atom/everything/", "Simon Willison", "Reading & writing"],
      ].sort(),
    );
    // Importing again subscribes to nothing new.
    const again = SourceImport.parse(
      await (
        await call("/sources/import?kind=feed", {
          method: "POST",
          cookie,
          body: opml,
          headers: { "Content-Type": "text/x-opml" },
        })
      ).json(),
    );
    expect(again.sources.every((s) => s.outcome === "subscribed")).toBe(true);
    // The export imports back to the same subscriptions for another account.
    const exported = await call("/sources/export?kind=feed", { cookie });
    expect(exported.headers.get("Content-Type")).toMatch(/opml/);
    const other = await createUser("Other");
    await call("/sources/import?kind=feed", {
      method: "POST",
      cookie: other.cookie,
      body: await exported.text(),
      headers: { "Content-Type": "text/x-opml" },
    });
    const theirs = await sources(other.cookie);
    expect(theirs.map((s) => [s.address, s.title, s.folder]).sort()).toEqual(
      list.map((s) => [s.address, s.title, s.folder]).sort(),
    );
    queued.length = 0;
  });

  it("imports a list of hundreds of feeds in one request, with every first check queued", async () => {
    const { cookie } = await createUser();
    // The 600 first checks go to this test's own queue: in the shared one, another file's
    // drainQueue would pick them up and run them all inside its own test (it timed out on CI).
    const sent: PipelineMessage[] = [];
    const ingest = {
      async send(body: PipelineMessage) {
        sent.push(body);
      },
      async sendBatch(messages: Iterable<{ body: PipelineMessage }>) {
        for (const message of messages) sent.push(message.body);
      },
    } as unknown as Queue;
    const outlines = Array.from(
      { length: 600 },
      (_, i) => `<outline text="Blog ${i}" type="rss" xmlUrl="https://blog${i}.example.org/feed"/>`,
    ).join("");
    const response = await call(
      "/sources/import?kind=feed",
      {
        method: "POST",
        cookie,
        body: `<?xml version="1.0"?><opml version="1.0"><body><outline text="Many">${outlines}</outline><outline text="Bad" xmlUrl="ftp://bad"/></body></opml>`,
        headers: { "Content-Type": "text/x-opml" },
      },
      { ...testEnv, INGEST: ingest },
    );
    expect(response.status).toBe(200);
    const report = SourceImport.parse(await response.json());
    expect(report.sources.filter((s) => s.outcome === "added")).toHaveLength(600);
    expect(report.sources.at(-1)).toMatchObject({ outcome: "refused" });
    expect(sent.filter((m) => m.stage === "check")).toHaveLength(600);
    const list = await sources(cookie);
    expect(list).toHaveLength(600);
    expect(list.every((s) => s.folder === "Many" && s.title?.startsWith("Blog "))).toBe(true);
  });

  it("refuses a file that is not a list", async () => {
    const { cookie } = await createUser();
    const response = await call("/sources/import?kind=feed", {
      method: "POST",
      cookie,
      body: "<html><body>no</body></html>",
      headers: { "Content-Type": "text/plain" },
    });
    expect(response.status).toBe(422);
  });
});

describe("expiry", () => {
  it("removes an entry's stored content with it, a saved one's after its 30 days", async () => {
    const { cookie } = await createUser();
    const address = "https://expiring.example.com/feed";
    await subscribed(cookie, address, excerptFeed(address, 2));
    const [toSave, toExpire] = await entries(cookie);
    await call(`/entries/${toSave?.id}/save`, { method: "POST", cookie });
    queued.length = 0;
    const stored = async (id: string | undefined) =>
      (
        await env.DB.prepare("SELECT COUNT(*) AS n FROM entry_contents WHERE entry_id = ?")
          .bind(id)
          .first<{ n: number }>()
      )?.n;
    expect(await stored(toExpire?.id)).toBe(1);
    await runSchedule(testEnv, (toExpire?.createdAt ?? 0) + ENTRY_LIFETIME_MS + 1);
    queued.length = 0;
    expect(await stored(toExpire?.id)).toBe(0);
    expect(await stored(toSave?.id)).toBe(0);
    expect((await content(cookie, toExpire?.id ?? "")).status).toBe(410);
    // A saved entry past its 30 days has left Feeds: its page is not read again
    // (PR 157 review).
    await env.DB.prepare("UPDATE entries SET expires_at = ? WHERE id = ?")
      .bind(Date.now() - 1, toSave?.id)
      .run();
    const before = fetched.length;
    expect((await content(cookie, toSave?.id ?? "")).status).toBe(410);
    expect(fetched.length).toBe(before);
    expect(await stored(toSave?.id)).toBe(0);
  });
});
