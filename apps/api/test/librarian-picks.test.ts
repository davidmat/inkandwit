/**
 * What the Librarian picks and says on its own (issues #1002 to #1010 and #413, decisions 1820 to
 * 1825): how often it reads the feeds, which entries and references it never brings up, which
 * pages it knows already, and that a card says something new, quoted word for word.
 */
import { env } from "cloudflare:test";
import { CardActed, CardList } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cardTools } from "../src/agent/cards";
import { FEEDS_EVERY_MS } from "../src/agent/idle";
import { memoryRunNotes } from "../src/agent/run-notes";
import { type AgentRuntime, type AgentTask, agentRuntime } from "../src/agent/runtime";
import { librarianSchedule, memberSchedule } from "../src/agent/schedule";
import { Cards } from "../src/cards";
import { knownPages } from "../src/known-pages";
import { LibrarianActions } from "../src/librarian";
import { useLinkWeb } from "../src/link-check";
import { siteOf } from "../src/membership";
import { ENTRY_LIFETIME_MS } from "../src/periodicals";
import { freshReferences } from "../src/references";
import { suggestKeptSource } from "../src/source-suggestion";
import { memberEnv } from "../src/store/remote";
import { newId } from "../src/util";
import { faux, type RecordedTurn, replay } from "./agent";
import { call, createUser, resetModels, testEnv } from "./helpers";
import { article, highlightPassage, saveAndProcess } from "./intelligence";
import { moveToStore } from "./store-copy";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const runtime = agentRuntime(testEnv);

beforeEach(() => {
  resetModels();
  faux.setResponses([]);
});
afterEach(() => useLinkWeb(null));

function recorded(turns: RecordedTurn[]): string[] {
  const requests: string[] = [];
  faux.setResponses(replay(turns, requests));
  return requests;
}

async function settleAll(userId: string) {
  const stub = env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));
  for (const run of await stub.runs()) await stub.settle(run.id);
}

async function addItem(
  userId: string,
  title: string,
  { url, text, at = Date.now() }: { url?: string; text?: string; at?: number } = {},
) {
  const id = newId();
  const address = url ?? `https://example.com/${id}`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO items (id, user_id, type, url, site, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at)
       VALUES (?, ?, 'article', ?, ?, ?, 'ready', 'reading', ?, ?, ?, ?)`,
    ).bind(id, userId, address, siteOf(address), title, at, at, at, at),
    env.DB.prepare(
      `INSERT INTO contents (id, user_id, item_id, blocks, extractor_name, extractor_version, quality, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'test', '1', 1, ?, ?)`,
    ).bind(
      newId(),
      userId,
      id,
      JSON.stringify([{ type: "paragraph", content: [{ text: text ?? title }] }]),
      at,
      at,
    ),
  ]);
  return id;
}

async function addSource(userId: string, address: string) {
  const id = newId();
  const at = Date.now();
  await env.DB.prepare(
    `INSERT INTO sources (id, user_id, kind, address, title, status, next_check_at, created_at, updated_at)
     VALUES (?, ?, 'feed', ?, 'Field Notes', 'ok', ?, ?, ?)`,
  )
    .bind(id, userId, address, at + 400 * DAY, at, at)
    .run();
  return id;
}

/** An unread entry that came in at `at`. */
async function addEntry(
  userId: string,
  sourceId: string,
  entry: { url: string; title: string; author?: string; at?: number },
) {
  const id = newId();
  const at = entry.at ?? Date.now() - DAY;
  await env.DB.prepare(
    `INSERT INTO entries (id, user_id, source_id, key, url, title, author, sort_at, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      userId,
      sourceId,
      id,
      entry.url,
      entry.title,
      entry.author ?? null,
      at,
      at + ENTRY_LIFETIME_MS,
      at,
      at,
    )
    .run();
  return id;
}

const interest = (
  userId: string,
  kind: string,
  key: string,
  { learned = 0, adjustment = 0, correction = null as number | null, evidence = 0 },
) =>
  env.DB.prepare(
    `INSERT INTO interests (id, user_id, kind, key, learned, adjustment, correction, evidence, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
  )
    .bind(newId(), userId, kind, key, learned, adjustment, correction, evidence)
    .run();

const exclude = async (cookie: string, ...exclusions: string[]) => {
  const response = await call("/membership", {
    method: "PATCH",
    cookie,
    body: JSON.stringify({ settings: { exclusions } }),
  });
  expect(response.status).toBe(200);
};

/** What the model was given of the new entries, and what was left out. */
async function reading(userId: string): Promise<string> {
  const requests = recorded([{ text: "Nothing." }]);
  await runtime.run(userId, { kind: "periodicals" }, newId());
  await settleAll(userId);
  return requests[0] ?? "";
}

describe("what is ruled out without the model (#1002, #1006)", () => {
  it("is matched by whole words and whole sites", async () => {
    const { id, cookie } = await createUser();
    await exclude(cookie, "ai", "war");
    await interest(id, "site", "x.com", { correction: -1 });
    await interest(id, "topic", "Art", { correction: -1 });
    const source = await addSource(id, "https://feeds.example/all");
    for (const [url, title] of [
      ["https://news.example/1", "Ukraine counts its trains"],
      ["https://vox.com/2", "How to explain maintenance"],
      ["https://news.example/3", "Software that lasts"],
      ["https://news.example/4", "Starting a garden"],
      ["https://news.example/5", "What AI cannot do"],
      ["https://x.com/someone/status/6", "A thread on bridges"],
      ["https://mobile.x.com/someone/status/7", "A thread on tunnels"],
      ["https://news.example/8", "The art of the letter"],
    ] as const)
      await addEntry(id, source, { url, title });
    const seen = await reading(id);
    for (const title of [
      "Ukraine counts its trains",
      "How to explain maintenance",
      "Software that lasts",
      "Starting a garden",
    ])
      expect(seen).toContain(title);
    for (const title of ["What AI cannot", "on bridges", "on tunnels", "The art of"])
      expect(seen).not.toContain(title);
  });

  it("is the same rule for a suggestion", async () => {
    const { id, cookie } = await createUser();
    await exclude(cookie, "ai");
    const actions = new LibrarianActions(env.DB, id);
    const suggest = (title: string) =>
      actions.proposeAcquisition({
        url: `https://news.example/${title.length}`,
        title,
        reason: "It follows your saves.",
        origin: "web_search",
      });
    expect(await suggest("Maintaining trains in Ukraine")).toMatchObject({ ok: true });
    expect(await suggest("What AI cannot do")).toEqual({ error: "excluded in Membership (“ai”)" });
  });

  it("is what the owner said, or learnt from enough, and never a source they follow", async () => {
    const { id } = await createUser();
    await interest(id, "site", "once.example", { learned: -1, evidence: 1 });
    await interest(id, "site", "often.example", { learned: -1, evidence: 5 });
    await interest(id, "site", "followed.example", { learned: -1, evidence: 5 });
    await interest(id, "site", "told.example", { adjustment: -0.6 });
    await interest(id, "author", "A. Bore", { learned: -0.8, evidence: 1 });
    const followed = await addSource(id, "https://followed.example/feed");
    const other = await addSource(id, "https://feeds.example/all");
    await addEntry(id, followed, { url: "https://followed.example/a", title: "From the followed" });
    await addEntry(id, other, { url: "https://once.example/a", title: "Declined once" });
    await addEntry(id, other, { url: "https://often.example/a", title: "Declined often" });
    await addEntry(id, other, { url: "https://told.example/a", title: "Told about" });
    await addEntry(id, other, {
      url: "https://fine.example/a",
      title: "By a bore",
      author: "A. Bore",
    });
    const seen = await reading(id);
    for (const title of ["From the followed", "Declined once", "By a bore"])
      expect(seen).toContain(title);
    for (const title of ["Declined often", "Told about"]) expect(seen).not.toContain(title);
  });
});

describe("how often the feeds are read (#1003)", () => {
  /** A runtime that counts one member's readings, and reads what is waiting as a run does. */
  const counter = (userId: string, db: D1Database) => {
    const operations: string[] = [];
    const counting = {
      run: async (id: string, task: AgentTask, operation?: string) => {
        if (id === userId && task.kind === "periodicals") {
          operations.push(operation ?? "");
          await db
            .prepare("UPDATE entries SET state = 'read' WHERE user_id = ? AND state = 'unread'")
            .bind(userId)
            .run();
        }
        return { runId: "", status: "submitted" as const };
      },
    } as unknown as AgentRuntime;
    return { operations, counting };
  };

  it.each(["the database", "a store"])(
    "is four a day at most, in %s",
    async (where) => {
      const { id } = await createUser();
      await addSource(id, "https://busy.example/feed");
      const inStore = where === "a store";
      if (inStore) await moveToStore(id);
      const own = await memberEnv(testEnv, id);
      const source = await own.DB.prepare("SELECT id FROM sources WHERE user_id = ?")
        .bind(id)
        .first<{ id: string }>();
      const { operations, counting } = counter(id, own.DB);
      const start = Date.UTC(2031, 4, 5, inStore ? 1 : 0);
      // A tick every quarter of an hour, and something new before each of them.
      for (let tick = 0; tick < 96; tick++) {
        const at = start + tick * 15 * 60_000;
        await env.DB.prepare(
          "UPDATE users SET seen_at = ?, librarian_review_at = ?, publicist_pitch_at = ?, encyclopedia_upkeep_at = ? WHERE id = ?",
        )
          .bind(at, at + DAY, at + DAY, at + DAY, id)
          .run();
        await own.DB.prepare(
          `INSERT INTO entries (id, user_id, source_id, key, url, title, sort_at, expires_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?1, 'https://busy.example/' || ?1, 'News', ?4, ?5, ?4, ?4)`,
        )
          .bind(newId(), id, source?.id ?? "", at, at + ENTRY_LIFETIME_MS)
          .run();
        if (inStore) await memberSchedule(own, id, at, counting);
        else await librarianSchedule(testEnv, counting, at, { limit: -1 });
      }
      expect(operations.length).toBeGreaterThanOrEqual(3);
      expect(operations.length).toBeLessThanOrEqual(4);
      expect(new Set(operations).size).toBe(operations.length);
    },
    60_000,
  );

  it("waits until something waited or enough gathered, and reads what would expire", async () => {
    const { id } = await createUser();
    const source = await addSource(id, "https://slow.example/feed");
    const at = Date.now();
    const due = async () => {
      const { operations, counting } = counter(id, env.DB);
      await env.DB.prepare(
        "UPDATE users SET librarian_feeds_at = NULL, librarian_review_at = ? WHERE id = ?",
      )
        .bind(at + DAY, id)
        .run();
      await librarianSchedule(testEnv, counting, at, { limit: -1 });
      return operations.length;
    };
    const add = (title: string, when: number) =>
      addEntry(id, source, { url: `https://slow.example/${newId()}`, title, at: when });
    await add("An hour old", at - HOUR);
    expect(await due()).toBe(0);
    for (let i = 0; i < 24; i++) await add(`Burst ${i}`, at - HOUR);
    expect(await due()).toBe(1);
    await add("Waited", at - FEEDS_EVERY_MS - 1000);
    expect(await due()).toBe(1);

    // Sixty that expire tonight and fifty new ones: all sixty are read, the newest wait.
    for (let i = 0; i < 60; i++) await add(`Leaving ${i}.`, at - ENTRY_LIFETIME_MS + 3 * HOUR);
    for (let i = 0; i < 50; i++) await add(`Fresh ${i}.`, at);
    const seen = await reading(id);
    for (let i = 0; i < 60; i++) expect(seen).toContain(`Leaving ${i}.`);
    expect(seen).not.toContain("Fresh 1.");
  });
});

describe("what a highlight suggests (#1004)", () => {
  it("is a link in its own words, never a primer or the site's own pages", async () => {
    const { id, cookie } = await createUser();
    const itemId = await saveAndProcess(
      cookie,
      "https://blog.example/links",
      article("A page full of links", [
        'Queues are old; the word comes from <a href="https://en.wikipedia.org/wiki/Queue">a French tail</a>, or so <a href="https://www.britannica.com/topic/queue">the encyclopedia says</a>, and nobody minds.',
        'Consumers must be idempotent, as <a href="https://papers.example/once">the delivery paper</a> shows at length with numbers from production.',
        'The <a href="https://blog.example/archive/2019">earlier post here</a> said it as well, though in fewer words and with worse drawings.',
      ]),
    );
    const fresh = async (quote: string) => {
      const { highlight } = await highlightPassage(cookie, itemId, quote);
      await settleAll(id);
      return (await freshReferences(env.DB, id, highlight.id)).map((r) => r.url);
    };
    expect(await fresh("Consumers must be idempotent")).toEqual([]);
    expect(await fresh("a French tail, or so the encyclopedia says")).toEqual([]);
    expect(await fresh("The earlier post here said it")).toEqual([]);
    expect(await fresh("as the delivery paper shows")).toEqual(["https://papers.example/once"]);
  });
});

describe("a page that is known (#1005)", () => {
  it("is known by any spelling of its address, in the database and in a store", async () => {
    const { id } = await createUser();
    await addItem(id, "Kept", { url: "https://www.kept.example/page/" });
    const suggested = async (url: string, state: string) => {
      await env.DB.prepare(
        `INSERT INTO acquisitions (id, user_id, url, title, reason, origin, state, created_at, updated_at)
         VALUES (?, ?, ?, 'T', 'R', 'web_search', ?, 1, 1)`,
      )
        .bind(newId(), id, url, state)
        .run();
    };
    await suggested("https://no.example/a?utm_source=rss", "declined");
    await suggested("https://www.wait.example/a", "pending");
    await suggested("https://gone.example/a", "withdrawn");
    const asked = [
      "http://kept.example/page?utm_source=feed#top",
      "https://www.no.example/a",
      "https://wait.example/a/",
      "https://gone.example/a",
      "https://new.example/a",
      "https://kept.example.evil.example/page",
    ];
    const expected = [
      [asked[0], "kept"],
      [asked[1], "declined"],
      [asked[2], "suggested"],
    ];
    expect([...(await knownPages(env.DB, id, asked))]).toEqual(expected);
    expect(
      await new LibrarianActions(env.DB, id).proposeAcquisition({
        url: asked[1] as string,
        title: "Again",
        reason: "Another spelling.",
        origin: "web_search",
      }),
    ).toEqual({ error: "the owner declined this before" });
    await moveToStore(id);
    const own = await memberEnv(testEnv, id);
    expect([...(await knownPages(own.DB, id, asked))]).toEqual(expected);
  });
});

/** The card tools as one run uses them. */
function cardRun(userId: string, kind: "insights" | "upkeep" | "chat" = "insights") {
  const notes = memoryRunNotes();
  const id = newId();
  const tools = cardTools({
    env: () => testEnv,
    userId: () => userId,
    notes,
    run: () => ({ id, kind, highlightId: null }),
  });
  return async (args: Record<string, unknown>, name = "post_card") => {
    const result = (await tools
      .find((t) => t.name === name)
      ?.execute(
        { notability: 0.9, ...args } as never,
        { conversationId: "c" } as never,
        {} as never,
      )) as { output: { text: string }[]; isError?: boolean };
    return { text: result.output.map((o) => o.text).join(""), error: result.isError === true };
  };
}

const board = async (cookie: string) =>
  CardList.parse(await (await call("/bulletin", { cookie })).json()).cards;
const act = async (cookie: string, id: string, action: string) =>
  CardActed.parse(
    await (
      await call(`/cards/${id}/act`, { method: "POST", cookie, body: JSON.stringify({ action }) })
    ).json(),
  );

describe("a card says something new (#1008, #413)", () => {
  it("refuses an insight on the same things and names the earlier one; two cards a run", async () => {
    const { id, cookie } = await createUser();
    const jitter = await addItem(id, "Jitter in retries");
    const raft = await addItem(id, "Raft elections");
    const paxos = await addItem(id, "Paxos proposers");
    const about = (kind: string, body: string, ...ids: string[]) => ({
      kind,
      body,
      refs: ids.map((ref) => ({ type: "item", id: ref })),
    });
    const first = cardRun(id);
    expect(
      (await first(about("insight", "“Jitter in retries” is half a fix.", jitter))).error,
    ).toBe(false);
    const second = cardRun(id);
    const again = await second(about("insight", "“Jitter in retries” fixes only half.", jitter));
    expect(again.error).toBe(true);
    expect(again.text).toMatch(/is on the board: “.Jitter in retries. is half a fix/);
    // Another card that cites it beside something else is another insight.
    expect(
      (await second(about("insight", "Raft elections need the jitter retries do.", jitter, raft)))
        .error,
    ).toBe(false);
    expect((await second(about("question", "Keep Paxos proposers?", paxos))).error).toBe(false);
    const third = await second(
      about("insight", "Paxos proposers duel like retries.", paxos, jitter),
    );
    expect(third).toEqual({ error: true, text: "Not posted: at most 2 cards in one run." });
    expect(await board(cookie)).toHaveLength(3);
  });

  it("does not repeat a recommendation or a source that was dismissed", async () => {
    const { id, cookie } = await createUser();
    const old = await addItem(id, "Backpressure handbook");
    const recent = await addItem(id, "Bounded queues at work");
    const recommend = {
      kind: "recommendation",
      body: "“Backpressure handbook” explains what “Bounded queues at work” assumes.",
      itemId: old,
      refs: [{ type: "item", id: recent }],
    };
    expect((await cardRun(id)(recommend)).error).toBe(false);
    const [card] = await board(cookie);
    await call(`/cards/${card?.id}/dismiss`, { method: "POST", cookie });
    expect((await cardRun(id)(recommend)).text).toMatch(/same item, from .*, was dismissed/);

    const source = {
      kind: "feed",
      settings: { address: "https://notes.example/feed.xml" },
      reason: "Three of your saves came from notes.example.",
    };
    expect((await cardRun(id)(source, "suggest_source")).error).toBe(false);
    const [suggestion] = await board(cookie);
    await call(`/cards/${suggestion?.id}/dismiss`, { method: "POST", cookie });
    expect((await cardRun(id)(source, "suggest_source")).text).toMatch(/dismissed that source/);
  });

  it("tells the next insights run what was said and how it was taken", async () => {
    const { id, cookie } = await createUser();
    const item = await addItem(id, "Jitter in retries");
    const secret = await addItem(id, "A private letter");
    const cards = new Cards(env.DB, id);
    const useless = await cards.post({
      kind: "insight",
      body: "Jitter is everywhere this week.",
      refs: [{ type: "item", id: item }],
    });
    await cards.post({
      kind: "insight",
      body: "The private letter says more.",
      refs: [{ type: "item", id: secret }],
    });
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(secret).run();
    const acted = await act(cookie, useless, "not_useful");
    expect(acted.card).toMatchObject({ state: "acted", actedWith: "not_useful" });
    const requests = recorded([{ text: "Nothing." }]);
    await runtime.run(id, { kind: "review" }, "review:said");
    await settleAll(id);
    expect(requests[0]).toContain("On the board and recently said");
    expect(requests[0]).toContain("insight: 1 not useful");
    expect(requests[0]).toMatch(/not useful: “Jitter is everywhere this week\.” \(\[item:/);
    expect(requests[0]).not.toContain("private letter");
  });
});

describe("a contradiction quotes both sides (#1009)", () => {
  it("word for word, or is refused; the card shows each and where it is from", async () => {
    const { id, cookie } = await createUser();
    const one = await addItem(id, "Retries need jitter", {
      text: "We measured it: “retries without jitter” bring the server down every single time.",
    });
    const two = await addItem(id, "Jitter is overrated", {
      text: "In our tests jitter made no difference to the recovery of the service at all.",
    });
    const pair = (a?: string, b?: string) => ({
      kind: "contradiction",
      body: "“Retries need jitter” and “Jitter is overrated” measured opposite things.",
      refs: [
        { type: "item", id: one, ...(a ? { quote: a } : {}) },
        { type: "item", id: two, ...(b ? { quote: b } : {}) },
      ],
    });
    const run = cardRun(id);
    const right = '"Retries without jitter" bring  the server down';
    expect((await run(pair(right))).text).toMatch(/quote what each side says/);
    expect((await run(pair(right, "jitter made everything a great deal worse"))).text).toMatch(
      /is not in \[item:/,
    );
    expect((await run(pair(right, "jitter made"))).text).toMatch(/too short/);
    expect(await board(cookie)).toEqual([]);
    const said = "jitter made no difference to the recovery";
    expect((await run(pair(right, said))).error).toBe(false);
    const [card] = await board(cookie);
    expect(card?.refs.map((ref) => ref.quote)).toEqual([right, said]);
    // "Do not process" since: nothing of it may be quoted.
    await env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE id = ?").bind(two).run();
    expect((await cardRun(id, "upkeep")(pair(right, said))).error).toBe(true);
  });
});

describe("a source the saves keep coming from (#1010)", () => {
  const FEED = `<?xml version="1.0"?><rss version="2.0"><channel><title>Night Notes</title>
    <link>https://notes.example/</link><description>Notes</description>
    <item><title>One</title><link>https://notes.example/one</link><guid>1</guid></item></channel></rss>`;
  const web = (feed: boolean) => {
    const asked: string[] = [];
    useLinkWeb(async (input) => {
      const url = String(input);
      asked.push(url);
      if (feed && url === "https://notes.example/feed.xml")
        return new Response(FEED, { headers: { "content-type": "application/rss+xml" } });
      if (url === "https://notes.example/")
        return new Response(
          `<html><head><title>Notes</title>${
            feed
              ? '<link rel="alternate" type="application/rss+xml" title="Night Notes" href="/feed.xml">'
              : ""
          }</head><body><p>Notes</p></body></html>`,
          { headers: { "content-type": "text/html" } },
        );
      return new Response("no", { status: 404 });
    });
    return asked;
  };
  const save = async (userId: string, times: number) => {
    for (let i = 0; i < times; i++)
      await addItem(userId, `Note ${i}`, { url: `https://notes.example/${newId()}` });
  };

  it("is suggested once, with a card whose Subscribe works", async () => {
    const { id, cookie } = await createUser();
    web(true);
    await save(id, 2);
    await suggestKeptSource(env.DB, id, { looked: {} });
    expect(await board(cookie)).toEqual([]);
    await save(id, 1);
    const looked = await suggestKeptSource(env.DB, id, { looked: {} });
    const [card, ...more] = await board(cookie);
    expect(more).toEqual([]);
    expect(card).toMatchObject({
      kind: "source_suggestion",
      body: expect.stringMatching(/^3 of your saves .* came from notes\.example\. .*Night Notes/),
    });
    expect(card?.refs).toHaveLength(3);
    // One a week, and the site is not looked at twice.
    await suggestKeptSource(env.DB, id, { looked });
    expect(await board(cookie)).toHaveLength(1);
    const key = card?.actions[0]?.key ?? "";
    expect((await act(cookie, card?.id ?? "", key)).card.state).toBe("acted");
    const { results } = await env.DB.prepare("SELECT address FROM sources WHERE user_id = ?")
      .bind(id)
      .all();
    expect(results).toEqual([{ address: "https://notes.example/feed.xml" }]);
  });

  it("is not suggested without a feed, when dismissed, excluded, avoided or followed", async () => {
    const none = await createUser();
    web(false);
    await save(none.id, 3);
    const looked = await suggestKeptSource(env.DB, none.id, { looked: {} });
    expect(await board(none.cookie)).toEqual([]);
    expect(Object.keys(looked)).toEqual(["notes.example"]);
    // Looked at a moment ago: the site is left alone for a month.
    const asked = web(true);
    await suggestKeptSource(env.DB, none.id, { looked });
    expect(asked).toEqual([]);

    const dismissed = await createUser();
    await save(dismissed.id, 3);
    await suggestKeptSource(env.DB, dismissed.id, { looked: {} });
    const [card] = await board(dismissed.cookie);
    await call(`/cards/${card?.id}/dismiss`, { method: "POST", cookie: dismissed.cookie });
    await suggestKeptSource(env.DB, dismissed.id, { looked: {}, at: Date.now() + 40 * DAY });
    expect(await board(dismissed.cookie)).toEqual([]);

    for (const rule of [
      (m: { id: string; cookie: string }) => exclude(m.cookie, "notes.example"),
      (m: { id: string }) => interest(m.id, "site", "notes.example", { correction: -1 }),
      (m: { id: string }) => addSource(m.id, "https://notes.example/other.xml"),
      (m: { id: string }) =>
        env.DB.prepare("UPDATE items SET do_not_process = 1 WHERE user_id = ?").bind(m.id).run(),
    ]) {
      const member = await createUser();
      await save(member.id, 3);
      await rule(member);
      asked.length = 0;
      await suggestKeptSource(env.DB, member.id, { looked: {} });
      expect(asked).toEqual([]);
      expect(await board(member.cookie)).toEqual([]);
    }
  });
});
