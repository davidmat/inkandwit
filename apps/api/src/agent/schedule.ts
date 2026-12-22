/**
 * When the Librarian runs on a schedule (decision 36): the cron trigger calls this every 15
 * minutes. A user whose daily review is due gets one, and a discovery run on the web once a week
 * (decision 186; a day it is skipped, as when the budget is past 80%, the next review tries
 * again); a user with unread Periodicals entries gets a reading run at most once an hour.
 * Operation ids make a repeated call the same run. `force` (the admin page's "Run now", decision
 * 370) treats every account as due, with no limit on how many; the operation ids still allow one review a day, one discovery
 * a week and one reading an hour.
 */
import { backfillDaily, SETTLE_MS } from "../encyclopedia/pending";
import { backfillSourcePages } from "../encyclopedia/sources";
import type { PipelineMessage } from "../pipeline";
import { countCheck, MAX_CHECKS, stalledChecks, withholdUnchecked } from "../publicist";
import { now } from "../util";
import { SEEN_WITHIN_MS, SLICE_EVERY_MS, seenSql } from "./idle";
import { type AgentRuntime, agentRuntime } from "./runtime";

/** Users handled per scheduler call, for each kind of run. */
const USERS_PER_RUN = 100;
/** A forced run reaches every account (SQLite's "no limit"). */
const EVERY_USER = -1;

export async function librarianSchedule(
  env: Env,
  runtime: AgentRuntime = agentRuntime(env),
  at = now(),
  { force = false, limit = USERS_PER_RUN }: { force?: boolean; limit?: number } = {},
): Promise<{ reviews: number; readings: number }> {
  const day = new Date(at).toISOString().slice(0, 10);
  const week = isoWeek(at);
  const hour = new Date(at).toISOString().slice(0, 13);
  // "Run now" asks for every account's runs, whether or not its member has been here.
  const seenAfter = force ? -1 : at - SEEN_WITHIN_MS;
  const [due, reading] = await Promise.all([
    env.DB.prepare(
      `SELECT u.id, ${seenSql("u")} AS seen FROM users u
       WHERE u.paused_at IS NULL AND (u.librarian_review_at IS NULL OR u.librarian_review_at <= ?)
       ORDER BY u.librarian_review_at LIMIT ?`,
    )
      .bind(seenAfter, force ? Number.MAX_SAFE_INTEGER : at, force ? EVERY_USER : limit)
      .all<{ id: string; seen: number }>(),
    // Entries are read ahead only for a member who has been here lately (decision 990): the
    // others' stay unread, and are read once their member is back, unless they expired by then.
    env.DB.prepare(
      // Asked of the accounts, not of the entries: with nobody here it reads no entry at all, and
      // for a member who is here one look in `entries_waiting` answers it (issue #506).
      `SELECT u.id FROM users u WHERE u.paused_at IS NULL AND ${seenSql("u")}
         AND EXISTS (SELECT 1 FROM entries e WHERE e.user_id = u.id AND e.state = 'unread'
           AND e.deleted_at IS NULL AND e.expires_at > ?)
       LIMIT ?`,
    )
      .bind(seenAfter, at, limit)
      .all<{ id: string }>(),
  ]);
  let reviews = 0;
  let readings = 0;
  // One user's failure never holds up the others; the next scheduler call tries again.
  // "Run now" has an operation of its own: the day's review may be done already, with nothing
  // new to look at, and its record would answer for this one too.
  for (const { id } of due.results)
    await runtime
      .run(
        id,
        force ? { kind: "review", always: true } : { kind: "review" },
        force ? `review:${day}:now` : `review:${day}`,
      )
      .then(() => reviews++)
      .catch((error) => console.error("Librarian review failed", id, error));
  // Discovery looks for new things to read: only for a member who is here to read them.
  for (const { id } of due.results.filter((user) => user.seen))
    await runtime
      .run(id, { kind: "discover" }, `discover:${week}`)
      .catch((error) => console.error("Librarian discovery failed", id, error));
  for (const { id } of reading.results)
    await runtime
      .run(id, { kind: "periodicals" }, `periodicals:${hour}`)
      .then(() => readings++)
      .catch((error) => console.error("Librarian reading failed", id, error));
  return { reviews, readings };
}

/** The ISO 8601 week of a time, such as `2026-W50`. */
export function isoWeek(at: number): string {
  const date = new Date(at);
  // The week belongs to the year of its Thursday, and week 1 holds the year's first Thursday.
  const monday = (date.getUTCDay() + 6) % 7;
  const thursday = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() - monday + 3,
  );
  const year = new Date(thursday).getUTCFullYear();
  const week = 1 + Math.floor((thursday - Date.UTC(year, 0, 1)) / (7 * 86_400_000));
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/**
 * When the Publicist runs (decision 51): once a day per user it looks for pitches, and pitches
 * whose grounding check did not finish are checked again, or withheld after three tries. `force`
 * treats every account as due; the operation id still allows one pitch run a day.
 */
export async function publicistSchedule(
  env: Env,
  runtime: AgentRuntime = agentRuntime(env),
  at = now(),
  { force = false }: { force?: boolean } = {},
): Promise<{ pitchRuns: number; rechecks: number }> {
  const day = new Date(at).toISOString().slice(0, 10);
  const due = await env.DB.prepare(
    `SELECT id FROM users WHERE paused_at IS NULL AND (publicist_pitch_at IS NULL OR publicist_pitch_at <= ?)
     ORDER BY publicist_pitch_at LIMIT ?`,
  )
    .bind(force ? Number.MAX_SAFE_INTEGER : at, force ? EVERY_USER : USERS_PER_RUN)
    .all<{ id: string }>();
  let pitchRuns = 0;
  for (const { id } of due.results)
    await runtime
      .run(id, { kind: "pitches" }, `pitches:${day}`)
      .then(() => pitchRuns++)
      .catch((error) => console.error("Publicist pitch run failed", id, error));
  let rechecks = 0;
  for (const stalled of await stalledChecks(env.DB, at)) {
    if (stalled.checks >= MAX_CHECKS) {
      await withholdUnchecked(env.DB, stalled.userId, stalled.pitchId, at);
      continue;
    }
    const check = await countCheck(env.DB, stalled.userId, stalled.pitchId, at);
    if (check === null) continue;
    await env.INGEST.send({
      stage: "ground",
      userId: stalled.userId,
      pitchId: stalled.pitchId,
      check,
    } satisfies PipelineMessage).catch(() => {});
    rechecks++;
  }
  return { pitchRuns, rechecks };
}

/**
 * Users whose new material has settled: something is waiting and nothing new arrived for
 * SETTLE_MS (decision 214), oldest activity first.
 */
export async function dueForCompile(
  db: D1Database,
  at: number,
  limit = USERS_PER_RUN,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id FROM users u WHERE u.paused_at IS NULL AND COALESCE(u.encyclopedia_activity_at, 0) <= ?
         AND EXISTS (SELECT 1 FROM encyclopedia_pending p WHERE p.user_id = u.id AND p.taken_at IS NULL)
       ORDER BY u.encyclopedia_activity_at LIMIT ?`,
    )
    .bind(at - SETTLE_MS, limit)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

/**
 * When the Encyclopedia is worked on (decisions 214 and 215): source pages that still lack a body
 * are written (no model); a user whose new material has settled for `SETTLE_MS` gets a compile
 * run; and once a day each user with pages gets an upkeep run. `force` compiles waiting material
 * without waiting for it to settle and runs upkeep for every account with pages; the operation
 * ids still allow one compile a minute and one upkeep a day.
 */
export async function encyclopediaSchedule(
  env: Env,
  runtime: AgentRuntime = agentRuntime(env),
  at = now(),
  { force = false, limit = USERS_PER_RUN }: { force?: boolean; limit?: number } = {},
): Promise<{ sources: number; compiles: number; upkeeps: number }> {
  const sources = await backfillSourcePages(env.DB).catch((error) => {
    console.error("Source page backfill failed", error);
    return 0;
  });
  await backfillDaily(env.DB, at, force).catch((error) =>
    console.error("Pending backfill failed", error),
  );
  const slot = new Date(at).toISOString().slice(0, 16);
  const day = new Date(at).toISOString().slice(0, 10);
  const [settled, upkeep] = await Promise.all([
    force ? dueForCompile(env.DB, at + SETTLE_MS, EVERY_USER) : dueForCompile(env.DB, at, limit),
    env.DB.prepare(
      // Upkeep is daily while new material keeps arriving. With none since the last upkeep, its
      // rotating slice is looked at once a week, and only for a member who has been here lately
      // (decision 990): the filter is in the statement, so an account that waits never takes a
      // place among the hundred of a tick.
      `SELECT u.id FROM users u WHERE u.paused_at IS NULL AND COALESCE(u.encyclopedia_upkeep_at, 0) <= ?1
         AND EXISTS (SELECT 1 FROM pages p WHERE p.user_id = u.id AND p.kind <> 'source' AND p.status = 'active' AND p.deleted_at IS NULL)
         AND (?2 = 1
           OR COALESCE(u.encyclopedia_activity_at, 0) > COALESCE(u.encyclopedia_upkeep_at, 0)
           OR (COALESCE(u.encyclopedia_upkeep_at, 0) <= ?3 AND COALESCE(u.seen_at, 0) > ?4))
       ORDER BY u.encyclopedia_upkeep_at LIMIT ?5`,
    )
      .bind(
        force ? Number.MAX_SAFE_INTEGER : at - DAY_MS,
        force ? 1 : 0,
        at - SLICE_EVERY_MS,
        at - SEEN_WITHIN_MS,
        force ? EVERY_USER : limit,
      )
      .all<{ id: string }>(),
  ]);
  let compiles = 0;
  for (const id of settled)
    await runtime
      .run(id, { kind: "compile" }, `compile:${slot}`)
      .then(() => compiles++)
      .catch((error) => console.error("Encyclopedia compile failed", id, error));
  let upkeeps = 0;
  for (const { id } of upkeep.results)
    await runtime
      .run(id, { kind: "upkeep" }, `upkeep:${day}`)
      .then(() => upkeeps++)
      .catch((error) => console.error("Encyclopedia upkeep failed", id, error));
  return { sources, compiles, upkeeps };
}

const DAY_MS = 24 * 3600_000;
