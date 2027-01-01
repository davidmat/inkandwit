/**
 * Background jobs in the admin portal (decision 370): the steps of the API Worker's cron trigger,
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
  // Libraries on their way into their members' stores (#560).
  "moves",
] as const;
export const JobName = z.enum(JOB_NAMES);
export type JobName = z.infer<typeof JobName>;

/**
 * A run is lost when it is still queued this long after it was asked for, or still running this
 * long after it started: longer than an invocation may last, which is 15 minutes.
 */
export const RUN_LOST_AFTER_MS = 20 * 60_000;

/** One run of a job: by the schedule (`cron`) or asked for in the admin portal (`admin`). */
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
  /** A run asked for in the admin portal that has not finished yet. */
  active: JobRun.nullable(),
});
export type JobState = z.infer<typeof JobState>;
