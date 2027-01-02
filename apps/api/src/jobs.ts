/**
 * Background jobs (decision 370): the steps of the cron trigger, each recorded in `job_runs`, and
 * "Run now" in the admin portal. An admin's run goes through the pipeline queue, so it has the
 * consumer's fifteen minutes and the request answers at once; only one run a job may be
 * unfinished at a time. Every step is safe to run twice: each does only what is due, a source or
 * a pipeline stage being worked on is held by its lease, and the agents' runs carry operation ids
 * that make a second call in the same day (week, hour) the same run.
 */

import {
  JOB_NAMES,
  type JobName,
  type JobRun,
  type JobRuns,
  type JobState,
  RECENT_RUNS,
  RUN_LOST_AFTER_MS,
} from "@library/schema";
import { runRemovals } from "./account-removal";
import type { Condition } from "./admin-audit";
import { tryAgain } from "./again";
import { encyclopediaSchedule, librarianSchedule, publicistSchedule } from "./agent/schedule";
import { modelsFor } from "./ai";
import { measureCapacity } from "./capacity";
import { fadeCards, reportChanges, usersWithUnreported } from "./cards";
import { pruneChat } from "./chat";
import { finishPurges } from "./deletion";
import { rewriteOldSummaries } from "./enrichment";
import { forgetRoundTrips } from "./google-sign-in";
import { xApiFor } from "./integrations/x-api";
import { readWhatIsLeft, runXCompliance } from "./integrations/x-compliance";
import { rereadEditedPosts } from "./integrations/x-edits";
import { refreshOldXArticles } from "./integrations/x-refresh";
import { expireRequests } from "./invite-requests";
import { forgetUnusedInvites } from "./invites";
import { tendFeeds } from "./made-feeds";
import { backfillPassages } from "./passages";
import { runSchedule } from "./periodicals";
import { recoverStalledJobs } from "./pipeline";
import { sendDuePushes } from "./push";
import { forgetRecoveryLinks } from "./recovery";
import { endExpiredReports, forgetReportMarks } from "./reports";
import { runRetention } from "./retention";
import { forgetSignUps } from "./sign-up";
import { rollUp } from "./statistics";
import { measureStorage } from "./storage";
import { storeOf } from "./store/door";
import { sendMoves } from "./store/moves";
import { retryUnrendered } from "./unrendered";
import { errorText, newId, now } from "./util";

/** The queue message for an admin's run. */
export type JobMessage = { stage: "job"; job: JobName; runId: string };

type Counts = Record<string, number>;

/**
 * A step whose own work was done while a part beside it failed (#836). The run is recorded as
 * failed, with what it did, so that a part that fails at every tick opens the alert.
 */
export class PartFailed extends Error {
  constructor(
    readonly counts: Counts,
    readonly parts: string[],
  ) {
    super(parts.join("; "));
  }
}

/**
 * Runs one step. `force` is the admin's "Run now": steps that work on what is due treat it as due
 * now (see each function); the stalled-stage sweep and the Bulletin's housekeeping run as they do
 * on schedule, since running them early would undo their waiting.
 */
export async function runJob(env: Env, job: JobName, force: boolean): Promise<Counts> {
  const failed: string[] = [];
  const counts = await runEverywhere(env, job, force, failed);
  if (failed.length) throw new PartFailed(counts, failed);
  return counts;
}

async function runEverywhere(
  env: Env,
  job: JobName,
  force: boolean,
  failed: string[],
): Promise<Counts> {
  const counts = await runShared(env, job, force, failed);
  // The schedule leaves a library in its member's store to the store's own alarm. A person who
  // asks for a step now means every library, so each of those stores is asked to look now.
  if (!force || !IN_STORES.has(job)) return counts;
  return { ...counts, ...(await askStores(env, job)) };
}

/** The steps a store does for its own library (`memberSchedule`, `memberUpkeep`). */
const IN_STORES: ReadonlySet<JobName> = new Set<JobName>([
  "stalled",
  "periodicals",
  "librarian",
  "publicist",
  "encyclopedia",
  "bulletin",
  "summaries",
  "push",
  "retention",
]);

/**
 * The stores one "Run now" asks. Each is a call of its own from this request, which has a limit
 * on them, and a look may start a run: so a press asks this many, the members seen last first,
 * and says how many it left to their own alarms.
 */
export const STORES_AT_ONCE = 500;

/**
 * Asks the stores of the accounts whose library is in one to look now, for "Run now". A walk
 * over those accounts, which the schedule never makes: a person asked. An account that is closed
 * is asked only for what goes on while it is closed, which is letting go of what is past its
 * period. One store that fails keeps no other waiting, and is not counted.
 */
export async function askStores(env: Env, job: JobName, most = STORES_AT_ONCE): Promise<Counts> {
  const open = job === "retention" ? "1 = 1" : "paused_at IS NULL";
  const { results } = await env.DB.prepare(
    `SELECT id FROM users WHERE store = 'own' AND ${open}
     ORDER BY seen_at DESC LIMIT ?`,
  )
    .bind(most + 1)
    .all<{ id: string }>();
  let stores = 0;
  for (const { id } of results.slice(0, most)) {
    try {
      if (await storeOf(env, id).lookNow(id, job)) stores++;
    } catch (error) {
      console.error("A store could not be asked to look now", job, error);
    }
  }
  if (results.length <= most) return { stores };
  const all = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM users WHERE store = 'own' AND ${open}`,
  ).first<number>("n");
  return { stores, storesLeft: (all ?? 0) - most };
}

/** `failed` takes the parts that failed beside a step's own work, each with its reason. */
async function runShared(
  env: Env,
  job: JobName,
  force: boolean,
  failed: string[],
): Promise<Counts> {
  const at = now();
  /** A part that holds up nothing else: what it did, or nothing and a line in `failed`. */
  const part = async (name: string, work: () => Promise<Counts>): Promise<Counts> => {
    try {
      return await work();
    } catch (error) {
      console.error("part of job", job, name, error);
      failed.push(`${name}: ${errorText(error)}`);
      return {};
    }
  };
  switch (job) {
    case "stalled": {
      const counts = await recoverStalledJobs(env, at);
      // Then what was captured while page rendering was off (decision 1031).
      const unrendered = await part("pages that waited for rendering", () => retryUnrendered(env));
      // And what failed while a service was away (decision 1081).
      const again = await part("trying again what failed", () => tryAgain(env, at));
      return { ...counts, ...unrendered, ...again };
    }
    case "periodicals":
      return runSchedule(env, at, { force });
    case "librarian":
      return librarianSchedule(env, undefined, at, { force });
    case "publicist":
      return publicistSchedule(env, undefined, at, { force });
    case "encyclopedia":
      return encyclopediaSchedule(env, undefined, at, { force });
    case "bulletin": {
      // Untouched cards fade after 7 days, the day's housekeeping goes on its one changes card,
      // and Chat messages older than 7 days are removed (decisions 228, 229).
      const faded = await fadeCards(env.DB, at);
      let reported = 0;
      for (const userId of await usersWithUnreported(env.DB)) {
        await reportChanges(env.DB, userId);
        reported++;
      }
      return { faded, reported, pruned: await pruneChat(env.DB, at) };
    }
    case "summaries":
      // Rewrites a few renditions written by an older summarise prompt (decision 550), and embeds
      // the passages of a few texts that have none yet (decision 1855).
      return {
        ...(await rewriteOldSummaries(env, (userId) => modelsFor(env, userId))),
        ...(await part("passages", () =>
          backfillPassages(env, (userId) => modelsFor(env, userId)),
        )),
      };
    case "push":
      // At most one push a day per user, for a new card, outside the quiet hours (decision 490).
      return sendDuePushes(env, at);
    case "x-compliance": {
      // Removes kept X posts that X reports deleted or private, every six hours (decision 668).
      const counts = await runXCompliance(env, xApiFor(env), fetch, force, at);
      // Then brings Articles kept in an older layout up to date in the items that hold them
      // (#346): a failure here never holds up the compliance check.
      const api = xApiFor(env);
      const refreshed = await part("Articles in an older layout", async () =>
        api ? refreshOldXArticles(env, api) : {},
      );
      // Then what is left of threads that lost a post (decision 1906).
      const left = await part("the rest of threads that lost a post", async () =>
        api ? readWhatIsLeft(env, api, at) : {},
      );
      // And reads again, once, the posts the check reported as edited (decision 845).
      const reread = await part("posts that were edited", async () =>
        api ? rereadEditedPosts(env, api, at) : {},
      );
      return { ...counts, ...refreshed, ...left, ...reread };
    }
    case "made-feeds":
      // Has a broken recipe written anew and counts the feeds that fail. "Run now" does no more:
      // a feed is tried once in a week, whoever asks.
      return tendFeeds(env);
    case "storage":
      // Measures what the accounts keep in files, a day apart (decision 870). "Run now" measures
      // again whatever the day.
      return measureStorage(env, at, force);
    case "statistics":
      // Counts the day so far and closes the days that are over (criterion 18, decision 843).
      // Then measures how far the app is from its platform's limits (decision 991).
      return { ...(await rollUp(env.DB, at, force)), ...(await measureCapacity(env, at, force)) };
    case "retention":
      // Deletes what is past its period (milestone 20, docs/retention.md). "Run now" deletes
      // nothing sooner: the time is each row's own.
      // First what deleting for good began and did not end (decision 1516).
      return { ...(await finishPurges(env, at)), ...(await runRetention(env, at)) };
    case "removals": {
      // Deletes what is past its day: requests for an invitation that waited 90 days (criterion
      // 8), invites nobody used 30 days after they closed (decision 812), links back into an
      // account and links of open sign-up a day after they were made (decisions 813 and 1254), round trips to Google that were given
      // up (decision 816), pages shared with the admin 30 days ago (criterion 19), then the
      // accounts whose 30 days to undo have passed (criterion 12).
      // "Run now" deletes nothing sooner: the time is the request's, the invite's, the link's,
      // the round trip's or the account's, not the schedule's.
      const requests = await expireRequests(env.DB, at);
      const links = await forgetRecoveryLinks(env.DB, at);
      const signUps = await forgetSignUps(env.DB, at);
      const invites = await forgetUnusedInvites(env.DB, at);
      const trips = await forgetRoundTrips(env.DB, at);
      const reports = await endExpiredReports(env.DB, at);
      await forgetReportMarks(env.DB, at);
      return { ...(await runRemovals(env, at)), requests, invites, links, signUps, trips, reports };
    }
    case "moves":
      // Sends the message of a move that a row alone asked for, or that got nowhere for a
      // while. "Run now" sends nothing sooner: a move that is at work holds itself.
      return sendMoves(env, at);
  }
}

// A lost run (`RUN_LOST_AFTER_MS`) never starts afterwards, so it cannot run beside the next one.

/** SQL: a run that is queued or running and not lost, given the cut-off as `?{n}`. */
/** A run still queued or running; `since` is the placeholder for the time before which it counts as lost. */
const live = (since: string) =>
  `((status = 'queued' AND queued_at > ${since}) OR (status = 'running' AND COALESCE(started_at, queued_at) > ${since}))`;
/** Runs are kept this long. */
const KEEP_RUNS_MS = 14 * 86_400_000;

/** What a run that failed had done all the same. */
const doneBy = (error: unknown) => (error instanceof PartFailed ? error.counts : null);

async function finish(db: D1Database, id: string, result: Counts | null, error: string | null) {
  await db
    .prepare("UPDATE job_runs SET status = ?, result = ?, error = ?, finished_at = ? WHERE id = ?")
    .bind(error ? "failed" : "ok", result ? JSON.stringify(result) : null, error, now(), id)
    .run();
}

/**
 * The cron trigger: every step in order, each recorded. A step that fails is recorded and does
 * not hold up the ones after it.
 */
export async function runScheduledJobs(env: Env, run = runJob): Promise<void> {
  for (const job of JOB_NAMES) {
    const id = newId();
    const at = now();
    await env.DB.prepare(
      `INSERT INTO job_runs (id, job, trigger, status, queued_at, started_at)
       VALUES (?, ?, 'cron', 'running', ?, ?)`,
    )
      .bind(id, job, at, at)
      .run()
      .catch(() => {});
    try {
      await finish(env.DB, id, await run(env, job, false), null);
    } catch (error) {
      console.error("job", job, errorText(error));
      await finish(env.DB, id, doneBy(error), errorText(error)).catch(() => {});
    }
  }
  await env.DB.prepare("DELETE FROM job_runs WHERE queued_at < ?")
    .bind(now() - KEEP_RUNS_MS)
    .run()
    .catch(() => {});
}

/**
 * Queues an admin's run. Returns the new run, or `{ busy }` with the unfinished one when a run of
 * this job asked for in the admin portal is still queued or running. `record` gives the audit
 * record of the run, written in the same batch and only when the run is (decision 775).
 */
export async function startJob(
  env: Env,
  job: JobName,
  userId: string,
  record?: (runId: string, at: number, when: Condition) => D1PreparedStatement,
  retried = false,
): Promise<{ run: JobRun } | { busy: JobRun }> {
  const id = newId();
  const at = now();
  const lostBefore = at - RUN_LOST_AFTER_MS;
  // One statement, so two presses at the same moment cannot both start a run.
  const insert = env.DB.prepare(
    `INSERT INTO job_runs (id, job, trigger, requested_by, status, queued_at)
     SELECT ?1, ?2, 'admin', ?3, 'queued', ?4
     WHERE NOT EXISTS (SELECT 1 FROM job_runs WHERE job = ?2 AND trigger = 'admin'
       AND ${live("?5")})`,
  ).bind(id, job, userId, at, lostBefore);
  // The record goes first, while its condition (no run under way) is still the insert's own.
  const noRunUnderWay: Condition = {
    sql: `NOT EXISTS (SELECT 1 FROM job_runs WHERE job = ? AND trigger = 'admin' AND ${live("?")})`,
    binds: [job, lostBefore, lostBefore],
  };
  const results = await env.DB.batch(record ? [record(id, at, noRunUnderWay), insert] : [insert]);
  if (!results[results.length - 1]?.meta.changes) {
    const active = (await jobStates(env.DB)).find((s) => s.job === job)?.active;
    // It finished in between: try once more.
    if (active) return { busy: active };
    if (!retried) return startJob(env, job, userId, record, true);
    throw new Error("the run could not be started");
  }
  try {
    await env.INGEST.send({ stage: "job", job, runId: id } satisfies JobMessage);
  } catch (error) {
    const reason = `could not be queued: ${errorText(error)}`;
    // Recorded when the database allows; the admin is told either way. A row left queued
    // counts as lost after RUN_LOST_AFTER_MS.
    await finish(env.DB, id, null, reason).catch(() => {});
    const stored = await runById(env.DB, id).catch(() => null);
    const failed: JobRun = stored ?? {
      id,
      job,
      trigger: "admin",
      by: null,
      status: "failed",
      result: null,
      error: reason,
      queuedAt: at,
      startedAt: null,
      finishedAt: now(),
    };
    return { run: { ...failed, status: "failed", error: reason } };
  }
  const run = await runById(env.DB, id);
  if (!run) throw new Error("the run was not stored");
  return { run };
}

/** The queue consumer's side of an admin's run. It never throws: a failed run is recorded, not retried. */
export async function runQueuedJob(env: Env, message: JobMessage, run = runJob): Promise<void> {
  const at = now();
  const started = await env.DB.prepare(
    "UPDATE job_runs SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued' AND queued_at > ?",
  )
    .bind(at, message.runId, at - RUN_LOST_AFTER_MS)
    .run();
  // A redelivered message for a run that already started or finished does nothing, and nor does
  // one that waited so long its run counts as lost (another may have started since).
  if (!started.meta.changes) return;
  try {
    await finish(env.DB, message.runId, await run(env, message.job, true), null);
  } catch (error) {
    console.error("job", message.job, errorText(error));
    await finish(env.DB, message.runId, doneBy(error), errorText(error)).catch(() => {});
  }
}

/**
 * The queue consumer: the pipeline's messages first, then the jobs'. A forced run can take
 * minutes, so pipeline messages sharing its batch are handled and acked before it starts, and an
 * invocation cut short by its time limit does not spend their retries.
 */
export async function handleQueue<T extends { stage: string }>(
  messages: readonly Message<T | JobMessage>[],
  env: Env,
  pipeline: (messages: Message<T>[]) => Promise<void>,
  run = runJob,
): Promise<void> {
  const jobs = messages.filter((m) => m.body.stage === "job") as Message<JobMessage>[];
  await pipeline(messages.filter((m) => m.body.stage !== "job") as Message<T>[]);
  for (const message of jobs) {
    await runQueuedJob(env, message.body, run);
    message.ack();
  }
}

type RunRow = {
  id: string;
  job: JobName;
  trigger: "cron" | "admin";
  by_name: string | null;
  status: JobRun["status"];
  result: string | null;
  error: string | null;
  queued_at: number;
  started_at: number | null;
  finished_at: number | null;
};

const RUN_SELECT = `SELECT r.id, r.job, r.trigger, u.name AS by_name, r.status, r.result, r.error,
  r.queued_at, r.started_at, r.finished_at FROM job_runs r LEFT JOIN users u ON u.id = r.requested_by`;

function toRun(row: RunRow, at: number): JobRun {
  const lost =
    (row.status === "queued" || row.status === "running") &&
    (row.status === "queued" ? row.queued_at : (row.started_at ?? row.queued_at)) <=
      at - RUN_LOST_AFTER_MS;
  return {
    id: row.id,
    job: row.job,
    trigger: row.trigger,
    by: row.by_name,
    status: lost ? "failed" : row.status,
    result: row.result ? (JSON.parse(row.result) as Counts) : null,
    error: lost
      ? row.status === "queued"
        ? "the queue did not start it"
        : "it did not finish"
      : row.error,
    queuedAt: row.queued_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

async function runById(db: D1Database, id: string): Promise<JobRun | null> {
  const row = await db.prepare(`${RUN_SELECT} WHERE r.id = ?`).bind(id).first<RunRow>();
  return row ? toRun(row, now()) : null;
}

/** Every step with its latest finished runs, and the admin's run that is under way. */
export async function jobStates(db: D1Database): Promise<JobState[]> {
  const at = now();
  const { results } = await db
    .prepare(
      `${RUN_SELECT} WHERE r.id IN (
         SELECT d.id FROM json_each(?2) j CROSS JOIN job_runs d ON d.id IN (
           SELECT id FROM job_runs WHERE job = j.value AND NOT ${live("?1")}
           ORDER BY queued_at DESC LIMIT ?3)
         UNION
         SELECT id FROM job_runs WHERE trigger = 'admin' AND ${live("?1")})
       ORDER BY r.queued_at DESC`,
    )
    .bind(at - RUN_LOST_AFTER_MS, JSON.stringify(JOB_NAMES), RECENT_RUNS)
    .all<RunRow>();
  const runs = results.map((row) => toRun(row, at));
  return JOB_NAMES.map((job) => {
    const own = runs.filter((r) => r.job === job);
    const finished = own.filter((r) => r.status === "ok" || r.status === "failed");
    return {
      job,
      last: finished[0] ?? null,
      active: own.find((r) => r.status === "queued" || r.status === "running") ?? null,
      recent: finished.map((r) => ({
        at: r.queuedAt,
        status: r.status === "ok" ? "ok" : "failed",
        ms: r.startedAt !== null && r.finishedAt !== null ? r.finishedAt - r.startedAt : null,
      })),
    };
  });
}

/** Runs on a page of one job's. */
const RUNS_A_PAGE = 100;

/** One job's runs, newest first, and no other job's rows (#764). */
export async function jobRuns(
  db: D1Database,
  job: JobName,
  { failed = false, before }: { failed?: boolean; before?: string | undefined } = {},
): Promise<JobRuns> {
  const at = now();
  const from = before?.match(/^(\d{1,15})\.(.{1,64})$/);
  const { results } = await db
    .prepare(
      `${RUN_SELECT} WHERE r.job = ?1 AND r.queued_at <= ?2
         AND (r.queued_at < ?2 OR r.id < ?3)
         ${failed ? `AND (r.status = 'failed' OR (r.status <> 'ok' AND NOT ${live("?4")}))` : ""}
       ORDER BY r.queued_at DESC, r.id DESC LIMIT ${RUNS_A_PAGE + 1}`,
    )
    .bind(
      job,
      from ? Number(from[1]) : Number.MAX_SAFE_INTEGER,
      from?.[2] ?? "",
      ...(failed ? [at - RUN_LOST_AFTER_MS] : []),
    )
    .all<RunRow>();
  const runs = results.slice(0, RUNS_A_PAGE).map((row) => toRun(row, at));
  const last = results.length > RUNS_A_PAGE ? runs.at(-1) : undefined;
  return { job, runs, next: last ? `${last.queuedAt}.${last.id}` : null };
}
