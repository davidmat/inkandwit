/**
 * Whether all is well (docs/operations.md, "Alerts"), in fixed words: the "Watch" workflow asks
 * several times a day at the keeper's address and keeps a GitHub issue open for each word it hears. Anyone
 * can ask, so an answer holds no figure, no error and no name but those of the app's own steps.
 */
import { type FaultCount, KEEPER_LATE, type KeeperHealth, type Trouble } from "@library/schema";

const HOUR_MS = 3600_000;

/** The table of applied migrations says since when there is something to expect. */
async function since(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT MIN(applied_at) AS at FROM d1_migrations")
    .first<{ at: string | null }>();
  // SQLite's CURRENT_TIMESTAMP is UTC and does not say so.
  return row?.at ? Date.parse(`${row.at.replace(" ", "T")}Z`) : 0;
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
    // A step is in trouble when its last three runs failed: one failure is retried by the next.
    const { results } = await env.LIBRARY_DB.prepare(
      `SELECT job FROM (
         SELECT job, status, ROW_NUMBER() OVER (PARTITION BY job ORDER BY queued_at DESC) AS n
         FROM job_runs WHERE trigger = 'cron' AND queued_at > ? AND status IN ('ok', 'failed'))
       WHERE n <= 3 GROUP BY job HAVING COUNT(*) = 3 AND SUM(status = 'failed') = 3 ORDER BY job`,
    )
      .bind(now - 24 * HOUR_MS)
      .all<{ job: string }>();
    for (const { job } of results) found.push({ what: "step", step: job });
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
  // By the moment a row begins, so that none counts errors of more than an hour ago.
  // The web app's are left out, since a member's browser sends them and could send many; a failed
  // save and a failed run have alerts of their own.
  const errors = await env.KEEPER.prepare(
    "SELECT SUM(count) AS n FROM faults WHERE slot > ? AND worker NOT IN ('web', 'iphone') AND place NOT GLOB 'stage *' AND place NOT GLOB 'run *'",
  )
    .bind(now - HOUR_MS)
    .first<{ n: number | null }>();
  if ((errors?.n ?? 0) >= KEEPER_LATE.errors) found.push({ what: "errors" });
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
         files_bytes AS filesBytes, error FROM backups ORDER BY started_at DESC LIMIT 7`,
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
