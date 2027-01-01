/** Background jobs: each step of the schedule with its last run, and Run now. */
import type { JobName, JobRun, JobState } from "@library/schema";
import type { FC } from "hono/jsx";
import { Fresh } from "./fresh";
import { When } from "./layout";
import { JOBS } from "./words";

function result(job: JobName, counts: Record<string, number> | null): string {
  const labels = JOBS[job].counts;
  const parts = Object.entries(counts ?? {})
    .filter(([key, n]) => n > 0 && labels[key])
    .map(([key, n]) => `${n} ${(labels[key] as [string, string])[n === 1 ? 0 : 1]}`);
  return parts.length ? parts.join(", ") : "nothing was due";
}

const LastRun: FC<{ job: JobName; run: JobRun | null }> = ({ job, run }) => {
  if (!run) return <span class="muted">Not run yet</span>;
  const who = run.trigger === "cron" ? "on schedule" : `by ${run.by ?? "an admin"}`;
  return (
    <>
      <span class={`chip ${run.status === "failed" ? "failed" : "ok"}`}>
        {run.status === "failed" ? "Failed" : "Ran"}
      </span>{" "}
      <When at={run.finishedAt ?? run.queuedAt} />, {who}:{" "}
      {run.status === "failed" ? (run.error ?? "no reason given") : result(job, run.result)}
    </>
  );
};

export const JobsPage: FC<{
  jobs: JobState[];
  /** Whether the page was asked to keep itself up to date. */
  live?: boolean;
  error?: { job: string; message: string };
}> = ({ jobs, live = false, error }) => (
  <>
    <header class="head">
      <div>
        <h1>Background jobs</h1>
        <p class="lede">
          Every step of the 15-minute schedule, with its last run. Each is safe to run twice. An
          error's text is shown without addresses, site names or quoted words; the whole text is in
          the Worker's log.
        </p>
        <Fresh path="/jobs" live={live} busy={jobs.some((job) => job.active)} />
      </div>
    </header>
    <section class="table-wrap" aria-label="Background jobs" tabindex={0}>
      <table class="stacked">
        <thead>
          <tr>
            <th scope="col">Job</th>
            <th scope="col">Last run</th>
            <th scope="col">
              <span class="muted">Run</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((state) => {
            const job = JOBS[state.job];
            return (
              <tr id={state.job}>
                <td>
                  <strong>{job.name}</strong>
                  <br />
                  <span class="muted">{job.does}</span>
                </td>
                <td>
                  <LastRun job={state.job} run={state.last} />
                  {error?.job === state.job ? (
                    <p class="error" role="alert">
                      {error.message}
                    </p>
                  ) : null}
                </td>
                <td class="actions-cell">
                  {state.active ? (
                    <span class="chip" role="status">
                      {state.active.status === "running" ? "Running…" : "Queued…"}
                    </span>
                  ) : (
                    <form method="post" action={`/jobs/${state.job}/run`}>
                      {live ? <input type="hidden" name="live" value="1" /> : null}
                      <button type="submit" aria-label={`Run now: ${job.name}`}>
                        Run now
                      </button>
                    </form>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  </>
);
