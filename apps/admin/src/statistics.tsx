/**
 * The Statistics page (milestone 19, criterion 18; decision 843): counts, sums and durations from
 * the daily roll-up, over every account together. The headline figures are tiles with one line a
 * day, each group is a table, and the days themselves are a table at the end, which is also what
 * the lines draw. Nothing here names a member or holds a word from a library.
 */
import {
  AI_WORKLOADS,
  FAILURE_KINDS,
  INTEGRATIONS,
  type Integration,
  integrationFigures,
  JOB_NAMES,
  type PortalStatistics,
  STAT_PERIODS,
  STAT_STAGES,
  STAT_UPKEEP,
} from "@library/schema";
import type { Child, FC } from "hono/jsx";
import { EUROS, When } from "./pages";
import { FAILURES, FEATURES, INTEGRATION_WORDS, JOBS, RUNS, STAGES } from "./words";

type Stats = PortalStatistics;

const WHOLE = new Intl.NumberFormat("en-IE", { maximumFractionDigits: 0 });
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const count = (value: number) => WHOLE.format(Math.round(value));
const plural = (value: number, one: string, many: string) => (value === 1 ? one : many);

/** An amount the ledger holds in millionths of a euro. */
function euros(micro: number): string {
  const eur = micro / 1_000_000;
  return eur > 0 && eur < 0.005 ? "under €0.01" : EUROS.format(eur);
}

/** A length of time, in the two largest units that say something. */
export function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "–";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 9950) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) {
    const rest = seconds % 60;
    return rest ? `${Math.floor(seconds / 60)} min ${rest} s` : `${seconds / 60} min`;
  }
  const minutes = Math.round(seconds / 60);
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`;
}

/** A size of stored files. */
export function size(bytes: number): string {
  const units = ["bytes", "kB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${unit && value < 100 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);
/** A figure's value on each day shown: zero where nothing was counted. */
const of = (stats: Stats, name: string): number[] => stats.figures[name] ?? stats.days.map(() => 0);
const total = (stats: Stats, name: string) => sum(of(stats, name));
/** Several figures added up, day by day. */
const together = (stats: Stats, names: string[]): number[] =>
  stats.days.map((_, day) => sum(names.map((name) => stats.figures[name]?.[day] ?? 0)));
/** What there is now: a figure's last count. */
const latest = (stats: Stats, name: string): number =>
  of(stats, name).reduce((now, value) => value || now, 0);
/** The names of the figures counted in the period that begin with `prefix` and have two parts. */
const family = (stats: Stats, prefix: string): string[] =>
  Object.keys(stats.figures).filter(
    (name) => name.startsWith(prefix) && !name.slice(prefix.length).includes("."),
  );
/** A day is counted once it has its count of members: there is always one, the admin. */
const counted = (stats: Stats, day: number) => (stats.figures.members?.[day] ?? 0) > 0;

const SPENT = [...AI_WORKLOADS, "x", "other"];
/**
 * What the app read from X by itself, to bring an old Article up to date: no member's save caused
 * it, so the ledger has no row for it and it is counted beside the workloads (decision 841).
 */
const UPKEEP = STAT_UPKEEP;
const workloadName = (workload: string) =>
  workload === "x"
    ? "Posts read from X"
    : (FEATURES[workload as keyof typeof FEATURES]?.name ?? "Other");

/** The box the line is worked out in. The tile stretches it to its own width. */
const SPARK = { width: 288, height: 48, pad: 6 };

/**
 * One value a day as a line, today's as a dot at its end. The line starts from zero, so its
 * height says how much. Each day is a column to point at, which tells its value; the same numbers
 * are in the table of days. The drawing is stretched to its tile, so the dot is a line of no
 * length with a round end: a stroke keeps its width when the box is stretched, a circle would not.
 */
const Spark: FC<{
  stats: Stats;
  values: number[];
  what: string;
  say?: (value: number) => string;
}> = ({ stats, values, what, say = count }) => {
  const { width, height, pad } = SPARK;
  const top = Math.max(1, ...values);
  const step = values.length > 1 ? (width - 2 * pad) / (values.length - 1) : 0;
  const x = (day: number) => pad + day * step;
  const y = (value: number) => height - pad - (value / top) * (height - 2 * pad);
  const last = values.length - 1;
  const day = (index: number) => DAY.format(stats.days[index] ?? 0);
  const label = `${what}, a day, ${day(0)} to ${day(last)}: from ${say(Math.min(...values))} to ${say(Math.max(...values))}, today ${say(values[last] ?? 0)} so far.`;
  const now = { x1: x(last).toFixed(1), y1: y(values[last] ?? 0).toFixed(1) };
  return (
    <svg
      class="spark"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      <polyline
        class="spark-line"
        points={values.map((value, i) => `${x(i).toFixed(1)},${y(value).toFixed(1)}`).join(" ")}
      />
      <line class="spark-ring" {...now} x2={now.x1} y2={now.y1} />
      <line class="spark-now" {...now} x2={now.x1} y2={now.y1} />
      {values.map((value, i) => (
        <rect
          class="spark-day"
          x={Math.max(0, x(i) - step / 2).toFixed(1)}
          y="0"
          width={Math.max(2, step).toFixed(1)}
          height={height}
        >
          <title>
            {day(i)}: {say(value)}
            {i === last ? " so far" : ""}
          </title>
        </rect>
      ))}
    </svg>
  );
};

const Tile: FC<{ value: string; children?: Child }> = ({ value, children }) => (
  <div class="card stat">
    <b>{value}</b>
    {children}
  </div>
);

/** A table of figures: what was counted, and its number. */
const Figures: FC<{
  label: string;
  what: string;
  head: string;
  rows: [name: string, value: string][];
}> = ({ label, what, head, rows }) => (
  <section class="table-wrap" aria-label={label} tabindex={0}>
    <table>
      <thead>
        <tr>
          <th scope="col">{what}</th>
          <th scope="col" class="num">
            {head}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, value]) => (
          <tr>
            <th scope="row">{name}</th>
            <td class="num">{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </section>
);

export const StatisticsPage: FC<{ statistics: Stats; days: number }> = ({
  statistics: stats,
  days,
}) => {
  const period = `In these ${days} days`;
  const last = stats.days.length - 1;
  const ended = STAT_STAGES.flatMap((stage) => [
    `pipeline.${stage}.done`,
    `pipeline.${stage}.failed`,
  ]);
  const failed = STAT_STAGES.map((stage) => `pipeline.${stage}.failed`);
  const runKinds = family(stats, "runs.").sort((a, b) => total(stats, b) - total(stats, a));
  const runs = sum(runKinds.map((name) => total(stats, name)));
  const spend = [...SPENT.map((workload) => `spend.${workload}`), UPKEEP.spend];
  const calls = [...SPENT.map((workload) => `calls.${workload}`), UPKEEP.reads];
  // Every post X returned: to a member's save, and to the app's own reading.
  const posts = total(stats, "x.posts") + total(stats, UPKEEP.posts);
  const sound = total(stats, "transcribe.seconds");
  // What came back from each outside service, and what was booked for it.
  const back: Record<Integration, string> = {
    x: `${count(posts)} ${plural(posts, "post", "posts")}`,
    websearch: "–",
    rendering: "–",
    transcripts: sound ? `${duration(sound * 1000)} of sound` : "–",
  };
  const spent: Record<Integration, number | null> = {
    x: total(stats, "spend.x") + total(stats, UPKEEP.spend),
    websearch: total(stats, "spend.websearch"),
    // Billed to the Cloudflare account by browser time: nothing is booked for it here.
    rendering: null,
    transcripts: total(stats, "spend.transcribe") + total(stats, "spend.watch"),
  };
  // A member's use of a day cannot be added over days: the same member is in each.
  const active = of(stats, "members.active").filter((_, day) => day < last && counted(stats, day));
  const failures = FAILURE_KINDS.filter((kind) => total(stats, `failures.${kind}`) > 0);

  return (
    <>
      <header class="head">
        <div>
          <h1>Statistics</h1>
          <p class="lede">
            Counts, sums and durations over every account together, a day at a time. Nothing here
            names a member or says what anyone saved, read or asked.
          </p>
        </div>
        <nav class="actions" aria-label="Period">
          {STAT_PERIODS.map((span) => (
            <a
              class="button"
              href={`/statistics?days=${span}`}
              aria-current={span === days ? "true" : undefined}
            >
              {span} days
            </a>
          ))}
        </nav>
      </header>
      {stats.rolledAt === null ? (
        <p class="notice">
          Nothing has been counted yet. The Statistics step of the schedule counts within a quarter
          of an hour, or at once with Run now under <a href="/jobs">Background jobs</a>.
        </p>
      ) : (
        <>
          <p class="muted">
            A day is a day in UTC. Today is counted about once an hour, last at{" "}
            <When at={stats.rolledAt} />, and a day's figures are final half an hour after it ends:
            they stay as they were when an account is deleted later. Each line below is one value a
            day from {DAY.format(stats.days[0] ?? 0)} to today, and its dot is today so far.
          </p>
          <div class="grid tiles">
            <Tile value={count(latest(stats, "members"))}>
              {plural(latest(stats, "members"), "member", "members")} now,{" "}
              {count(total(stats, "members.joined"))} joined in these {days} days
              <Spark stats={stats} values={of(stats, "members")} what="Members" />
            </Tile>
            <Tile value={active.length ? (sum(active) / active.length).toFixed(1) : "–"}>
              members used their library on an average day
              <Spark
                stats={stats}
                values={of(stats, "members.active")}
                what="Members who used their library"
              />
            </Tile>
            <Tile value={count(total(stats, "items.saved"))}>
              {plural(total(stats, "items.saved"), "item", "items")} saved, of{" "}
              {count(latest(stats, "items"))} kept in every library together
              <Spark stats={stats} values={of(stats, "items.saved")} what="Items saved" />
            </Tile>
            <Tile value={euros(sum(spend.map((name) => total(stats, name))))}>
              spent on model calls and posts read from X
              <Spark stats={stats} values={together(stats, spend)} what="Spent" say={euros} />
            </Tile>
            <Tile value={count(runs)}>
              {plural(runs, "run", "runs")} of the Librarian and the Publicist,{" "}
              {count(total(stats, "runs.all.failed"))} of them failed
              <Spark stats={stats} values={together(stats, runKinds)} what="Runs" />
            </Tile>
            <Tile value={count(sum(failed.map((name) => total(stats, name))))}>
              of {count(sum(ended.map((name) => total(stats, name))))} stages of the pipeline failed
              <Spark stats={stats} values={together(stats, failed)} what="Stages failed" />
            </Tile>
          </div>

          <section aria-labelledby="members">
            <h2 id="members">Members</h2>
            <Figures
              label="Figures on members"
              what="Members"
              head={period}
              rows={[
                ["Members now", count(latest(stats, "members"))],
                ["Joined", count(total(stats, "members.joined"))],
                ["Accounts deleted", count(total(stats, "members.removed"))],
                [
                  "Used their library, on an average day",
                  active.length ? (sum(active) / active.length).toFixed(1) : "–",
                ],
                ["Used their library, on the busiest day", count(Math.max(0, ...active))],
              ]}
            />
            <p class="muted">
              A member used their library on a day when they saved, opened, read on, highlighted,
              finished or archived something.
            </p>
          </section>

          <section aria-labelledby="libraries">
            <h2 id="libraries">Libraries</h2>
            <Figures
              label="Figures on libraries"
              what="Every library together"
              head={period}
              rows={[
                ["Items kept now", count(latest(stats, "items"))],
                ["Items saved", count(total(stats, "items.saved"))],
                ["Highlights made", count(total(stats, "highlights.made"))],
                ["Notes written", count(total(stats, "notes.written"))],
                ["Encyclopedia pages now", count(latest(stats, "pages"))],
                ["Page revisions written", count(total(stats, "pages.revised"))],
                ["Saved copies of pages now", size(latest(stats, "bytes"))],
                ["Cards posted to the Bulletin", count(total(stats, "cards.posted"))],
                ["Questions asked in Chat", count(total(stats, "chat.asked"))],
              ]}
            />
          </section>

          <section aria-labelledby="pipeline">
            <h2 id="pipeline">The pipeline</h2>
            <p class="muted">
              What happens to a save, stage by stage. The time is from the moment a stage was queued
              to the moment it was done, so it holds the wait as well as the work.
            </p>
            <section class="table-wrap" aria-label="Stages of the pipeline" tabindex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Stage</th>
                    <th scope="col" class="num">
                      Done
                    </th>
                    <th scope="col" class="num">
                      Failed
                    </th>
                    <th scope="col" class="num">
                      Mean time
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {STAT_STAGES.map((stage) => (
                    <tr>
                      <th scope="row">
                        {STAGES[stage].name}
                        <div class="muted">{STAGES[stage].does}</div>
                      </th>
                      <td class="num">{count(total(stats, `pipeline.${stage}.done`))}</td>
                      <td class="num">{count(total(stats, `pipeline.${stage}.failed`))}</td>
                      <td class="num">
                        {duration(
                          total(stats, `pipeline.${stage}.ms`) /
                            total(stats, `pipeline.${stage}.timed`),
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <h3>Why stages failed</h3>
            {failures.length ? (
              <Figures
                label="Why stages failed"
                what="Kind of failure"
                head={period}
                rows={failures.map((kind) => [
                  FAILURES[kind],
                  count(total(stats, `failures.${kind}`)),
                ])}
              />
            ) : (
              <p class="muted">No stage failed in these days.</p>
            )}
            <p class="muted">
              A failure is shown by its kind only. Its own words can hold the address of a saved
              page, so they stay in the member's library.
            </p>
          </section>

          <section aria-labelledby="librarian">
            <h2 id="librarian">The Librarian</h2>
            <p>
              {count(runs)} {plural(runs, "run", "runs")} of the Librarian and the Publicist,{" "}
              {count(total(stats, "runs.all.failed"))} failed. A run took{" "}
              {duration(total(stats, "runs.all.ms") / runs)} on average and made{" "}
              {runs ? (total(stats, "runs.all.calls") / runs).toFixed(1) : "0"} model calls.
            </p>
            {runKinds.length ? (
              <Figures
                label="Runs by kind"
                what="Kind of run"
                head={period}
                rows={runKinds.map((name) => [
                  RUNS[name.slice("runs.".length)] ?? name.slice("runs.".length),
                  count(total(stats, name)),
                ])}
              />
            ) : null}
          </section>

          <section aria-labelledby="spend">
            <h2 id="spend">Spend</h2>
            <p class="muted">
              What was booked, by what it was for. What each member spent against their allowance is
              under <a href="/fair-use">Fair use</a>. An Article from X that the app brings up to
              date by itself is in no member's allowance, only in the month for everyone.
            </p>
            <section class="table-wrap" aria-label="Spend by workload" tabindex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">For</th>
                    <th scope="col" class="num">
                      Calls
                    </th>
                    <th scope="col" class="num">
                      Spent
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {SPENT.filter(
                    (workload) => workload !== "other" || total(stats, "calls.other") > 0,
                  ).map((workload) => (
                    <tr>
                      <th scope="row">{workloadName(workload)}</th>
                      <td class="num">{count(total(stats, `calls.${workload}`))}</td>
                      <td class="num">{euros(total(stats, `spend.${workload}`))}</td>
                    </tr>
                  ))}
                  <tr>
                    <th scope="row">Articles from X brought up to date</th>
                    <td class="num">{count(total(stats, UPKEEP.reads))}</td>
                    <td class="num">{euros(total(stats, UPKEEP.spend))}</td>
                  </tr>
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">Everything</th>
                    <td class="num">{count(sum(calls.map((name) => total(stats, name))))}</td>
                    <td class="num">{euros(sum(spend.map((name) => total(stats, name))))}</td>
                  </tr>
                </tfoot>
              </table>
            </section>
          </section>

          <section aria-labelledby="integrations">
            <h2 id="integrations">Integrations</h2>
            <section class="table-wrap" aria-label="Other services" tabindex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Service</th>
                    <th scope="col" class="num">
                      Calls
                    </th>
                    <th scope="col" class="num">
                      Failed
                    </th>
                    <th scope="col" class="num">
                      Average time
                    </th>
                    <th scope="col" class="num">
                      Came back
                    </th>
                    <th scope="col" class="num">
                      Spent
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {INTEGRATIONS.map((id) => {
                    const names = integrationFigures(id);
                    const made = total(stats, names.calls);
                    return (
                      <tr>
                        <th scope="row">
                          <a href={`/integrations#${id}`}>{INTEGRATION_WORDS[id].name}</a>
                        </th>
                        <td class="num">{count(made)}</td>
                        <td class="num">{count(total(stats, names.failed))}</td>
                        <td class="num">{made ? duration(total(stats, names.ms) / made) : "–"}</td>
                        <td class="num">{back[id]}</td>
                        <td class="num">{spent[id] === null ? "–" : euros(spent[id] ?? 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
            <p class="muted">
              A call is one request to the service: a read of X is a few. Calls, failures and times
              are counted by the integrations gateway as they happen; a day from before it shows
              none. Page rendering is billed to the Cloudflare account by browser time and is not
              booked here.
            </p>
          </section>

          <section aria-labelledby="jobs">
            <h2 id="jobs">Background jobs</h2>
            <section class="table-wrap" aria-label="Runs of the schedule" tabindex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Job</th>
                    <th scope="col" class="num">
                      Runs
                    </th>
                    <th scope="col" class="num">
                      Failed
                    </th>
                    <th scope="col" class="num">
                      Mean time
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {JOB_NAMES.map((job) => {
                    const ok = total(stats, `jobs.${job}.ok`);
                    const bad = total(stats, `jobs.${job}.failed`);
                    return (
                      <tr>
                        <th scope="row">{JOBS[job].name}</th>
                        <td class="num">{count(ok + bad)}</td>
                        <td class="num">{count(bad)}</td>
                        <td class="num">{duration(total(stats, `jobs.${job}.ms`) / (ok + bad))}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
            <p>
              <a href="/jobs">Each job's last run</a>
            </p>
          </section>

          <section aria-labelledby="days">
            <h2 id="days">Day by day</h2>
            <section class="table-wrap" aria-label="The figures of each day" tabindex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    <th scope="col" class="num">
                      Members
                    </th>
                    <th scope="col" class="num">
                      Used their library
                    </th>
                    <th scope="col" class="num">
                      Items saved
                    </th>
                    <th scope="col" class="num">
                      Stages done
                    </th>
                    <th scope="col" class="num">
                      Stages failed
                    </th>
                    <th scope="col" class="num">
                      Runs
                    </th>
                    <th scope="col" class="num">
                      Calls booked
                    </th>
                    <th scope="col" class="num">
                      Spent
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {stats.days
                    .map((at, day) => ({ at, day }))
                    .reverse()
                    .map(({ at, day }) => {
                      const on = (names: string[]) =>
                        sum(names.map((name) => stats.figures[name]?.[day] ?? 0));
                      return (
                        <tr>
                          <th scope="row">
                            <time datetime={new Date(at).toISOString().slice(0, 10)}>
                              {DAY.format(at)}
                            </time>
                            {day === last ? <span class="muted"> so far</span> : null}
                          </th>
                          {counted(stats, day) ? (
                            <>
                              <td class="num">{count(on(["members"]))}</td>
                              <td class="num">{count(on(["members.active"]))}</td>
                              <td class="num">{count(on(["items.saved"]))}</td>
                              <td class="num">
                                {count(on(STAT_STAGES.map((stage) => `pipeline.${stage}.done`)))}
                              </td>
                              <td class="num">{count(on(failed))}</td>
                              <td class="num">{count(on(runKinds))}</td>
                              <td class="num">{count(on(calls))}</td>
                              <td class="num">{euros(on(spend))}</td>
                            </>
                          ) : (
                            <td colspan={8} class="muted">
                              Not counted yet
                            </td>
                          )}
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </section>
          </section>
        </>
      )}
    </>
  );
};
