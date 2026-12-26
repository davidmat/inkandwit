/**
 * A store's housekeeping (#557, decision 1009): what the schedule's steps `stalled`,
 * `periodicals`, `bulletin` and `summaries` do for every library in the database, done by a store
 * for its own. Each is the step's own function, given the member's bindings: its statement reads
 * the library `env.DB` holds, which here is one member's. None of it asks a model but the
 * rewriting of old summaries, which is left to a member who has been here lately (decision 990).
 */

import { stagesAgain } from "../again";
import { SEEN_WITHIN_MS } from "../agent/idle";
import { modelsFor } from "../ai";
import { fadeCards, reportChanges, usersWithUnreported } from "../cards";
import { pruneChat } from "../chat";
import { backfillPending } from "../encyclopedia/pending";
import { rewriteOldSummaries } from "../enrichment";
import { runSchedule } from "../periodicals";
import { stalledStages } from "../pipeline";
import { retryUnrendered } from "../unrendered";
import { now } from "../util";
import { registerOf } from "./database";

const DAY_MS = 86_400_000;
/** How often a store that is awake looks, as the shared schedule does. */
export const TICK_MS = 15 * 60_000;
/**
 * A member's subscriptions are checked for this long after they were last here: an entry lives
 * thirty days, so one fetched for a member gone longer would run out unread.
 */
export const FEEDS_WITHIN_MS = 30 * DAY_MS;

/**
 * Does the housekeeping of the library in `env.DB` for its member, and answers when the store
 * has to look again for it, or null when nothing of it waits: a stage that is on its way or is to
 * be tried again, a card that will fade, a subscription that will be due. One part that fails
 * keeps no other waiting.
 */
export async function memberUpkeep(env: Env, id: string, at = now()): Promise<number | null> {
  const library = env.DB;
  const account = await registerOf(library)
    .prepare("SELECT paused_at, seen_at FROM users WHERE id = ?")
    .bind(id)
    .first<{ paused_at: number | null; seen_at: number | null }>();
  if (!account || account.paused_at !== null) return null;
  const seen = (account.seen_at ?? 0) > at - SEEN_WITHIN_MS;
  const reads = (account.seen_at ?? 0) > at - FEEDS_WITHIN_MS;
  const part = async (name: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      console.error("A store's housekeeping failed", name, error);
    }
  };

  await part("stalled", () => stalledStages(env, at));
  await part("again", () => stagesAgain(env, at));
  await part("unrendered", () => retryUnrendered(env));
  if (reads) await part("periodicals", () => runSchedule(env, at));
  await part("bulletin", async () => {
    await fadeCards(library, at);
    for (const userId of await usersWithUnreported(library)) await reportChanges(library, userId);
    await pruneChat(library, at);
  });
  if (seen) {
    await part("summaries", () => rewriteOldSummaries(env, (userId) => modelsFor(env, userId)));
    // Items saved before the Encyclopedia existed, a batch a look.
    await part("backfill", () => backfillPending(library, at));
  }

  // The stages `stagesAgain` takes, and no other: one it leaves (its item is in Deleted, its page
  // waits for rendering) has a time that stays in the past, and would wake the store for good.
  const waits = await library
    .prepare(
      `SELECT
         (SELECT 1 FROM jobs WHERE user_id = ?1 AND status IN ('queued', 'running') LIMIT 1) AS working,
         (SELECT MIN(j.again_at) FROM jobs j
            JOIN items i ON i.id = j.item_id AND i.user_id = j.user_id AND i.deleted_at IS NULL
            WHERE j.user_id = ?1 AND j.again_at IS NOT NULL AND j.status = 'failed'
              AND j.unrendered_at IS NULL) AS again,
         (SELECT MIN(fades_at) FROM cards WHERE user_id = ?1 AND state IN ('new', 'seen')
            AND deleted_at IS NULL) AS fades,
         (SELECT MIN(next_check_at) FROM sources WHERE user_id = ?1 AND deleted_at IS NULL) AS due`,
    )
    .bind(id)
    .first<{
      working: number | null;
      again: number | null;
      fades: number | null;
      due: number | null;
    }>();
  const times = [
    // A stage on its way is looked at again at the schedule's step while the member is around.
    // What still waits for a member who is away waits for something that is everyone's (the
    // account rests, a service is switched off), and is looked at once a day.
    waits?.working ? at + (seen ? TICK_MS : DAY_MS) : null,
    waits?.again ?? null,
    waits?.fades ?? null,
    reads ? (waits?.due ?? null) : null,
  ].filter((time): time is number => time !== null);
  // Never sooner than the schedule's step: what was due and is still there is tried then.
  return times.length ? Math.max(Math.min(...times), at + TICK_MS) : null;
}
