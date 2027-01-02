/**
 * Background jobs for the admin (decision 370): each step of the cron trigger with its last run,
 * and "Run now". The portal reaches them through `AdminService`, the one door (decision 871).
 */
import { JobName, type JobRun, type JobRuns, type JobState } from "@library/schema";
import { withoutLibraryWords } from "@library/schema/logs";
import { type Actor, auditRecord } from "./admin-audit";
import { jobRuns, jobStates, startJob } from "./jobs";

/**
 * Queues a run now and records who asked. `busy` with the unfinished run while one asked for by
 * an admin has not finished; `error` when there is no such job or the queue refuses the run.
 */
export async function runJobNow(
  env: Env,
  actor: Actor,
  name: string,
): Promise<{ run: JobRun } | { busy: JobRun } | { error: string; status: 404 | 503 }> {
  const job = JobName.safeParse(name);
  if (!job.success) return { error: "no such job", status: 404 };
  // The record is written with the run, in one batch: who asked for which run. How the run went
  // is on the run itself.
  const started = await startJob(env, job.data, actor.id, (runId, at, when) =>
    auditRecord(env.DB, actor, "job.run", job.data, { after: { run: runId } }, at, when),
  );
  if ("busy" in started) return started;
  // The queue refused it: the run is recorded as failed, and the admin is told now.
  if (started.run.status === "failed")
    return { error: `The run ${started.run.error ?? "could not be queued"}.`, status: 503 };
  return started;
}

const scrubbed = (run: JobRun | null): JobRun | null =>
  run?.error ? { ...run, error: withoutLibraryWords(run.error) } : run;

/** Every job with its latest run, as the portal shows them. */
export async function portalJobs(db: D1Database): Promise<JobState[]> {
  return (await jobStates(db)).map((state) => ({
    ...state,
    last: scrubbed(state.last),
    active: scrubbed(state.active),
  }));
}

/** One job's runs, as the portal shows them. */
export async function portalJobRuns(
  db: D1Database,
  name: string,
  options: { failed?: boolean; before?: string | undefined },
): Promise<JobRuns | { error: string; status: 404 }> {
  const job = JobName.safeParse(name);
  if (!job.success) return { error: "no such job", status: 404 };
  const page = await jobRuns(db, job.data, options);
  return { ...page, runs: page.runs.map((run) => scrubbed(run) as JobRun) };
}
