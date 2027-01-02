/**
 * Milestone 17 (decision 322): every Librarian run is scored when it ends: its cost, how much of
 * what it wrote is found in the sources it cites, how much it rewrote and the contradictions it
 * reported. The scorecard at the end compiles three corpus articles from a recorded run and holds
 * the cost per article and the support against `scorecard.json`, so a change that makes the runs
 * dearer or weaker fails here until the baseline is updated on purpose.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { LibrarianRunList } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import attentionHtml from "../../../corpus/arxiv-attention-abstract/source.html?raw";
import idempotencyHtml from "../../../corpus/brandur-idempotency-keys/source.html?raw";
import queuesHtml from "../../../corpus/brandur-postgres-queues/source.html?raw";
import { migrateRuns } from "../src/agent/pi";
import { agentRuntime } from "../src/agent/runtime";
import { workloadConfig } from "../src/ai";
import { contentWords, SUPPORT_THRESHOLD, support } from "../src/encyclopedia/claims";
import { churn, written } from "../src/encyclopedia/scores";
import { librarianRuns } from "../src/run-scores";
import { faux, type RecordedTurn, replay } from "./agent";
import { call, createUser, resetModels, testEnv } from "./helpers";
import { article, saveAndProcess, withoutPictures } from "./intelligence";
import baseline from "./scorecard.json";

const runtime = agentRuntime(testEnv);
const librarian = (userId: string) => env.LIBRARIAN.get(env.LIBRARIAN.idFromName(userId));

beforeEach(() => {
  resetModels();
});

function recorded(turns: RecordedTurn[]): string[] {
  const requests: string[] = [];
  faux.setResponses(replay(turns, requests));
  return requests;
}

async function settleAll(userId: string) {
  const stub = librarian(userId);
  for (const run of await stub.runs()) await stub.settle(run.id);
}

async function runs(cookie: string) {
  const response = await call("/librarian/runs", { cookie });
  expect(response.status).toBe(200);
  return LibrarianRunList.parse(await response.json());
}

/** What a run cost, as the table keeps it for the admin: no part of a member's answer. */
async function figures(runId: string) {
  const row = await env.DB.prepare(
    "SELECT model_calls, input_units, cost_micro_eur FROM run_scores WHERE run_id = ?",
  )
    .bind(runId)
    .first<{ model_calls: number; input_units: number; cost_micro_eur: number }>();
  if (!row) throw new Error(`no scores for run ${runId}`);
  return row;
}

describe("the scorers", () => {
  it("measure how much of a sentence its sources hold", () => {
    expect(contentWords("The owner says [item:abc] that archiving keeps pages.")).toEqual([
      "archiving",
      "keeps",
    ]);
    const source = "Archiving a snapshot of every saved page keeps the original text available.";
    expect(support("Archived snapshots keep the original text [item:x].", [source])).toBe(1);
    expect(support("Snapshots were invented by Babbage in 1837 [item:x].", [source])).toBeLessThan(
      SUPPORT_THRESHOLD,
    );
    expect(support("Anything at all [item:x].", [])).toBe(0);
  });

  it("score only the sentences a revision wrote or changed", () => {
    const before = "Queues hold work. [item:a]\nWorkers take it. [item:a]";
    const after =
      "Queues hold work. [item:a]\nWorkers take it in order. [item:a]\nA lease stops two takers. [item:b]";
    expect(written(before, after).map((s) => s.text)).toEqual([
      expect.stringContaining("in order"),
      expect.stringContaining("lease"),
    ]);
    expect(written(null, after)).toHaveLength(3);
  });

  it("measure how much of a page a revision rewrote", () => {
    const before = "Queues need backpressure [item:a]. Producers slow down [item:a].";
    expect(churn(before, before)).toBe(0);
    expect(churn(before, "Queues need backpressure [item:a]. Something new [item:a].")).toBe(0.5);
    expect(churn(before, "Entirely different text here [item:a].")).toBe(1);
  });
});

describe("a scored run", () => {
  it("records the run's cost, support and contradictions, and lists it", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(
      cookie,
      "https://example.com/rot",
      article("Link rot and archiving", [
        "Half of all links cited in court opinions stop working within a decade.",
        "Archiving a snapshot of every saved page keeps the original text available.",
      ]),
    );
    recorded([
      {
        tools: [
          {
            name: "create_page",
            arguments: {
              kind: "concept",
              title: "Link rot",
              summary: "Links that stop working.",
              body: "Half of the links cited in court opinions stop working within a decade [item:@item(Link rot)]. Archiving a snapshot keeps the original text available [item:@item(Link rot)]. The term was coined by Jakob Nielsen during early interviews [item:@item(Link rot)].",
              reason: "A new article on it",
            },
          },
          {
            name: "post_card",
            arguments: {
              kind: "contradiction",
              body: "Two sources disagree on how fast links rot.",
              notability: 0.8,
              refs: [{ type: "item", id: "@item(Link rot)" }],
            },
          },
        ],
      },
      { text: "Wrote one page." },
    ]);
    await runtime.run(id, { kind: "compile" }, "compile:scored");
    await settleAll(id);

    const list = await runs(cookie);
    expect(list.runs).toHaveLength(1);
    const run = list.runs[0];
    expect(run).toMatchObject({
      kind: "compile",
      status: "done",
      items: 1,
      revisions: 1,
      pages: 1,
      sentences: 3,
      // The sentence about who coined the term is not in the article.
      unsupported: 1,
      churn: null,
    });
    expect(run?.support).toBeGreaterThan(0.5);
    expect(run?.support).toBeLessThan(1);
    expect(list.last30Days).toEqual({
      runs: 1,
      items: 1,
      support: run?.support,
      unsupported: 1,
    });
    // What the run cost is kept for the admin, and is the ledger's: what fair use saw.
    const kept = await figures(run?.id ?? "");
    expect(kept.model_calls).toBe(2);
    expect(kept.cost_micro_eur).toBeGreaterThan(0);
    expect(kept.input_units).toBeGreaterThan(0);
    const ledger = await env.DB.prepare(
      "SELECT SUM(cost_micro_eur) AS cost FROM usage WHERE user_id = ? AND workload = 'agent'",
    )
      .bind(id)
      .first<{ cost: number }>();
    expect(kept.cost_micro_eur).toBe(ledger?.cost);
    // A member is answered no figure of it (decision 840).
    expect(Object.keys(run ?? {}).filter((key) => /cost|units|calls|eur/i.test(key))).toEqual([]);
    // Settling again does not score twice.
    await settleAll(id);
    expect((await runs(cookie)).runs).toHaveLength(1);
  });

  it("books what the provider's cache was read for and given at their own prices", async () => {
    const { id } = await createUser();
    const stub = librarian(id);
    await runInDurableObject(stub, async (instance, state) => {
      const self = instance as unknown as {
        remember: (userId: string) => void;
        meter: (message: unknown, run: unknown) => Promise<void>;
        runFor: (session: string) => unknown;
        scoreRun: (runId: string, status: string) => Promise<void>;
      };
      self.remember(id);
      state.storage.sql.exec(
        "INSERT INTO librarian_runs (id, operation_id, session, kind, priority, created_at) VALUES ('cached', 'op:cached', 'cached', 'compile', 'standard', 1)",
      );
      await self.meter(
        {
          model: "librarian",
          stopReason: "stop",
          usage: { input: 500, output: 0, cacheRead: 10_000, cacheWrite: 1_000 },
        },
        self.runFor("cached"),
      );
      await self.scoreRun("cached", "done");
    });
    // (500 × 2 + 10,000 × 0.1 + 1,000 × 2.5) / 1,000,000 dollars, in micro-euros.
    const cost = Math.round(4500 * workloadConfig(testEnv).eurPerUsd);
    const score = await env.DB.prepare(
      "SELECT input_units, cache_read_units, cache_write_units, cost_micro_eur FROM run_scores WHERE run_id = 'cached'",
    ).first();
    expect(score).toEqual({
      input_units: 11_500,
      cache_read_units: 10_000,
      cache_write_units: 1_000,
      cost_micro_eur: cost,
    });
    const booked = await env.DB.prepare(
      "SELECT input_units, cost_micro_eur FROM usage WHERE user_id = ? AND workload = 'agent'",
    )
      .bind(id)
      .first();
    expect(booked).toEqual({ input_units: 11_500, cost_micro_eur: cost });
  });

  it("scores a finished run without anyone waiting on it", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(
      cookie,
      "https://example.com/queues",
      article("Backpressure", [
        "Backpressure tells the producer to slow down.",
        "Without it a queue grows until the consumer falls over, and nobody knows which message was the last one.",
      ]),
    );
    recorded([{ text: "Nothing to write." }]);
    await runtime.run(id, { kind: "compile" }, "compile:unwatched");
    const stub = librarian(id);
    // Wait for the run to end without `settle`, which would score it itself.
    for (let i = 0; i < 100 && (await stub.runs()).some((r) => r.busy); i++)
      await new Promise((r) => setTimeout(r, 20));
    // As if the object had been evicted and woken again since the run started.
    await runInDurableObject(stub, (instance) => {
      (instance as unknown as { wokeAt: number }).wokeAt = Date.now() + 1000;
    });
    await stub.scoreFinished();
    const list = await runs(cookie);
    expect(list.runs).toEqual([expect.objectContaining({ kind: "compile", status: "done" })]);
    // Nothing is left to score, and scoring again adds nothing.
    expect(await stub.scoreFinished()).toBe(0);
    expect((await runs(cookie)).runs).toHaveLength(1);
  });

  it("leaves a run started since the object woke to its own wait", async () => {
    const { id, cookie } = await createUser();
    const stub = librarian(id);
    // A run just written, whose session has not started yet (a second run() racing the first).
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO librarian_runs (id, operation_id, session, kind, priority, created_at) VALUES ('new', 'op:new', 'not-started', 'compile', 'normal', ?)",
        Date.now(),
      );
    });
    expect(await stub.scoreFinished()).toBe(0);
    expect((await runs(cookie)).runs).toEqual([]);
  });

  it("tries a run again when writing its score failed", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(
      cookie,
      "https://example.com/retry",
      article("Retries", [
        "A retried write must be safe to apply twice.",
        "A key that names the request lets the server answer the second one with what the first one did.",
      ]),
    );
    recorded([{ text: "Nothing to write." }]);
    await runtime.run(id, { kind: "compile" }, "compile:retry");
    const stub = librarian(id);
    for (let i = 0; i < 100 && (await stub.runs()).some((r) => r.busy); i++)
      await new Promise((r) => setTimeout(r, 20));
    await runInDurableObject(stub, (instance, state) => {
      const self = instance as unknown as {
        wokeAt: number;
        finishRun: (runId: string, status: string) => Promise<void>;
        failOnce?: boolean;
      };
      self.wokeAt = Date.now() + 1000;
      // As if its own wait had been lost, and D1 were down for the next try.
      state.storage.sql.exec("UPDATE librarian_runs SET scored_at = NULL");
      const real = self.finishRun.bind(instance);
      self.finishRun = async (_runId, _status) => {
        self.finishRun = real;
        throw new Error("D1 is busy");
      };
    });
    await env.DB.prepare("DELETE FROM run_scores WHERE user_id = ?").bind(id).run();
    expect(await stub.scoreFinished()).toBe(0);
    expect((await runs(cookie)).runs).toEqual([]);
    expect(await stub.scoreFinished()).toBe(1);
    expect((await runs(cookie)).runs).toHaveLength(1);
  });

  it("gives up on a run it cannot read, so it does not hold back the rest", async () => {
    const { id, cookie } = await createUser();
    const stub = librarian(id);
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO librarian_runs (id, operation_id, session, kind, priority, created_at) VALUES ('lost', 'op:lost', 'lost-session', 'compile', 'normal', 1)",
      );
    });
    expect(await stub.scoreFinished()).toBe(0);
    await runInDurableObject(stub, (_instance, state) => {
      const row = state.storage.sql
        .exec<{ scored_at: number | null }>(
          "SELECT scored_at FROM librarian_runs WHERE id = 'lost'",
        )
        .one();
      expect(row.scored_at).not.toBeNull();
    });
    expect((await runs(cookie)).runs).toEqual([]);
  });

  it("does not score runs from before runs were metered", async () => {
    const { id, cookie } = await createUser();
    const stub = librarian(id);
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      // A run table as milestone 13 left it, with one finished run.
      sql.exec("DROP TABLE librarian_runs");
      sql.exec(
        `CREATE TABLE librarian_runs (
           id TEXT PRIMARY KEY, operation_id TEXT NOT NULL UNIQUE, session TEXT NOT NULL,
           kind TEXT NOT NULL, priority TEXT NOT NULL, highlight_id TEXT, created_at INTEGER NOT NULL,
           pitch_id TEXT, comment_id TEXT, chat_message_id TEXT)`,
      );
      sql.exec(
        "INSERT INTO librarian_runs (id, operation_id, session, kind, priority, created_at) VALUES ('old', 'op:old', 'missing', 'compile', 'normal', 1)",
      );
      migrateRuns(sql);
      const row = sql
        .exec<{ scored_at: number | null }>("SELECT scored_at FROM librarian_runs WHERE id = 'old'")
        .one();
      expect(row.scored_at).toBe(1);
    });
    expect(await stub.scoreFinished()).toBe(0);
    expect((await runs(cookie)).runs).toEqual([]);
  });

  it("counts the articles of finished compile runs only", async () => {
    const { id } = await createUser();
    const at = Date.now();
    const row = (run: string, kind: string, status: string, cost: number, items: number) =>
      env.DB.prepare(
        "INSERT INTO run_scores (run_id, user_id, kind, status, started_at, finished_at, cost_micro_eur, items) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(`${id}:${run}`, id, kind, status, at, at, cost, items);
    await env.DB.batch([
      row("ok", "compile", "done", 30_000, 3),
      row("failed", "compile", "failed", 6_000, 2),
      row("upkeep", "upkeep", "done", 50_000, 4),
    ]);
    const { last30Days } = await librarianRuns(env.DB, id, at);
    // Only compile runs that finished count as articles taken in, and every run counts as a run.
    expect(last30Days.items).toBe(3);
    expect(last30Days.runs).toBe(3);
  });

  it("lists only the caller's runs", async () => {
    const { cookie } = await createUser();
    const list = await runs(cookie);
    expect(list.runs).toEqual([]);
    expect(list.last30Days).toEqual({
      runs: 0,
      items: 0,
      support: null,
      unsupported: 0,
    });
  });
});

describe("the scorecard on the corpus", () => {
  it("holds cost per article and support at the baseline", async () => {
    const { id, cookie } = await createUser();
    await saveAndProcess(
      cookie,
      "https://arxiv.org/abs/1706.03762",
      attentionHtml,
      withoutPictures,
    );
    await saveAndProcess(
      cookie,
      "https://brandur.org/idempotency-keys",
      idempotencyHtml,
      withoutPictures,
    );
    await saveAndProcess(
      cookie,
      "https://brandur.org/postgres-queues",
      queuesHtml,
      withoutPictures,
    );
    recorded([
      {
        tools: [
          {
            name: "create_page",
            arguments: {
              kind: "concept",
              title: "Transformer",
              summary: "A sequence model built on attention alone.",
              body: "The Transformer is a network architecture based solely on attention mechanisms, dispensing with recurrence and convolutions entirely [item:@item(Attention Is All You Need)]. It reached 28.4 BLEU on the WMT 2014 English-to-German translation task [item:@item(Attention Is All You Need)]. It trains in significantly less time than recurrent models [item:@item(Attention Is All You Need)].",
              reason: "A new paper on it",
            },
          },
          {
            name: "create_page",
            arguments: {
              kind: "concept",
              title: "Idempotency key",
              summary: "A client-generated key that makes a request safe to retry.",
              body: "An idempotency key is a unique value generated by a client and sent to an API along with a request [item:@item(Idempotency Keys)]. If a request fails partway through, the client retries with the same key and the server continues from where it left off [item:@item(Idempotency Keys)]. The name comes from Stripe's API [item:@item(Idempotency Keys)].",
              reason: "A new article on it",
            },
          },
          {
            name: "create_page",
            arguments: {
              kind: "concept",
              title: "Job queues in Postgres",
              summary: "Why a job queue in Postgres slows down under long transactions.",
              body: "A long-running transaction on a database follower can make a Postgres job queue back up quickly [item:@item(Postgres Job Queues)]. Ending the transaction let the backlog of jobs drain at once [item:@item(Postgres Job Queues)].",
              reason: "A new article on it",
            },
          },
        ],
      },
      { text: "Wrote three pages." },
    ]);
    await runtime.run(id, { kind: "compile" }, "compile:scorecard");
    await settleAll(id);
    const [run] = (await runs(cookie)).runs;
    expect(run).toMatchObject({ kind: "compile", status: "done", items: 3, revisions: 3 });
    const kept = await figures(run?.id ?? "");
    const now = {
      costPerItemMicroEur: Math.round(kept.cost_micro_eur / (run?.items ?? 1)),
      inputUnitsPerItem: Math.round(kept.input_units / (run?.items ?? 1)),
      support: run?.support ?? 0,
      unsupported: run?.unsupported ?? 0,
    };
    // Printed so a pull request can quote the before and after.
    console.log(`scorecard ${JSON.stringify(now)} baseline ${JSON.stringify(baseline.compile)}`);
    expect(now.costPerItemMicroEur).toBeLessThanOrEqual(
      baseline.compile.costPerItemMicroEur * 1.02,
    );
    expect(now.support).toBeGreaterThanOrEqual(baseline.compile.support - 0.01);
    expect(now.unsupported).toBeLessThanOrEqual(baseline.compile.unsupported);
  });
});
