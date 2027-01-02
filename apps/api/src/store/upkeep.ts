/**
 * A store's housekeeping (#557, decision 1009): what the schedule's steps `stalled`,
 * `periodicals`, `bulletin`, `summaries` and `retention` do for every library in the database, done by a store
 * for its own. Each is the step's own function, given the member's bindings: its statement reads
 * the library `env.DB` holds, which here is one member's. None of it asks a model but the
 * rewriting of old summaries, which is left to a member who has been here lately (decision 990).
 */

import type { JobName } from "@library/schema";
import { stagesAgain } from "../again";
import { SEEN_WITHIN_MS } from "../agent/idle";
import { modelsFor } from "../ai";
import { fadeCards, reportChanges, usersWithUnreported } from "../cards";
import { pruneChat } from "../chat";
import { finishPurges } from "../deletion";
import { askAgain } from "../encyclopedia/ask";
import { askAgainAt } from "../encyclopedia/comments";
import { backfillPending } from "../encyclopedia/pending";
import { rewriteOldSummaries } from "../enrichment";
import { backfillPassages } from "../passages";
import { runSchedule } from "../periodicals";
import { stalledStages } from "../pipeline";
import { memberPush } from "../push";
import { endExpiredReports, REPORT_ANSWER_MS } from "../reports";
import { retentionDue, runRetention } from "../retention";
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
 * be tried again, a card that will fade, a subscription that will be due, a row whose period
 * will be over. One part that fails
 * keeps no other waiting.
 */
export async function memberUpkeep(
  env: Env,
  id: string,
  at = now(),
  asked?: JobName,
  /** Told the name of a part that failed. */
  failed: (part: string, error: unknown) => void = (part, error) =>
    console.error("A store's housekeeping failed", part, error),
): Promise<number | null> {
  const library = env.DB;
  const account = await registerOf(library)
    .prepare("SELECT paused_at, seen_at FROM users WHERE id = ?")
    .bind(id)
    .first<{ paused_at: number | null; seen_at: number | null }>();
  if (!account) return null;
  const seen = (account.seen_at ?? 0) > at - SEEN_WITHIN_MS;
  const reads = (account.seen_at ?? 0) > at - FEEDS_WITHIN_MS;
  const part = async (name: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      failed(name, error);
    }
  };

  // What is past its period goes (docs/retention.md), whoever is away and whether the account is
  // open or not: a thing a member deleted leaves after its thirty days (decision 1150).
  let leaves: number | null = null;
  await part("retention", async () => {
    // A look that fails (a file that would not go, a kind that broke) is made again tomorrow:
    // set first, so that nothing thrown below leaves what is past its period with no alarm.
    leaves = at + DAY_MS;
    const gone = await runRetention(env, at);
    const due = await retentionDue(library);
    leaves = null;
    if (due === null) return;
    // More may wait when this look took something. Otherwise at its time, and not before
    // tomorrow: the time can lie before a row is really due.
    const took = Object.values(gone).some((count) => count > 0);
    leaves = took ? at + TICK_MS : Math.max(due, at + DAY_MS);
  });
  // And what deleting for good began and did not end, looked at again until it has (decision 1516).
  let purges: number | null = at + TICK_MS;
  await part("purges", async () => {
    if (!(await finishPurges(env, at)).left) purges = null;
  });
  // A closed account's library is otherwise left as it is.
  if (account.paused_at !== null)
    return leaves === null || purges === null ? (leaves ?? purges) : Math.min(leaves, purges);

  await part("stalled", () => stalledStages(env, at));
  await part("again", () => stagesAgain(env, at));
  await part("unrendered", () => retryUnrendered(env));
  // "Run now" of the step checks subscriptions that are not due yet, whoever is away.
  if (reads || asked === "periodicals")
    await part("periodicals", () => runSchedule(env, at, { force: asked === "periodicals" }));
  await part("bulletin", async () => {
    await fadeCards(library, at);
    for (const userId of await usersWithUnreported(library)) await reportChanges(library, userId);
    await pruneChat(library, at);
  });
  // A share with the admin that its member stopped, that ran out, or whose answer is old, leaves.
  await part("reports", () => endExpiredReports(library, at));
  // After the cards are made and faded: the member is told of a new one, once a day at most.
  let tells: number | null = null;
  await part("push", async () => {
    tells = await memberPush(env, id, at);
  });
  // "Run now" of the summaries' step rewrites them for a member who is away too, as the shared
  // step does for every library.
  if (seen || asked === "summaries") {
    await part("summaries", () => rewriteOldSummaries(env, (userId) => modelsFor(env, userId)));
    await part("passages", () => backfillPassages(env, (userId) => modelsFor(env, userId)));
  }
  // A comment the Librarian has not answered yet, whoever is away: it was asked for.
  await part("comments", () => askAgain(env, id, at));
  // Items saved before the Encyclopedia existed, a batch a look.
  if (seen) await part("backfill", () => backfillPending(library, at));

  // The stages `stalledStages` and `stagesAgain` take, and no other: one they leave (its item is in
  // Deleted, its page waits for rendering) has a time that stays in the past, and would wake the store for good.
  const waits = await library
    .prepare(
      `SELECT
         (SELECT 1 FROM jobs j
            JOIN items i ON i.id = j.item_id AND i.user_id = j.user_id AND i.deleted_at IS NULL
            WHERE j.user_id = ?1 AND j.status IN ('queued', 'running') LIMIT 1) AS working,
         (SELECT MIN(j.again_at) FROM jobs j
            JOIN items i ON i.id = j.item_id AND i.user_id = j.user_id AND i.deleted_at IS NULL
            WHERE j.user_id = ?1 AND j.again_at IS NOT NULL AND j.status = 'failed'
              AND j.unrendered_at IS NULL) AS again,
         (SELECT MIN(fades_at) FROM cards WHERE user_id = ?1 AND state IN ('new', 'seen')
            AND deleted_at IS NULL) AS fades,
         (SELECT MIN(next_check_at) FROM sources WHERE user_id = ?1 AND deleted_at IS NULL) AS due,
         (SELECT MIN(CASE WHEN answered_at IS NULL THEN expires_at ELSE answered_at + ?2 END)
            FROM reports WHERE user_id = ?1 AND (ended_at IS NULL OR answered_at IS NOT NULL)) AS shares,
         (SELECT MIN(${askAgainAt("c")}) FROM page_comments c INDEXED BY page_comments_waiting
            WHERE c.user_id = ?1 AND c.state <> 'answered' AND c.deleted_at IS NULL) AS comments`,
    )
    .bind(id, REPORT_ANSWER_MS)
    .first<{
      working: number | null;
      again: number | null;
      fades: number | null;
      due: number | null;
      shares: number | null;
      comments: number | null;
    }>();
  const times = [
    // A stage on its way is looked at again at the schedule's step while the member is around.
    // What still waits for a member who is away waits for something that is everyone's (the
    // account rests, a service is switched off), and is looked at once a day.
    waits?.working ? at + (seen ? TICK_MS : DAY_MS) : null,
    waits?.again ?? null,
    waits?.fades ?? null,
    reads ? (waits?.due ?? null) : null,
    waits?.shares ?? null,
    waits?.comments ?? null,
    leaves,
    purges,
    tells,
  ].filter((time): time is number => time !== null);
  // Never sooner than the schedule's step: what was due and is still there is tried then.
  return times.length ? Math.max(Math.min(...times), at + TICK_MS) : null;
}
