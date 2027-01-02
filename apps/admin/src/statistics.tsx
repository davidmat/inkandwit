/**
 * The Statistics page (milestone 19, criterion 18; decision 843): counts, sums and durations from
 * the daily roll-up, over every account together. The headline figures are tiles with one line a
 * day, each group is a table, and the days themselves are a table at the end, which is also what
 * the lines draw. Nothing here names a member or holds a word from a library.
 */
import {
  AI_WORKLOADS,
  APP_FIGURES,
  CAPACITY_DECIDE,
  CAPACITY_LIMITS,
  CAPACITY_NEAR,
  CAPACITY_TABLES,
  type CapacityTable,
  FAILURE_KINDS,
  GROUP_FIRSTS,
  GROUP_SMALLEST,
  GROUP_USES,
  type GroupFirst,
  type GroupUse,
  INTEGRATIONS,
  type Integration,
  integrationFigures,
  JOB_NAMES,
  type PortalGroup,
  type PortalGroups,
  type PortalStatistics,
  STAT_CAPACITY,
  STAT_PERIODS,
  STAT_STAGES,
  STAT_STORES,
  STAT_UPKEEP,
  tableFigures,
} from "@library/schema";
import type { Child, FC } from "hono/jsx";
import { versionName } from "./app-versions";
import { EUROS, size } from "./format";
import { When } from "./layout";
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
 * What the app did by itself, to bring an old Article from X up to date or to mend a made feed:
 * no member caused it, so the ledger has no row for it and it is counted beside the workloads (decision 841).
 */
const UPKEEP = STAT_UPKEEP;
const workloadName = (workload: string) =>
  workload === "x"
    ? "Posts read from X"
    : (FEATURES[workload as keyof typeof FEATURES]?.name ?? "Other");

/** The days of the period that are over and were counted: today is still being added to. */
const ended = (stats: Stats, values: number[]) =>
  values.filter((_, day) => day < stats.days.length - 1 && counted(stats, day));

/** The box the line is worked out in. The tile stretches it to its own width. */
const SPARK = { width: 288, height: 48, pad: 6 };

/**
 * One value a day as a line, today's as a dot at its end. The line starts from zero, so its
 * height says how much. Each day is a column to point at, which tells its value; the same numbers
 * are in the table of days. The drawing is stretched to its tile, so the dot is a line of no
 * length with a round end: a stroke keeps its width when the box is stretched, a circle would not.
 * Under it is its scale: the lowest and the highest day that is over.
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
  const whole = ended(stats, values);
  const now = { x1: x(last).toFixed(1), y1: y(values[last] ?? 0).toFixed(1) };
  return (
    <>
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
      {whole.length ? (
        <div class="muted range">
          <span>lowest {say(Math.min(...whole))}</span>
          <span>highest {say(Math.max(...whole))}</span>
        </div>
      ) : null}
    </>
  );
};

const Tile: FC<{ value: string; children?: Child }> = ({ value, children }) => (
  <div class="card stat">
    <b>{value}</b>
    {children}
  </div>
);

/**
 * A figure beside the same one of the period before (#766). Two that read the same are the same:
 * a change too small to show is none.
 */
const Against: FC<{ now: number; before: number | null; say?: (value: number) => string }> = ({
  now,
  before,
  say = count,
}) =>
  before === null ? null : (
    <div class="muted">
      {say(now) === say(before)
        ? "The same as before"
        : `${now > before ? "Up" : "Down"} from ${say(before)}`}
    </div>
  );

/** The headings of the page, which the line at its top leads to. */
const CONTENTS: [id: string, name: string][] = [
  ["comes-back", "Who comes back"],
  ["members", "Members"],
  ["iphone-app", "The iPhone app"],
  ["libraries", "Libraries"],
  ["pipeline", "The pipeline"],
  ["librarian", "The Librarian"],
  ["spend", "Spend"],
  ["integrations", "Integrations"],
  ["jobs", "Background jobs"],
  ["capacity", "Capacity"],
  ["days", "Day by day"],
];

/** The figures the headline tiles and the days add up, by what the page calls them. */
const FAILED = STAT_STAGES.map((stage) => `pipeline.${stage}.failed`);
const SPEND = [
  ...SPENT.map((workload) => `spend.${workload}`),
  UPKEEP.spend,
  UPKEEP.recipeSpend,
  UPKEEP.trialSpend,
];
const CALLS = [
  ...SPENT.map((workload) => `calls.${workload}`),
  UPKEEP.reads,
  UPKEEP.recipes,
  UPKEEP.trials,
];
const RUN_PREFIX = "runs.";
const isRun = (name: string) =>
  name.startsWith(RUN_PREFIX) && !name.slice(RUN_PREFIX.length).includes(".");

/** The columns of "Day by day", on the page and in its file. */
const COLUMNS: { name: string; of: (figure: string) => boolean; money?: true }[] = [
  { name: "Members", of: (figure) => figure === "members" },
  { name: "Used their library", of: (figure) => figure === "members.active" },
  { name: "Items saved", of: (figure) => figure === "items.saved" },
  {
    name: "Stages done",
    of: (figure) => STAT_STAGES.some((stage) => figure === `pipeline.${stage}.done`),
  },
  { name: "Stages failed", of: (figure) => FAILED.includes(figure) },
  { name: "Runs", of: isRun },
  { name: "Calls booked", of: (figure) => CALLS.includes(figure) },
  { name: "Spent", of: (figure) => SPEND.includes(figure), money: true },
];

/** The days of the period, newest first, with a value for each column; null when not counted. */
function dayRows(stats: Stats): { at: number; soFar: boolean; values: number[] | null }[] {
  const columns = COLUMNS.map((column) =>
    together(stats, Object.keys(stats.figures).filter(column.of)),
  );
  return stats.days
    .map((at, day) => ({
      at,
      soFar: day === stats.days.length - 1,
      values: counted(stats, day) ? columns.map((values) => values[day] ?? 0) : null,
    }))
    .reverse();
}

/** "Day by day" as a file: the sums the page shows, and nothing else. An empty cell is not counted. */
export function daysFile(stats: Stats): string {
  const head = COLUMNS.map(({ name, money }) => (money ? `${name} (EUR)` : name));
  const lines = dayRows(stats).map(({ at, soFar, values }) => [
    new Date(at).toISOString().slice(0, 10),
    values ? (soFar ? "so far" : "whole") : "no",
    ...COLUMNS.map(({ money }, i) => {
      const value = values?.[i];
      if (value === undefined) return "";
      return money ? (value / 1_000_000).toFixed(4) : String(Math.round(value));
    }),
  ]);
  return [["Day (UTC)", "Counted", ...head], ...lines]
    .map((line) => `${line.join(",")}\r\n`)
    .join("");
}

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

/** What each weighed table holds, as the page says it. */
const TABLES: Record<CapacityTable, string> = {
  contents: "The text of saved items",
  search: "The search index",
  changes: "The record of changes, for the apps to follow",
  pages: "Encyclopedia pages",
  page_revisions: "Earlier revisions of pages",
  entries: "Entries of Feeds",
  entry_contents: "The full text of entries",
  activities: "The activity logs",
  chat_messages: "Chat",
  events: "What members did, for the Librarian to learn from",
  usage: "The ledger of calls",
  job_runs: "The record of the schedule's runs",
};

const PERCENT = new Intl.NumberFormat("en-IE", { style: "percent", maximumFractionDigits: 1 });
const share = (used: number, limit: number) =>
  limit > 0
    ? used > 0 && used / limit < 0.001
      ? "under 0.1%"
      : PERCENT.format(used / limit)
    : "–";

/** One thing the platform or the admin limits: what is used of it now, and what it may be. */
interface Limit {
  name: string;
  used: number;
  limit: number;
  say: (value: number) => string;
  /** What to do about it, for the line that says it is near. */
  near: string;
  /** The share from which the line is shown, where it is not `CAPACITY_NEAR`. */
  from?: number;
}

/**
 * The limits (docs/scaling.md, decision 991). The first three are the platform's and no setting
 * moves them; the last is the admin's own, on the Fair use page.
 */
export function limitsOf(stats: Stats): Limit[] {
  return [
    {
      name: "The database",
      used: latest(stats, STAT_CAPACITY.database),
      limit: CAPACITY_LIMITS.databaseBytes,
      say: size,
      near: "A database cannot be made larger, so where a library lives has to be decided by now, and built before this is at 70%: long text moves out of it, or libraries into databases of their own.",
      from: CAPACITY_DECIDE,
    },
    {
      name: "The database of feeds made from pages",
      used: latest(stats, STAT_CAPACITY.feeds),
      limit: CAPACITY_LIMITS.databaseBytes,
      say: size,
      near: "Full, it keeps no new entry of any feed made from a page. Every table in it has an end, so look for what grows.",
    },
    {
      name: "Vectors in the search index",
      used: latest(stats, STAT_CAPACITY.vectors),
      limit: CAPACITY_LIMITS.vectors,
      say: count,
      near: "One index holds no more: libraries have to be spread over several.",
    },
    {
      name: "Members, each a namespace of the index",
      used: latest(stats, "members"),
      limit: CAPACITY_LIMITS.members,
      say: count,
      near: "One index holds no more namespaces: libraries have to be spread over several.",
    },
    {
      name: "Spent this month, of the ceiling",
      used: stats.month.spentMicroEur,
      limit: stats.month.ceilingMicroEur,
      say: euros,
      near: "At the ceiling the Librarian rests for everyone until the month ends.",
    },
  ];
}
const near = (limit: Limit) =>
  limit.limit > 0 && limit.used / limit.limit >= (limit.from ?? CAPACITY_NEAR);

const MONTH = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const USES: Record<GroupUse, string> = {
  active: "Used their library",
  librarian: "Asked the Librarian",
  encyclopedia: "Opened the Encyclopedia",
};
const FIRSTS: Record<GroupFirst, string> = {
  save: "Saved something",
  highlight: "Highlighted something",
  page: "Has an Encyclopedia page",
  question: "Asked the Librarian",
};

/** A share of a group, with the numbers it is made of: a share of eight people says little. */
const Share: FC<{ of: number; among: number; soFar?: boolean }> = ({ of, among, soFar }) => (
  <>
    {among > 0 ? `${Math.round((100 * of) / among)}%` : "–"}
    <div class="muted">
      {count(of)} of {count(among)}
      {soFar ? " so far" : ""}
    </div>
  </>
);

/** Groups or kinds of use down the side, the weeks since a member joined along the top. */
const Weeks: FC<{
  label: string;
  what: string;
  rows: { name: string; members?: string; group: PortalGroup; use: GroupUse }[];
}> = ({ label, what, rows }) => {
  const length = Math.max(...rows.map(({ group }) => group.weeks.length));
  return (
    <section class="table-wrap" aria-label={label} tabindex={0}>
      <table>
        <thead>
          <tr>
            <th scope="col">{what}</th>
            {Array.from({ length }, (_, week) => (
              <th scope="col" class="num">
                Week {week + 1}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ name, members, group, use }) => (
            <tr>
              <th scope="row">
                {name}
                {members ? <div class="muted">{members}</div> : null}
              </th>
              {Array.from({ length }, (_, k) => {
                const week = group.weeks[k];
                return (
                  <td class="num">
                    {week ? <Share of={week[use]} among={week.members} soFar={!week.ended} /> : ""}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
};

/** Who comes back (decision 1280): the members who joined in a month, followed week by week. */
const ComesBack: FC<{ groups: PortalGroups }> = ({
  groups: { everyone, months, hidden, elsewhere, cost },
}) => {
  const named = [
    ...(everyone ? [{ name: "Everyone", group: everyone }] : []),
    ...months.map((group) => ({ name: MONTH.format(group.month), group })),
  ];
  const shown = months.reduce((sum, group) => sum + group.members, 0);
  const inTotal = everyone !== null && everyone.members > shown;
  const size = (group: PortalGroup) =>
    `${count(group.members)} members${group.gone ? `, ${count(group.gone)} left` : ""}`;
  return (
    <section aria-labelledby="comes-back">
      <h2 id="comes-back">Who comes back</h2>
      <p class="muted">
        Members by the month they joined, over the last six months, in each week since their own
        first day. Someone who stopped coming, or deleted their account, still counts in their
        group. Your own account and the App Store reviewer's are not in it. A group of fewer than{" "}
        {GROUP_SMALLEST} members is not shown.
        {hidden > 0
          ? ` ${count(hidden)} ${plural(hidden, "month is", "months are")} left out for that${inTotal ? ", and counted only in Everyone" : ", of Everyone too"}.`
          : ""}
        {elsewhere > 0
          ? ` ${count(elsewhere)} ${plural(elsewhere, "member is", "members are")} not counted here, because their library has not moved to a store of its own yet.`
          : ""}
      </p>
      {everyone ? (
        <>
          <Weeks
            label="Members who came back"
            what="Used their library"
            rows={named.map(({ name, group }) => ({
              name,
              members: size(group),
              group,
              use: "active",
            }))}
          />
          <h3>What they come back for</h3>
          <Weeks
            label="What members came back for"
            what="Everyone"
            rows={GROUP_USES.map((use) => ({ name: USES[use], group: everyone, use }))}
          />
          <h3>What they reached</h3>
          <section class="table-wrap" aria-label="What members reached" tabindex={0}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Reached so far</th>
                  {named.map(({ name }) => (
                    <th scope="col" class="num">
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {GROUP_FIRSTS.map((first) => (
                  <tr>
                    <th scope="row">{FIRSTS[first]}</th>
                    {named.map(({ group }) => (
                      <td class="num">
                        <Share of={group.firsts[first]} among={group.members} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      ) : (
        <p class="muted">Nothing to show yet: fewer than {GROUP_SMALLEST} members to count.</p>
      )}
      <p>
        {cost.members > 0 ? (
          <>
            <b>{euros(cost.microEur / cost.members)}</b> is what a member who used the app this
            month cost so far, on average: {euros(cost.microEur)} for {count(cost.members)}{" "}
            {plural(cost.members, "member", "members")}, without you.
          </>
        ) : (
          "No member but you has used the app this month, so there is no cost for each."
        )}
      </p>
    </section>
  );
};

export const StatisticsPage: FC<{ statistics: Stats; days: number }> = ({
  statistics: stats,
  days,
}) => {
  const period = `In these ${days} days`;
  const last = stats.days.length - 1;
  const attempted = STAT_STAGES.flatMap((stage) => [
    `pipeline.${stage}.done`,
    `pipeline.${stage}.failed`,
  ]);
  const failed = FAILED;
  const runKinds = family(stats, "runs.").sort((a, b) => total(stats, b) - total(stats, a));
  const runs = sum(runKinds.map((name) => total(stats, name)));
  const spend = SPEND;
  const calls = CALLS;
  // The period before this one, or null when not every day of it was counted.
  const earlier = stats.before;
  const before = (of: (name: string) => boolean) =>
    earlier &&
    sum(
      Object.entries(earlier.sums)
        .filter(([name]) => of(name))
        .map(([, value]) => value),
    );
  // Every post X returned: to a member's save, and to the app's own reading.
  const posts = total(stats, "x.posts") + total(stats, UPKEEP.posts);
  const sound = total(stats, "transcribe.seconds");
  // What came back from each outside service, and what was booked for it.
  const back: Record<Integration, string> = {
    x: `${count(posts)} ${plural(posts, "post", "posts")}`,
    websearch: "–",
    rendering: "–",
    transcripts: sound ? `${duration(sound * 1000)} of sound` : "–",
    podcasts: "–",
    posts: "–",
  };
  const spent: Record<Integration, number | null> = {
    x: total(stats, "spend.x") + total(stats, UPKEEP.spend),
    websearch: total(stats, "spend.websearch"),
    // Billed to the Cloudflare account by browser time: nothing is booked for it here.
    rendering: null,
    transcripts: total(stats, "spend.transcribe") + total(stats, "spend.watch"),
    // Apple's directory, Bluesky and the Mastodon servers are free to ask.
    podcasts: null,
    posts: null,
  };
  // A member's use of a day cannot be added over days: the same member is in each.
  const active = ended(stats, of(stats, "members.active"));
  const mean = active.length ? sum(active) / active.length : null;
  const activeBefore = before((name) => name === "members.active");
  const failures = FAILURE_KINDS.filter((kind) => total(stats, `failures.${kind}`) > 0);
  // Not `family`: a version's own name has dots. Newest first, 1.10 before 1.9, and what is no
  // version of its own after them.
  const unversioned = [APP_FIGURES.other, APP_FIGURES.unnamed].map(
    (n) => `${APP_FIGURES.prefix}${n}`,
  );
  const versions = Object.keys(stats.figures)
    .filter((name) => name.startsWith(APP_FIGURES.prefix))
    .sort(
      (a, b) =>
        unversioned.indexOf(a) - unversioned.indexOf(b) ||
        b.localeCompare(a, "en", { numeric: true }),
    );
  const limits = limitsOf(stats);
  const items = latest(stats, "items");
  const each = (bytes: number) => (items > 0 && bytes > 0 ? size(bytes / items) : "–");
  // Each table's weight is read from the last day it was weighed on, which its own figure says
  // (`weighed`): its rows cannot, since a table that was emptied has none, and must then show
  // that, not the weight it last had. A table not weighed today (its statement failed, or the
  // day's weighing is still to come) keeps the day before's, and one never weighed shows none.
  const weighed = CAPACITY_TABLES.map((table) => {
    const names = tableFigures(table);
    const on = of(stats, names.weighed).findLastIndex((done) => done > 0);
    return {
      table,
      on,
      rows: of(stats, names.rows)[on] ?? 0,
      bytes: of(stats, names.bytes)[on] ?? 0,
    };
  }).sort((a, b) => Number(b.on >= 0) - Number(a.on >= 0) || b.bytes - a.bytes);
  const database = latest(stats, STAT_CAPACITY.database);
  const stores = latest(stats, STAT_STORES.stores);
  const storesNear = latest(stats, STAT_STORES.near);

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
            A day is a day in UTC. Today is counted about once an hour, last{" "}
            <When at={stats.rolledAt} />, and a day's figures are final half an hour after it ends:
            they stay as they were when an account is deleted later. Each line below is one value a
            day from {DAY.format(stats.days[0] ?? 0)} to today, and its dot is today so far.{" "}
            {earlier
              ? `“Up from” and “Down from” compare with the ${days} days before these.`
              : `Nothing is compared with the ${days} days before these, since not every one of them was counted.`}
          </p>
          <nav class="contents" aria-label="On this page">
            {CONTENTS.map(([id, name]) => (
              <a class="alone" href={`#${id}`}>
                {name}
              </a>
            ))}
          </nav>
          {limits.filter(near).map((limit) => (
            <p class="notice" role="status">
              <b>{limit.name}</b>: {limit.say(limit.used)} of {limit.say(limit.limit)},{" "}
              {share(limit.used, limit.limit)}. {limit.near} <a href="#capacity">Capacity</a>
            </p>
          ))}
          {storesNear > 0 ? (
            <p class="notice" role="status">
              <b>Stores near what one holds</b>: {count(storesNear)} of {count(stores)}, each past{" "}
              {PERCENT.format(CAPACITY_NEAR)} of {size(CAPACITY_LIMITS.storeBytes)}. A store cannot
              be made larger, so a library that large needs its long text moved out of it.{" "}
              <a href="#capacity">Capacity</a>
            </p>
          ) : null}
          <div class="grid tiles">
            <Tile value={count(latest(stats, "members"))}>
              {plural(latest(stats, "members"), "member", "members")} now,{" "}
              {count(total(stats, "members.joined"))} joined in these {days} days
              <Against now={latest(stats, "members")} before={earlier?.members ?? null} />
              <Spark stats={stats} values={of(stats, "members")} what="Members" />
            </Tile>
            <Tile value={mean === null ? "–" : mean.toFixed(1)}>
              members used their library on an average day
              {mean === null ? null : (
                <Against
                  now={mean}
                  before={activeBefore === null ? null : activeBefore / days}
                  say={(value) => value.toFixed(1)}
                />
              )}
              <Spark
                stats={stats}
                values={of(stats, "members.active")}
                what="Members who used their library"
              />
            </Tile>
            <Tile value={count(total(stats, "items.saved"))}>
              {plural(total(stats, "items.saved"), "item", "items")} saved, of{" "}
              {count(latest(stats, "items"))} kept in every library together
              <Against
                now={total(stats, "items.saved")}
                before={before((name) => name === "items.saved")}
              />
              <Spark stats={stats} values={of(stats, "items.saved")} what="Items saved" />
            </Tile>
            <Tile value={euros(sum(spend.map((name) => total(stats, name))))}>
              spent on model calls and posts read from X
              <Against
                now={sum(spend.map((name) => total(stats, name)))}
                before={before((name) => spend.includes(name))}
                say={euros}
              />
              <Spark stats={stats} values={together(stats, spend)} what="Spent" say={euros} />
            </Tile>
            <Tile value={count(runs)}>
              {plural(runs, "run", "runs")} of the Librarian and the Publicist,{" "}
              {count(total(stats, "runs.all.failed"))} of them failed
              <Against now={runs} before={before(isRun)} />
              <Spark stats={stats} values={together(stats, runKinds)} what="Runs" />
            </Tile>
            <Tile value={count(sum(failed.map((name) => total(stats, name))))}>
              of {count(sum(attempted.map((name) => total(stats, name))))} stages of the pipeline
              failed
              <Against
                now={sum(failed.map((name) => total(stats, name)))}
                before={before((name) => failed.includes(name))}
              />
              <Spark stats={stats} values={together(stats, failed)} what="Stages failed" />
            </Tile>
          </div>

          {stats.groups ? (
            <ComesBack groups={stats.groups} />
          ) : (
            <section aria-labelledby="comes-back">
              <h2 id="comes-back">Who comes back</h2>
              <p class="muted">
                This part could not be read just now. The rest of the page is right.
              </p>
            </section>
          )}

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
                ["Used their library, on an average day", mean === null ? "–" : mean.toFixed(1)],
                ["Used their library, on the busiest day", count(Math.max(0, ...active))],
              ]}
            />
            <p class="muted">
              A member used their library on a day when they saved, opened, read on, highlighted,
              finished or archived something.
            </p>
          </section>

          <section aria-labelledby="iphone-app">
            <h2 id="iphone-app">The iPhone app</h2>
            {versions.length ? (
              <Figures
                label="Members by version of the app"
                what="Version"
                head="Most members on one day"
                rows={versions.map((name) => [
                  versionName(name.slice(APP_FIGURES.prefix.length)),
                  count(Math.max(...of(stats, name))),
                ])}
              />
            ) : (
              <p class="muted">Nobody used the app in these days.</p>
            )}
            <p class="muted">
              A member counts once a day for each version they used. The last day of each, and the
              oldest version served, are under <a href="/iphone-app">iPhone app</a>.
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
                ["Kept in files now", size(latest(stats, "bytes"))],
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
                      Time a call
                    </th>
                    <th scope="col" class="num">
                      By the fallback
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
                      <td class="num">
                        {duration(
                          total(stats, `ms.${workload}`) /
                            Math.max(1, total(stats, `timed.${workload}`)),
                        )}
                      </td>
                      <td class="num">{count(total(stats, `fallback.${workload}`))}</td>
                      <td class="num">{euros(total(stats, `spend.${workload}`))}</td>
                    </tr>
                  ))}
                  <tr>
                    <th scope="row">Articles from X brought up to date</th>
                    <td class="num">{count(total(stats, UPKEEP.reads))}</td>
                    <td class="num">–</td>
                    <td class="num">–</td>
                    <td class="num">{euros(total(stats, UPKEEP.spend))}</td>
                  </tr>
                  <tr>
                    <th scope="row">Models tried before they were set</th>
                    <td class="num">{count(total(stats, UPKEEP.trials))}</td>
                    <td class="num">–</td>
                    <td class="num">–</td>
                    <td class="num">{euros(total(stats, UPKEEP.trialSpend))}</td>
                  </tr>
                  <tr>
                    <th scope="row">Made feeds mended</th>
                    <td class="num">{count(total(stats, UPKEEP.recipes))}</td>
                    <td class="num">–</td>
                    <td class="num">–</td>
                    <td class="num">{euros(total(stats, UPKEEP.recipeSpend))}</td>
                  </tr>
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row">Everything</th>
                    <td class="num">{count(sum(calls.map((name) => total(stats, name))))}</td>
                    <td class="num">–</td>
                    <td class="num">
                      {count(sum(SPENT.map((workload) => total(stats, `fallback.${workload}`))))}
                    </td>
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
              <a class="alone" href="/jobs">
                Each job's last run
              </a>
            </p>
          </section>

          <section aria-labelledby="capacity">
            <h2 id="capacity">Capacity</h2>
            <p class="muted">
              How far the app is from what it runs on, measured by the app at every count. The first
              three limits are the platform's and no setting moves them; the ceiling is yours, under{" "}
              <a href="/fair-use">Fair use</a>. A line at the top of this page says so once one of
              them is past {PERCENT.format(CAPACITY_NEAR)}, and for the database from{" "}
              {PERCENT.format(CAPACITY_DECIDE)}, since what replaces it takes that long to build.
            </p>
            <section class="table-wrap" aria-label="Limits and what is used of them" tabindex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Limit</th>
                    <th scope="col" class="num">
                      Now
                    </th>
                    <th scope="col" class="num">
                      At most
                    </th>
                    <th scope="col" class="num">
                      Used
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {limits.map((limit) => (
                    <tr>
                      <th scope="row">{limit.name}</th>
                      <td class="num">{limit.say(limit.used)}</td>
                      <td class="num">{limit.say(limit.limit)}</td>
                      <td class="num">{share(limit.used, limit.limit)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <Figures
              label="The queue of the pipeline"
              what="Messages that wait in the queue"
              head="Messages"
              rows={[
                ["Now", count(of(stats, STAT_CAPACITY.backlog)[last] ?? 0)],
                [
                  `The most a count found, ${period.toLowerCase()}`,
                  count(Math.max(0, ...of(stats, STAT_CAPACITY.backlogPeak))),
                ],
              ]}
            />
            {stores > 0 ? (
              <Figures
                label="Libraries in stores of their own"
                what="What the stores said of themselves when each last looked"
                head="Stores"
                rows={[
                  ["Libraries in a store of their own", count(stores)],
                  ["They hold, together", size(latest(stats, STAT_STORES.bytes))],
                  ["A store holds, on average", size(latest(stats, STAT_STORES.bytes) / stores)],
                  ["A store holds at most", size(CAPACITY_LIMITS.storeBytes)],
                  [`Stores past ${PERCENT.format(CAPACITY_NEAR)} of that`, count(storesNear)],
                ]}
              />
            ) : null}
            <p class="muted">
              What the database holds, by the tables that grow, weighed once a day, and once a week
              when the database is over a gigabyte. A table's bytes are what its rows hold: its
              indexes and the room the file keeps around rows are only in the file's size,{" "}
              {size(database)} now, which is {each(database)} for each item kept.
            </p>
            <section class="table-wrap" aria-label="What the tables weigh" tabindex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Table</th>
                    <th scope="col" class="num">
                      Rows
                    </th>
                    <th scope="col" class="num">
                      Holds
                    </th>
                    <th scope="col" class="num">
                      For each item kept
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {weighed.map(({ table, on, rows, bytes }) => (
                    <tr>
                      <th scope="row">{TABLES[table]}</th>
                      <td class="num">{on < 0 ? "–" : count(rows)}</td>
                      <td class="num">{on < 0 ? "–" : size(bytes)}</td>
                      <td class="num">{each(bytes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </section>

          <section aria-labelledby="days">
            <h2 id="days">Day by day</h2>
            <form method="post" action="/statistics/download">
              <input type="hidden" name="days" value={String(days)} />
              <button type="submit">Download these {days} days as a file</button>
            </form>
            <p class="muted">
              A CSV file with the figures of this table. That it was downloaded goes into the audit
              log.
            </p>
            <section class="table-wrap" aria-label="The figures of each day" tabindex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    {COLUMNS.map(({ name }) => (
                      <th scope="col" class="num">
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {dayRows(stats).map(({ at, soFar, values }) => (
                    <tr>
                      <th scope="row">
                        <time datetime={new Date(at).toISOString().slice(0, 10)}>
                          {DAY.format(at)}
                        </time>
                        {soFar ? <span class="muted"> so far</span> : null}
                      </th>
                      {values ? (
                        values.map((value, i) => (
                          <td class="num">{COLUMNS[i]?.money ? euros(value) : count(value)}</td>
                        ))
                      ) : (
                        <td colspan={COLUMNS.length} class="muted">
                          Not counted yet
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </section>
        </>
      )}
    </>
  );
};
