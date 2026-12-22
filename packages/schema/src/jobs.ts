/**
 * Background jobs on the admin page (decision 370): the steps of the API Worker's cron trigger,
 * with their last run, and "Run now" for an admin.
 */
import { z } from "zod";

/** The cron trigger's steps, in the order it runs them. */
export const JOB_NAMES = [
  "stalled",
  "periodicals",
  "librarian",
  "publicist",
  "encyclopedia",
  "bulletin",
  "summaries",
  "push",
  "x-compliance",
  // Before the statistics, which count what this step measured (decision 870).
  "storage",
  // Before the removals: the day is counted with a leaving account's rows still there.
  "statistics",
  // After the statistics, which count a day from rows this step deletes when they are old.
  "retention",
  "removals",
] as const;
export const JobName = z.enum(JOB_NAMES);
export type JobName = z.infer<typeof JobName>;

/** One run of a job: by the schedule (`cron`) or asked for on the admin page (`admin`). */
export const JobRun = z.object({
  id: z.string(),
  job: JobName,
  trigger: z.enum(["cron", "admin"]),
  /** The admin who asked for it; null for the schedule. */
  by: z.string().nullable(),
  status: z.enum(["queued", "running", "ok", "failed"]),
  /** What it did, as counts such as `{ queued: 3, expired: 0 }`; null until it has finished. */
  result: z.record(z.string(), z.number()).nullable(),
  error: z.string().nullable(),
  queuedAt: z.number(),
  startedAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
});
export type JobRun = z.infer<typeof JobRun>;

export const JobState = z.object({
  job: JobName,
  /** The latest finished run, by either trigger. */
  last: JobRun.nullable(),
  /** A run asked for on the admin page that has not finished yet. */
  active: JobRun.nullable(),
});
export type JobState = z.infer<typeof JobState>;

/** Answer of `GET /admin/jobs`, in the cron trigger's order. */
export const JobList = z.object({ jobs: z.array(JobState) });
export type JobList = z.infer<typeof JobList>;
