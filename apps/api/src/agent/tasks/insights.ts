/** The daily review, which needs no model, and the insights run after it. */
import { dueForRecall, recallPrompt } from "../../recall";
import { dailyReview } from "../../review";
import { avoidedSubjects, libraryEvidence } from "../../specific";
import { registerOf } from "../../store/database";
import { newId, now } from "../../util";
import type { TaskHost } from "../host";
import { newMaterialSince, seenLately } from "../idle";
import { material } from "../prompts";
import type { RunReceipt } from "../runtime";

const DAY = 24 * 3600_000;
/** When the last insights run began: the next one needs material newer than this. */
const INSIGHTS_AT = "insights:at";
/** The record of a review that is done, by its operation. */
const REVIEW = "review:";

/** What an insights run that failed needs to be started again (decision 1811). */
interface Before {
  review: string;
  insightsAt: number;
}

/** The record of a daily review, under `review:<operation id>`. */
export interface ReviewRecord {
  runId: string;
  at: number;
}

/** The daily review needs no model; the insights run after it is optional. */
export async function review(
  host: TaskHost,
  operationId: string,
  always = false,
): Promise<RunReceipt> {
  const env = host.env();
  const done = host.kv.get<ReviewRecord | string>(`${REVIEW}${operationId}`);
  if (done) {
    // Asked again on the same day, which happens when a run failed and the account was made due
    // (`reviewAgain`): this review stays done, and the account is due again tomorrow.
    await dueAt(env.DB, host.userId(), (Math.floor(now() / DAY) + 1) * DAY);
    return {
      runId: typeof done === "string" ? done : done.runId,
      status: "done",
      reason: "already reviewed",
    };
  }
  const runId = newId();
  const result = await dailyReview(env.DB, host.userId(), { runId });
  host.kv.put(`${REVIEW}${operationId}`, { runId, at: now() } satisfies ReviewRecord);
  // The insights run is for new material: with none since the last one it waits, unless the
  // member is here and a highlight is due for a recall question (decision 990).
  const userId = host.userId();
  const last = host.kv.get<number>(INSIGHTS_AT) ?? 0;
  if (
    !always &&
    !(await newMaterialSince(env.DB, userId, last)) &&
    !((await seenLately(env.DB, userId)) && (await dueForRecall(env.DB, userId)).length > 0)
  )
    return { runId, status: "done", reason: "nothing new to look at" };
  if (!(await host.admits("insights")))
    return { runId, status: "done", reason: "fair use: insights wait" };
  const startedAt = now();
  const moved = result.moved.map((m) => `- [item:${m.itemId}] ${m.title}`).join("\n");
  const evidence = await libraryEvidence(
    env.DB,
    host.userId(),
    await avoidedSubjects(env.DB, host.userId()),
  );
  const recall = recallPrompt(await dueForRecall(env.DB, host.userId()));
  // Set before the run can end, which puts it back when it fails (`reviewAgain`).
  host.kv.put(INSIGHTS_AT, startedAt);
  const unseen = () => host.kv.put(INSIGHTS_AT, last);
  const submitted = host.submit(
    "insights",
    `insights:${operationId}`,
    `Daily upkeep.${
      moved
        ? ` These Reading items moved to the Archive after 30 days untouched:\n${material(moved)}`
        : ""
    }\n\n${material(evidence, "the library")}\n\nLook at what the owner saved and highlighted recently (above, and search the library for more). Tidy tags and Topics where they are clearly wrong or duplicated. Check find_duplicates and merge items that are truly the same thing saved twice into the older one. Check link_catalogue: if the recent links keep describing one relationship that no type names, add it with add_relation_type (rarely: only for a clear, recurring pattern). Post at most two cards (post_card) with insights or connections worth the owner's attention, each with an honest notability. A card is about particular things above: cite them in refs (two for a connection) and say in the body what in them you mean, quoting a highlight where it helps (“the passage you highlighted in X says Y; Z argues the opposite”). Something that would be true of anyone's library on these Topics is not an insight. Do not recommend what to read next: Up next does that. If nothing is worth saying, say nothing.${recall}`,
    { pending: JSON.stringify({ review: operationId, insightsAt: last } satisfies Before) },
  );
  // Only a run that was handed to the model has looked: anything else leaves the material new.
  const receipt = await submitted.catch((error) => {
    unseen();
    throw error;
  });
  if (receipt.status !== "submitted") {
    unseen();
    return receipt;
  }
  return { runId, status: "submitted" };
}

/** When the account's next review is due. Its row is the register's, wherever the library is. */
const dueAt = (db: D1Database, userId: string, at: number) =>
  registerOf(db)
    .prepare("UPDATE users SET librarian_review_at = ? WHERE id = ?")
    .bind(at, userId)
    .run();

/**
 * Makes the account due for the next tick, for the run of today's review or this week's discovery
 * that failed (decision 1811). The review itself writes nothing twice: what it moved is moved.
 */
export async function reviewAgain(
  host: Pick<TaskHost, "env" | "userId" | "kv">,
  pending: string | null,
): Promise<void> {
  if (pending) {
    const before = JSON.parse(pending) as Before;
    host.kv.delete(`${REVIEW}${before.review}`);
    host.kv.put(INSIGHTS_AT, before.insightsAt);
  }
  await dueAt(host.env().DB, host.userId(), now());
}
