/**
 * The passages of long texts by meaning (decision 1855, #1038): found with the passage shown, none
 * of a text marked "do not process", none left of one deleted for good, and made again by a
 * re-embedding and for the texts from before there were any.
 */
import { env } from "cloudflare:test";
import { SearchResponse } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { effectiveConfig, modelsFor } from "../src/ai";
import {
  backfillPassages,
  MOST_PASSAGES,
  PASSAGE_CHARS,
  passagesOf,
  removeAllPassages,
} from "../src/passages";
import { type ReembedMessage, reembedBatch } from "../src/reembed";
import { call, createUser, drainQueue, resetModels, testEnv, vectors } from "./helpers";
import { article, clearQueue, saveAndProcess } from "./intelligence";
import type { FakeGateway } from "./models";

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});

/** About a passage of words that are in no search. */
const filler = (name: string) =>
  Array.from({ length: 190 }, (_, i) => `${name}${i} filling`)
    .join(" ")
    .slice(0, PASSAGE_CHARS - 20);
const LONG = article("A long report", [
  filler("first"),
  filler("second"),
  "Copper roofs turn green because the metal slowly reacts with rain.",
]);

const passagesKept = (id: string) =>
  [...vectors.vectors.values()].filter((v) => v.id.startsWith(`passage:${id}:`));
const counted = (id: string) =>
  env.DB.prepare("SELECT passages FROM items WHERE id = ?").bind(id).first<number>("passages");
async function find(cookie: string, q: string) {
  const response = await call(`/search?${new URLSearchParams({ q })}`, { cookie });
  expect(response.status).toBe(200);
  return SearchResponse.parse(await response.json()).results;
}

describe("a text in passages", () => {
  it("cuts at blocks, then at sentences, and keeps every word", () => {
    expect(passagesOf("Short.")).toEqual([]);
    const lines = Array.from({ length: 40 }, (_, i) => `Line ${i}. ${"word ".repeat(40).trim()}.`);
    const cut = passagesOf(lines.join("\n"));
    expect(cut.length).toBeGreaterThan(2);
    for (const passage of cut) {
      expect(passage.length).toBeLessThanOrEqual(PASSAGE_CHARS);
      expect(passage.startsWith("Line ")).toBe(true);
    }
    expect(cut.join("\n")).toBe(lines.join("\n"));

    const block = passagesOf("A sentence of a block that never ends. ".repeat(200));
    for (const passage of block) expect(passage).toMatch(/^A sentence .* ends\.$/);
    // No words and no sentences: cut by length, never through a character.
    const emoji = passagesOf(`x${"😀".repeat(3_000)}`);
    expect(emoji.join("")).toBe(`x${"😀".repeat(3_000)}`);
    for (const passage of emoji) expect(passage).not.toMatch(/\p{Surrogate}/u);
    expect(passagesOf("A line of a very long book.\n".repeat(200_000))).toHaveLength(MOST_PASSAGES);
  });
});

describe("search by passage", () => {
  it("finds what only the end of a long text says, and shows that passage", async () => {
    const { cookie } = await createUser();
    const { cookie: other } = await createUser();
    gateway.synonyms = { patina: "green", brass: "copper", weather: "rain", tiles: "roofs" };
    const id = await saveAndProcess(cookie, "https://reports.example/long", LONG);
    expect(await counted(id)).toBe(3);
    expect(passagesKept(id)).toHaveLength(3);

    const [first] = await find(cookie, "brass tiles patina weather");
    expect(first).toMatchObject({ kind: "item", id, matchedBy: ["meaning"] });
    expect(first?.snippet).toContain("Copper roofs turn green");
    // An item and its passages are one result, and nobody else's.
    expect(
      (await find(cookie, "brass tiles patina weather")).filter((r) => r.id === id),
    ).toHaveLength(1);
    expect(await find(other, "brass tiles patina weather")).toEqual([]);
  });

  it("gives a text marked “do not process” none, and its passages back when the mark goes", async () => {
    const { cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://reports.example/marked", LONG);
    const mark = (doNotProcess: boolean) =>
      call(`/items/${id}`, { method: "PATCH", cookie, body: JSON.stringify({ doNotProcess }) });
    expect((await mark(true)).status).toBe(200);
    expect(passagesKept(id)).toHaveLength(0);
    await backfillPassages(testEnv, (userId) => modelsFor(testEnv, userId), 1_000);
    expect(passagesKept(id)).toHaveLength(0);

    await mark(false);
    await backfillPassages(testEnv, (userId) => modelsFor(testEnv, userId), 1_000);
    expect(passagesKept(id)).toHaveLength(3);
  });

  it("deletes them with an item that goes for good, and with a whole library", async () => {
    const { id: userId, cookie } = await createUser();
    const gone = await saveAndProcess(cookie, "https://reports.example/gone", LONG);
    await call(`/items/${gone}`, { method: "DELETE", cookie });
    expect(passagesKept(gone)).toHaveLength(3);
    await call(`/items/${gone}?permanently=true`, { method: "DELETE", cookie });
    expect(passagesKept(gone)).toHaveLength(0);

    const left = await saveAndProcess(cookie, "https://reports.example/left", LONG);
    const index = testEnv.VECTORS;
    expect(await removeAllPassages(env.DB, index, userId, 0)).toEqual({ calls: 0, done: false });
    expect(await removeAllPassages(env.DB, index, userId, 10)).toEqual({ calls: 1, done: true });
    expect(passagesKept(left)).toHaveLength(0);
  });

  it("replaces those of a text that changed, and deletes the ones too many", async () => {
    const { cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://reports.example/changed", LONG);
    await env.DB.prepare("UPDATE contents SET blocks = ? WHERE item_id = ?")
      .bind(JSON.stringify([{ type: "paragraph", content: [{ text: filler("other") }] }]), id)
      .run();
    await call(`/items/${id}/enrich`, { method: "POST", cookie });
    await drainQueue();
    expect(await counted(id)).toBe(1);
    expect(passagesKept(id)).toHaveLength(1);
  });

  it("leaves an item without them when the model is away, and makes them later", async () => {
    const { cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://reports.example/later", LONG);
    for (const { id: vector } of passagesKept(id)) await vectors.deleteByIds([vector]);
    await env.DB.prepare("UPDATE items SET passages = NULL WHERE id = ?").bind(id).run();
    const away = { embed: () => Promise.reject(new Error("429")) };
    expect(
      (await backfillPassages(testEnv, async () => away as never, 1_000)).passagesFailed,
    ).toBeGreaterThan(0);
    expect(await counted(id)).toBeNull();
    // From anywhere in the order of the ids, every one that waits is reached.
    await backfillPassages(testEnv, (userId) => modelsFor(testEnv, userId), 1_000, "ffffffff");
    expect(await counted(id)).toBe(3);
    expect(passagesKept(id)).toHaveLength(3);
  });

  it("are written again by a re-embedding", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await saveAndProcess(cookie, "https://reports.example/again", LONG);
    for (const { id: vector } of passagesKept(id)) await vectors.deleteByIds([vector]);
    const models = await modelsFor(testEnv, userId);
    const { model } = (await effectiveConfig(testEnv, { fresh: true })).embed;
    await env.DB.prepare(
      `INSERT INTO reembeds (user_id, model, kind, cursor, done, total, started_at, updated_at)
       VALUES (?, ?, 'page', '', 0, 2, 1, 1)`,
    )
      .bind(userId, model)
      .run();
    const message: ReembedMessage = { stage: "reembed", userId, model };
    await reembedBatch(testEnv, models, message, model);
    await reembedBatch(testEnv, models, message, model);
    expect(passagesKept(id)).toHaveLength(3);
    expect(
      await env.DB.prepare("SELECT kind, finished_at > 1 AS over FROM reembeds WHERE user_id = ?")
        .bind(userId)
        .first(),
    ).toEqual({ kind: "done", over: 1 });
    await env.DB.prepare("DELETE FROM reembeds WHERE user_id = ?").bind(userId).run();
    clearQueue();
  });
});
