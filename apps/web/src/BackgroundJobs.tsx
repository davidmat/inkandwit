/**
 * Background jobs on the admin page (decision 370): every step of the API's 15-minute schedule,
 * with its last run and "Run now". A run is queued and done by the API's queue consumer, so the
 * section looks again every few seconds until it has finished. Only one run a job is let through
 * at a time, and every job is safe to run twice.
 */
import type { JobName, JobRun, JobState } from "@library/schema";
import { useCallback, useEffect, useState } from "react";
import type { Api } from "./api";
import { ago } from "./when";

/** What each job is called on the page, what it does, and how its counts read. */
export const JOBS: Record<
  JobName,
  { name: string; does: string; counts: Record<string, [one: string, many: string]> }
> = {
  stalled: {
    name: "Stalled saves",
    does: "Queues again the steps of a save (snapshot, transcript, summary…) that have stopped moving for 20 minutes, gives up on one that has failed six times, and starts again a re-embedding of the library that has stopped moving. A summary or a transcript that waits because its account is past twice its allowance is left waiting, and queued once it may be made. Once page rendering is on again, tries the pages saved while it was off, a few a run.",
    counts: {
      requeued: ["step queued again", "steps queued again"],
      failed: ["step given up", "steps given up"],
      reembeds: ["re-embedding started again", "re-embeddings started again"],
      retried: ["failed page tried again", "failed pages tried again"],
      reread: ["page read again in a browser", "pages read again in a browser"],
    },
  },
  periodicals: {
    name: "Periodicals",
    does: "Checks the sources that are due and lets unsaved entries expire after 30 days. Run now checks every source not checked in the last 5 minutes.",
    counts: {
      queued: ["source checked", "sources checked"],
      expired: ["entry expired", "entries expired"],
    },
  },
  librarian: {
    name: "The Librarian",
    does: "The daily review, the weekly look on the web for Acquisitions, and an hourly read of new Periodicals entries. Run now runs them for every account; each still happens once a day, week or hour.",
    counts: { reviews: ["review", "reviews"], readings: ["reading", "readings"] },
  },
  publicist: {
    name: "The Publicist",
    does: "Looks for pitches once a day, and checks again pitches whose grounding check did not finish. Run now looks for every account; still once a day.",
    counts: { pitchRuns: ["pitch run", "pitch runs"], rechecks: ["check redone", "checks redone"] },
  },
  encyclopedia: {
    name: "The Encyclopedia",
    does: "Writes source pages, compiles new material once it has settled for 10 minutes, and tends the pages once a day. Run now compiles without waiting.",
    counts: {
      sources: ["source page", "source pages"],
      compiles: ["compile", "compiles"],
      upkeeps: ["upkeep", "upkeeps"],
    },
  },
  bulletin: {
    name: "Bulletin and Chat",
    does: "Fades Bulletin cards left untouched for 7 days, puts the day's housekeeping on its changes card, and removes Chat messages older than 7 days.",
    counts: {
      faded: ["card faded", "cards faded"],
      reported: ["changes card", "changes cards"],
      pruned: ["message removed", "messages removed"],
    },
  },
  summaries: {
    name: "Summaries",
    does: "Rewrites the summaries an older prompt wrote, a dozen items at a time, as a short English gist and key points. Tags, Topics and triage stay as they are. Stops for an account at its allowance.",
    counts: {
      rewritten: ["summary rewritten", "summaries rewritten"],
      left: ["still to rewrite", "still to rewrite"],
      failed: ["rewrite failed", "rewrites failed"],
      refused: ["account at its allowance", "accounts at their allowance"],
    },
  },
  push: {
    name: "Push notifications",
    does: "Sends each member with pushes on at most one a day, for a Bulletin card newer than the last one, never between 22:00 and 08:00 on the device's clock. Removes devices the push service no longer knows.",
    counts: {
      sent: ["push sent", "pushes sent"],
      gone: ["device removed", "devices removed"],
    },
  },
  "x-compliance": {
    name: "X compliance",
    does: "Every six hours, asks X which of the posts read through the X API were deleted, made private, or its account deactivated or suspended, and removes those copies, as X's terms ask. A post X reports as edited is read again, once, and the items made from it are captured again. Off when no X API token is set.",
    counts: {
      started: ["check started", "checks started"],
      posts: ["post sent to X", "posts sent to X"],
      captures: ["capture removed", "captures removed"],
      items: ["item emptied", "items emptied"],
      failed: ["check failed at X", "checks failed at X"],
      edits: ["post reported as edited", "posts reported as edited"],
      edited: ["edited post read again", "edited posts read again"],
      recaptured: ["item captured again", "items captured again"],
    },
  },
  storage: {
    name: "Stored files",
    does: "Measures what each account keeps in files, once a day, by listing the files themselves: saved copies, uploads, recordings, captures. The portal's Fair use page shows the sum against the limit set there. An account with many files takes more than one run. Run now measures again whatever the day.",
    counts: {
      measured: ["account measured", "accounts measured"],
      unfinished: ["account still being measured", "accounts still being measured"],
      waiting: ["account waiting for the next run", "accounts waiting for the next run"],
      files: ["file counted", "files counted"],
    },
  },
  statistics: {
    name: "Statistics",
    does: "Counts the day so far for the admin portal's Statistics page, about once an hour, and closes each day half an hour after it ends. A closed day is never counted again, so its totals stay when an account is removed. Run now counts today at once.",
    counts: {
      days: ["day counted", "days counted"],
      closed: ["day closed", "days closed"],
    },
  },
  retention: {
    name: "Retention",
    does: "Deletes what is past the time it is kept: what a member deleted 30 days ago, with its words in every log, its file and its vector; expired sessions and sign-ins; behaviour events after 180 days; activity, closed cards and earlier versions of a page after a year; the ledger after 400 days; and X posts no library holds any more. A lot to delete takes more than one run. Run now deletes nothing sooner.",
    counts: {
      leftovers: [
        "leftover of signing in or syncing deleted",
        "leftovers of signing in or syncing deleted",
      ],
      history: ["old record deleted", "old records deleted"],
      erased: ["deleted thing erased", "deleted things erased"],
      files: ["file deleted", "files deleted"],
      posts: ["kept X post deleted", "kept X posts deleted"],
    },
  },
  removals: {
    name: "Account removals",
    does: "Deletes what is past its day: the accounts whose 30 days to undo have passed (every row, stored file, vector and the Librarian's own state), requests for an invitation that waited 90 days, invites nobody used, 30 days after they expired or were withdrawn, links back into an account, a day after they were made, round trips to Google that were given up, and reports of a problem whose page is no longer shared (stopped by its member, or 30 days old). A large library takes more than one run. Run now deletes nothing sooner.",
    counts: {
      removed: ["account deleted", "accounts deleted"],
      unfinished: ["account still being deleted", "accounts still being deleted"],
      rows: ["row deleted", "rows deleted"],
      files: ["file deleted", "files deleted"],
      vectors: ["vector deleted", "vectors deleted"],
      requests: ["request for an invitation deleted", "requests for an invitation deleted"],
      invites: ["unused invite deleted", "unused invites deleted"],
      links: ["link back into an account deleted", "links back into an account deleted"],
      trips: ["round trip to Google forgotten", "round trips to Google forgotten"],
      reports: ["report of a problem deleted", "reports of a problem deleted"],
    },
  },
};

/** "3 sources checked, nothing expired": what a run did, in words. */
export function describeResult(job: JobName, result: Record<string, number> | null): string {
  if (!result) return "";
  const labels = JOBS[job].counts;
  const parts = Object.entries(result)
    .filter(([key, n]) => n > 0 && labels[key])
    .map(([key, n]) => `${n} ${(labels[key] as [string, string])[n === 1 ? 0 : 1]}`);
  return parts.length ? parts.join(", ") : "nothing was due";
}

function lastRun(job: JobName, run: JobRun | null): string {
  if (!run) return "Not run yet.";
  const who = run.trigger === "cron" ? "on schedule" : `by ${run.by ?? "an admin"}`;
  const at = ago(run.finishedAt ?? run.queuedAt);
  if (run.status === "failed") return `Failed ${at}, ${who}: ${run.error ?? "no reason given"}.`;
  return `Ran ${at}, ${who}: ${describeResult(job, run.result)}.`;
}

function JobRow({ state, onRun }: { state: JobState; onRun: (job: JobName) => Promise<void> }) {
  const job = JOBS[state.job];
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const active = state.active;
  const label = asking
    ? "Starting…"
    : active?.status === "running"
      ? "Running…"
      : active
        ? "Queued…"
        : "Run now";
  return (
    <li className="job-row" aria-label={job.name}>
      <div className="grow">
        <h3>{job.name}</h3>
        <p className="muted job-does">{job.does}</p>
        <p
          className={state.last?.status === "failed" ? "job-last failed" : "job-last"}
          data-testid={`job-last-${state.job}`}
        >
          {lastRun(state.job, state.last)}
        </p>
        {error ? <p role="alert">{error}</p> : null}
      </div>
      <button
        type="button"
        disabled={asking || active !== null}
        aria-busy={active !== null}
        onClick={() => {
          setAsking(true);
          setError(null);
          onRun(state.job)
            .catch((e: Error) => setError(e.message))
            .finally(() => setAsking(false));
        }}
      >
        {label}
      </button>
    </li>
  );
}

export function BackgroundJobs({ api }: { api: Api }) {
  const [jobs, setJobs] = useState<JobState[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      api
        .jobs()
        .then((list) => {
          setJobs(list.jobs);
          setError(null);
        })
        .catch((e: Error) => setError(e.message)),
    [api],
  );
  useEffect(() => {
    void load();
  }, [load]);
  // While a run is queued or running, look again until it has finished.
  const busy = jobs?.some((j) => j.active !== null) ?? false;
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void load(), 3_000);
    return () => clearInterval(timer);
  }, [busy, load]);

  async function run(job: JobName) {
    try {
      await api.runJob(job);
    } finally {
      await load();
    }
  }

  return (
    <section aria-label="Background jobs" className="settings-section">
      <h2>Background jobs</h2>
      <p className="muted">
        <small>
          The schedule runs these every 15 minutes, for every account. Run now does the same work at
          once; running one twice does no harm.
        </small>
      </p>
      {error ? <p role="alert">{error}</p> : null}
      {jobs ? (
        <ul className="job-rows">
          {jobs.map((state) => (
            <JobRow key={state.job} state={state} onRun={run} />
          ))}
        </ul>
      ) : error ? null : (
        <p className="muted">Loading…</p>
      )}
    </section>
  );
}
