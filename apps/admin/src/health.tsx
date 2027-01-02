/**
 * The Health page (milestone 21, criteria 2 and 5; decision 1079): what the keeper finds wrong now,
 * the errors nobody caught, and the backups with their restore tests. An error is shown by where
 * it happened and its class: its own words can quote a library, so they are kept nowhere.
 */
import type {
  AppFaultKind,
  DeadLetters,
  Failed,
  JobName,
  KeeperHealth,
  KeptRestore,
  Trouble,
} from "@library/schema";
import { isRunFault, type RunFault } from "@library/schema/logs";
import type { FC } from "hono/jsx";
import { size } from "./format";
import { Drawn, When } from "./layout";
import { Sure } from "./sure";
import { JOBS, RUNS } from "./words";

const WHOLE = new Intl.NumberFormat("en-IE", { maximumFractionDigits: 0 });

/** What the keeper found, in the words of this page and the Overview. */
export const TROUBLES: Record<Trouble["what"], string> = {
  database: "The library's database does not answer the keeper.",
  schedule: "The scheduled steps have stopped: none has started for 45 minutes.",
  step: "A scheduled step keeps failing, or does not get its turn",
  backup: "There is no good backup of the last 36 hours.",
  "restore-test": "No restore test has passed in the last nine days.",
  letters: "Some work failed for a whole day and waits for you, under “Work that failed”.",
  saves:
    "At least one save failed in the last 24 hours through a fault of ours: see “stage” in the errors.",
  runs: "At least five runs of the Librarian or the Publicist failed in the last 24 hours through a fault of ours: see “run” in the errors.",
  "made-feeds":
    "A feed made from a page has failed for a week: see Feeds. Correct its recipe, pause it or delete it.",
  stores:
    "Members' stores failed at their own scheduled work again and again in the last 24 hours, or one stopped trying: see “store” in the errors.",
  errors: "There were 25 errors or more within an hour, in the last 24 hours.",
  files:
    "A backup found files gone that a library still needs. Run “Back up or restore” with “files” within 28 days of that night.",
  "data-request": "A request about personal data waits for an answer",
  "shared-page": "A page shared to have a problem looked at has waited three days to be opened",
  "invite-request": "A request for an invitation has waited a week for an answer",
};
/** Where what waits for the admin is answered. */
const ANSWERED_AT: Partial<Record<Trouble["what"], { page: string; href: string }>> = {
  "data-request": { page: "Data requests", href: "/data-requests" },
  "shared-page": { page: "Reports", href: "/reports" },
  "invite-request": { page: "Requests", href: "/requests" },
};
const RESTORES: Record<KeptRestore["kind"], string> = {
  test: "Restore test",
  member: "One member",
  database: "Everything",
  files: "Missing files",
  register: "Which libraries live in stores",
};

const Outcome: FC<{ run: { finishedAt: number | null; error: string | null } }> = ({ run }) =>
  run.error ? (
    <>
      <span class="chip failed">Failed</span>
      <div class="muted">{run.error}</div>
    </>
  ) : run.finishedAt === null ? (
    <span class="chip">Running</span>
  ) : (
    <span class="chip ok">Good</span>
  );

/** Why a run failed, by the agent runtime's own name for it (`RUN_FAULTS`). */
const RUN_FAULT_WORDS: Record<RunFault, string> = {
  model_error: "The model gave an error",
  no_model: "No such model is set up",
  interrupted: "Stopped halfway, again and again",
  restart_limit: "Stopped halfway, again and again",
  faulted: "Broke off",
  no_answer: "Ended without an answer",
};

/** Where a fault was met, in words when it is a run of an agent role. */
export function placeInWords(place: string): string {
  const run = place.match(/^run ([a-z]+)$/)?.[1];
  return run && RUNS[run] ? `${place}: ${RUNS[run]}` : place;
}

const kindInWords = ({ worker, place, kind }: KeeperHealth["faults"][number]): string => {
  if (worker === "iphone") return APP_KINDS[kind] ?? kind;
  return place.startsWith("run ") && isRunFault(kind) ? RUN_FAULT_WORDS[kind] : kind;
};

/** The queue's messages by what they were to do, as `again.ts` keeps them. */
const LETTERS: Record<string, string> = {
  snapshot: "Fetching a page or a file",
  extract: "Reading a page",
  transcribe: "Making a transcript",
  media: "Making a transcript of something in a page",
  visual: "Looking at a video",
  picture: "Describing a picture in a page",
  enrich: "Writing a summary",
  connect: "Linking a highlight",
  index: "Making a note findable",
  ground: "Checking a pitch",
  check: "Reading a feed",
  reembed: "Making the search index again",
  move: "Moving a library into its own store",
  job: "A background job you asked for",
};

const Letters: FC<{ letters: DeadLetters[]; error?: string | undefined }> = ({
  letters,
  error,
}) => (
  <>
    <h2 id="letters">Work that failed</h2>
    {error ? (
      <p class="error" role="alert">
        {error}
      </p>
    ) : null}
    {letters.length === 0 ? (
      <p class="muted">None.</p>
    ) : (
      <>
        <p class="muted">
          Each is tried again one, six and twenty-four hours after it failed, and then waits for
          you. Delete takes only what waits. All are deleted after 30 days. Whose they are is not
          shown.
        </p>
        <section class="table-wrap" aria-label="Work that failed" tabindex={0}>
          <table class="stacked">
            <thead>
              <tr>
                <th scope="col">Work</th>
                <th scope="col" class="num">
                  Kept
                </th>
                <th scope="col" class="num">
                  Waiting for you
                </th>
                <th scope="col">Oldest</th>
                <th scope="col">What to do</th>
                <th scope="col">Give up</th>
              </tr>
            </thead>
            <tbody>
              {letters.map((letter) => {
                const work = LETTERS[letter.kind] ?? letter.kind;
                const path = `/letters/${encodeURIComponent(letter.kind)}`;
                return (
                  <tr>
                    <td>{work}</td>
                    <td class="num" data-label="Kept">
                      {WHOLE.format(letter.count)}
                    </td>
                    <td class="num" data-label="Waiting for you">
                      {WHOLE.format(letter.stuck)}
                    </td>
                    <td data-label="Oldest">
                      <When at={letter.oldest} />
                    </td>
                    <td class="actions-cell">
                      <form method="post" action={`${path}/resend`}>
                        <button type="submit" aria-label={`Send again: ${work}`}>
                          Send again
                        </button>
                      </form>
                    </td>
                    <td class="actions-cell">
                      {letter.stuck > 0 ? (
                        <details class="set">
                          <summary aria-label={`Delete what waits for you: ${work}`}>
                            Delete…
                          </summary>
                          <form method="post" action={`${path}/drop`}>
                            <Sure>
                              Delete{" "}
                              {letter.stuck === 1
                                ? "this one"
                                : `these ${WHOLE.format(letter.stuck)}`}{" "}
                              for good: the work is never done
                            </Sure>
                            <button
                              type="submit"
                              class="danger"
                              aria-label={`Delete for good: ${work}`}
                            >
                              Delete for good
                            </button>
                          </form>
                        </details>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      </>
    )}
  </>
);

/** What went wrong in the iPhone app (`APP_FAULTS` in packages/schema). */
const APP_KINDS: Record<string, string> = {
  answer: "An answer it could not read",
  text: "A text that stayed blank",
  library: "The library on the phone was not opened",
  change: "A change that was refused",
  share: "A share that failed",
  crash: "A crash",
  hang: "It hung",
} satisfies Record<AppFaultKind, string>;

const DASHBOARD = "https://dash.cloudflare.com/?to=/:account";

/** Where Cloudflare shows the rest, which the portal does not repeat (decision 1270). */
const InCloudflare: FC<{ environment: string }> = ({ environment }) => {
  const api = `${DASHBOARD}/workers/services/view/library-api-${environment}/production`;
  return (
    <>
      <h2>More in Cloudflare</h2>
      <p class="muted">These open Cloudflare’s dashboard, which keeps seven days.</p>
      <ul>
        <li>
          <a href={`${api}/issues?status=active`}>Issues of the API</a>: errors that are alike in
          one entry, with what led to each.
        </li>
        <li>
          <a href={`${api}/metrics`}>Metrics of the API</a>: how many requests, how many failed and
          how long they took.
        </li>
        <li>
          <a href={`${DASHBOARD}/workers-and-pages/observability/`}>Logs of every Worker</a>: search
          them, or draw a chart, such as the slowest routes.
        </li>
      </ul>
    </>
  );
};

export const HealthPage: FC<{
  health: KeeperHealth | Failed;
  letters: DeadLetters[];
  error?: string | undefined;
  environment: string;
}> = ({ health, letters, error, environment }) =>
  "error" in health ? (
    <>
      <h1>Health</h1>
      <p class="error" role="alert">
        {health.error}
      </p>
      <InCloudflare environment={environment} />
      <Letters letters={letters} error={error} />
    </>
  ) : (
    <Known health={health} letters={letters} error={error} environment={environment} />
  );

const Known: FC<{
  health: KeeperHealth;
  letters: DeadLetters[];
  error?: string | undefined;
  environment: string;
}> = ({ health, letters, error, environment }) => (
  <>
    <header class="head">
      <div>
        <h1>Health</h1>
        <p class="lede">
          What the keeper sees of the app: errors nobody caught, the backup of every night, and the
          test of every Sunday that puts the newest one back into an empty database. Each thing that
          is wrong also has an issue on GitHub with the label “alert” until it is well again.
        </p>
        <Drawn />
      </div>
    </header>
    {health.troubles.length === 0 ? (
      <p>
        <span class="chip ok">All is well</span>
      </p>
    ) : (
      <section class="notice" aria-label="Wrong now">
        <ul>
          {health.troubles.map(({ what, step }) => (
            <li>
              {TROUBLES[what]}
              {ANSWERED_AT[what] ? (
                <>
                  : <a href={ANSWERED_AT[what].href}>{ANSWERED_AT[what].page}</a>.
                </>
              ) : null}
              {what === "step" ? (
                <>
                  : <a href="/jobs">{JOBS[step as JobName]?.name ?? step}</a>.
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    )}

    <h2>Errors in the last seven days</h2>
    {health.faults.length === 0 ? (
      <p class="muted">None.</p>
    ) : (
      <section class="table-wrap" aria-label="Errors" tabindex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Where</th>
              <th scope="col">Error</th>
              <th scope="col" class="num">
                24 hours
              </th>
              <th scope="col" class="num">
                7 days
              </th>
              <th scope="col">Last</th>
            </tr>
          </thead>
          <tbody>
            {health.faults.map((fault) => (
              <tr>
                <td class="shared-page">
                  {fault.worker}
                  <div class="muted">{placeInWords(fault.place)}</div>
                </td>
                <td class="shared-page">
                  {kindInWords(fault)}
                  <div class="muted">{fault.frame}</div>
                </td>
                <td class="num">{WHOLE.format(fault.today)}</td>
                <td class="num">{WHOLE.format(fault.count)}</td>
                <td>
                  <When at={fault.lastAt} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    )}

    <InCloudflare environment={environment} />

    <Letters letters={letters} error={error} />

    <h2>Backups</h2>
    {health.backups.length === 0 ? (
      <p class="muted">None has been made yet.</p>
    ) : (
      <section class="table-wrap" aria-label="Backups" tabindex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Began</th>
              <th scope="col">Outcome</th>
              <th scope="col" class="num">
                Rows
              </th>
              <th scope="col" class="num">
                Size
              </th>
              <th scope="col" class="num">
                New files
              </th>
              <th scope="col" class="num">
                Files gone
              </th>
            </tr>
          </thead>
          <tbody>
            {health.backups.map((backup) => (
              <tr>
                <td>
                  <When at={backup.startedAt} />
                </td>
                <td>
                  <Outcome run={backup} />
                </td>
                <td class="num">{WHOLE.format(backup.rows)}</td>
                <td class="num">{size(backup.bytes)}</td>
                <td class="num">
                  {WHOLE.format(backup.files)}
                  {backup.files ? <div class="muted">{size(backup.filesBytes)}</div> : null}
                </td>
                <td class="num">
                  {WHOLE.format(backup.filesGone)}
                  {backup.filesLost ? (
                    <div>
                      <span class="chip failed">{WHOLE.format(backup.filesLost)} lost</span>
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    )}

    <h2>Restores</h2>
    {health.restores.length === 0 ? (
      <p class="muted">None has run yet.</p>
    ) : (
      <section class="table-wrap" aria-label="Restores" tabindex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Began</th>
              <th scope="col">What</th>
              <th scope="col">Outcome</th>
              <th scope="col" class="num">
                Rows
              </th>
              <th scope="col" class="num">
                Left out
              </th>
            </tr>
          </thead>
          <tbody>
            {health.restores.map((restore) => (
              <tr>
                <td>
                  <When at={restore.startedAt} />
                </td>
                <td>
                  {RESTORES[restore.kind]}
                  <div class="muted">{restore.backup ? `from ${restore.backup}` : ""}</div>
                </td>
                <td>
                  <Outcome run={restore} />
                </td>
                <td class="num">{WHOLE.format(restore.rows)}</td>
                <td class="num">{WHOLE.format(restore.skipped)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    )}
  </>
);
