/**
 * Whether all is well (docs/operations.md, "Alerts"), in fixed words: the "Watch" workflow asks
 * several times a day at the keeper's address and keeps a GitHub issue open for each word it hears. Anyone
 * can ask, so an answer holds no figure, no error and no name but those of the app's own steps.
 */
import {
  type FaultCount,
  JOB_NAMES,
  KEEPER_LATE,
  KEEPER_WAITS,
  type KeeperHealth,
  REPORT_DAYS,
  RUN_LOST_AFTER_MS,
  type Trouble,
} from "@library/schema";
import { SLOT_MS } from "./faults";
import { reachesStores, storeDatabase } from "./stores";

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;

/** The table of applied migrations says since when there is something to expect. */
async function since(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT MIN(applied_at) AS at FROM d1_migrations")
    .first<{ at: string | null }>();
  // SQLite's CURRENT_TIMESTAMP is UTC and does not say so.
  return row?.at ? Date.parse(`${row.at.replace(" ", "T")}Z`) : 0;
}

/**
 * The steps of the schedule that do not get done. Either the last three runs of one failed, where
 * a run that never ended is one that failed (its invocation was cut off, and nobody was left to
 * say so). Or eight ticks began since its last good run and brought none: then it may have no run
 * at all, because the step before it takes each tick down. A tick that may still be at work
 * counts for nothing yet. A step that has never run is a new one, and is not asked for.
 */
async function stuckSteps(db: D1Database, now: number): Promise<string[]> {
  const lost = now - RUN_LOST_AFTER_MS;
  const [failing, late] = await db.batch<{ job: string }>([
    db
      .prepare(
        `SELECT job FROM (
           SELECT job, status, ROW_NUMBER() OVER (PARTITION BY job ORDER BY queued_at DESC) AS n
           FROM job_runs WHERE trigger = 'cron' AND queued_at > ?1
             AND (status IN ('ok', 'failed') OR (status = 'running' AND queued_at <= ?2)))
         WHERE n <= 3 GROUP BY job HAVING COUNT(*) = 3 AND SUM(status = 'ok') = 0`,
      )
      .bind(now - DAY_MS, lost),
    db
      .prepare(
        `SELECT job FROM (
           SELECT j.value AS job, COALESCE(
             (SELECT queued_at FROM job_runs WHERE job = j.value AND trigger = 'cron'
                AND status = 'ok' ORDER BY queued_at DESC LIMIT 1),
             (SELECT queued_at FROM job_runs WHERE job = j.value AND trigger = 'cron'
                ORDER BY queued_at LIMIT 1)) AS good
           FROM json_each(?1) j) s
         WHERE good IS NOT NULL AND (
           SELECT COUNT(*) FROM job_runs WHERE job = ?2 AND trigger = 'cron'
             AND queued_at > s.good AND queued_at <= ?3) >= ?4`,
      )
      .bind(JSON.stringify(JOB_NAMES), JOB_NAMES[0], lost, KEEPER_LATE.stepTicks),
  ]);
  return [
    ...new Set([...(failing?.results ?? []), ...(late?.results ?? [])].map((r) => r.job)),
  ].sort();
}

/** The most stores asked whether a shared page still waits. */
const SHARES_ASKED = 50;

/** What waits for the admin for too long (#761). By its kind alone: not whose, nor how many. */
async function waiting(env: Env, now: number): Promise<Trouble[]> {
  const db = env.LIBRARY_DB;
  const shared = now - KEEPER_WAITS.sharedPage * DAY_MS;
  // As the portal lists them (`SHARED` in the API's reports.ts): one it does not show cannot wait.
  const open = `r.ended_at IS NULL AND r.opened_at IS NULL AND r.expires_at > ?1
    AND r.created_at <= ?2`;
  const item =
    "JOIN items i ON i.id = r.item_id AND i.user_id = r.user_id AND i.deleted_at IS NULL";
  const [data, page, invite, marks] = await db.batch<Record<string, string>>([
    db
      .prepare("SELECT 1 FROM data_requests WHERE answered_at IS NULL AND due_at <= ? LIMIT 1")
      .bind(now + KEEPER_WAITS.dataRequest * DAY_MS),
    db
      .prepare(
        `SELECT 1 FROM reports r JOIN users u ON u.id = r.user_id AND u.removal_at IS NULL ${item}
         WHERE ${open} LIMIT 1`,
      )
      .bind(now, shared),
    db
      .prepare("SELECT 1 FROM invite_requests WHERE created_at <= ? LIMIT 1")
      .bind(now - KEEPER_WAITS.inviteRequest * DAY_MS),
    // A library in a store of its own: the register knows where a share is, its store the rest.
    // The audit log says which were opened, so that only what still waits is asked about.
    db
      .prepare(
        `SELECT m.id, m.user_id AS member FROM report_marks m
         JOIN users u ON u.id = m.user_id AND u.removal_at IS NULL AND u.store = 'own'
         WHERE m.expires_at > ? AND m.expires_at <= ? AND m.id NOT IN (
           SELECT subject FROM admin_audit WHERE action = 'report.read' AND subject IS NOT NULL)
         ORDER BY m.expires_at LIMIT ${SHARES_ASKED}`,
      )
      .bind(now, shared + REPORT_DAYS * DAY_MS),
  ]);
  const found: Trouble[] = [];
  if (data?.results.length) found.push({ what: "data-request" });
  let shares = Boolean(page?.results.length);
  for (const { id, member } of reachesStores(env) ? (marks?.results ?? []) : []) {
    if (shares) break;
    try {
      shares = Boolean(
        await storeDatabase(env, member as string)
          .prepare(`SELECT 1 AS there FROM reports r ${item} WHERE ${open} AND r.id = ?3`)
          .bind(now, shared, id as string)
          .first(),
      );
    } catch (error) {
      // One store that is away says nothing of the database, nor of anybody else's share.
      console.error("a store did not say whether its share was opened", error);
    }
  }
  if (shares) found.push({ what: "shared-page" });
  if (invite?.results.length) found.push({ what: "invite-request" });
  return found;
}

export async function troubles(env: Env, now: number): Promise<Trouble[]> {
  const found: Trouble[] = [];
  const late = (last: number | null, start: number, hours: number) =>
    (last ?? start) < now - hours * HOUR_MS;

  try {
    const cron = await env.LIBRARY_DB.prepare(
      "SELECT MAX(started_at) AS at FROM job_runs WHERE trigger = 'cron'",
    ).first<{ at: number | null }>();
    if (cron?.at && late(cron.at, 0, KEEPER_LATE.schedule)) found.push({ what: "schedule" });
    for (const step of await stuckSteps(env.LIBRARY_DB, now)) found.push({ what: "step", step });
    // Kept messages that are no longer tried again wait for the admin (decision 1082).
    // A run of a job is the admin's own press of a button, and was never tried for a day.
    // The keeper is deployed first: for a moment the library may not have the table yet.
    const stuck = await env.LIBRARY_DB.prepare(
      "SELECT 1 AS there FROM dead_letters WHERE again_at IS NULL AND kind <> 'job' LIMIT 1",
    )
      .first()
      .catch((error: Error) => {
        if (/no such table/.test(error.message)) return null;
        throw error;
      });
    if (stuck) found.push({ what: "letters" });
    // The feeds Worker's database is its own: the API's step counts there and its run says it.
    const feeds = await env.LIBRARY_DB.prepare(
      `SELECT result ->> '$.failing' AS n FROM job_runs
       WHERE job = 'made-feeds' AND status = 'ok' ORDER BY queued_at DESC LIMIT 1`,
    ).first<{ n: number | null }>();
    if ((feeds?.n ?? 0) > 0) found.push({ what: "made-feeds" });
    found.push(...(await waiting(env, now)));
  } catch {
    found.push({ what: "database" });
  }

  const start = await since(env.KEEPER);
  const last = async (sql: string) =>
    (await env.KEEPER.prepare(sql).first<{ at: number | null }>())?.at ?? null;
  const good = "finished_at IS NOT NULL AND error IS NULL";
  if (
    late(
      await last(`SELECT MAX(started_at) AS at FROM backups WHERE ${good}`),
      start,
      KEEPER_LATE.backup,
    )
  )
    found.push({ what: "backup" });
  if (
    late(
      await last(`SELECT MAX(started_at) AS at FROM restores WHERE kind = 'test' AND ${good}`),
      start,
      KEEPER_LATE.restoreTest,
    )
  )
    found.push({ what: "restore-test" });
  // Files a night found gone although a row names them, until everybody's were put back since.
  const files = await env.KEEPER.prepare(
    `SELECT 1 AS there FROM backups b WHERE files_lost > 0 AND started_at > ? AND NOT EXISTS (
       SELECT 1 FROM restores r WHERE r.kind IN ('files', 'database') AND r.member IS NULL
         AND r.started_at > b.started_at AND ${good}) LIMIT 1`,
  )
    .bind(now - KEEPER_LATE.files * HOUR_MS)
    .first();
  if (files) found.push({ what: "files" });
  // Any hour of the last day, since the Watch may look hours after a burst (#838): six rows of ten
  // minutes, by the moment each begins, so that no two errors in it are more than an hour apart.
  // The web app's are left out, since a member's browser sends them and could send many; a failed
  // save, a failed run and a failed store have an alert of their own, and a search without its
  // meaning half was still answered.
  const errors = await env.KEEPER.prepare(
    `SELECT 1 AS there FROM (
       SELECT SUM(SUM(count)) OVER (ORDER BY slot
         RANGE BETWEEN ${HOUR_MS - SLOT_MS} PRECEDING AND CURRENT ROW) AS n
       FROM faults WHERE slot > ? AND worker NOT IN ('web', 'iphone') AND place NOT GLOB 'stage *'
         AND place NOT GLOB 'store *' AND place NOT GLOB 'run *' AND place <> 'search by meaning'
       GROUP BY slot)
     WHERE n >= ? LIMIT 1`,
  )
    .bind(now - KEEPER_LATE.errorsFor * HOUR_MS, KEEPER_LATE.errors)
    .first();
  if (errors) found.push({ what: "errors" });
  const saves = await env.KEEPER.prepare(
    "SELECT 1 AS there FROM faults WHERE place GLOB 'stage *' AND slot > ? LIMIT 1",
  )
    .bind(now - KEEPER_LATE.saves * HOUR_MS)
    .first();
  if (saves) found.push({ what: "saves" });
  // One run that failed is tried again by itself, or by the member who asked: several are not.
  const runs = await env.KEEPER.prepare(
    "SELECT SUM(count) AS n FROM faults WHERE place GLOB 'run *' AND slot > ?",
  )
    .bind(now - KEEPER_LATE.runsWithin * HOUR_MS)
    .first<{ n: number | null }>();
  if ((runs?.n ?? 0) >= KEEPER_LATE.runs) found.push({ what: "runs" });
  // Failures at three different times of the day, or one store that stopped looking (#837). A
  // store that failed once looks again in minutes, and when that went well there is nothing to say.
  const stores = await env.KEEPER.prepare(
    `SELECT COUNT(DISTINCT slot) AS times, MAX(kind = 'asleep') AS asleep
     FROM faults WHERE place GLOB 'store *' AND slot > ?`,
  )
    .bind(now - KEEPER_LATE.stores * HOUR_MS)
    .first<{ times: number; asleep: number | null }>();
  if (stores && (stores.asleep || stores.times >= KEEPER_LATE.storeFailures))
    found.push({ what: "stores" });
  return found;
}

/** What the portal's Health page shows. */
export async function health(env: Env, now: number): Promise<KeeperHealth> {
  const [faults, backups, restores] = (await env.KEEPER.batch([
    env.KEEPER.prepare(
      `SELECT worker, place, kind, frame, SUM(count) AS count, MIN(first_at) AS firstAt,
         MAX(last_at) AS lastAt, SUM(CASE WHEN slot > ?2 THEN count ELSE 0 END) AS today
       FROM faults WHERE slot > ?1 GROUP BY worker, place, kind, frame
       ORDER BY lastAt DESC LIMIT 100`,
    ).bind(now - 7 * 24 * HOUR_MS, now - 24 * HOUR_MS),
    env.KEEPER.prepare(
      `SELECT id, started_at AS startedAt, finished_at AS finishedAt, rows, bytes, files,
         files_bytes AS filesBytes, files_gone AS filesGone, files_lost AS filesLost, error
       FROM backups ORDER BY started_at DESC LIMIT 7`,
    ),
    env.KEEPER.prepare(
      `SELECT id, kind, backup_id AS backup, started_at AS startedAt, finished_at AS finishedAt,
         rows, skipped, files, error FROM restores ORDER BY started_at DESC LIMIT 7`,
    ),
  ])) as [
    D1Result<FaultCount>,
    D1Result<KeeperHealth["backups"][number]>,
    D1Result<KeeperHealth["restores"][number]>,
  ];
  return {
    troubles: await troubles(env, now),
    faults: faults.results,
    backups: backups.results,
    restores: restores.results,
  };
}
