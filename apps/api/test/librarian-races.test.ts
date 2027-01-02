/**
 * Issue #257: calls into one Librarian that arrive together run one after another where they
 * would plan or start the same work, and what runs leave in the object's storage is pruned.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import * as piDurable from "@earendil-works/pi-durable";
import { PiSession, PiSessions } from "agents/harness/pi";
import { beforeEach, describe, expect, it } from "vitest";
import { KEEP_REVIEWS_DAYS, KEEP_RUNS_DAYS, type Librarian } from "../src/agent/pi";
import { storedRunNotes } from "../src/agent/run-notes";
import { agentRuntime } from "../src/agent/runtime";
import { faux } from "./agent";
import { createUser, resetModels, testEnv } from "./helpers";
import { article, saveAndProcess } from "./intelligence";

const DAY = 24 * 3600_000;
const runtime = agentRuntime(testEnv);
const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));

beforeEach(() => {
  resetModels();
});

async function settleAll(userId: string) {
  const stub = librarian(userId);
  for (const run of await stub.runs()) await stub.settle(run.id);
}

const open = async (userId: string) =>
  (
    await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM encyclopedia_pending WHERE user_id = ? AND taken_at IS NULL",
    )
      .bind(userId)
      .first<{ n: number }>()
  )?.n;

const ARCHIVING = article("Link rot and archiving", [
  "Half of all links cited in court opinions stop working within a decade.",
  "Archiving a snapshot of every saved page keeps the original text available.",
]);

describe("calls that arrive together", () => {
  it("start one compile run, and the second one finds nothing new", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/together", ARCHIVING);
    faux.setResponses([fauxAssistantMessage("Nothing to write yet.")]);
    const [cron, now] = await Promise.all([
      runtime.run(id, { kind: "compile" }, "compile:cron-slot"),
      runtime.run(id, { kind: "compile" }, "compile:now"),
    ]);
    expect(cron.status).toBe("submitted");
    expect(now).toMatchObject({ status: "done", reason: "nothing new to take in" });
    await settleAll(id);
    expect((await librarian(id).runs()).filter((r) => r.kind === "compile")).toHaveLength(1);
    // The first run's marks were not taken for an evicted run's and given back.
    expect(await open(id)).toBe(0);
  });

  it("with one operation id start one run", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/same-op", ARCHIVING);
    faux.setResponses([fauxAssistantMessage("Nothing to write yet.")]);
    const receipts = await Promise.all([
      runtime.run(id, { kind: "compile" }, "compile:same-op"),
      runtime.run(id, { kind: "compile" }, "compile:same-op"),
    ]);
    expect(receipts[1]).toMatchObject({ runId: receipts[0].runId, reason: "already submitted" });
    await settleAll(id);
    expect(await librarian(id).runs()).toHaveLength(1);
  });
});

describe("what runs leave in storage", () => {
  it("keeps a run's counts across calls and removes them when the run is scored", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(cookie, "https://example.com/counted", ARCHIVING);
    faux.setResponses([fauxAssistantMessage("Nothing to write yet.")]);
    const { runId } = await runtime.run(id, { kind: "compile" }, "compile:counted");
    await runInDurableObject(librarian(id), (_instance, state) => {
      const notes = storedRunNotes(state.storage.sql);
      expect([1, 2, 3].map(() => notes.take(runId, "read", 2))).toEqual([true, true, false]);
      notes.add(runId, "shown", ["c1"]);
      // A fresh view of the storage, as after an eviction, still has them.
      const again = storedRunNotes(state.storage.sql);
      expect(again.take(runId, "read", 2)).toBe(false);
      expect(again.has(runId, "shown", "c1")).toBe(true);
    });
    await settleAll(id);
    await runInDurableObject(librarian(id), (_instance, state) => {
      expect(storedRunNotes(state.storage.sql).has(runId, "shown", "c1")).toBe(false);
    });
  });

  it("prunes old scored runs and old review records, and keeps recent ones", async () => {
    const { id } = await createUser();
    await runtime.run(id, { kind: "review" }, "review:2026-01-01");
    await runInDurableObject(librarian(id), (instance: Librarian, state) => {
      const sql = state.storage.sql;
      const at = Date.now();
      const old = at - (KEEP_RUNS_DAYS + 1) * DAY;
      for (const [runId, createdAt, scoredAt] of [
        ["old", old, old],
        ["old-unscored", old, null],
        ["recent", at - DAY, at - DAY],
      ] as const)
        sql.exec(
          "INSERT INTO librarian_runs (id, operation_id, session, kind, priority, created_at, scored_at) VALUES (?, ?, 's', 'compile', 'standard', ?, ?)",
          runId,
          `op:${runId}`,
          createdAt,
          scoredAt,
        );
      storedRunNotes(sql).add("old", "shown", ["c1"]);
      storedRunNotes(sql).add("gone", "shown", ["c2"]);
      state.storage.kv.put("review:legacy", "run-legacy");
      state.storage.kv.put("review:stale", {
        runId: "r",
        at: at - (KEEP_REVIEWS_DAYS + 1) * DAY,
      });
      instance.pruneRuns(at);
      const ids = sql
        .exec<{ id: string }>("SELECT id FROM librarian_runs ORDER BY id")
        .toArray()
        .map((r) => r.id);
      expect(ids).not.toContain("old");
      expect(ids).toEqual(expect.arrayContaining(["old-unscored", "recent"]));
      expect(sql.exec("SELECT * FROM librarian_run_notes").toArray()).toEqual([]);
      expect(state.storage.kv.get("review:stale")).toBeUndefined();
      expect(state.storage.kv.get("review:legacy")).toEqual({ runId: "run-legacy", at });
      // Today's review is kept, so the cron's second call does not review again.
      expect(state.storage.kv.get("review:review:2026-01-01")).toMatchObject({
        runId: expect.any(String),
      });
    });
    expect(await runtime.run(id, { kind: "review" }, "review:2026-01-01")).toMatchObject({
      reason: "already reviewed",
    });
  });
});

/**
 * Issue #305: a run's Pi session outlives its row in `librarian_runs`, because neither Pi Durable
 * nor PiHarness can remove a session yet (decision 735). Pi is adding it
 * (https://github.com/earendil-works/pi/issues/11026, `Harness.deleteConversations` in pull request
 * 12562; not in 1.12.0). This test fails on the upgrade that brings it: make `pruneRuns` remove the sessions that
 * no run in `librarian_runs` names (`harness.sessions.list()` gives them all) with that call, then
 * delete this test.
 */
describe("Pi sessions of pruned runs (issue #305)", () => {
  it("cannot be removed yet: neither Pi Durable nor PiHarness has a way", async () => {
    // A name about deleting, or about removing or pruning a conversation or session.
    const removes = (names: string[]) =>
      names.filter((name) => /delet|(remov|prun|purg).*(conversation|session)/i.test(name));
    const members = (value: object | null): string[] =>
      value === null || value === Object.prototype
        ? []
        : [...Object.getOwnPropertyNames(value), ...members(Object.getPrototypeOf(value))];
    expect(removes(Object.keys(piDurable))).toEqual([]);
    expect(removes(members(PiSessions.prototype))).toEqual([]);
    expect(removes(members(PiSession.prototype))).toEqual([]);
    // Pi's own Harness, as the Librarian opens it: where `deleteConversations` is to appear.
    const { id } = await createUser();
    await runInDurableObject(librarian(id), async (instance: Librarian) => {
      const pi = await instance.harness.pi();
      expect("deleteConversations" in pi).toBe(false);
      expect(removes(members(pi))).toEqual([]);
    });
  });
});
