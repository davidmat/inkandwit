/** Background jobs: each step of the schedule with its latest runs, Run now, and a page for each. */
import {
  type JobName,
  type JobRun,
  type JobRuns,
  type JobState,
  type RunMark,
  SCHEDULE_MS,
} from "@library/schema";
import type { FC } from "hono/jsx";
import { minute } from "./format";
import { Fresh } from "./fresh";
import { When } from "./layout";
import { duration } from "./statistics";
import { JOBS } from "./words";

function result(job: JobName, counts: Record<string, number> | null): string {
  const labels = JOBS[job].counts;
  const parts = Object.entries(counts ?? {})
    .filter(([key, n]) => n > 0 && labels[key])
    .map(([key, n]) => `${n} ${(labels[key] as [string, string])[n === 1 ? 0 : 1]}`);
  return parts.length ? parts.join(", ") : "nothing was due";
}

/** What a run came to: what it did, or why it failed with what it did all the same. */
function outcome(job: JobName, run: JobRun): string {
  if (run.status !== "failed") return result(job, run.result);
  const why = run.error ?? "no reason given";
  const did = Object.values(run.result ?? {}).some((n) => n > 0);
  return did ? `${why} (done all the same: ${result(job, run.result)})` : why;
}

const byWhom = (run: JobRun) =>
  run.trigger === "cron" ? "on schedule" : `by ${run.by ?? "an admin"}`;

/** When the schedule runs next: every step has its turn at each quarter of an hour. */
const NextTick: FC<{ now: number }> = ({ now }) => {
  // Written out, never as an age: a minute before it, `When` would call it "just now".
  const at = Math.ceil((now + 1) / SCHEDULE_MS) * SCHEDULE_MS;
  return <time datetime={new Date(at).toISOString()}>{minute(at)}</time>;
};

/** The box of a job's marks, in pixels: a bar for each run and room between them. */
const MARK = { width: 6, step: 9, height: 28, least: 3 };
/** A run this long fills the box, so that seconds and less stay low whatever the others took. */
const TALL_MS = 10_000;

/**
 * A job's latest runs, the newest at the right: a bar as high as the run was long, or a cross for
 * one that failed. What it shows is said in words below it, so nothing hangs on a colour.
 */
const Marks: FC<{ name: string; runs: RunMark[] }> = ({ name, runs }) => {
  if (!runs.length) return <span class="muted">None yet</span>;
  const { width, step, height, least } = MARK;
  const longest = Math.max(0, ...runs.map((run) => run.ms ?? 0));
  const failed = runs.filter((run) => run.status === "failed").length;
  const which = runs.length === 1 ? "The only run" : `${failed || "None"} of ${runs.length}`;
  const said =
    runs.length === 1 ? `${which} ${failed ? "failed" : "went well"}` : `${which} failed`;
  const took = longest ? `longest ${duration(longest)}` : "";
  return (
    <>
      <svg
        class="marks"
        width={runs.length * step}
        height={height}
        viewBox={`0 0 ${runs.length * step} ${height}`}
        role="img"
        aria-label={`Latest runs of ${name}: ${[said, took].filter(Boolean).join(", ")}.`}
      >
        {[...runs].reverse().map((run, i) => {
          const x = i * step;
          if (run.status === "failed")
            return <path class="mark-failed" d={`M${x + 0.5} ${height - 7}l5 5m0 -5l-5 5`} />;
          const tall = Math.max(
            least,
            Math.round(((run.ms ?? 0) / Math.max(TALL_MS, longest)) * height),
          );
          return <rect class="mark" x={x} y={height - tall} width={width} height={tall} rx="1" />;
        })}
      </svg>
      <br />
      <span class={failed ? "error" : "muted"}>{said}</span>
      {took ? <span class="muted">, {took}</span> : null}
    </>
  );
};

const LastRun: FC<{ job: JobName; run: JobRun | null }> = ({ job, run }) => {
  if (!run) return <span class="muted">Not run yet</span>;
  return (
    <>
      <span class={`chip ${run.status === "failed" ? "failed" : "ok"}`}>
        {run.status === "failed" ? "Failed" : "Ran"}
      </span>{" "}
      <When at={run.finishedAt ?? run.queuedAt} />, {byWhom(run)}: {outcome(job, run)}
    </>
  );
};

export const JobsPage: FC<{
  jobs: JobState[];
  /** Whether the page was asked to keep itself up to date. */
  live?: boolean;
  now: number;
  error?: { job: string; message: string };
}> = ({ jobs, live = false, error, now }) => (
  <>
    <header class="head">
      <div>
        <h1>Background jobs</h1>
        <p class="lede">
          Every step of the 15-minute schedule, which runs next at <NextTick now={now} />. Each is
          safe to run twice. An error's text is shown without addresses, site names or quoted words;
          the whole text is in the Worker's log.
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
            <th scope="col">Latest runs</th>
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
                  <a href={`/jobs/${state.job}`}>
                    <strong>{job.name}</strong>
                  </a>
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
                <td data-label="Latest runs">
                  <Marks name={job.name} runs={state.recent} />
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

const ENDED: Record<JobRun["status"], { chip: string; said: string }> = {
  queued: { chip: "chip", said: "Queued" },
  running: { chip: "chip", said: "Running" },
  ok: { chip: "chip ok", said: "Ran" },
  failed: { chip: "chip failed", said: "Failed" },
};

/** One job's runs of the last fourteen days (#764): all of them, or the failures alone. */
export const JobPage: FC<{ page: JobRuns; failed: boolean; first: boolean; now: number }> = ({
  page,
  failed,
  first,
  now,
}) => {
  const job = JOBS[page.job];
  const here = `/jobs/${page.job}`;
  const older = new URLSearchParams(failed ? { show: "failed" } : {});
  if (page.next) older.set("before", page.next);
  return (
    <>
      <header class="head">
        <div>
          <p class="muted">
            <a class="alone" href="/jobs">
              Background jobs
            </a>
          </p>
          <h1>{job.name}</h1>
          <p class="lede">
            {job.does} Its next turn is at <NextTick now={now} />. Runs are kept for 14 days.
          </p>
        </div>
        <nav class="row" aria-label="Which runs">
          <a class="button" href={here} aria-current={failed ? undefined : "true"}>
            All runs
          </a>
          <a class="button" href={`${here}?show=failed`} aria-current={failed ? "true" : undefined}>
            Failures
          </a>
        </nav>
      </header>
      {page.runs.length ? (
        <section class="table-wrap" aria-label="Runs" tabindex={0}>
          <table class="stacked">
            <thead>
              <tr>
                <th scope="col">Began</th>
                <th scope="col">How it ended</th>
                <th scope="col" class="num">
                  Took
                </th>
                <th scope="col">Asked for</th>
                <th scope="col">What it said</th>
              </tr>
            </thead>
            <tbody>
              {page.runs.map((run) => (
                <tr>
                  <td>
                    <When at={run.startedAt ?? run.queuedAt} />
                  </td>
                  <td data-label="How it ended">
                    <span class={ENDED[run.status].chip}>{ENDED[run.status].said}</span>
                  </td>
                  <td class="num" data-label="Took">
                    {run.startedAt !== null && run.finishedAt !== null
                      ? duration(run.finishedAt - run.startedAt)
                      : "–"}
                  </td>
                  <td data-label="Asked for">{byWhom(run)}</td>
                  <td data-label="What it said">
                    {run.status === "ok" || run.status === "failed"
                      ? outcome(page.job, run)
                      : "not finished yet"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : (
        <p class="muted">{failed ? "No failures in the last 14 days." : "No runs yet."}</p>
      )}
      <p class="pager row">
        {first ? null : <a href={failed ? `${here}?show=failed` : here}>Newest</a>}
        {page.next ? <a href={`${here}?${older}`}>Older</a> : null}
      </p>
    </>
  );
};
