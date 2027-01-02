import { env } from "cloudflare:test";
import { type JobName, type JobRun, RUN_LOST_AFTER_MS } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { actorOf } from "../src/admin-audit";
import { runJobNow } from "../src/admin-jobs";
import type { AgentRuntime } from "../src/agent/runtime";
import {
  encyclopediaSchedule,
  isoWeek,
  librarianSchedule,
  publicistSchedule,
} from "../src/agent/schedule";
import {
  handleQueue,
  type JobMessage,
  jobRuns,
  jobStates,
  runJob,
  runQueuedJob,
  runScheduledJobs,
} from "../src/jobs";
import { FORCED_CHECK_GAP_MS, runSchedule } from "../src/periodicals";
import { createUser, queued, testEnv } from "./helpers";

/**
 * Background jobs in the admin portal (decision 370). "Run now" is asked for as the portal's
 * service asks for it, the one door (decision 871); who may is that service's test.
 */

async function createAdmin() {
  const user = await createUser("Owner");
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(user.id).run();
  return user;
}

const runNow = async (job: string, owner: { id: string }) =>
  runJobNow(testEnv, await actorOf(env.DB, owner.id, "portal"), job);

/** The run a "Run now" started. */
async function startRun(job: string, owner: { id: string }): Promise<JobRun> {
  const started = await runNow(job, owner);
  if (!("run" in started)) throw new Error(`not started: ${JSON.stringify(started)}`);
  return started.run;
}

const jobs = () => jobStates(env.DB);

/** Takes the job messages the API queued. */
function takeJobs(): JobMessage[] {
  const mine = queued.filter((m) => (m as { stage: string }).stage === "job");
  queued.splice(0, queued.length, ...queued.filter((m) => !mine.includes(m)));
  return mine as unknown as JobMessage[];
}

/** Clears admin runs other tests left unfinished, so each test starts a run of its own. */
beforeEach(async () => {
  takeJobs();
  await env.DB.prepare("DELETE FROM job_runs").run();
});

describe("background jobs in the admin portal", () => {
  it("lists every step of the cron trigger in order, with nothing run yet", async () => {
    const owner = await createAdmin();
    const list = await jobs();
    expect(list.map((j) => j.job)).toEqual([
      "stalled",
      "periodicals",
      "librarian",
      "publicist",
      "encyclopedia",
      "bulletin",
      "summaries",
      "push",
      "x-compliance",
      "made-feeds",
      "storage",
      "statistics",
      "retention",
      "removals",
      "moves",
    ]);
    expect(list.every((j) => j.last === null && j.active === null)).toBe(true);
    expect(await runNow("nonsense", owner)).toMatchObject({ status: 404 });
  });

  it("queues a run, refuses a second while it is unfinished, and records what it did", async () => {
    const owner = await createAdmin();
    const run = await startRun("bulletin", owner);
    expect(run).toMatchObject({ job: "bulletin", trigger: "admin", by: "Owner", status: "queued" });

    // A second press while the first is queued starts nothing.
    expect(await runNow("bulletin", owner)).toMatchObject({ busy: { id: run.id } });
    const messages = takeJobs();
    expect(messages).toEqual([{ stage: "job", job: "bulletin", runId: run.id }]);
    expect((await jobs()).find((j) => j.job === "bulletin")?.active?.id).toBe(run.id);

    const forced: boolean[] = [];
    const stub = async (_env: Env, _job: string, force: boolean) => {
      forced.push(force);
      return { faded: 2 };
    };
    await runQueuedJob(testEnv, messages[0] as JobMessage, stub);
    // The queue delivers a message again: the run is not repeated.
    await runQueuedJob(testEnv, messages[0] as JobMessage, stub);
    expect(forced).toEqual([true]);

    const state = (await jobs()).find((j) => j.job === "bulletin");
    expect(state?.active).toBeNull();
    expect(state?.last).toMatchObject({ id: run.id, status: "ok", result: { faded: 2 } });
    // Finished, so it can run again.
    expect(await runNow("bulletin", owner)).toHaveProperty("run");
  });

  it("handles the pipeline's messages in a shared batch before a job's run", async () => {
    const owner = await createAdmin();
    const run = await startRun("bulletin", owner);
    takeJobs();
    const order: string[] = [];
    const message = (body: { stage: string; [key: string]: unknown }) => ({
      id: crypto.randomUUID(),
      timestamp: new Date(),
      attempts: 1,
      body,
      ack: () => order.push(`ack ${body.stage}`),
      retry: () => order.push(`retry ${body.stage}`),
    });
    const batch = [
      message({ stage: "job", job: "bulletin", runId: run.id }),
      message({ stage: "index" }),
    ] as unknown as Message<{ stage: string } | JobMessage>[];
    await handleQueue(
      batch,
      testEnv,
      async (messages) => {
        for (const m of messages) {
          order.push(`pipeline ${m.body.stage}`);
          m.ack();
        }
      },
      async () => {
        order.push("job");
        return {};
      },
    );
    expect(order).toEqual(["pipeline index", "ack index", "job", "ack job"]);
  });

  it("says so at once when the queue refuses a run", async () => {
    const owner = await createAdmin();
    const send = testEnv.INGEST.send;
    testEnv.INGEST.send = async () => {
      throw new Error("queue unavailable");
    };
    try {
      expect(await runNow("stalled", owner)).toMatchObject({
        status: 503,
        error: expect.stringMatching(/queue unavailable/),
      });
    } finally {
      testEnv.INGEST.send = send;
    }
    const state = (await jobs()).find((j) => j.job === "stalled");
    expect(state?.active).toBeNull();
    expect(state?.last?.status).toBe("failed");
  });

  it("records a failed run with its reason", async () => {
    const owner = await createAdmin();
    const run = await startRun("periodicals", owner);
    await runQueuedJob(testEnv, { stage: "job", job: "periodicals", runId: run.id }, async () => {
      throw new Error("the feed host is down");
    });
    const last = (await jobs()).find((j) => j.job === "periodicals")?.last;
    expect(last).toMatchObject({ status: "failed", error: "the feed host is down" });
  });

  it("treats a run the queue never started as failed, and lets the admin start another", async () => {
    const owner = await createAdmin();
    const run = await startRun("encyclopedia", owner);
    await env.DB.prepare("UPDATE job_runs SET queued_at = ? WHERE id = ?")
      .bind(Date.now() - RUN_LOST_AFTER_MS - 1, run.id)
      .run();
    const state = (await jobs()).find((j) => j.job === "encyclopedia");
    expect(state?.active).toBeNull();
    expect(state?.last).toMatchObject({
      id: run.id,
      status: "failed",
      error: "the queue did not start it",
    });
    expect(await runNow("encyclopedia", owner)).toHaveProperty("run");
  });

  it("counts a run lost from when it started, and never starts one that waited too long", async () => {
    const owner = await createAdmin();
    const run = await startRun("publicist", owner);
    const [message] = takeJobs();
    const longAgo = Date.now() - RUN_LOST_AFTER_MS - 60_000;
    // Asked for long ago, but started a moment ago: still under way.
    await env.DB.prepare(
      "UPDATE job_runs SET queued_at = ?, status = 'running', started_at = ? WHERE id = ?",
    )
      .bind(longAgo, Date.now(), run.id)
      .run();
    expect((await jobs()).find((j) => j.job === "publicist")?.active?.id).toBe(run.id);
    expect(await runNow("publicist", owner)).toHaveProperty("busy");

    // Still queued after the cut-off: lost, and its message, delivered late, does nothing.
    await env.DB.prepare("UPDATE job_runs SET status = 'queued', started_at = NULL WHERE id = ?")
      .bind(run.id)
      .run();
    expect((await jobs()).find((j) => j.job === "publicist")?.active).toBeNull();
    let ran = false;
    await runQueuedJob(testEnv, message as JobMessage, async () => {
      ran = true;
      return {};
    });
    expect(ran).toBe(false);
  });

  it("records every step of the cron trigger; one that fails does not stop the rest", async () => {
    const owner = await createAdmin();
    const ran: string[] = [];
    await runScheduledJobs(testEnv, async (_env, job, force) => {
      expect(force).toBe(false);
      ran.push(job);
      if (job === "librarian") throw new Error("the Librarian is unreachable");
      return { done: 1 };
    });
    expect(ran).toHaveLength(15);
    const list = await jobs();
    expect(list.find((j) => j.job === "librarian")?.last).toMatchObject({
      trigger: "cron",
      by: null,
      status: "failed",
      error: "the Librarian is unreachable",
    });
    expect(list.find((j) => j.job === "bulletin")?.last).toMatchObject({
      status: "ok",
      result: { done: 1 },
    });
    // The schedule's runs never block an admin's.
    expect(await runNow("librarian", owner)).toHaveProperty("run");
  });

  /** Runs of a job that have been: one a minute, the newest a minute ago. */
  async function past(job: string, runs: { failed?: boolean; ms?: number }[]) {
    const at = Date.now();
    await env.DB.batch(
      runs.map(({ failed, ms = 1000 }, i) => {
        const began = at - (i + 1) * 60_000;
        return env.DB.prepare(
          `INSERT INTO job_runs (id, job, trigger, status, error, queued_at, started_at, finished_at)
           VALUES (?, ?, 'cron', ?, ?, ?, ?, ?)`,
        ).bind(
          `${job}-${String(i).padStart(3, "0")}`,
          job,
          failed ? "failed" : "ok",
          failed ? "the feed host is down" : null,
          began,
          began,
          began + ms,
        );
      }),
    );
  }

  it("shows a failure among a job's last twenty runs, and how long each took (#764)", async () => {
    await past("push", [
      {},
      { ms: 40_000 },
      { failed: true },
      ...Array.from({ length: 18 }, () => ({})),
    ]);
    await past("moves", [{ failed: true }]);
    const state = (await jobs()).find((j) => j.job === "push");
    expect(state?.last).toMatchObject({ id: "push-000", status: "ok" });
    expect(state?.recent).toHaveLength(20);
    expect(state?.recent.slice(0, 4).map((r) => [r.status, r.ms])).toEqual([
      ["ok", 1000],
      ["ok", 40_000],
      ["failed", 1000],
      ["ok", 1000],
    ]);
  });

  it("lists one job's runs a page at a time, or its failures alone (#764)", async () => {
    await past(
      "push",
      Array.from({ length: 130 }, (_, i) => ({ failed: i % 50 === 49 })),
    );
    await past("moves", [{ failed: true }]);
    // A run that never ended is a failure, and one that may still be at work is not.
    await env.DB.batch(
      [
        ["lost", Date.now() - RUN_LOST_AFTER_MS - 1],
        ["live", Date.now()],
      ].map(([id, at]) =>
        env.DB.prepare(
          `INSERT INTO job_runs (id, job, trigger, status, queued_at, started_at)
           VALUES (?1, 'push', 'cron', 'running', ?2, ?2)`,
        ).bind(id, at),
      ),
    );
    const first = await jobRuns(env.DB, "push");
    expect(first.runs).toHaveLength(100);
    expect(first.runs[0]).toMatchObject({ id: "live", status: "running" });
    const second = await jobRuns(env.DB, "push", { before: first.next as string });
    expect(second.runs).toHaveLength(32);
    expect(second.next).toBeNull();
    const ids = [...first.runs, ...second.runs].map((r) => r.id);
    expect(new Set(ids).size).toBe(132);
    expect(ids.every((id) => !id.startsWith("moves"))).toBe(true);

    const failures = await jobRuns(env.DB, "push", { failed: true });
    expect(failures.runs.map((r) => r.id)).toEqual(["lost", "push-049", "push-099"]);
    expect(failures.runs[0]?.error).toBe("it did not finish");
  });

  it("records a step as failed when a part beside its own work failed, with what it did (#836)", async () => {
    // Kept messages cannot be read, so nothing that failed for a passing reason is tried again.
    const DB = new Proxy(env.DB, {
      get(db, name) {
        const own = Reflect.get(db, name, db);
        if (name !== "prepare") return typeof own === "function" ? own.bind(db) : own;
        return (sql: string) => {
          if (sql.includes("dead_letters")) throw new Error("the kept messages are away");
          return db.prepare(sql);
        };
      },
    });
    const only = (job: string) => (env_: Env, name: JobName, force: boolean) =>
      name === job ? runJob(env_, name, force) : Promise.resolve({});
    await runScheduledJobs({ ...testEnv, DB }, only("stalled"));
    const last = (await jobs()).find((j) => j.job === "stalled")?.last;
    expect(last).toMatchObject({
      status: "failed",
      error: "trying again what failed: the kept messages are away",
      // The sweep and the part before it were done, and say so.
      result: { requeued: expect.any(Number), retried: 0 },
    });
    await runScheduledJobs(testEnv, only("stalled"));
    expect((await jobs()).find((j) => j.job === "stalled")?.last?.status).toBe("ok");
  });
});

describe("a forced feed run", () => {
  it("checks sources that are not due yet, but not one checked a moment ago or backing off", async () => {
    const { id: userId } = await createUser();
    const at = Date.now();
    // A run takes so many sources and no more, and the other test files leave hundreds: none of
    // theirs is to be checked now.
    await env.DB.prepare("UPDATE sources SET last_checked_at = ?1, next_check_at = ?1 + 86400000")
      .bind(at)
      .run();
    const insert = (id: string, lastChecked: number, failures = 0) =>
      env.DB.prepare(
        `INSERT INTO sources (id, user_id, kind, address, status, failures, last_checked_at, next_check_at, created_at, updated_at)
         VALUES (?, ?, 'rss', ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          id,
          userId,
          `https://example.com/${id}.xml`,
          failures ? "failing" : "ok",
          failures,
          lastChecked,
          at + (failures ? 86_400_000 : 3600_000),
          at,
          at,
        )
        .run();
    const idle = crypto.randomUUID();
    const fresh = crypto.randomUUID();
    await insert(idle, at - FORCED_CHECK_GAP_MS - 1);
    await insert(fresh, at - 1000);
    // Backing off after failed checks: a forced run leaves its back-off alone.
    const failing = crypto.randomUUID();
    await insert(failing, at - FORCED_CHECK_GAP_MS - 1, 3);
    const checked = () =>
      queued
        .filter((m) => m.stage === "check")
        .map((m) => (m as { sourceId: string }).sourceId)
        .filter((id) => id === idle || id === fresh || id === failing);

    queued.length = 0;
    await runSchedule(testEnv, at);
    expect(checked()).toEqual([]);
    await runSchedule(testEnv, at, { force: true });
    expect(checked()).toEqual([idle]);
  });
});

describe("forced agent runs", () => {
  /** A runtime that records the runs handed to it for one account. */
  function recorder(userId: string) {
    const calls: string[] = [];
    const runtime = {
      run: async (id: string, task: { kind: string }, operationId?: string) => {
        if (id === userId) calls.push(`${task.kind} ${operationId}`);
        return { runId: "r", status: "done" as const };
      },
    } as unknown as AgentRuntime;
    return { calls, runtime };
  }
  const later = () => Date.now() + 86_400_000;

  it("the Librarian: an account that is not due, once a day, under an operation of its own", async () => {
    const { id: userId } = await createUser();
    await env.DB.prepare("UPDATE users SET librarian_review_at = ? WHERE id = ?")
      .bind(later(), userId)
      .run();
    const { calls, runtime } = recorder(userId);
    const at = Date.now();
    await librarianSchedule(testEnv, runtime, at);
    expect(calls).toEqual([]);
    await librarianSchedule(testEnv, runtime, at, { force: true });
    const day = new Date(at).toISOString().slice(0, 10);
    expect(calls).toEqual([`review review:${day}:now`, `discover discover:${isoWeek(at)}`]);
  });

  it("the Publicist: an account that is not due, once a day", async () => {
    const { id: userId } = await createUser();
    await env.DB.prepare("UPDATE users SET publicist_pitch_at = ? WHERE id = ?")
      .bind(later(), userId)
      .run();
    const { calls, runtime } = recorder(userId);
    const at = Date.now();
    await publicistSchedule(testEnv, runtime, at);
    expect(calls).toEqual([]);
    await publicistSchedule(testEnv, runtime, at, { force: true });
    expect(calls).toEqual([`pitches pitches:${new Date(at).toISOString().slice(0, 10)}`]);
  });

  it("the Encyclopedia: compiles material that has not settled, and tends pages early", async () => {
    const { id: userId } = await createUser();
    const at = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE users SET encyclopedia_activity_at = ?, encyclopedia_upkeep_at = ? WHERE id = ?",
      ).bind(at, at, userId),
      env.DB.prepare(
        `INSERT INTO encyclopedia_pending (id, user_id, target_type, target_id, reason, created_at)
         VALUES (?, ?, 'page', ?, 'test', ?)`,
      ).bind(crypto.randomUUID(), userId, crypto.randomUUID(), at),
      env.DB.prepare(
        `INSERT INTO pages (id, user_id, kind, title, created_at, updated_at)
         VALUES (?, ?, 'concept', 'Forced runs', ?, ?)`,
      ).bind(crypto.randomUUID(), userId, at, at),
    ]);
    const { calls, runtime } = recorder(userId);
    await encyclopediaSchedule(testEnv, runtime, at);
    expect(calls).toEqual([]);
    await encyclopediaSchedule(testEnv, runtime, at, { force: true });
    const minute = new Date(at).toISOString().slice(0, 16);
    const day = new Date(at).toISOString().slice(0, 10);
    expect(calls).toEqual([`compile compile:${minute}`, `upkeep upkeep:${day}`]);
  });
});
