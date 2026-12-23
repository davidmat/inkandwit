/**
 * Statistics (milestone 19, criterion 18; decision 843): counts, sums and durations for the
 * admin's portal, from a daily roll-up.
 *
 * - A figure is one number for one UTC day, over every account together: how many items were
 *   saved, how long a stage of the pipeline took in sum, what a workload cost. No member is
 *   named, and a figure's name is built from the app's own lists and never from a library.
 * - The cron step `statistics` counts a day from the tables as they stand. A day still under way
 *   is counted again about once an hour. Half an hour after a day is over it is counted one last
 *   time and closed: a closed day is never counted again, so its totals stay when the rows they
 *   came from are deleted with their member.
 * - A day still under way would lose what a deleted account did in it, and it holds nothing of
 *   one: an account is deleted thirty days after it was closed (`REMOVAL_GRACE_DAYS`), a closed
 *   account saves and runs nothing, and the removals step closes a day that has just ended
 *   before it deletes. A way to delete an account sooner than a day after it was closed has to
 *   carry that day's figures first: a test fails when the wait is cut under two days.
 * - The statements below read across every account on purpose. Each answers counts and sums
 *   only: no row, no id and no text of a member leaves the database, and the reason a stage
 *   failed is turned into a kind inside the statement, because the error's own words can hold
 *   the address of a saved page (decision 763).
 */
import { monthStart, WORKLOADS } from "@library/ai";
import {
  FAILURE_KINDS,
  type FailureKind,
  INTEGRATIONS,
  integrationFigures,
  JOB_NAMES,
  type PortalStatistics,
  STAT_DAYS_MAX,
  STAT_STAGES,
  STAT_UPKEEP,
} from "@library/schema";
import { CEILING_KEY, ceilingMicroEur, dayStart, SAVE_WORKLOAD, X_WORKLOAD } from "./fair-use";
import { now } from "./util";

const DAY_MS = 86_400_000;
/** A day is closed, and its figures final, once it has been over this long. */
export const CLOSES_AFTER_MS = 30 * 60_000;
/** A day that is not closed is counted again at most this often. */
export const OPEN_EVERY_MS = 60 * 60_000;
/** The most days one run counts, so the first runs after a deploy stay short. */
const DAYS_A_RUN = 31;

/**
 * Figures that are added to as they happen, because no row is left to count them from: an account
 * that was deleted has none, a read the app made by itself is booked to no member, so it has no
 * row in `usage` (decision 841), and a call to an outside service leaves no row at all (the
 * integrations gateway counts it, decision 844). The roll-up leaves them alone.
 */
const REMOVED = "members.removed";
const AS_IT_HAPPENS = [
  REMOVED,
  ...Object.values(STAT_UPKEEP),
  ...INTEGRATIONS.flatMap((id) => Object.values(integrationFigures(id))),
];
/** What is measured and not counted is written by its own step, `capacity.ts` (decision 991). */
const MEASURED = "capacity.%";
const ADD_SQL = `INSERT INTO stat_days (day, metric, value) VALUES (?, ?, ?)
  ON CONFLICT (day, metric) DO UPDATE SET value = value + excluded.value`;

/** What a member does that shows they used their library that day. */
const USED = ["saved", "opened", "progress", "highlighted", "done", "archived"];

/**
 * The kind of a stage's failure, from the words its error was stored with. The first that fits
 * names it. What the words say is in `pipeline.ts`, `media.ts` and `documents.ts`.
 */
const FAILURE_WORDS: [FailureKind, string[]][] = [
  // The words of `NO_ROOM` in `storage.ts`.
  ["room", ["%no room for more files%"]],
  ["blocked", ["%bot check%"]],
  ["address", ["%public host%", "%is not a web address%", "%redirects %"]],
  ["too-large", ["%is larger than%", "%over the limit%", "%too long to%"]],
  ["file", ["%missing from R2%", "%was not stored%", "%ended before its size%"]],
  [
    "nothing",
    [
      "no content%",
      "no snapshot%",
      "no captions%",
      "nothing is said%",
      "%returned no text%",
      "%do not process%",
      "%needs a YouTube video%",
    ],
  ],
  ["fetch", ["could not fetch%", "%the media file returned%", "%fetch failed%", "%timed out%"]],
  ["model", ["%model%", "%gateway%", "%waits for now%", "%fair use%"]],
];
const FAILURE_KIND_SQL = `CASE ${FAILURE_WORDS.map(
  ([kind, words]) =>
    `WHEN ${words.map((word) => `j.error LIKE '${word}'`).join(" OR ")} THEN '${kind}'`,
).join(" ")} ELSE 'other' END`;

const IN_DAY = (column: string) => `${column} >= ?1 AND ${column} < ?2`;
/** A row that was there at the day's end: made before it, and not deleted before it. */
const AT_END = (alias: string) =>
  `${alias}.created_at < ?2 AND (${alias}.deleted_at IS NULL OR ${alias}.deleted_at >= ?2)`;

/**
 * What happened in the day: one row of counts. `CROSS JOIN` keeps the order as written, from each
 * account to its rows of the day by an index on (`user_id`, the date): left to choose, SQLite
 * reads the whole table and looks each row's account up, for every day it counts (issue #503).
 */
const FLOWS_SQL = `SELECT
  (SELECT COUNT(*) FROM users WHERE ${IN_DAY("created_at")}) AS joined,
  (SELECT COUNT(*) FROM users u WHERE EXISTS (SELECT 1 FROM events e
     WHERE e.user_id = u.id AND e.kind IN (${USED.map((kind) => `'${kind}'`).join(", ")})
       AND ${IN_DAY("e.created_at")})) AS active,
  (SELECT COUNT(*) FROM users u CROSS JOIN items i ON i.user_id = u.id
     WHERE ${IN_DAY("i.created_at")}) AS saved,
  (SELECT COUNT(*) FROM users u CROSS JOIN highlights h ON h.user_id = u.id
     WHERE ${IN_DAY("h.created_at")}) AS highlights,
  (SELECT COUNT(*) FROM users u CROSS JOIN notes n ON n.user_id = u.id
     WHERE ${IN_DAY("n.created_at")}) AS notes,
  (SELECT COUNT(*) FROM users u JOIN page_revisions r ON r.user_id = u.id
     WHERE ${IN_DAY("r.created_at")}) AS revisions,
  (SELECT COUNT(*) FROM users u CROSS JOIN cards c ON c.user_id = u.id
     WHERE ${IN_DAY("c.created_at")}) AS cards,
  (SELECT COUNT(*) FROM users u CROSS JOIN chat_messages m ON m.user_id = u.id
     WHERE m.author = 'owner' AND ${IN_DAY("m.created_at")}) AS asked`;

/**
 * What there was at the day's end: one row of counts and a sum. The sum is what every account
 * keeps in files, by the `storage` step's measurement (decision 870). A measurement knows only
 * now, so a day counted late takes what is stored when it is counted, and keeps that once closed.
 * The two counts read a row for each item and each page there is, from each account to its rows:
 * the other way round, every row also costs a look at its account.
 */
const STOCKS_SQL = `SELECT
  (SELECT COUNT(*) FROM users WHERE created_at < ?2) AS members,
  (SELECT COUNT(*) FROM users u CROSS JOIN items i ON i.user_id = u.id WHERE ${AT_END("i")}) AS items,
  (SELECT COUNT(*) FROM users u CROSS JOIN pages p ON p.user_id = u.id WHERE ${AT_END("p")}) AS pages,
  (SELECT COALESCE(SUM(MAX(s.measured_bytes + s.delta_bytes, 0)), 0)
     FROM users u JOIN member_storage s ON s.user_id = u.id) AS bytes`;

/**
 * A stage whose time is counted. A job keeps the time its item was first queued for the stage, so
 * one that is queued again weeks later (a summary written anew) would count as weeks.
 */
const TIMED = `j.updated_at - j.created_at < ${DAY_MS}`;

/** The pipeline's stages that ended in the day, with the time each took from queued to its end. */
const STAGES_SQL = `SELECT j.stage AS stage, j.status AS status, COUNT(*) AS n,
    COALESCE(SUM(CASE WHEN ${TIMED} THEN 1 ELSE 0 END), 0) AS timed,
    COALESCE(SUM(CASE WHEN ${TIMED} THEN j.updated_at - j.created_at ELSE 0 END), 0) AS ms
  FROM users u CROSS JOIN jobs j ON j.user_id = u.id
  WHERE j.status IN ('done', 'failed') AND ${IN_DAY("j.updated_at")}
  GROUP BY j.stage, j.status`;

/** The stages that failed in the day, by the kind of their failure. */
const FAILURES_SQL = `SELECT ${FAILURE_KIND_SQL} AS kind, COUNT(*) AS n
  FROM users u CROSS JOIN jobs j ON j.user_id = u.id
  WHERE j.status = 'failed' AND ${IN_DAY("j.updated_at")}
  GROUP BY 1`;

/** The Librarian's and the Publicist's runs that ended in the day, by kind. */
const RUNS_SQL = `SELECT r.kind AS kind, COUNT(*) AS n,
    COALESCE(SUM(CASE WHEN r.status = 'done' THEN 0 ELSE 1 END), 0) AS failed,
    COALESCE(SUM(r.finished_at - r.started_at), 0) AS ms,
    COALESCE(SUM(r.model_calls), 0) AS calls
  FROM users u JOIN run_scores r ON r.user_id = u.id
  WHERE ${IN_DAY("r.finished_at")}
  GROUP BY r.kind`;

/** What was booked in the day, by workload: calls, their units and their cost. */
const SPEND_SQL = `SELECT g.workload AS workload, COUNT(*) AS n,
    COALESCE(SUM(g.input_units), 0) AS units, COALESCE(SUM(g.cost_micro_eur), 0) AS cost
  FROM users u JOIN usage g ON g.user_id = u.id
  WHERE ${IN_DAY("g.created_at")}
  GROUP BY g.workload`;

/** The background jobs' runs that ended in the day. */
const JOBS_SQL = `SELECT job, status, COUNT(*) AS n,
    COALESCE(SUM(finished_at - COALESCE(started_at, queued_at)), 0) AS ms
  FROM job_runs
  WHERE status IN ('ok', 'failed') AND ${IN_DAY("finished_at")}
  GROUP BY job, status`;

const known = <T extends string>(list: readonly T[], name: string): name is T =>
  (list as readonly string[]).includes(name);
/** A kind of run is a word of the code's own; anything else is counted as `other`. */
const runKind = (kind: string) => (/^[a-z][a-z0-9-]{0,39}$/.test(kind) ? kind : "other");

/** The figures of the day from `from` to `to`, counted from the tables as they are now. */
async function figuresOf(db: D1Database, from: number, to: number): Promise<Map<string, number>> {
  const [flows, stocks, stages, failures, runs, spend, jobs] = await db.batch<
    Record<string, number | string>
  >(
    [FLOWS_SQL, STOCKS_SQL, STAGES_SQL, FAILURES_SQL, RUNS_SQL, SPEND_SQL, JOBS_SQL].map((sql) =>
      db.prepare(sql).bind(from, to),
    ),
  );
  const figures = new Map<string, number>();
  const add = (name: string, value: unknown) =>
    figures.set(name, (figures.get(name) ?? 0) + (Number(value) || 0));

  const flow = flows?.results[0] ?? {};
  add("members.joined", flow.joined);
  add("members.active", flow.active);
  add("items.saved", flow.saved);
  add("highlights.made", flow.highlights);
  add("notes.written", flow.notes);
  add("pages.revised", flow.revisions);
  add("cards.posted", flow.cards);
  add("chat.asked", flow.asked);

  const stock = stocks?.results[0] ?? {};
  add("members", stock.members);
  add("items", stock.items);
  add("pages", stock.pages);
  add("bytes", stock.bytes);

  for (const row of stages?.results ?? []) {
    const stage = String(row.stage);
    if (!known(STAT_STAGES, stage)) continue;
    if (row.status === "done") {
      add(`pipeline.${stage}.done`, row.n);
      add(`pipeline.${stage}.timed`, row.timed);
      add(`pipeline.${stage}.ms`, row.ms);
    } else add(`pipeline.${stage}.failed`, row.n);
  }
  for (const row of failures?.results ?? []) {
    const kind = String(row.kind);
    add(`failures.${known(FAILURE_KINDS, kind) ? kind : "other"}`, row.n);
  }
  for (const row of runs?.results ?? []) {
    add(`runs.${runKind(String(row.kind))}`, row.n);
    // Three parts, so that no kind of run can ever share a name with a sum over all of them.
    add("runs.all.failed", row.failed);
    add("runs.all.ms", row.ms);
    add("runs.all.calls", row.calls);
  }
  for (const row of spend?.results ?? []) {
    const name = String(row.workload);
    // A save is in the ledger for the day's limit: it is no call and costs nothing.
    if (name === SAVE_WORKLOAD) continue;
    const workload = name === X_WORKLOAD || known(WORKLOADS, name) ? name : "other";
    add(`calls.${workload}`, row.n);
    add(`spend.${workload}`, row.cost);
    // For X the units are the posts it returned to a member's save (a read under way shows the
    // posts it holds until it is settled), for a transcript the seconds of sound. The posts the
    // app read by itself are no row here: they are counted as they happen (`upkeepRead`).
    if (workload === X_WORKLOAD) add("x.posts", row.units);
    if (workload === "transcribe") add("transcribe.seconds", row.units);
  }
  for (const row of jobs?.results ?? []) {
    const job = String(row.job);
    if (!known(JOB_NAMES, job)) continue;
    add(`jobs.${job}.${row.status === "ok" ? "ok" : "failed"}`, row.n);
    add(`jobs.${job}.ms`, row.ms);
  }
  return figures;
}

/**
 * The cron step: counts today and every day behind it that is not closed, newest first, and
 * closes the days that are over. Safe to run twice: a day's figures are replaced as a whole, and
 * a closed day is skipped. `force` is the admin's "Run now", which counts today again at once.
 * `closeNow` is the removals step's: a day that has ended is closed without the half hour's wait,
 * so that it is counted with an account's rows still there.
 */
export async function rollUp(
  db: D1Database,
  at = now(),
  force = false,
  closeNow = false,
): Promise<{ days: number; closed: number }> {
  const today = dayStart(at);
  const first = today - (STAT_DAYS_MAX - 1) * DAY_MS;
  const { results } = await db
    .prepare("SELECT day, rolled_at, closed FROM stat_rolls WHERE day >= ?")
    .bind(first)
    .all<{ day: number; rolled_at: number; closed: number }>();
  const rolls = new Map(results.map((roll) => [roll.day, roll]));
  const counts = { days: 0, closed: 0 };
  for (let day = today; day >= first && counts.days < DAYS_A_RUN; day -= DAY_MS) {
    const roll = rolls.get(day);
    if (roll?.closed) continue;
    const over = at >= day + DAY_MS + (closeNow ? 0 : CLOSES_AFTER_MS);
    if (roll && !over && !force && at - roll.rolled_at < OPEN_EVERY_MS) continue;
    const figures = await figuresOf(db, day, day + DAY_MS);
    await db.batch([
      db
        .prepare(
          `DELETE FROM stat_days WHERE day = ? AND metric NOT LIKE ?
             AND metric NOT IN (${AS_IT_HAPPENS.map(() => "?").join(", ")})`,
        )
        .bind(day, MEASURED, ...AS_IT_HAPPENS),
      ...[...figures]
        .filter(([, value]) => value !== 0)
        .map(([metric, value]) =>
          db
            .prepare("INSERT INTO stat_days (day, metric, value) VALUES (?, ?, ?)")
            .bind(day, metric, value),
        ),
      db
        .prepare(
          `INSERT INTO stat_rolls (day, rolled_at, closed) VALUES (?, ?, ?)
           ON CONFLICT (day) DO UPDATE SET rolled_at = excluded.rolled_at, closed = excluded.closed`,
        )
        .bind(day, at, over ? 1 : 0),
    ]);
    counts.days++;
    if (over) counts.closed++;
  }
  return counts;
}

/** Counts an account that was deleted, on the day it was: its rows are gone by the next count. */
export async function countRemoval(db: D1Database, at = now()): Promise<void> {
  await db.prepare(ADD_SQL).bind(dayStart(at), REMOVED, 1).run();
}

/**
 * Counts a read of X the app made by itself, on the day it was made: the statements go into the
 * batch that books its cost to the month (`bookUpkeep`), so the two never differ.
 */
export function upkeepRead(
  db: D1Database,
  posts: number,
  costMicroEur: number,
  at = now(),
): D1PreparedStatement[] {
  const day = dayStart(at);
  const figures: [string, number][] = [
    [STAT_UPKEEP.reads, 1],
    [STAT_UPKEEP.posts, posts],
    [STAT_UPKEEP.spend, costMicroEur],
  ];
  return figures
    .filter(([, value]) => value > 0)
    .map(([metric, value]) => db.prepare(ADD_SQL).bind(day, metric, value));
}

/** The figures of the last `days` days through today, for the portal. */
export async function statistics(
  db: D1Database,
  days: number,
  at = now(),
): Promise<PortalStatistics> {
  const span = Math.min(STAT_DAYS_MAX, Math.max(1, Math.trunc(Number(days)) || 1));
  const today = dayStart(at);
  const first = today - (span - 1) * DAY_MS;
  const [values, rolls, month] = await db.batch<{
    day: number;
    metric?: string;
    value?: number;
    closed?: number;
    rolled_at?: number;
    spent?: number | null;
    ceiling?: string | null;
  }>([
    db
      .prepare("SELECT day, metric, value FROM stat_days WHERE day >= ? AND day <= ?")
      .bind(first, today),
    db
      .prepare("SELECT day, closed, rolled_at FROM stat_rolls WHERE day >= ? AND day <= ?")
      .bind(first, today),
    db
      .prepare(
        `SELECT 0 AS day, (SELECT micro_eur FROM spend_months WHERE month = ?1) AS spent,
           (SELECT value FROM portal_settings WHERE key = ?2) AS ceiling`,
      )
      .bind(monthStart(at), CEILING_KEY),
  ]);
  const spend = month?.results[0];
  const index = (day: number) => Math.round((day - first) / DAY_MS);
  const closed = new Array<boolean>(span).fill(false);
  let rolledAt: number | null = null;
  for (const roll of rolls?.results ?? []) {
    closed[index(roll.day)] = roll.closed === 1;
    rolledAt = Math.max(rolledAt ?? 0, roll.rolled_at ?? 0);
  }
  const figures: Record<string, number[]> = {};
  for (const row of values?.results ?? []) {
    if (!row.metric) continue;
    figures[row.metric] ??= new Array<number>(span).fill(0);
    (figures[row.metric] as number[])[index(row.day)] = row.value ?? 0;
  }
  return {
    days: Array.from({ length: span }, (_, i) => first + i * DAY_MS),
    closed,
    rolledAt,
    figures,
    month: {
      spentMicroEur: Number(spend?.spent) || 0,
      ceilingMicroEur: ceilingMicroEur(spend?.ceiling ?? null),
    },
  };
}
