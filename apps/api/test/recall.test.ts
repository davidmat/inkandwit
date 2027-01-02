/**
 * Milestone 17 (decision 328): recall cards. The daily review has a question worded
 * on each highlight that is due, in one small call (decision 1822); the card's answer is the highlight; the owner's answer spaces the
 * next question on it. At most two a day, none while one waits, none when Membership turns it off.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { CardActed, CardList } from "@library/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentRuntime } from "../src/agent/runtime";
import { Members } from "../src/membership";
import {
  dueForRecall,
  givesAway,
  nextInterval,
  postRecall,
  recallMessages,
  recordRecall,
} from "../src/recall";
import { call, createUser, gateway, resetModels, testEnv } from "./helpers";
import { article, highlightPassage, saveAndProcess } from "./intelligence";

const DAY = 24 * 3600_000;
const runtime = agentRuntime(testEnv);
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

const JITTER =
  "Retries need jitter, or every client retries at the same moment and the server falls over.";
const BACKOFF =
  "Exponential backoff spreads the load over time, which matters for any queue consumer.";

/** A finished item with two highlights made four days ago. */
async function finishedWithHighlights(userId: string, cookie: string) {
  const itemId = await saveAndProcess(
    cookie,
    `https://blog.example/${crypto.randomUUID()}`,
    article("Retries and backoff", [JITTER, BACKOFF, "Idempotency keys make retries safe."]),
  );
  const first = (await highlightPassage(cookie, itemId, JITTER)).highlight;
  const second = (await highlightPassage(cookie, itemId, BACKOFF)).highlight;
  await env.DB.batch([
    env.DB.prepare("UPDATE items SET shelf = 'done' WHERE user_id = ? AND id = ?").bind(
      userId,
      itemId,
    ),
    env.DB.prepare("UPDATE highlights SET created_at = ? WHERE user_id = ? AND item_id = ?").bind(
      Date.now() - 4 * DAY,
      userId,
      itemId,
    ),
  ]);
  // The older one is asked about first.
  await env.DB.prepare("UPDATE highlights SET created_at = created_at - 1000 WHERE id = ?")
    .bind(first.id)
    .run();
  return { itemId, first: first.id, second: second.id };
}

describe("recall cards", () => {
  it("are worded by the daily review with nothing new to look at, answered by the highlight, and spaced by the owner", async () => {
    const { id: userId, cookie } = await createUser();
    const { first } = await finishedWithHighlights(userId, cookie);
    // Nothing new since the insights run looked: no run starts, and the question is asked.
    await librarian(userId).runs();
    await runInDurableObject(librarian(userId), (_object, state) => {
      state.storage.kv.put("insights:at", Date.now());
    });
    gateway.recall = (passage) => (passage === 1 ? "Why do retries need jitter?" : "No");
    gateway.calls.length = 0;
    const receipt = await runtime.run(userId, { kind: "review" }, "recall-day-1");
    expect(receipt).toMatchObject({ status: "done", reason: "nothing new to look at" });
    // The schedule does not wait for it.
    await vi.waitFor(
      async () =>
        expect((await json("/bulletin", cookie, CardList)).cards.map((c) => c.kind)).toContain(
          "recall",
        ),
      { timeout: 5000 },
    );
    expect(await librarian(userId).runs()).toEqual([]);
    // One small call, which is given the passages and no more of the library.
    const [asked, ...more] = gateway.callsFor("summarise");
    expect(more).toEqual([]);
    expect(JSON.stringify(asked?.body)).toContain(JITTER);

    const { cards } = await json("/bulletin", cookie, CardList);
    const card = cards.find((c) => c.kind === "recall");
    expect(card).toMatchObject({
      body: "Why do retries need jitter?",
      answer: JITTER,
      actions: [
        { key: "remembered", label: "I remembered" },
        { key: "forgot", label: "I forgot" },
      ],
    });
    // While it waits on the board, no other question is due.
    expect(await dueForRecall(env.DB, userId)).toEqual([]);

    const acted = await json(`/cards/${card?.id}/act`, cookie, CardActed, {
      method: "POST",
      body: JSON.stringify({ action: "remembered" }),
    });
    expect(acted.card.state).toBe("acted");
    const row = await env.DB.prepare(
      "SELECT interval_days, due_at, reviews, lapses, last_result FROM recall WHERE user_id = ? AND highlight_id = ?",
    )
      .bind(userId, first)
      .first<{ interval_days: number; due_at: number; reviews: number; lapses: number }>();
    expect(row).toMatchObject({
      interval_days: 3,
      reviews: 1,
      lapses: 0,
      last_result: "remembered",
    });
    expect(row?.due_at).toBeGreaterThan(Date.now() + 2.9 * DAY);

    // A card whose highlight was deleted can still be answered; nothing is scheduled for it.
    expect(await recordRecall(env.DB, userId, "gone", true)).toBeNull();
  });

  it("asks about what is due first, two a day at most, and never gives the answer away", async () => {
    const { id: userId, cookie } = await createUser();
    const { first, second } = await finishedWithHighlights(userId, cookie);
    const due = await dueForRecall(env.DB, userId);
    expect(due.map((d) => d.highlightId).sort()).toEqual([first, second].sort());
    expect(JSON.stringify(recallMessages(due))).toContain(`“${JITTER}”`);

    expect(await postRecall(env.DB, userId, first, `What does this say: ${JITTER}`, null)).toEqual({
      error: "the question gives the answer away: ask about the idea instead",
    });
    expect(await postRecall(env.DB, userId, "nope", "What is backoff for?", null)).toEqual({
      error: "that highlight is not due for recall today",
    });
    // The run that listed both posts both: two a day.
    const run = "run-1";
    const posted = await postRecall(env.DB, userId, first, "What happens without jitter?", run);
    expect("cardId" in posted).toBe(true);
    const other = await postRecall(env.DB, userId, second, "What is backoff for?", run);
    expect("cardId" in other).toBe(true);
    // While they wait on the board, the next run is given none, and a third is refused.
    expect(await dueForRecall(env.DB, userId, Date.now() + 2 * DAY)).toEqual([]);
    expect(await postRecall(env.DB, userId, second, "What does backoff do?", run)).toEqual({
      error: "that highlight is not due for recall today",
    });

    // Forgetting brings the question back the next day.
    const { cards } = await json("/bulletin", cookie, CardList);
    const card = cards.find((c) => c.kind === "recall" && c.refs.some((r) => r.id === first));
    // A double tap records the answer once: the second tap finds the card already acted on.
    const tap = () =>
      call(`/cards/${card?.id}/act`, {
        method: "POST",
        cookie,
        body: JSON.stringify({ action: "forgot" }),
      });
    const taps = await Promise.all([tap(), tap()]);
    expect(taps.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await taps.find((r) => r.status === 409)?.json()).toEqual({
      error: "This card was already answered.",
    });
    const row = await env.DB.prepare(
      "SELECT interval_days, lapses, reviews FROM recall WHERE user_id = ? AND highlight_id = ?",
    )
      .bind(userId, first)
      .first();
    expect(row).toEqual({ interval_days: 1, lapses: 1, reviews: 1 });

    // A question dismissed without an answer is not asked again the next day, only after a week.
    const unanswered = (await json("/bulletin", cookie, CardList)).cards.find(
      (c) => c.kind === "recall" && c.state !== "acted",
    );
    await env.DB.prepare("UPDATE cards SET state = 'dismissed' WHERE id = ?")
      .bind(unanswered?.id)
      .run();
    const later = (days: number) =>
      dueForRecall(env.DB, userId, Date.now() + days * DAY).then((d) =>
        d.map((c) => c.highlightId),
      );
    expect(await later(2)).not.toContain(second);
    expect(await later(8)).toContain(second);
  });

  it("stops when the owner turns recall off", async () => {
    const { id: userId, cookie } = await createUser();
    await finishedWithHighlights(userId, cookie);
    const members = new Members(env.DB, userId);
    const { settings } = await members.get();
    await members.update({ settings: { ...settings, recall: false } });
    expect(await dueForRecall(env.DB, userId)).toEqual([]);
  });

  it("posts nothing from a later run while an earlier recall card waits", async () => {
    const { id: userId, cookie } = await createUser();
    const { first, second } = await finishedWithHighlights(userId, cookie);
    const posted = await postRecall(env.DB, userId, first, "What happens without jitter?", "run-a");
    expect("cardId" in posted).toBe(true);
    expect(await postRecall(env.DB, userId, second, "What is backoff for?", "run-b")).toEqual({
      error: "that highlight is not due for recall today",
    });
  });

  it("refuses a question that repeats the highlight, wherever and however it is spaced", () => {
    const quote =
      "Retries without jitter\nsynchronise into waves;  adding random delay spreads them out.";
    expect(
      givesAway("Do retries without jitter synchronise into waves adding random delay?", quote),
    ).toBe(true);
    expect(
      givesAway("What happens: synchronise into waves, adding random delay spreads them?", quote),
    ).toBe(true);
    expect(givesAway("Why do retries need jitter?", quote)).toBe(false);
  });

  it("spaces questions further apart each time, up to six months", () => {
    expect(nextInterval(0, true)).toBe(3);
    expect(nextInterval(3, true)).toBe(8);
    expect(nextInterval(8, true)).toBe(20);
    expect(nextInterval(150, true)).toBe(180);
    expect(nextInterval(60, false)).toBe(1);
  });
});
