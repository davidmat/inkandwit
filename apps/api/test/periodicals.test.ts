import { env } from "cloudflare:test";
import { blocksToMarkdown } from "@library/extractor/server";
import {
  ConnectorList,
  type Entry,
  EntryList,
  EntrySaved,
  Item,
  ItemList,
  SaveResponse,
  Source,
  SourceList,
  SyncPage,
} from "@library/schema";
import { registerConnector, SOURCE_FAILURES } from "@library/sources";
import { counterConnector } from "@library/sources/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { StageSkipped } from "../src/media";
import {
  CHECK_INTERVAL_MS,
  draftBlocks,
  ENTRY_LIFETIME_MS,
  Periodicals,
  runSchedule,
} from "../src/periodicals";
import { ARTICLE, call, createUser, drainQueue, noFetch, queued, testEnv } from "./helpers";

/** The saved feeds of packages/sources, the same fixtures its own tests read. */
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

interface Served {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
}

/** Feeds on the stand-in internet, by address; every request is recorded. */
let feeds: Record<string, Served | ((request: Request) => Served)> = {};
let requests: Request[] = [];

async function fetchSource(input: string, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  requests.push(request);
  const route = feeds[request.url];
  if (!route) return new Response("not found", { status: 404 });
  const served = typeof route === "function" ? route(request) : route;
  return new Response(served.status === 304 ? null : (served.body ?? ""), {
    status: served.status ?? 200,
    headers: served.headers ?? {},
  });
}

const deps = {
  ...noFetch,
  fetchSource,
  fetchPage: async () => ARTICLE,
};

beforeEach(() => {
  queued.length = 0;
  feeds = {};
  requests = [];
});

const json = (body: unknown) => ({ body: JSON.stringify(body) });
const FEED = "https://fieldnotes.example.org/feed/";

async function subscribe(cookie: string, settings: Record<string, string>, kind = "feed") {
  return call("/sources", { method: "POST", cookie, ...json({ kind, settings }) });
}

async function sources(cookie: string): Promise<Source[]> {
  return SourceList.parse(await (await call("/sources", { cookie })).json()).sources;
}

async function entries(cookie: string, query = ""): Promise<Entry[]> {
  return EntryList.parse(await (await call(`/entries${query}`, { cookie })).json()).entries;
}

/** Subscribes to a feed and runs its first check. */
async function subscribed(cookie: string, address = FEED): Promise<Source> {
  const response = await subscribe(cookie, { address });
  expect(response.status).toBe(201);
  const source = Source.parse(await response.json());
  await drainQueue(deps);
  return source;
}

async function dueNow(sourceId: string) {
  await env.DB.prepare("UPDATE sources SET next_check_at = 0 WHERE id = ?").bind(sourceId).run();
}

describe("connector interface over the API", () => {
  it("lists the connectors with their subscription forms", async () => {
    const { cookie } = await createUser();
    const list = ConnectorList.parse(await (await call("/connectors", { cookie })).json());
    expect(list.connectors.map((c) => c.kind)).toContain("feed");
    expect(list.connectors.find((c) => c.kind === "feed")?.fields[0]).toMatchObject({
      name: "address",
      type: "url",
      required: true,
    });
  });
});

describe("subscribing, browsing and unsubscribing", () => {
  it("subscribes without fetching, then the first check brings the entries in", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml"), headers: { ETag: '"v1"' } };
    const response = await subscribe(cookie, { address: FEED });
    expect(response.status).toBe(201);
    const source = Source.parse(await response.json());
    expect(source).toMatchObject({ kind: "feed", address: FEED, status: "pending", title: null });
    expect(requests).toHaveLength(0);
    expect(queued).toEqual([expect.objectContaining({ stage: "check", sourceId: source.id })]);

    await drainQueue(deps);
    const [checked] = await sources(cookie);
    expect(checked).toMatchObject({
      id: source.id,
      status: "ok",
      title: "Field Notes on Software",
      siteUrl: "https://fieldnotes.example.org/",
      unreadCount: 2,
      error: null,
    });
    expect(checked?.nextCheckAt).toBeGreaterThan(Date.now() + CHECK_INTERVAL_MS - 60_000);

    const list = await entries(cookie);
    expect(list.map((e) => e.title)).toEqual([
      "Why queues beat cron jobs for pipelines",
      "Notes from a week without a phone",
    ]);
    expect(list[0]).toMatchObject({
      sourceId: source.id,
      url: "https://fieldnotes.example.org/2026/12/queues-beat-cron/",
      author: "Ana Lima",
      publishedAt: Date.UTC(2026, 11, 4, 9, 12, 40),
      state: "unread",
      itemId: null,
    });
    // Entries are not items.
    expect(ItemList.parse(await (await call("/items", { cookie })).json()).items).toEqual([]);
  });

  it("returns the existing subscription for the same address, and refuses bad forms", async () => {
    const { cookie } = await createUser();
    const first = Source.parse(await (await subscribe(cookie, { address: FEED })).json());
    const again = await subscribe(cookie, { address: `${FEED}#again` });
    expect(again.status).toBe(200);
    expect(Source.parse(await again.json()).id).toBe(first.id);
    expect(await (await subscribe(cookie, {})).json()).toEqual({
      error: "Feed or site address is required",
    });
    const unknown = await subscribe(cookie, { address: FEED }, "carrier-pigeon");
    expect(unknown.status).toBe(422);
  });

  it("pages through entries and filters by source and state", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    feeds["https://cafe.example.com/feed"] = { body: fixture("malformed-entities.xml") };
    const a = await subscribed(cookie);
    await subscribed(cookie, "https://cafe.example.com/feed");
    const asked = Date.now();
    const first = EntryList.parse(await (await call("/entries?limit=3", { cookie })).json());
    expect(first.entries).toHaveLength(3);
    // The server's time of the answer: Mark all as read sends it back as its cutoff.
    expect(first.asOf).toBeGreaterThanOrEqual(asked);
    // It is the time the request started, not after the query (PR 158 review): an entry a check
    // inserts while the query runs is not in the page and must not fall under that cutoff.
    const { id: userId } = await createUser();
    expect(
      (await new Periodicals(env.DB, userId).listEntries({ limit: 3 } as never, 1234)).asOf,
    ).toBe(1234);
    const rest = EntryList.parse(
      await (await call(`/entries?limit=3&before=${first.next}`, { cookie })).json(),
    );
    expect(rest.entries).toHaveLength(2);
    expect(rest.next).toBeNull();
    const all = [...first.entries, ...rest.entries];
    expect(all.map((e) => e.publishedAt)).toEqual(
      [...all.map((e) => e.publishedAt)].sort((x, y) => (y ?? 0) - (x ?? 0)),
    );
    expect(await entries(cookie, `?source=${a.id}`)).toHaveLength(2);
    expect(await entries(cookie, "?state=saved")).toEqual([]);
  });

  it("saves an entry whose page is already in the library as that item (#340)", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    await subscribed(cookie);
    const [entry] = await entries(cookie);
    if (!entry) throw new Error("no entry");
    const kept = SaveResponse.parse(
      await (
        await call("/items", { method: "POST", cookie, body: JSON.stringify({ url: entry.url }) })
      ).json(),
    );
    const saved = EntrySaved.parse(
      await (await call(`/entries/${entry.id}/save`, { method: "POST", cookie })).json(),
    );
    expect(saved.itemId).toBe(kept.id);
    expect(saved.entry).toMatchObject({ state: "saved", itemId: kept.id });
    queued.length = 0;
  });

  it("tries a failed item again when an entry for its page is saved (#340)", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    await subscribed(cookie);
    const [entry] = await entries(cookie);
    if (!entry) throw new Error("no entry");
    const kept = SaveResponse.parse(
      await (
        await call("/items", { method: "POST", cookie, body: JSON.stringify({ url: entry.url }) })
      ).json(),
    );
    await drainQueue({
      ...deps,
      fetchPage: async () => {
        throw new StageSkipped("the site did not answer");
      },
    });
    expect(await (await call(`/items/${kept.id}`, { cookie })).json()).toMatchObject({
      status: "failed",
    });
    const saved = EntrySaved.parse(
      await (await call(`/entries/${entry.id}/save`, { method: "POST", cookie })).json(),
    );
    expect(saved.itemId).toBe(kept.id);
    await drainQueue(deps);
    expect(await (await call(`/items/${kept.id}`, { cookie })).json()).toMatchObject({
      status: "ready",
      error: null,
    });
  });

  it("unsubscribes: the source and its open entries go, saved items stay", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    const source = await subscribed(cookie);
    const [entry] = await entries(cookie);
    const saved = EntrySaved.parse(
      await (await call(`/entries/${entry?.id}/save`, { method: "POST", cookie })).json(),
    );
    expect((await call(`/sources/${source.id}`, { method: "DELETE", cookie })).status).toBe(204);
    expect(await sources(cookie)).toEqual([]);
    expect(await entries(cookie)).toEqual([]);
    expect((await call(`/items/${saved.itemId}`, { cookie })).status).toBe(200);
    expect((await call(`/sources/${source.id}`, { method: "DELETE", cookie })).status).toBe(404);
    // The removals are in the change log, for clients that sync.
    const { results } = await env.DB.prepare(
      "SELECT entity, op FROM changes WHERE entity IN ('source', 'entry') AND op = 'delete' AND entity_id IN (SELECT id FROM entries WHERE source_id = ?1 UNION SELECT ?1)",
    )
      .bind(source.id)
      .all();
    expect(results).toEqual([
      { entity: "entry", op: "delete" },
      { entity: "source", op: "delete" },
    ]);
  });

  it("keeps each user's Feeds to themselves", async () => {
    const owner = await createUser("Owner");
    const other = await createUser("Other");
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    const source = await subscribed(owner.cookie);
    const [entry] = await entries(owner.cookie);
    expect(await sources(other.cookie)).toEqual([]);
    expect(await entries(other.cookie)).toEqual([]);
    expect(await entries(other.cookie, `?source=${source.id}`)).toEqual([]);
    expect((await call(`/entries/${entry?.id}`, { cookie: other.cookie })).status).toBe(404);
    const save = await call(`/entries/${entry?.id}/save`, { method: "POST", cookie: other.cookie });
    expect(save.status).toBe(404);
    const remove = await call(`/sources/${source.id}`, { method: "DELETE", cookie: other.cookie });
    expect(remove.status).toBe(404);
    // Subscribing to the same feed makes a separate subscription.
    const theirs = Source.parse(await (await subscribe(other.cookie, { address: FEED })).json());
    expect(theirs.id).not.toBe(source.id);
  });
});

describe("saving an entry", () => {
  it("creates an item through the normal pipeline, once", async () => {
    const { id: userId, cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    await subscribed(cookie);
    const [entry] = await entries(cookie);
    if (!entry) throw new Error("no entry");

    const response = await call(`/entries/${entry.id}/save`, { method: "POST", cookie });
    expect(response.status).toBe(201);
    const saved = EntrySaved.parse(await response.json());
    expect(saved.entry).toMatchObject({ state: "saved", itemId: saved.itemId });
    // The same first stage a save from a client queues; the server fetches the page.
    expect(queued).toEqual([{ stage: "snapshot", userId, itemId: saved.itemId }]);
    await drainQueue(deps);
    const item = Item.parse(await (await call(`/items/${saved.itemId}`, { cookie })).json());
    expect(item).toMatchObject({ url: entry.url, status: "ready", title: "On saving things" });
    const snapshot = await env.DB.prepare("SELECT capture_method FROM snapshots WHERE item_id = ?")
      .bind(saved.itemId)
      .first();
    expect(snapshot).toEqual({ capture_method: "server" });
    const event = await env.DB.prepare(
      "SELECT data FROM events WHERE kind = 'saved' AND target_id = ?",
    )
      .bind(saved.itemId)
      .first<{ data: string }>();
    expect(JSON.parse(event?.data ?? "null")).toMatchObject({
      from: "periodicals",
      entryId: entry.id,
    });

    // Saving again returns the same item.
    const again = await call(`/entries/${entry.id}/save`, { method: "POST", cookie });
    expect(again.status).toBe(200);
    expect(EntrySaved.parse(await again.json()).itemId).toBe(saved.itemId);
    expect(ItemList.parse(await (await call("/items", { cookie })).json()).items).toHaveLength(1);
    expect((await sources(cookie))[0]?.unreadCount).toBe(1);
  });
});

describe("expiry", () => {
  it("expires open entries after 30 days unless saved or promoted, and never brings them back", async () => {
    const { id: userId, cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    feeds["https://cafe.example.com/feed"] = { body: fixture("malformed-entities.xml") };
    const source = await subscribed(cookie);
    await subscribed(cookie, "https://cafe.example.com/feed");
    const list = await entries(cookie);
    expect(list).toHaveLength(5);
    const [toSave, toPromote, toRead] = list;
    await call(`/entries/${toSave?.id}/save`, { method: "POST", cookie });
    // Promotion and reading belong to the Librarian (milestone 8); set them directly here.
    await env.DB.prepare("UPDATE entries SET state = 'promoted' WHERE id = ?")
      .bind(toPromote?.id)
      .run();
    await env.DB.prepare("UPDATE entries SET state = 'read' WHERE id = ?").bind(toRead?.id).run();
    queued.length = 0;

    for (const entry of list) expect(entry.expiresAt).toBe(entry.createdAt + ENTRY_LIFETIME_MS);
    const arrived = Math.max(...list.map((e) => e.createdAt));
    await runSchedule(testEnv, Math.min(...list.map((e) => e.createdAt)) + ENTRY_LIFETIME_MS - 1);
    // (The scheduler expires every user's entries; other tests' entries may expire alongside.)
    expect(await entries(cookie, "?state=expired")).toEqual([]);
    expect(
      (await runSchedule(testEnv, arrived + ENTRY_LIFETIME_MS)).expired,
    ).toBeGreaterThanOrEqual(3);

    const states = Object.fromEntries(
      (await entries(cookie, "?limit=50&state=expired")).map((e) => [e.id, e.state]),
    );
    expect(Object.keys(states)).toHaveLength(3);
    expect(states[toRead?.id ?? ""]).toBe("expired");
    expect((await entries(cookie, "?state=saved")).map((e) => e.id)).toEqual([toSave?.id]);
    expect((await entries(cookie, "?state=promoted")).map((e) => e.id)).toEqual([toPromote?.id]);
    const content = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM entries WHERE user_id = ? AND state = 'expired' AND content IS NOT NULL",
    )
      .bind(userId)
      .first<{ n: number }>();
    expect(content?.n).toBe(0);

    // The feed still lists the expired entries: a new check does not bring them back.
    feeds[FEED] = { body: `${fixture("wordpress-rss2.xml")}\n<!-- changed -->` };
    await dueNow(source.id);
    queued.length = 0;
    await runSchedule(testEnv);
    await drainQueue(deps);
    expect((await sources(cookie)).find((s) => s.id === source.id)?.unreadCount).toBe(0);
    expect(await entries(cookie, "?state=unread")).toEqual([]);
  });
});

describe("scheduled, conditional checks", () => {
  it("queues only due sources, once, and sends the feed's validators", async () => {
    const { cookie } = await createUser();
    let served = 0;
    feeds[FEED] = (request) => {
      if (request.headers.get("If-None-Match") === '"v1"') return { status: 304 };
      served++;
      return { body: fixture("wordpress-rss2.xml"), headers: { ETag: '"v1"' } };
    };
    const source = await subscribed(cookie);
    expect(served).toBe(1);

    // (The scheduler serves every user: other tests' sources may be due alongside this one.)
    const mine = () => queued.filter((m) => m.stage === "check" && m.sourceId === source.id).length;
    // Not due: not queued.
    await runSchedule(testEnv);
    expect(mine()).toBe(0);
    // Due an hour later.
    const later = Date.now() + CHECK_INTERVAL_MS + 1;
    await runSchedule(testEnv, later);
    expect(mine()).toBe(1);
    // A source waiting in the queue is not queued again by the next run.
    await runSchedule(testEnv, later + 60_000);
    expect(mine()).toBe(1);
    queued.splice(
      0,
      queued.length,
      ...queued.filter((m) => m.stage === "check" && m.sourceId === source.id),
    );
    await drainQueue(deps);
    expect(requests.at(-1)?.headers.get("If-None-Match")).toBe('"v1"');
    expect(served).toBe(1);
    expect((await sources(cookie))[0]).toMatchObject({ status: "ok", unreadCount: 2 });
  });

  it("adds only what is new when the feed changes", async () => {
    const { cookie } = await createUser();
    const original = fixture("wordpress-rss2.xml");
    feeds[FEED] = { body: original };
    const source = await subscribed(cookie);
    const newer = original.replace(
      "<item>",
      `<item><title>A brand new post</title><link>https://fieldnotes.example.org/new/</link>
       <guid isPermaLink="false">https://fieldnotes.example.org/?p=2300</guid>
       <pubDate>Mon, 07 Dec 2026 08:00:00 +0000</pubDate></item><item>`,
    );
    feeds[FEED] = { body: newer };
    expect((await call(`/sources/${source.id}/check`, { method: "POST", cookie })).status).toBe(
      202,
    );
    await drainQueue(deps);
    const list = await entries(cookie);
    expect(list.map((e) => e.title)).toEqual([
      "A brand new post",
      "Why queues beat cron jobs for pipelines",
      "Notes from a week without a phone",
    ]);
    const changes = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM changes WHERE entity = 'entry' AND op = 'upsert' AND entity_id IN (SELECT id FROM entries WHERE source_id = ?)",
    )
      .bind(source.id)
      .first<{ n: number }>();
    expect(changes?.n).toBe(3);
  });
});

describe("malformed and failing feeds", () => {
  it.each([
    ["malformed-entities.xml", 3],
    ["truncated.xml", 2],
    ["odd-fields.xml", 7],
    ["github-atom.xml", 2],
    ["blog-atom-xhtml.xml", 2],
    ["microblog.json", 2],
    ["jsonfeed-v1.json", 2],
    ["rss1-rdf.xml", 2],
  ])("reads what it can of %s", async (name, count) => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture(name) };
    await subscribed(cookie);
    expect((await sources(cookie))[0]).toMatchObject({ status: "ok", unreadCount: count });
    expect(await entries(cookie)).toHaveLength(count);
  });

  it("records a failing source, backs off, and recovers", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("not-a-feed.txt") };
    const source = await subscribed(cookie);
    const [failing] = await sources(cookie);
    expect(failing).toMatchObject({
      status: "failing",
      error: SOURCE_FAILURES.page,
      unreadCount: 0,
    });
    const firstWait = (failing?.nextCheckAt ?? 0) - (failing?.lastCheckedAt ?? 0);
    expect(firstWait).toBe(CHECK_INTERVAL_MS);

    feeds[FEED] = { body: fixture("broken.json") };
    await dueNow(source.id);
    await runSchedule(testEnv);
    await drainQueue(deps);
    const [again] = await sources(cookie);
    expect(again).toMatchObject({ status: "failing", error: SOURCE_FAILURES.damaged });
    expect((again?.nextCheckAt ?? 0) - (again?.lastCheckedAt ?? 0)).toBe(2 * CHECK_INTERVAL_MS);

    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    await dueNow(source.id);
    await runSchedule(testEnv);
    await drainQueue(deps);
    expect((await sources(cookie))[0]).toMatchObject({ status: "ok", error: null, unreadCount: 2 });
  });

  it.each(["<!-- ", "<script ", "&lt;a "])(
    "comes to the end of a feed made to be slow, of %j (#1150)",
    async (opening) => {
      const { cookie } = await createUser();
      const slow = opening.repeat(100_000 / opening.length);
      feeds[FEED] = {
        body: `<rss version="2.0"><channel><title>Slow</title><item><title>One</title><link>https://fieldnotes.example.org/one</link><description><![CDATA[${slow}]]></description></item></channel></rss>`,
      };
      await subscribed(cookie);
      expect((await sources(cookie))[0]).toMatchObject({ status: "ok", unreadCount: 1 });
    },
  );

  it("counts a check that never came back as a failure, and shows it after three (#1150)", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    const source = await subscribed(cookie);
    const waits: number[] = [];
    for (let i = 1; i <= 3; i++) {
      // The run was ended while it read the feed: its lease stays, and nothing else was written.
      await env.DB.prepare(
        "UPDATE sources SET check_started_at = 1, next_check_at = 0 WHERE id = ?",
      )
        .bind(source.id)
        .run();
      const before = (await sources(cookie))[0];
      let during: Source | undefined;
      feeds[FEED] = { status: 304 };
      await runSchedule(testEnv);
      await drainQueue({
        ...deps,
        fetchSource: async (input: string, init?: RequestInit) => {
          during = (await sources(cookie))[0];
          return fetchSource(input, init);
        },
      });
      waits.push((during?.nextCheckAt ?? 0) - (during?.updatedAt ?? 0));
      expect(before?.status).toBe("ok");
      expect(during?.status).toBe(i < 3 ? "ok" : "failing");
      // This one came back after all. The next round begins where the one that did not would have.
      await env.DB.prepare("UPDATE sources SET failures = ? WHERE id = ?").bind(i, source.id).run();
    }
    expect(waits).toEqual([1, 2, 4].map((hours) => hours * CHECK_INTERVAL_MS));
    // Once a check comes back, all is as it was.
    expect((await sources(cookie))[0]).toMatchObject({ status: "ok", error: null });
  });

  it("finds the feed a site's page names and moves the subscription to it", async () => {
    const { cookie } = await createUser();
    const SITE = "https://fieldnotes.example.org/";
    feeds[SITE] = { body: fixture("site-page.html"), headers: { "Content-Type": "text/html" } };
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    await subscribed(cookie, SITE);
    expect((await sources(cookie))[0]).toMatchObject({
      address: FEED,
      status: "ok",
      unreadCount: 2,
    });
  });

  it("retries a check that failed for reasons other than the feed", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    const response = await subscribe(cookie, { address: FEED });
    const source = Source.parse(await response.json());
    // A check whose source has gone is simply finished.
    await env.DB.prepare("UPDATE sources SET deleted_at = 1 WHERE id = ?").bind(source.id).run();
    expect((await drainQueue(deps)).map((o) => o.result)).toEqual(["ack"]);
  });
});

describe("what a check takes, keeps and tells", () => {
  const HOUR = 3600_000;
  const DAY = 24 * HOUR;
  const pad = (n: number) => String(n).padStart(4, "0");
  const item = (n: number, fields = "") =>
    `<item><guid>https://long.example.org/${n}</guid><title>Entry ${pad(n)}</title>${fields}</item>`;
  const rss = (items: string[], title = "Long") =>
    `<rss version="2.0"><channel><title>${title}</title><link>https://long.example.org/</link>${items.join("")}</channel></rss>`;
  const dated = (at: number) => `<pubDate>${new Date(at).toUTCString()}</pubDate>`;
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);

  /** A subscription whose checks are made one at a time, each at a time of its own. */
  async function followed(body: string | (() => Served)) {
    const { id: userId, cookie } = await createUser();
    const serve = { body: body as string | (() => Served) };
    feeds[FEED] = () => (typeof serve.body === "string" ? { body: serve.body } : serve.body());
    const source = Source.parse(await (await subscribe(cookie, { address: FEED })).json());
    queued.length = 0;
    const began = Date.now();
    return {
      cookie,
      source,
      serve,
      check: (after = 0, asked = false) =>
        new Periodicals(env.DB, userId).check(
          source.id,
          { fetch: fetchSource, now: began + after },
          asked,
        ),
      row: () =>
        env.DB.prepare("SELECT * FROM sources WHERE id = ?")
          .bind(source.id)
          .first<Record<string, number | string | null>>(),
      count: async (where = "1") =>
        (
          await env.DB.prepare(
            `SELECT COUNT(*) AS n FROM entries WHERE source_id = ? AND deleted_at IS NULL AND ${where}`,
          )
            .bind(source.id)
            .first<{ n: number }>()
        )?.n,
      changes: async () =>
        (
          await env.DB.prepare(
            "SELECT fields FROM changes WHERE entity = 'source' AND entity_id = ? ORDER BY cursor",
          )
            .bind(source.id)
            .all<{ fields: string }>()
        ).results.map((c) => JSON.parse(c.fields) as Record<string, unknown>),
      titles: async () => (await entries(cookie, "?limit=100")).map((e) => e.title),
    };
  }

  it("takes a feed of 458 new entries in three checks, 200 at most in each (#1152)", async () => {
    const feed = await followed(rss(range(1, 458).map((n) => item(n))));
    const counts: unknown[] = [];
    for (const n of [0, 1, 2]) {
      expect(await feed.check(n * 1000)).toBe("checked");
      counts.push(await feed.count());
      // The next one comes at once while entries are left.
      expect(((await feed.row())?.next_check_at as number) > Date.now() + HOUR / 2).toBe(n === 2);
    }
    expect(counts).toEqual([200, 400, 458]);
    expect(await feed.check(4000)).toBe("unchanged");
  });

  it("finds an entry added at the end of a long feed (#1152)", async () => {
    const feed = await followed(rss(range(1, 300).map((n) => item(n))));
    await feed.check();
    await feed.check(1000);
    expect(await feed.count()).toBe(300);
    feed.serve.body = rss(range(1, 301).map((n) => item(n)));
    await feed.check(2000);
    expect(await feed.count("key = 'https://long.example.org/301'")).toBe(1);
  });

  it("starts with the newest ten unread, and takes later ones as news unless they are old (#1164)", async () => {
    const now = Date.now();
    const old = range(1, 150).map((n) => item(n, dated(now - n * 20 * DAY)));
    const feed = await followed(rss(old));
    await feed.check();
    expect(await feed.count()).toBe(150);
    expect(await feed.count("read_at IS NULL AND state = 'unread'")).toBe(10);
    expect((await sources(feed.cookie))[0]?.unreadCount).toBe(10);
    expect((await feed.titles()).slice(0, 2)).toEqual(["Entry 0001", "Entry 0002"]);
    feed.serve.body = rss([
      item(900, dated(now - DAY)),
      item(901),
      item(902, dated(now - 400 * DAY)),
      ...old,
    ]);
    await feed.check(HOUR);
    expect(await feed.count("read_at IS NULL")).toBe(12);
  });

  it("lists undated entries, and ones of the same day, as the feed does (#1159)", async () => {
    const undated = await followed(rss(range(1, 12).map((n) => item(n))));
    await undated.check();
    const order = range(1, 12).map((n) => `Entry ${pad(n)}`);
    expect(await undated.titles()).toEqual(order);
    const day = dated(Date.UTC(2026, 11, 20));
    const sameDay = await followed(rss(range(1, 12).map((n) => item(n, day))));
    await sameDay.check();
    expect(await sameDay.titles()).toEqual(order);
  });

  it("leaves unread what arrived after a list was read, though its check began before (#1158)", async () => {
    let asOf = 0;
    const feed = await followed("");
    feeds[FEED] = { body: rss([item(1), item(2)]) };
    const { userId } = await env.DB.prepare("SELECT user_id AS userId FROM sources WHERE id = ?")
      .bind(feed.source.id)
      .first<{ userId: string }>()
      .then((r) => r as { userId: string });
    await new Periodicals(env.DB, userId).check(feed.source.id, {
      now: Date.now(),
      fetch: async (input, init) => {
        await new Promise((done) => setTimeout(done, 20));
        const list = EntryList.parse(
          await (await call("/entries", { cookie: feed.cookie })).json(),
        );
        expect(list.entries).toEqual([]);
        asOf = list.asOf ?? 0;
        await new Promise((done) => setTimeout(done, 20));
        return fetchSource(input, init);
      },
    });
    const marked = await call("/entries/read", {
      method: "POST",
      cookie: feed.cookie,
      ...json({ before: asOf }),
    });
    expect(await marked.json()).toEqual({ marked: 0, ids: [] });
    expect((await entries(feed.cookie)).length).toBe(2);
    const told = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM changes WHERE entity = 'entry' AND entity_id IN (SELECT id FROM entries WHERE source_id = ?)",
    )
      .bind(feed.source.id)
      .first<{ n: number }>();
    expect(told?.n).toBe(2);
  });

  it("writes no change for checks that found nothing, and one place for when they were (#1156)", async () => {
    const feed = await followed(rss([item(1)]));
    await feed.check();
    const before = (await feed.changes()).length;
    for (const hour of range(1, 24)) expect(await feed.check(hour * HOUR)).toBe("unchanged");
    expect((await feed.changes()).length).toBe(before);
    // A month of checks: the device hears once a day when the last one was, in one row.
    const lengths = new Set<number>();
    for (const day of range(2, 30)) {
      await feed.check(day * DAY + day * HOUR);
      lengths.add((await feed.changes()).length);
    }
    expect(lengths.size).toBe(1);
    const changes = await feed.changes();
    expect(changes.at(-1)).toMatchObject({
      status: "ok",
      lastCheckedAt: (await feed.row())?.last_checked_at,
    });
    // One that was asked for is told at once.
    await feed.check(31 * DAY + 32 * HOUR, true);
    expect((await feed.changes()).at(-1)?.lastCheckedAt).toBe((await feed.row())?.last_checked_at);
    // So is a new title.
    feed.serve.body = rss([item(1)], "Longer");
    await feed.check(31 * DAY + 33 * HOUR);
    expect((await feed.changes()).at(-1)).toMatchObject({ title: "Longer", feedTitle: "Longer" });
  });

  it("keeps an entry's page while only the numbers in its text change (#1156)", async () => {
    const text = (points: number, words = "Points") =>
      rss([item(1, `<description>${words}: ${points}, and some more</description>`)]);
    const feed = await followed(text(1));
    await feed.check();
    const id = (await entries(feed.cookie))[0]?.id;
    await env.DB.prepare(
      "INSERT INTO entry_contents (entry_id, user_id, origin, blocks, words, created_at) SELECT id, user_id, 'page', '[]', 0, 1 FROM entries WHERE id = ?",
    )
      .bind(id)
      .run();
    const kept = async () =>
      (
        await env.DB.prepare(
          `SELECT (SELECT COUNT(*) FROM entry_contents WHERE entry_id = ?1 AND origin = 'page') AS pages,
             (SELECT COUNT(*) FROM changes WHERE entity_id = ?1) AS changes,
             (SELECT summary FROM entries WHERE id = ?1) AS summary`,
        )
          .bind(id)
          .all()
      ).results[0];
    feed.serve.body = text(22);
    await feed.check(HOUR);
    expect(await kept()).toEqual({ pages: 1, changes: 1, summary: "Points: 22, and some more" });
    feed.serve.body = text(22, "Votes");
    await feed.check(2 * HOUR);
    expect(await kept()).toEqual({ pages: 0, changes: 2, summary: "Votes: 22, and some more" });
  });

  it("forgets an expired entry a month after the feed stopped listing it (#1156)", async () => {
    const feed = await followed(rss([item(1), item(2)]));
    await feed.check();
    await env.DB.prepare("UPDATE entries SET state = 'expired', expires_at = 1 WHERE source_id = ?")
      .bind(feed.source.id)
      .run();
    feed.serve.body = rss([item(2), item(3)]);
    await feed.check(DAY);
    expect(await feed.count("state = 'expired'")).toBe(1);
    expect(await feed.count("key = 'https://long.example.org/2'")).toBe(1);
    expect(await feed.count()).toBe(2);
  });

  it("asks a feed that worked again within hours, and shows it as failing after three (#1157)", async () => {
    const page = "<!doctype html><html><body>We are back soon.</body></html>";
    const feed = await followed(rss([item(1)]));
    await feed.check();
    feed.serve.body = page;
    const states: unknown[] = [];
    for (const n of [1, 2, 3]) {
      expect(await feed.check(n * DAY)).toBe("failed");
      const row = await feed.row();
      states.push([
        row?.status,
        row?.error,
        ((row?.next_check_at as number) - (row?.last_checked_at as number)) / HOUR,
      ]);
    }
    expect(states).toEqual([
      ["ok", null, 1],
      ["ok", null, 2],
      ["failing", SOURCE_FAILURES.page, 4],
    ]);
    // A device learns of it from the change log.
    expect((await feed.changes()).at(-1)).toMatchObject({
      status: "failing",
      error: SOURCE_FAILURES.page,
    });
    // One that never worked is left alone for a week.
    const never = await followed(page);
    await never.check();
    const row = await never.row();
    expect(row?.status).toBe("failing");
    expect((row?.next_check_at as number) - (row?.last_checked_at as number)).toBe(7 * DAY);
  });

  it("gives a feed the time it asks for, and asks a moved one at its new address (#1160)", async () => {
    const feed = await followed(() => ({ status: 429, headers: { "Retry-After": "86400" } }));
    await feed.check();
    const row = await feed.row();
    expect((row?.next_check_at as number) - (row?.last_checked_at as number)).toBe(DAY);

    const to = "https://new.example.org/feed";
    feeds[to] = { body: rss([item(1)]) };
    feed.serve.body = () => ({ status: 301, headers: { Location: to } });
    await feed.check(DAY);
    expect((await sources(feed.cookie))[0]?.address).toBe(to);
    requests = [];
    await feed.check(2 * DAY);
    expect(requests.map((r) => r.url)).toEqual([to]);
  });

  it("writes down a check whose entries could not be written (#1161)", async () => {
    const feed = await followed(rss([item(1)]));
    const broken = new Proxy(env.DB, {
      get(db, name) {
        if (name !== "prepare") return Reflect.get(db, name).bind(db);
        return (sql: string) => {
          if (sql.includes("INSERT INTO entries")) throw new Error("D1_ERROR: too big");
          return db.prepare(sql);
        };
      },
    });
    const userId = (await feed.row())?.user_id as string;
    const io = { fetch: fetchSource, now: Date.now() };
    expect(await new Periodicals(broken, userId).check(feed.source.id, io)).toBe("failed");
    expect(await feed.row()).toMatchObject({
      status: "failing",
      error: SOURCE_FAILURES.ours,
      check_started_at: null,
      next_check_at: io.now + HOUR,
    });
  });

  it("stores 200 long entries in letters that take three bytes, within the database's limit (#1161)", async () => {
    const long = "図".repeat(18_000);
    const feed = await followed(
      rss(
        range(1, 120).map((n) =>
          item(n, `<description>${long}</description><author>${"名".repeat(900)}</author>`),
        ),
      ),
    );
    const sizes: number[] = [];
    const measured = new Proxy(env.DB, {
      get(db, name) {
        if (name !== "prepare") return Reflect.get(db, name).bind(db);
        return (sql: string) => {
          const statement = db.prepare(sql);
          const bind = statement.bind.bind(statement);
          statement.bind = (...values: unknown[]) => {
            for (const value of values)
              if (typeof value === "string") sizes.push(new TextEncoder().encode(value).byteLength);
            return bind(...values);
          };
          return statement;
        };
      },
    });
    const userId = (await feed.row())?.user_id as string;
    const io = { fetch: fetchSource, now: Date.now() };
    expect(await new Periodicals(measured, userId).check(feed.source.id, io)).toBe("checked");
    expect(Math.max(...sizes)).toBeLessThan(1_500_000);
    expect(await feed.count("length(author) <= 300")).toBe(await feed.count());
  });
});

describe("a second connector", () => {
  it("works end to end with no change outside packages/sources", async () => {
    const unregister = registerConnector(counterConnector);
    try {
      const { cookie } = await createUser();
      const list = ConnectorList.parse(await (await call("/connectors", { cookie })).json());
      expect(list.connectors.find((c) => c.kind === "counter")?.fields.map((f) => f.name)).toEqual([
        "base",
        "label",
      ]);
      const response = await subscribe(
        cookie,
        { base: "https://count.example.com", label: "Issue" },
        "counter",
      );
      expect(response.status).toBe(201);
      const source = Source.parse(await response.json());
      await drainQueue(deps);
      await call(`/sources/${source.id}/check`, { method: "POST", cookie });
      await drainQueue(deps);
      const list2 = await entries(cookie);
      expect(list2.map((e) => [e.title, e.url])).toEqual(
        expect.arrayContaining([
          ["Issue 1", "https://count.example.com/1"],
          ["Issue 2", "https://count.example.com/2"],
        ]),
      );
      expect((await sources(cookie))[0]).toMatchObject({
        kind: "counter",
        title: "Counter at https://count.example.com/",
        status: "ok",
      });
      const saved = EntrySaved.parse(
        await (await call(`/entries/${list2[0]?.id}/save`, { method: "POST", cookie })).json(),
      );
      await drainQueue(deps);
      expect(
        Item.parse(await (await call(`/items/${saved.itemId}`, { cookie })).json()).status,
      ).toBe("ready");
    } finally {
      unregister();
    }
  });
});

describe("an entry with large drawings", () => {
  it("keeps the words after them, and the caption of one there is no room for (decision 1063)", () => {
    const drawing = (n: number) =>
      `<figure><svg viewBox="0 0 400 200"><title>Plan ${n}</title><path d="M0 0${" L10 10".repeat(20_000)}"/><path d="M5 5h9"/></svg><figcaption>Plan ${n}.</figcaption></figure>`;
    const blocks = draftBlocks({
      html: `<p>Before.</p>${[1, 2, 3].map(drawing).join("")}<p>After.</p>`,
      content: null,
      summary: null,
      url: "https://blog.example/plans",
    });
    expect(blocks.map((b) => (b.type === "image" ? b.alt : blocksToMarkdown([b]).trim()))).toEqual([
      "Before.",
      "Plan 1",
      "Plan 2.",
      "Plan 3.",
      "After.",
    ]);
  });
});

describe("Feeds on a phone (GET /sync, #586)", () => {
  const HOUR = 3600_000;

  /** Every page from a cursor on, as one. */
  async function sync(cookie: string, from?: string) {
    const all = { sources: [], entries: [], gone: [] } as unknown as SyncPage;
    let cursor = from;
    for (let more = true; more; ) {
      const query = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
      const page = SyncPage.parse(await (await call(`/sync${query}`, { cookie })).json());
      all.sources.push(...page.sources);
      all.entries.push(...page.entries);
      all.gone.push(...page.gone);
      ({ cursor, more } = page);
    }
    return { ...all, cursor: cursor as string };
  }

  const mark = (cookie: string, id: string, read: boolean, age = 0) =>
    call(`/entries/${id}/read`, {
      method: "POST",
      cookie,
      headers: { "Change-Age": String(age) },
      ...json({ read }),
    });

  it("gives what is in Feeds, then what changed there, and says what left it", async () => {
    const user = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    const source = await subscribed(user.cookie);
    const listed = await entries(user.cookie);
    expect(listed.length).toBeGreaterThan(1);

    const first = await sync(user.cookie);
    const { unreadCount: _count, ...kept } = (await sources(user.cookie))[0] as Source;
    expect(first.sources).toEqual([kept]);
    const byId = (list: Entry[]) => [...list].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(first.entries)).toEqual(byId(listed));

    const [read, expired] = listed as [Entry, Entry];
    await mark(user.cookie, read.id, true);
    const changed = await sync(user.cookie, first.cursor);
    expect(changed.entries.map((e) => [e.id, e.readAt !== null])).toEqual([[read.id, true]]);

    // One whose 30 days are over is in neither reading, and said to be gone once it was marked so.
    await env.DB.prepare("UPDATE entries SET expires_at = 1 WHERE id = ?").bind(expired.id).run();
    expect((await sync(user.cookie)).entries.map((e) => e.id)).not.toContain(expired.id);
    await runSchedule(testEnv);
    const after = await sync(user.cookie, changed.cursor);
    expect(after.gone).toEqual([{ entity: "entry", id: expired.id }]);

    await call(`/sources/${source.id}`, { method: "DELETE", cookie: user.cookie });
    const left = await sync(user.cookie, after.cursor);
    expect(left.gone).toContainEqual({ entity: "source", id: source.id });
    expect(left.gone).toContainEqual({ entity: "entry", id: read.id });
    expect((await sync(user.cookie)).entries).toEqual([]);
  });

  it("read or unread, said offline and sent late, does not undo what was said later", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    await subscribed(cookie);
    const [entry, other] = (await entries(cookie)) as [Entry, Entry];
    const unread = async () => (await entries(cookie, "?view=unread")).map((e) => e.id);

    await mark(cookie, entry.id, true);
    await mark(cookie, entry.id, false, HOUR);
    expect(await unread()).not.toContain(entry.id);
    await mark(cookie, entry.id, false);
    expect(await unread()).toContain(entry.id);

    // Mark all as read, asked an hour ago: the one marked unread since stays so.
    const response = await call("/entries/read", {
      method: "POST",
      cookie,
      headers: { "Change-Age": String(HOUR) },
      ...json({ before: Date.now() }),
    });
    expect(response.status).toBe(200);
    expect(await unread()).toEqual([entry.id]);
    expect(await unread()).not.toContain(other.id);
  });

  it("an entry saved offline and sent late leaves what was said since about read or unread", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    await subscribed(cookie);
    const [first, second] = (await entries(cookie)) as [Entry, Entry];
    const save = async (id: string, age: number) => {
      const response = await call(`/entries/${id}/save`, {
        method: "POST",
        cookie,
        headers: { "Change-Age": String(age), "Idempotency-Key": `late-save-${id}` },
      });
      return EntrySaved.parse(await response.json()).entry;
    };

    // Saved two hours ago, then marked unread an hour ago; the phone sends them in that order.
    expect((await save(first.id, 2 * HOUR)).readAt).not.toBeNull();
    const marked = await mark(cookie, first.id, false, HOUR);
    expect(await marked.json()).toMatchObject({ state: "saved", readAt: null });

    // Marked unread on another device before the late save arrives: saved, and still unread.
    await mark(cookie, second.id, false, HOUR);
    expect(await save(second.id, 2 * HOUR)).toMatchObject({ state: "saved", readAt: null });
  });

  it("an entry saved offline and sent twice is saved once, also when its item was deleted", async () => {
    const { cookie } = await createUser();
    feeds[FEED] = { body: fixture("wordpress-rss2.xml") };
    await subscribed(cookie);
    const [entry] = (await entries(cookie)) as [Entry];
    const save = async () => {
      const response = await call(`/entries/${entry.id}/save`, {
        method: "POST",
        cookie,
        headers: { "Idempotency-Key": "phone-save" },
      });
      return EntrySaved.parse(await response.json()).itemId;
    };
    const item = await save();
    await call(`/items/${item}`, { method: "DELETE", cookie });
    expect(await save()).toBe(item);
    expect((await call(`/items/${item}`, { cookie })).status).toBe(404);
  });
});
