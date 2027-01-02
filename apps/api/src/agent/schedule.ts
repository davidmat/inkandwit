/**
 * When the Librarian runs on a schedule (decision 36): the cron trigger calls this every 15
 * minutes. A user whose daily review is due gets one, and a discovery run on the web once a week
 * (decision 186; a day it is skipped, as when the budget is past 80%, the next review tries
 * again); a user whose feeds have brought enough gets a reading run, four a day at most (`idle.ts`).
 * Operation ids make a repeated call the same run. `force` (the portal's "Run now", decision
 * 370) treats every account as due, with no limit on how many; the operation ids still allow one review a day, one discovery
 * a week and one forced reading an hour.
 */
import type { JobName } from "@library/schema";
import { askAgain } from "../encyclopedia/ask";
import { askAgainAt } from "../encyclopedia/comments";
import { backfillDaily, SETTLE_MS } from "../encyclopedia/pending";
import { backfillSourcePages } from "../encyclopedia/sources";
import type { PipelineMessage } from "../pipeline";
import { countCheck, MAX_CHECKS, stalledChecks, withholdUnchecked } from "../publicist";
import { registerOf } from "../store/database";
import { TICK_MS } from "../store/upkeep";
import { now } from "../util";
import {
  feedsGathered,
  feedsSlot,
  noteFeedsRead,
  SEEN_WITHIN_MS,
  SLICE_EVERY_MS,
  seenSql,
} from "./idle";
import { type AgentRuntime, agentRuntime } from "./runtime";

/**
 * SQL: true for an account whose library is in the shared database. A library in its member's
 * own store does its scheduled work by itself (`memberSchedule`, by the store's alarm), so the
 * schedule leaves it alone, and a member who is away wakes no store (decision 990). "Run now"
 * in the portal is asked for by a person, and reaches every account. The picks that look into a
 * library's tables (what to read, compile and keep up) find only libraries of the shared
 * database, and say so, since a library's rows may still be there while it is being moved.
 */
const notByItself = (alias: string, force: boolean) =>
  force ? "1 = 1" : `${alias}.store = 'shared'`;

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
         AND ${notByItself("u", force)}
       ORDER BY u.librarian_review_at LIMIT ?`,
    )
      .bind(seenAfter, force ? Number.MAX_SAFE_INTEGER : at, force ? EVERY_USER : limit)
      .all<{ id: string; seen: number }>(),
    // Entries are read ahead only for a member who has been here lately (decision 990): the
    // others' stay unread, and are read once their member is back, unless they expired by then.
    env.DB.prepare(
      // Asked of the accounts, not of the entries: with nobody here it reads no entry at all, and
      // for a member who is here one look in `entries_waiting` answers it (issue #506). An account
      // whose feeds were read in the last six hours waits outside the tick (decision 1820).
      force
        ? `SELECT u.id FROM users u WHERE u.paused_at IS NULL AND ${seenSql("u")} AND u.store = 'shared'
             AND EXISTS (SELECT 1 FROM entries e WHERE e.user_id = u.id AND e.state = 'unread'
               AND e.deleted_at IS NULL AND e.expires_at > ?2)
           LIMIT ?3`
        : `SELECT u.id FROM users u WHERE u.paused_at IS NULL AND ${seenSql("u")} AND u.store = 'shared'
             AND COALESCE(u.librarian_feeds_at, 0) <= ?2 AND ${feedsGathered("u.id", "?2")}
           ORDER BY u.librarian_feeds_at LIMIT ?3`,
    )
      .bind(seenAfter, at, force ? EVERY_USER : limit)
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
      .run(id, { kind: "periodicals" }, force ? `periodicals:${hour}` : feedsSlot(at))
      .then(() => noteFeedsRead(env.DB, id, at))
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
       AND ${notByItself("users", force)}
     ORDER BY publicist_pitch_at LIMIT ?`,
  )
    .bind(force ? Number.MAX_SAFE_INTEGER : at, force ? EVERY_USER : USERS_PER_RUN)
    .all<{ id: string }>();
  let pitchRuns = 0;
  for (const { id } of due.results)
    await runtime
      .run(id, force ? { kind: "pitches", always: true } : { kind: "pitches" }, `pitches:${day}`)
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
         AND u.store = 'shared'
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
 * run; once a day each user with pages gets an upkeep run; and a comment nobody answered is asked
 * about again. `force` compiles waiting material
 * without waiting for it to settle and runs upkeep for every account with pages; the operation
 * ids still allow one compile a minute and one upkeep a day.
 */
export async function encyclopediaSchedule(
  env: Env,
  runtime: AgentRuntime = agentRuntime(env),
  at = now(),
  { force = false, limit = USERS_PER_RUN }: { force?: boolean; limit?: number } = {},
): Promise<{ sources: number; compiles: number; upkeeps: number; comments: number }> {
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
         AND u.store = 'shared'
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
  const comments = await askAgainEverywhere(env, runtime, at, force ? EVERY_USER : limit).catch(
    (error) => {
      console.error("Asking about waiting comments failed", error);
      return 0;
    },
  );
  return { sources, compiles, upkeeps, comments };
}

/** Comments that still wait for an answer, in the libraries of the shared database. */
async function askAgainEverywhere(
  env: Env,
  runtime: AgentRuntime,
  at: number,
  limit: number,
): Promise<number> {
  const { results } = await env.DB.prepare(
    // From the comments that wait, which are few, to their accounts.
    `SELECT DISTINCT u.id FROM page_comments c INDEXED BY page_comments_waiting
     CROSS JOIN users u ON u.id = c.user_id
     WHERE c.state <> 'answered' AND c.deleted_at IS NULL AND ${askAgainAt("c")} <= ?
       AND u.paused_at IS NULL AND u.store = 'shared' LIMIT ?`,
  )
    .bind(at, limit)
    .all<{ id: string }>();
  let asked = 0;
  for (const { id } of results)
    asked += await askAgain(env, id, at, runtime).catch((error) => {
      console.error("Asking about a member's comments failed", id, error);
      return 0;
    });
  return asked;
}

const DAY_MS = 24 * 3600_000;

/** What a store's look at its schedule answers. */
export interface Look {
  /** When to look again, or null when nothing waits and nobody is here. */
  next: number | null;
  /**
   * Set when the only reason to look again is material of a member who is away that a run was
   * asked to take in: the time of its newest mark. A store that is told the same marks look after
   * look waits longer each time (`MemberStore.whileStuck`), since a run that keeps failing must
   * not keep it awake (decision 990).
   */
  stuck: number | null;
}

const ASLEEP: Look = { next: null, stuck: null };

/**
 * The schedule for one member, whose library is in their own store (decision 998, #557): what
 * `librarianSchedule`, `publicistSchedule` and `encyclopediaSchedule` do for the accounts they
 * choose, done here for the one the store belongs to, by the store's alarm. `env.DB` is the
 * library, and the account's row is asked of the register, by its id.
 *
 * Answers when the store should look again, or null to sleep: a member who was not seen lately
 * and has no new material waiting wakes no store (decision 990). The store wakes again by
 * itself when something is marked for the Encyclopedia or the member comes back.
 */
export async function memberSchedule(
  env: Env,
  id: string,
  at = now(),
  runtime: AgentRuntime = agentRuntime(env),
  asked?: JobName,
): Promise<Look> {
  const library = env.DB;
  const account = await registerOf(library)
    .prepare(
      `SELECT paused_at, seen_at, librarian_review_at, librarian_feeds_at, publicist_pitch_at, encyclopedia_upkeep_at
       FROM users WHERE id = ?`,
    )
    .bind(id)
    .first<{
      paused_at: number | null;
      seen_at: number | null;
      librarian_review_at: number | null;
      librarian_feeds_at: number | null;
      publicist_pitch_at: number | null;
      encyclopedia_upkeep_at: number | null;
    }>();
  // A closed account's library is left as it is, and taken up again once it is resumed: the
  // member's next visit wakes the store.
  if (!account || account.paused_at !== null) return ASLEEP;
  const seen = (account.seen_at ?? 0) > at - SEEN_WITHIN_MS;
  const day = new Date(at).toISOString().slice(0, 10);
  const run = (task: Parameters<AgentRuntime["run"]>[1], operation: string) =>
    runtime.run(id, task, operation).catch((error) => {
      console.error("A store's scheduled run failed", task.kind, error);
      return null;
    });

  // The Librarian: the day's review, the week's discovery and the reading of new entries.
  // "Run now" of the Librarian's step is the shared schedule's forced one: a review whether or not
  // one is due or the library has changed, under an operation of its own, the week's discovery
  // and a reading for a member who is away too.
  const librarian = asked === "librarian";
  if (librarian) await run({ kind: "review", always: true }, `review:${day}:now`);
  else if (account.librarian_review_at === null || account.librarian_review_at <= at)
    await run({ kind: "review" }, `review:${day}`);
  if (
    librarian ||
    (seen && (account.librarian_review_at === null || account.librarian_review_at <= at))
  )
    await run({ kind: "discover" }, `discover:${isoWeek(at)}`);
  if (librarian || (seen && (account.librarian_feeds_at ?? 0) <= at)) {
    const unread = await library
      .prepare(
        librarian
          ? `SELECT 1 WHERE EXISTS (SELECT 1 FROM entries WHERE user_id = ?1 AND state = 'unread'
               AND deleted_at IS NULL AND expires_at > ?2)`
          : `SELECT 1 WHERE ${feedsGathered("?1", "?2")}`,
      )
      .bind(id, at)
      .first();
    const operation = librarian
      ? `periodicals:${new Date(at).toISOString().slice(0, 13)}`
      : feedsSlot(at);
    if (unread && (await run({ kind: "periodicals" }, operation)))
      await noteFeedsRead(library, id, at);
  }

  // The Publicist: the day's pitches, and a check that did not finish.
  // "Run now" of the Publicist's step takes the account as due; the operation still allows one
  // pitch run a day.
  if (
    asked === "publicist" ||
    account.publicist_pitch_at === null ||
    account.publicist_pitch_at <= at
  )
    await run(
      asked === "publicist" ? { kind: "pitches", always: true } : { kind: "pitches" },
      `pitches:${day}`,
    );
  for (const stalled of await stalledChecks(library, at)) {
    if (stalled.checks >= MAX_CHECKS) {
      await withholdUnchecked(library, stalled.userId, stalled.pitchId, at);
      continue;
    }
    const check = await countCheck(library, stalled.userId, stalled.pitchId, at);
    if (check === null) continue;
    await env.INGEST.send({
      stage: "ground",
      userId: stalled.userId,
      pitchId: stalled.pitchId,
      check,
    } satisfies PipelineMessage).catch(() => {});
  }

  // The Encyclopedia: source pages that lack a body, new material that has settled, upkeep.
  await backfillSourcePages(library).catch((error) =>
    console.error("A store's source page backfill failed", error),
  );
  // The time of the newest mark is the mark's own here, since a store has no account's row.
  const marks = await library
    .prepare(
      `SELECT MAX(created_at) AS newest, MAX(CASE WHEN taken_at IS NULL THEN created_at END) AS waiting
       FROM encyclopedia_pending WHERE user_id = ?`,
    )
    .bind(id)
    .first<{ newest: number | null; waiting: number | null }>();
  const waiting = marks?.waiting ?? null;
  // "Run now" of the Encyclopedia's step compiles what waits before it has settled, and keeps up
  // every library with pages, as it does for the libraries of the database.
  const forced = asked === "encyclopedia";
  if (waiting !== null && (forced || waiting <= at - SETTLE_MS))
    await run({ kind: "compile" }, `compile:${new Date(at).toISOString().slice(0, 16)}`);
  const upkept = account.encyclopedia_upkeep_at ?? 0;
  if (
    forced ||
    (upkept <= at - DAY_MS &&
      // Daily while new material keeps arriving; with none since the last upkeep, once a week and
      // only for a member who has been here lately (decision 990).
      ((marks?.newest ?? 0) > upkept || (upkept <= at - SLICE_EVERY_MS && seen)))
  ) {
    const pages = await library
      .prepare(
        `SELECT 1 FROM pages WHERE user_id = ? AND kind <> 'source' AND status = 'active'
           AND deleted_at IS NULL LIMIT 1`,
      )
      .bind(id)
      .first();
    if (pages) await run({ kind: "upkeep" }, `upkeep:${day}`);
  }

  // Awake while the member is around or material waits: as often as the schedule's step, and
  // sooner when a mark is about to settle.
  const settles = waiting !== null && waiting > at - SETTLE_MS ? waiting + SETTLE_MS : null;
  if (seen)
    return { next: Math.min(at + TICK_MS, settles ?? Number.POSITIVE_INFINITY), stuck: null };
  if (waiting === null) return ASLEEP;
  if (settles !== null) return { next: settles, stuck: null };
  // Material of a member who is away was handed to the Librarian just now. Whether that run
  // takes it in shows at the next look, so the store is told which marks it is waiting for.
  return { next: at + TICK_MS, stuck: waiting };
}
