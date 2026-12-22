/**
 * The Health page (milestone 21, criteria 2 and 5; decision 1079): what the keeper finds wrong now,
 * the errors nobody caught, and the backups with their restore tests. An error is shown by where
 * it happened and its class: its own words can quote a library, so they are kept nowhere.
 */
import type { JobName, KeeperHealth, KeptRestore, Trouble } from "@library/schema";
import type { FC } from "hono/jsx";
import { size } from "./format";
import { When } from "./pages";
import { JOBS } from "./words";

const WHOLE = new Intl.NumberFormat("en-IE", { maximumFractionDigits: 0 });

const TROUBLES: Record<Trouble["what"], string> = {
  database: "The library's database does not answer the keeper.",
  schedule: "The scheduled steps have stopped: none has started for 45 minutes.",
  step: "A scheduled step has failed three times in a row",
  backup: "There is no good backup of the last 36 hours.",
  "restore-test": "No restore test has passed in the last nine days.",
  errors: "There were 25 errors or more within the last hour.",
};
const RESTORES: Record<KeptRestore["kind"], string> = {
  test: "Restore test",
  member: "One member",
  database: "Everything",
  files: "Missing files",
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

export const HealthPage: FC<{ health: KeeperHealth }> = ({ health }) => (
  <>
    <header class="head">
      <div>
        <h1>Health</h1>
        <p class="lede">
          What the keeper sees of the app: errors nobody caught, the backup of every night, and the
          test of every Sunday that puts the newest one back into an empty database. Each thing that
          is wrong also has an issue on GitHub with the label “alert” until it is well again.
        </p>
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
                  <div class="muted">{fault.place}</div>
                </td>
                <td class="shared-page">
                  {fault.kind}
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
