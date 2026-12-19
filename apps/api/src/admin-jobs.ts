/**
 * Background jobs for the admin (decision 370): each step of the cron trigger with its last run,
 * and "Run now". The portal reaches them through `AdminService`; the routes here are mounted under
 * `/admin` for the web app's admin page, until the page goes (decision 778).
 */
import { JobName, type JobRun, type JobState } from "@library/schema";
import { Hono } from "hono";
import { type Actor, actorOf, auditRecord } from "./admin-audit";
import type { AppEnv } from "./auth";
import { jobStates, startJob } from "./jobs";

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

/** An address with its scheme, as an error text can carry one. */
export const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)\]]+/gi;
const SITE = /(?<![\w.@-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?![\w-])/gi;
const QUOTED = /"[^"]{3,}"|“[^”]{3,}”|'[^']{3,}'|`[^`]{3,}`/g;

/**
 * An error text as the portal may show it (decision 763): a step works on libraries, so its error
 * can name a member's page, feed or title. Addresses, site names and quoted words are replaced.
 * The whole text stays in the Worker's log.
 */
export function withoutLibraryWords(text: string): string {
  return text.replace(ADDRESS, "[address]").replace(QUOTED, "[text]").replace(SITE, "[site]");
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

export const adminJobs = new Hono<AppEnv>();

adminJobs.get("/", async (c) => c.json({ jobs: await jobStates(c.env.DB) }));

adminJobs.post("/:job/run", async (c) => {
  const actor = await actorOf(c.env.DB, c.var.userId, "app");
  const started = await runJobNow(c.env, actor, c.req.param("job"));
  if ("error" in started) return c.json({ error: started.error }, started.status);
  if ("busy" in started)
    return c.json({ error: "a run is already under way", run: started.busy }, 409);
  return c.json(started.run, 202);
});
