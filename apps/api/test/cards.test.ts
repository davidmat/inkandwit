/**
 * Milestone 13: the Bulletin as a board of cards. Automatic work posts cards only here; a card
 * asked for in Chat is the same record in both places; cards are acted on, dismissed or fade.
 */
import { env } from "cloudflare:test";
import {
  AcquisitionList,
  Card,
  CardActed,
  CardList,
  CardsMarkedSeen,
  ChatHistory,
  ChatSent,
  Collection,
  Item,
} from "@library/schema";
import { registerConnector } from "@library/sources";
import { counterConnector } from "@library/sources/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { cardTools } from "../src/agent/cards";
import { memoryRunNotes } from "../src/agent/run-notes";
import { AssistantService } from "../src/assistant-service";
import {
  CARD_FADE_MS,
  Cards,
  fadeCards,
  NOTABILITY_THRESHOLD,
  RAISED_WINDOW_MS,
  reportChanges,
} from "../src/cards";
import { LibrarianActions } from "../src/librarian";
import { AGE_AFTER_MS, dailyReview } from "../src/review";
import { newId } from "../src/util";
import { faux, type RecordedTurn, replay } from "./agent";
import { call, createUser, resetModels, testEnv } from "./helpers";
import { article, highlightPassage, saveAndProcess } from "./intelligence";

const DAY = 24 * 3600_000;
const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));

beforeEach(() => {
  resetModels();
});

async function json<T>(
  path: string,
  cookie: string,
  parse: { parse(v: unknown): T },
  init: RequestInit = {},
) {
  const response = await call(path, { cookie, ...init });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return parse.parse(await response.json());
}

function recorded(turns: RecordedTurn[]): string[] {
  const requests: string[] = [];
  faux.setResponses(replay(turns, requests));
  return requests;
}

async function settleAll(userId: string) {
  const stub = librarian(userId);
  for (const run of await stub.runs()) await stub.settle(run.id);
}

const board = async (cookie: string) => (await json("/bulletin", cookie, CardList)).cards;
const history = async (cookie: string) =>
  (await json("/bulletin?history=true", cookie, CardList)).cards;
const act = (cookie: string, id: string, action: string) =>
  json(`/cards/${id}/act`, cookie, CardActed, {
    method: "POST",
    body: JSON.stringify({ action }),
  });

/** Runs one of the Librarian's card tools as a run of the given kind would. */
async function tool(
  userId: string,
  name: string,
  args: Record<string, unknown>,
  kind: "upkeep" | "insights" | "review" = "insights",
) {
  const host = {
    env: () => testEnv,
    userId: () => userId,
    notes: memoryRunNotes(),
    run: () => ({ id: `run-${kind}`, kind, highlightId: null }),
  };
  const found = cardTools(host).find((t) => t.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  const result = (await found.execute(
    args as never,
    { conversationId: "c" } as never,
    {} as never,
  )) as {
    output: { text: string }[];
    isError?: boolean;
  };
  return { text: result.output.map((o) => o.text).join(""), error: result.isError === true };
}

async function addItem(userId: string, title: string, shelf = "reading", ageDays = 0) {
  const id = newId();
  const at = Date.now() - ageDays * DAY;
  await env.DB.prepare(
    `INSERT INTO items (id, user_id, type, url, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at)
     VALUES (?, ?, 'article', ?, ?, 'ready', ?, ?, ?, ?, ?)`,
  )
    .bind(id, userId, `https://example.com/${id}`, title, shelf, at, at, at, at)
    .run();
  await env.DB.prepare(
    `INSERT INTO contents (id, user_id, item_id, blocks, extractor_name, extractor_version, quality, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'test', '1', 1, ?, ?)`,
  )
    .bind(newId(), userId, id, JSON.stringify(blocks(`Before. ${says(id)} After.`)), at, at)
    .run();
  return id;
}

/** What the text of an item made here says, to quote. */
const says = (id: string) => `The measurement ${id} speaks for itself.`;
const blocks = (text: string) => [{ type: "paragraph", content: [{ text }] }];

async function setSpent(userId: string, share: number) {
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 10000000 WHERE id = ?").bind(
      userId,
    ),
    env.DB.prepare(
      "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'relate', 'optional', 0, 0, ?, ?)",
    ).bind(newId(), userId, Math.round(10_000_000 * share), Date.now()),
  ]);
}

describe("automatic work", () => {
  it("posts only to the board, and only past the notability threshold", async () => {
    const { id: userId, cookie } = await createUser();
    const essay = await addItem(userId, "Retries considered harmful");
    const insight = {
      kind: "insight",
      body: "Four saves this week argue about retries, starting with the essay calling them harmful.",
      refs: [{ type: "item", id: essay }],
    };
    const minor = await tool(userId, "post_card", { ...insight, notability: 0.3 });
    expect(minor).toMatchObject({ error: true, text: expect.stringMatching(/threshold/) });
    expect(NOTABILITY_THRESHOLD).toBe(0.6);
    expect(await board(cookie)).toEqual([]);

    const notable = await tool(userId, "post_card", { ...insight, notability: 0.8 });
    expect(notable.error).toBe(false);
    const [card] = await board(cookie);
    expect(card).toMatchObject({
      kind: "insight",
      origin: "automatic",
      state: "new",
      chatMessageId: null,
      actions: [
        { key: "noted", label: "Noted" },
        { key: "not_useful", label: "Not useful" },
      ],
    });
    // Nothing reached Chat.
    expect((await json("/chat", cookie, ChatHistory)).messages).toEqual([]);
  });

  it("raises a contradiction once, and keeps at most two on the board (decision 513)", async () => {
    const { id: userId, cookie } = await createUser();
    const [a, b, c, d, e, f] = await Promise.all(
      [
        "Retries need jitter",
        "Retries without jitter",
        "Backoff in queues",
        "Queues never back off",
        "Raft in practice",
        "Paxos made live",
      ].map((title) => addItem(userId, title)),
    );
    const contradiction = (body: string, ...ids: (string | undefined)[]) =>
      tool(userId, "post_card", {
        kind: "contradiction",
        body,
        refs: ids.map((id) => ({ type: "item", id, quote: says(id as string) })),
        notability: 0.9,
      });
    expect(
      (await contradiction("“Retries need jitter” and “Retries without jitter” disagree.", a, b))
        .error,
    ).toBe(false);
    // The same two saves again, worded differently: already raised.
    const again = await contradiction(
      "“Retries without jitter” says the opposite of “Retries need jitter”.",
      b,
      a,
    );
    expect(again).toMatchObject({
      error: true,
      text: expect.stringMatching(/same things.*on the board/),
    });
    // Dealt with is still raised: Noted does not invite it back.
    const [first] = await board(cookie);
    await act(cookie, first?.id ?? "", "noted");
    expect(
      (
        await contradiction(
          "“Retries need jitter” is contradicted by “Retries without jitter”.",
          a,
          b,
        )
      ).error,
    ).toBe(true);

    expect(
      (await contradiction("“Backoff in queues” and “Queues never back off” disagree.", c, d))
        .error,
    ).toBe(false);
    expect(
      (await contradiction("“Raft in practice” and “Paxos made live” disagree on leaders.", e, f))
        .error,
    ).toBe(false);
    const third = await contradiction(
      "“Paxos made live” and “Retries need jitter” disagree on timeouts.",
      f,
      a,
    );
    expect(third).toMatchObject({
      error: true,
      text: expect.stringMatching(/2 contradiction cards already wait/),
    });
    expect((await board(cookie)).filter((card) => card.kind === "contradiction")).toHaveLength(2);
  });

  it("counts a shared highlight, looks back 180 days, and treats connections alike (decision 513)", async () => {
    const { id: userId } = await createUser();
    const cards = new Cards(env.DB, userId);
    const ref = (type: "highlight" | "item" | "page", id: string) => ({ type, id });
    await cards.post({
      kind: "contradiction",
      body: "Old one.",
      refs: [ref("highlight", "h1"), ref("item", "i1")],
    });
    // One shared highlight is enough, whatever else it cites.
    expect(
      await cards.repeats("contradiction", [ref("highlight", "h1"), ref("page", "p9")]),
    ).toMatch(/same things/);
    // One shared item is not.
    expect(await cards.repeats("contradiction", [ref("item", "i1"), ref("page", "p9")])).toBeNull();
    // Not even when an earlier card listed it twice.
    const twice = await cards.post({
      kind: "contradiction",
      body: "Twice the same.",
      refs: [ref("item", "i5"), ref("item", "i5")],
    });
    expect(
      await cards.repeats("contradiction", [ref("item", "i5"), ref("page", "p9")]),
    ).not.toMatch(/same things/);
    // Off the board, so the two-on-the-board limit stays out of the checks below.
    await env.DB.prepare("UPDATE cards SET state = 'dismissed' WHERE id = ?").bind(twice).run();
    // Connections are kept apart from contradictions, and checked the same way.
    expect(
      await cards.repeats("connection", [ref("highlight", "h1"), ref("item", "i2")]),
    ).toBeNull();
    await cards.post({
      kind: "connection",
      body: "A connection.",
      refs: [ref("item", "i2"), ref("page", "p2")],
    });
    expect(await cards.repeats("connection", [ref("page", "p2"), ref("item", "i2")])).toMatch(
      /same things/,
    );
    // A card older than the window no longer counts.
    await cards.post(
      {
        kind: "contradiction",
        body: "Long ago.",
        refs: [ref("item", "i7"), ref("item", "i8")],
      },
      Date.now() - RAISED_WINDOW_MS - DAY,
    );
    expect(await cards.repeats("contradiction", [ref("item", "i7"), ref("item", "i8")])).toBeNull();
    // Other kinds are never held back by it.
    expect(await cards.repeats("insight", [ref("highlight", "h1")])).toBeNull();
  });

  it("stops insight and discovery cards at 80% of the allowance; questions go on", async () => {
    const { id: userId, cookie } = await createUser();
    await setSpent(userId, 0.85);
    const outage = await addItem(userId, "The Kinesis outage, hour by hour");
    const postmortem = await addItem(userId, "Postmortem: Kinesis in us-east-1");
    const insight = await tool(userId, "post_card", {
      kind: "connection",
      body: "Two of your saves describe the same Kinesis outage.",
      refs: [
        { type: "item", id: outage, quote: says(outage) },
        { type: "item", id: postmortem, quote: says(postmortem) },
      ],
      notability: 0.9,
    });
    // The Librarian reads no share and no amount, so it has none to pass on (decision 840).
    expect(insight).toEqual({
      error: true,
      text: "Not posted: discovery and insight cards wait for now.",
    });
    const tools = await addItem(userId, "Tools for the Reference shelf", "reference");
    const question = await tool(userId, "post_card", {
      kind: "question",
      body: "Should the Reference shelf keep tools only?",
      refs: [{ type: "item", id: tools }],
      notability: 0.9,
    });
    expect(question.error).toBe(false);
    expect((await board(cookie)).map((c) => c.kind)).toEqual(["question"]);
  });
});

describe("cards and Chat", () => {
  it("a card asked for in Chat is one record, in the answer and on the board", async () => {
    const { id: userId, cookie } = await createUser();
    recorded([
      {
        tools: [
          {
            name: "post_card",
            arguments: { kind: "question", body: "Shall I keep watching for Raft papers?" },
          },
        ],
      },
      { text: "I put a card on the Bulletin." },
    ]);
    const sent = await json("/chat", cookie, ChatSent, {
      method: "POST",
      body: JSON.stringify({ body: "Put a card up so I remember to decide about Raft." }),
    });
    await settleAll(userId);
    let answer = sent.answer;
    for (let i = 0; i < 50 && answer.status !== "done"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      answer =
        (await json("/chat", cookie, ChatHistory)).messages.find((m) => m.id === answer.id) ??
        answer;
    }
    const [card] = await board(cookie);
    expect(card).toMatchObject({ origin: "chat", chatMessageId: answer.id });
    expect(answer.cards).toEqual([card]);
  });

  it("Discuss opens Chat about the card, with the card in the Librarian's view", async () => {
    const { id: userId, cookie } = await createUser();
    const cardId = await new Cards(env.DB, userId).post({
      kind: "contradiction",
      body: "Two saves disagree on whether retries need jitter.",
    });
    const requests = recorded([{ text: "One measured it, the other assumed it." }]);
    const sent = await json("/chat", cookie, ChatSent, {
      method: "POST",
      body: JSON.stringify({ body: "Which one is right?", cardId }),
    });
    await settleAll(userId);
    expect(requests[0]).toMatch(/about a Bulletin card \(Discuss\)/);
    expect(requests[0]).toContain("Two saves disagree on whether retries need jitter.");
    expect((await json(`/cards/${cardId}`, cookie, Card)).state).toBe("seen");
    expect((await json("/chat", cookie, ChatHistory)).messages[0]?.subject?.id).toBe(cardId);
    expect(sent.message.subject?.id ?? cardId).toBe(cardId);
  });
});

describe("the board and the card history", () => {
  it("a card leaves the board when acted on or dismissed, fades after 7 days, and stays in history", async () => {
    const { id: userId, cookie } = await createUser();
    const cards = new Cards(env.DB, userId);
    const noted = await cards.post({ kind: "insight", body: "Noted one." });
    const dismissed = await cards.post({ kind: "connection", body: "Dismissed one." });
    const fading = await cards.post({ kind: "question", body: "Untouched one." });
    expect((await board(cookie)).map((c) => c.id).sort()).toEqual(
      [noted, dismissed, fading].sort(),
    );

    expect((await act(cookie, noted, "noted")).card.state).toBe("acted");
    expect(
      (
        await call(`/cards/${noted}/act`, {
          method: "POST",
          cookie,
          body: JSON.stringify({ action: "noted" }),
        })
      ).status,
    ).toBe(409);
    expect(
      (await json(`/cards/${dismissed}/dismiss`, cookie, Card, { method: "POST" })).state,
    ).toBe("dismissed");
    expect((await board(cookie)).map((c) => c.id)).toEqual([fading]);

    expect(CARD_FADE_MS).toBe(7 * DAY);
    expect(await fadeCards(env.DB, Date.now() + 8 * DAY, userId)).toBe(1);
    expect(await board(cookie)).toEqual([]);
    const past = await history(cookie);
    expect(Object.fromEntries(past.map((c) => [c.id, c.state]))).toEqual({
      [noted]: "acted",
      [dismissed]: "dismissed",
      [fading]: "faded",
    });
    // Another owner cannot see or act on it.
    const other = await createUser();
    expect((await call(`/cards/${fading}`, { cookie: other.cookie })).status).toBe(404);
  });
});

describe("a card is new until the owner has seen it (#367)", () => {
  const seen = async (cookie: string, ids: string[]) =>
    (
      await json("/cards/seen", cookie, CardsMarkedSeen, {
        method: "POST",
        body: JSON.stringify({ ids }),
      })
    ).seen;
  const states = async (cookie: string) =>
    Object.fromEntries((await board(cookie)).map((c) => [c.id, c.state]));

  it("the cards the board showed are seen: they stay on the board and are new no longer", async () => {
    const { id: userId, cookie } = await createUser();
    const cards = new Cards(env.DB, userId);
    const first = await cards.post({ kind: "insight", body: "On screen." });
    const second = await cards.post({ kind: "connection", body: "On screen too." });
    const below = await cards.post({ kind: "question", body: "Under the fold." });
    expect(await seen(cookie, [first, second, first])).toBe(2);
    expect(await states(cookie)).toEqual({ [first]: "seen", [second]: "seen", [below]: "new" });
    // Said again, and of a card that does not exist, it changes nothing.
    expect(await seen(cookie, [first, "no-such-card"])).toBe(0);
    // A seen card still fades after 7 days, and can still be acted on.
    expect((await act(cookie, first, "noted")).card.state).toBe("acted");
    expect(await fadeCards(env.DB, Date.now() + 8 * DAY, userId)).toBe(2);
    // One change row for each card that became seen, none for the repeat.
    const { results } = await env.DB.prepare(
      "SELECT entity_id FROM changes WHERE user_id = ? AND entity = 'card' AND fields LIKE '%\"seen\"%'",
    )
      .bind(userId)
      .all<{ entity_id: string }>();
    expect(results.map((r) => r.entity_id).sort()).toEqual([first, second].sort());
  });

  it("does not put back a card that left the board while the word was on its way", async () => {
    const { id: userId, cookie } = await createUser();
    const cards = new Cards(env.DB, userId);
    const noted = await cards.post({ kind: "insight", body: "Noted at once." });
    const dismissed = await cards.post({ kind: "connection", body: "Dismissed at once." });
    await act(cookie, noted, "noted");
    await json(`/cards/${dismissed}/dismiss`, cookie, Card, { method: "POST" });
    expect(await seen(cookie, [noted, dismissed])).toBe(0);
    expect(await board(cookie)).toEqual([]);
    expect(Object.fromEntries((await history(cookie)).map((c) => [c.id, c.state]))).toEqual({
      [noted]: "acted",
      [dismissed]: "dismissed",
    });
  });

  it("takes only a list of ids, and never another member's card", async () => {
    const { id: userId, cookie } = await createUser();
    const card = await new Cards(env.DB, userId).post({ kind: "insight", body: "Hers." });
    const other = await createUser();
    expect(await seen(other.cookie, [card])).toBe(0);
    expect((await json(`/cards/${card}`, cookie, Card)).state).toBe("new");
    for (const body of [{}, { ids: [] }, { ids: Array.from({ length: 51 }, (_, i) => `c${i}`) }])
      expect(
        (await call("/cards/seen", { method: "POST", cookie, body: JSON.stringify(body) })).status,
      ).toBe(400);
  });
});

describe("Acquisition cards", () => {
  it("accept saves, decline is remembered, a faded one is withdrawn and may come back", async () => {
    const { id: userId, cookie } = await createUser();
    const actions = new LibrarianActions(env.DB, userId);
    const propose = (path: string) =>
      actions.proposeAcquisition({
        url: `https://acq.example/${path}`,
        title: `About ${path}`,
        reason: `Fills the gap on ${path}.`,
        origin: "reference",
      });
    for (const path of ["accepted", "declined", "faded"])
      expect(await propose(path)).toHaveProperty("ok");
    const cards = await board(cookie);
    expect(cards.map((c) => c.kind)).toEqual(["acquisition", "acquisition", "acquisition"]);
    const byTitle = (path: string) => {
      const card = cards.find((c) => c.acquisition?.url === `https://acq.example/${path}`);
      if (!card) throw new Error(path);
      return card;
    };
    expect(byTitle("accepted").actions.map((a) => a.key)).toEqual(["accept", "decline"]);

    const accepted = await act(cookie, byTitle("accepted").id, "accept");
    expect(accepted.itemId).toBeTruthy();
    expect(accepted.card.state).toBe("acted");
    expect((await json(`/items/${accepted.itemId}`, cookie, Item)).url).toBe(
      "https://acq.example/accepted",
    );

    const declined = await act(cookie, byTitle("declined").id, "decline");
    expect(declined.card.state).toBe("acted");
    expect(await propose("declined")).toEqual({ error: "the owner declined this before" });

    await fadeCards(env.DB, Date.now() + CARD_FADE_MS + 1, userId);
    const { acquisitions } = await json("/acquisitions?state=withdrawn", cookie, AcquisitionList);
    expect(acquisitions.map((a) => a.url)).toEqual(["https://acq.example/faded"]);
    // Fading is not a decline: it may be suggested again.
    expect(await propose("faded")).toHaveProperty("ok");
  });
});

describe("recommendation cards", () => {
  it("only for an item that became more relevant, a few a day, and Up next posts none", async () => {
    const { id: userId, cookie } = await createUser();
    const stale = await addItem(userId, "An old essay on retries", "stacks", 90);
    const other = await addItem(userId, "Another old one", "stacks", 90);
    const third = await addItem(userId, "A third old one", "stacks", 90);
    const fresh = await saveAndProcess(
      cookie,
      "https://blog.example/fresh",
      article("Retries revisited", [
        "Retries need jitter, or every client retries at the same moment and the server falls over.",
        "Exponential backoff spreads the load over time, which matters for any queue consumer.",
      ]),
    );
    const { highlight } = await highlightPassage(cookie, fresh, "Retries need jitter");
    await settleAll(userId);
    await json("/up-next", cookie, { parse: (v) => v });
    expect(await board(cookie)).toEqual([]);

    const recommend = (itemId: string, refs: { type: string; id: string }[]) =>
      tool(userId, "post_card", {
        kind: "recommendation",
        body: "Your new highlight on jitter makes this old essay on retries worth a second look.",
        itemId,
        refs,
        notability: 0.8,
      });
    // Without something new that made it more relevant, it is routine ranking: Up next's job.
    expect((await recommend(stale, [])).error).toBe(true);
    expect((await recommend(stale, [{ type: "highlight", id: highlight.id }])).error).toBe(false);
    expect((await recommend(other, [{ type: "highlight", id: highlight.id }])).error).toBe(false);
    const capped = await recommend(third, [{ type: "highlight", id: highlight.id }]);
    expect(capped).toMatchObject({ error: true, text: expect.stringMatching(/a day/) });

    const card = (await board(cookie)).find((c) => c.refs.some((r) => r.id === stale));
    if (!card) throw new Error("no recommendation card");
    expect(card.actions.map((a) => a.key)).toEqual(["read"]);
    const read = await act(cookie, card.id, "read");
    expect(read.itemId).toBe(stale);
    expect((await json(`/items/${stale}`, cookie, Item)).shelf).toBe("reading");
  });
});

describe("suggestion cards", () => {
  it("subscribes to a suggested source and adds suggested items to a Collection", async () => {
    const unregister = registerConnector(counterConnector);
    try {
      const { id: userId, cookie } = await createUser();
      const source = await tool(userId, "suggest_source", {
        kind: "counter",
        settings: { base: "https://counter.example/feed" },
        title: "Counter feed",
        reason: "Three of your saves came from here.",
        notability: 0.8,
      });
      expect(source.error).toBe(false);
      const a = await addItem(userId, "Queue item A");
      const b = await addItem(userId, "Queue item B");
      const collection = await json("/collections", cookie, Collection, {
        method: "POST",
        body: JSON.stringify({ name: "Queues" }),
      });
      const suggestion = await tool(userId, "suggest_collection", {
        collectionId: collection.id,
        itemIds: [a, b],
        reason: "Both are about queues.",
        notability: 0.8,
      });
      expect(suggestion.error).toBe(false);
      // Nothing changed before the owner accepts.
      const count = () =>
        env.DB.prepare(
          "SELECT COUNT(*) AS n FROM collection_items WHERE collection_id = ? AND deleted_at IS NULL",
        )
          .bind(collection.id)
          .first<{ n: number }>();
      expect((await count())?.n).toBe(0);

      const cards = await board(cookie);
      const sourceCard = cards.find((c) => c.kind === "source_suggestion");
      const collectionCard = cards.find((c) => c.kind === "collection_suggestion");
      if (!sourceCard || !collectionCard) throw new Error("missing cards");
      const subscribed = await act(cookie, sourceCard.id, "subscribe");
      expect(subscribed.sourceId).toBeTruthy();
      const row = await env.DB.prepare("SELECT kind FROM sources WHERE id = ?")
        .bind(subscribed.sourceId)
        .first();
      expect(row).toEqual({ kind: "counter" });
      await act(cookie, collectionCard.id, "add");
      expect((await count())?.n).toBe(2);
    } finally {
      unregister();
    }
  });
});

describe("the changes card", () => {
  it("is one a day, a line per action, each with its undo", async () => {
    const { id: userId, cookie } = await createUser();
    const first = await addItem(userId, "Forgotten one", "reading", 40);
    const second = await addItem(userId, "Forgotten two", "reading", 40);
    const at = Date.now();
    const review = await dailyReview(env.DB, userId, { at });
    expect(review.cardId).toBeTruthy();
    // Later the same day, more housekeeping goes on the same card.
    const third = await addItem(userId, "Forgotten three", "reading", 40);
    await new LibrarianActions(env.DB, userId).ageToStacks(third, "Untouched.", at + 1000);
    expect(await reportChanges(env.DB, userId, at + 2000)).toBe(review.cardId);
    expect(await reportChanges(env.DB, userId, at + 3000)).toBeNull(); // nothing new

    const changes = (await board(cookie)).filter((c) => c.kind === "changes");
    expect(changes).toHaveLength(1);
    const [card] = changes;
    if (!card) throw new Error("no changes card");
    expect(card.lines).toHaveLength(3);
    const summaries = card.lines.map((l) => l.summary).join(" ");
    for (const title of ["Forgotten one", "Forgotten two", "Forgotten three"])
      expect(summaries).toContain(title);
    expect(AGE_AFTER_MS).toBe(30 * DAY);

    const line = card.lines.find((l) => l.summary.includes("Forgotten two"));
    const undone = await act(cookie, card.id, `undo:${line?.activityId}`);
    expect(undone.card.lines.find((l) => l.activityId === line?.activityId)?.undone).toBe(true);
    expect(undone.card.state).not.toBe("acted"); // the other lines still wait
    expect((await json(`/items/${second}`, cookie, Item)).shelf).toBe("reading");
    expect((await json(`/items/${first}`, cookie, Item)).shelf).toBe("stacks");
    expect((await act(cookie, card.id, "keep")).card.state).toBe("acted");
  });

  it("offers no undo for a line whose action is older than the history that is kept", async () => {
    const { id: userId, cookie } = await createUser();
    await addItem(userId, "Kept in the log", "reading", 40);
    await addItem(userId, "Gone from the log", "reading", 40);
    await dailyReview(env.DB, userId, { at: Date.now() });
    const find = async () => (await board(cookie)).find((c) => c.kind === "changes");
    const lines = (await find())?.lines ?? [];
    const idOf = (title: string) => lines.find((l) => l.summary.includes(title))?.activityId;
    // What the retention step does a year on, to a card nobody answered.
    await env.DB.prepare("DELETE FROM activities WHERE user_id = ? AND id = ?")
      .bind(userId, idOf("Gone from the log"))
      .run();
    const card = await find();
    expect(card?.lines).toHaveLength(2);
    expect(card?.actions.map((action) => action.key)).toEqual([
      `undo:${idOf("Kept in the log")}`,
      "keep",
    ]);
  });
});

describe("the assistant's view of the Bulletin", () => {
  it("lists cards for an outside assistant", async () => {
    const { id: userId } = await createUser();
    await new Cards(env.DB, userId).post({ kind: "question", body: "A question for the owner." });
    const service = new AssistantService(
      { waitUntil() {}, passThroughOnException() {}, props: {} } as never,
      testEnv,
    );
    const answer = await service.listCards(userId, {});
    expect("cards" in answer && answer.cards).toEqual([
      expect.objectContaining({
        kind: "question",
        state: "new",
        body: "A question for the owner.",
      }),
    ]);
  });
});
