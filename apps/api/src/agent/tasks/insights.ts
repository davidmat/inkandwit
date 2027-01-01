/** The daily review, which needs no model, and the insights run after it. */
import { dueForRecall, recallPrompt } from "../../recall";
import { dailyReview } from "../../review";
import { avoidedSubjects, libraryEvidence } from "../../specific";
import { newId, now } from "../../util";
import type { TaskHost } from "../host";
import { newMaterialSince, seenLately } from "../idle";
import type { RunReceipt } from "../runtime";

/** When the last insights run began: the next one needs material newer than this. */
const INSIGHTS_AT = "insights:at";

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
  const done = host.kv.get<ReviewRecord | string>(`review:${operationId}`);
  if (done)
    return {
      runId: typeof done === "string" ? done : done.runId,
      status: "done",
      reason: "already reviewed",
    };
  const runId = newId();
  const result = await dailyReview(env.DB, host.userId(), { runId });
  host.kv.put(`review:${operationId}`, { runId, at: now() } satisfies ReviewRecord);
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
  const receipt = await host.submit(
    "insights",
    `insights:${operationId}`,
    `Daily upkeep.${
      moved ? ` These Reading items moved to the Archive after 30 days untouched:\n${moved}` : ""
    }\n\n${evidence}\n\nLook at what the owner saved and highlighted recently (above, and search the library for more). Tidy tags and Topics where they are clearly wrong or duplicated. Check find_duplicates and merge items that are truly the same thing saved twice into the older one. Check link_catalogue: if the recent links keep describing one relationship that no type names, add it with add_relation_type (rarely: only for a clear, recurring pattern). Post at most two cards (post_card) with insights or connections worth the owner's attention, each with an honest notability. A card is about particular things above: cite them in refs (two for a connection) and say in the body what in them you mean, quoting a highlight where it helps (“the passage you highlighted in X says Y; Z argues the opposite”). Something that would be true of anyone's library on these Topics is not an insight. Do not recommend what to read next: Up next does that. If nothing is worth saying, say nothing.${recall}`,
  );
  // Only a run that was handed to the model has looked: anything else leaves the material new.
  if (receipt.status !== "submitted") return receipt;
  host.kv.put(INSIGHTS_AT, startedAt);
  return { runId, status: "submitted" };
}
