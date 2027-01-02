/**
 * Capacity (docs/scaling.md, decision 991): how far the app is from the limits of what it runs
 * on, measured by the app itself and shown on the portal's Statistics page.
 *
 * - Four figures are measured at every run of the `statistics` step, because each is one cheap
 *   call: the size of the database's file (D1 tells it with every answer), the size of the feeds
 *   Worker's database, the vectors in the index, and the messages that wait in the queue.
 * - The weight of the tables that grow is measured once a day, because it reads every row of
 *   them: a table's rows, and the bytes its rows hold. Once the database's file is over a
 *   gigabyte that is once a week (issue #503): the weighing reads all of the database, and the
 *   portal shows each table's weight with the day it was measured. D1 has no `dbstat`, so what a table's
 *   indexes and pages add is not in its figure; the file's size holds all of it.
 * - Every figure is one number for everyone together. The statements below read across every
 *   account on purpose and answer a count and a sum of lengths: no row, no id and no text of a
 *   member leaves the database (decision 763).
 * - A measurement that fails is left out and tried again (a table's weight in the first run of
 *   the next hour, the others at the next run): the step never fails for it.
 *
 * The figures are written as they are measured, under names the roll-up leaves alone, so a day
 * keeps what was measured in it.
 */
import { CAPACITY_TABLES, type CapacityTable, STAT_CAPACITY, tableFigures } from "@library/schema";
import { dayStart } from "./fair-use";
import { feedsApi } from "./made-feeds";
import { now } from "./util";

const HOUR = 3600_000;
const DAY = 86_400_000;
/** From this size of the database's file on, the tables are weighed once a week. */
export const WEIGH_WEEKLY_FROM = 1_000_000_000;
/** The cron step runs this often. */
const RUN_EVERY = 15 * 60_000;

/** The columns that hold what a row weighs. A number is counted by its digits, which is near. */
const COLUMNS: Record<Exclude<CapacityTable, "search">, string[]> = {
  contents: ["blocks", "trace"],
  changes: ["entity", "entity_id", "op", "fields"],
  pages: ["title", "summary", "body"],
  page_revisions: ["title", "summary", "body", "cause"],
  entries: ["key", "url", "title", "author", "summary", "content", "image", "enclosures"],
  entry_contents: ["blocks", "error"],
  activities: ["action", "target_type", "target_id", "summary", "reason", "undo"],
  chat_messages: ["body", "outside", "citations", "steps", "outside_sources"],
  events: ["kind", "target_type", "target_id", "data"],
  usage: ["id", "workload", "priority", "input_units", "output_units", "cost_micro_eur"],
  job_runs: ["id", "job", "trigger", "status", "result", "error", "queued_at", "finished_at"],
};
/** Tables that are nobody's: the schedule's own record. */
const NOBODYS: CapacityTable[] = ["job_runs"];

const bytesOf = (alias: string, columns: string[]) =>
  columns.map((column) => `COALESCE(LENGTH(CAST(${alias}.${column} AS BLOB)), 0)`).join(" + ");

/** A table's rows and the bytes they hold, reached through its accounts when it has any. */
const tableSql = (table: Exclude<CapacityTable, "search">) =>
  `SELECT COUNT(*) AS n, COALESCE(SUM(${bytesOf("x", COLUMNS[table])}), 0) AS bytes
   FROM ${NOBODYS.includes(table) ? `${table} x` : `users u JOIN ${table} x ON x.user_id = u.id`}`;

/**
 * The search index is three tables of SQLite's own: the copy it keeps of every column it was
 * given (the two it indexes, title and body, and the four it only stores: the account, the kind
 * and two ids, which a row of nothing but a short note is mostly made of), and the index over
 * the first two. Nothing but two sums is read from them.
 */
const SEARCH_SQL = `SELECT
  (SELECT COUNT(*) FROM search_index_content) AS n,
  (SELECT COALESCE(SUM(${bytesOf("c", ["c0", "c1", "c2", "c3", "c4", "c5"])}), 0) FROM search_index_content c)
    + (SELECT COALESCE(SUM(LENGTH(d.block)), 0) FROM search_index_data d) AS bytes`;

const SET_SQL = `INSERT INTO stat_days (day, metric, value) VALUES (?, ?, ?)
  ON CONFLICT (day, metric) DO UPDATE SET value = excluded.value`;
const PEAK_SQL = `INSERT INTO stat_days (day, metric, value) VALUES (?, ?, ?)
  ON CONFLICT (day, metric) DO UPDATE SET value = MAX(value, excluded.value)`;

/**
 * The vectors in the index. The index is a Vectorize index of today's kind, which answers
 * `vectorCount`; the binding's generated type is still the older one, which called it
 * `vectorsCount`, so both are read.
 */
async function vectorCount(index: VectorizeIndex): Promise<number> {
  const info = (await index.describe()) as { vectorCount?: number; vectorsCount?: number };
  return info.vectorCount ?? info.vectorsCount ?? Number.NaN;
}

/** A measurement, or nothing when it could not be made. */
async function measured(what: string, measure: () => Promise<number>): Promise<number | null> {
  try {
    const value = Number(await measure());
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  } catch (error) {
    console.error(`Capacity: ${what} was not measured`, error);
    return null;
  }
}

/**
 * Part of the cron step `statistics`. Safe to run twice: each figure is set, not added to.
 * `force` is the admin's "Run now", which weighs the tables again whatever the day.
 */
export async function measureCapacity(
  env: Pick<Env, "DB" | "VECTORS" | "INGEST" | "SLOW" | "FEEDS">,
  at = now(),
  force = false,
  weeklyFrom = WEIGH_WEEKLY_FROM,
): Promise<{ measured: number }> {
  // The step has counted the day before this is called, so a database that refuses here (the
  // read of what was weighed, or the writes) must not make that counting a failed run.
  try {
    return await measure(env, at, force, weeklyFrom);
  } catch (error) {
    console.error("Capacity: nothing was measured", error);
    return { measured: 0 };
  }
}

async function measure(
  env: Pick<Env, "DB" | "VECTORS" | "INGEST" | "SLOW" | "FEEDS">,
  at: number,
  force: boolean,
  weeklyFrom: number,
): Promise<{ measured: number }> {
  const day = dayStart(at);
  const db = env.DB;
  const [weighed, vectors, backlog, feeds] = await Promise.all([
    // Which tables have their weight: for today, or for the last seven days once the database
    // is large, which the answer itself tells. Each table is asked for by itself, so one that
    // could not be weighed is tried again at the next run, alone, and the others are not.
    db
      .prepare(
        "SELECT day, metric FROM stat_days WHERE day > ? AND day <= ? AND metric LIKE 'capacity.table.%.weighed'",
      )
      .bind(day - 7 * DAY, day)
      .all<{ day: number; metric: string }>()
      .then(({ results, meta }) => {
        const since = meta.size_after >= weeklyFrom ? day - 6 * DAY : day;
        return new Set(results.filter((row) => row.day >= since).map((row) => row.metric));
      }),
    measured("the vectors", () => vectorCount(env.VECTORS)),
    measured("the queues", async () => {
      const [first, slow] = await Promise.all([env.INGEST.metrics(), env.SLOW.metrics()]);
      return first.backlogCount + slow.backlogCount;
    }),
    measured("the feeds' database", () => feedsApi(env).size()),
  ]);

  const writes: D1PreparedStatement[] = [];
  const set = (metric: string, value: number | null) => {
    if (value !== null) writes.push(db.prepare(SET_SQL).bind(day, metric, value));
  };
  set(STAT_CAPACITY.vectors, vectors);
  set(STAT_CAPACITY.backlog, backlog);
  set(STAT_CAPACITY.feeds, feeds);
  if (backlog !== null)
    writes.push(db.prepare(PEAK_SQL).bind(day, STAT_CAPACITY.backlogPeak, backlog));
  // A weighing reads every row of its table, so one that keeps failing (a table grown past what
  // one statement may read) is tried in the first run of each hour, not at every run.
  const mayWeigh = force || at % HOUR < RUN_EVERY;
  for (const table of CAPACITY_TABLES) {
    if (!mayWeigh || (!force && weighed.has(tableFigures(table).weighed))) continue;
    const sql = table === "search" ? SEARCH_SQL : tableSql(table);
    let row: { n: number; bytes: number } | null = null;
    try {
      row = await db.prepare(sql).first<{ n: number; bytes: number }>();
    } catch (error) {
      console.error(`Capacity: the table ${table} was not weighed`, error);
    }
    if (!row) continue;
    const names = tableFigures(table);
    set(names.rows, Number(row.n) || 0);
    set(names.bytes, Number(row.bytes) || 0);
    // Says the table was weighed this day, which its rows cannot: an emptied table has none.
    set(names.weighed, 1);
  }

  if (writes.length) await db.batch(writes);

  // The file's size last and after those writes, so that it holds what the step itself wrote.
  const size = await measured("the database", async () => {
    const { meta } = await db.prepare("SELECT 1").run();
    return meta.size_after;
  });
  if (size !== null) await db.prepare(SET_SQL).bind(day, STAT_CAPACITY.database, size).run();
  return { measured: writes.length + (size === null ? 0 : 1) };
}
