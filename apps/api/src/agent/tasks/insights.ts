/** The daily review, which needs no model, and the insights run after it. */
import { BudgetRefused } from "@library/ai";
import { modelsFor } from "../../ai";
import { Cards } from "../../cards";
import { askRecall } from "../../recall";
import { dailyReview } from "../../review";
import { suggestKeptSource } from "../../source-suggestion";
import { avoidedSubjects, libraryEvidence } from "../../specific";
import { newId, now } from "../../util";
import { agentHost, type TaskHost } from "../host";
import { newMaterialSince, seenLately } from "../idle";
import type { RunReceipt } from "../runtime";

/** When the last insights run began: the next one needs material newer than this. */
const INSIGHTS_AT = "insights:at";

/** When each site was last looked at for a source to suggest. */
const SITES_LOOKED = "sources:looked";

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
  const userId = host.userId();
  // Two small things for a member who is here, neither of them a run: today's recall questions
  // and a source their saves keep coming from. The schedule does not wait for them, and one that
  // is cut short is looked at again tomorrow.
  if (always || (await seenLately(env.DB, userId))) host.waitUntil(asides(host, runId));
  // The insights run is for new material: with none since the last one it waits (decision 990).
  const last = host.kv.get<number>(INSIGHTS_AT) ?? 0;
  if (!always && !(await newMaterialSince(env.DB, userId, last)))
    return { runId, status: "done", reason: "nothing new to look at" };
  if (!(await host.admits("insights")))
    return { runId, status: "done", reason: "fair use: insights wait" };
  const startedAt = now();
  const moved = result.moved.map((m) => `- [item:${m.itemId}] ${m.title}`).join("\n");
  const [evidence, said] = await Promise.all([
    avoidedSubjects(env.DB, userId).then((avoided) => libraryEvidence(env.DB, userId, avoided)),
    new Cards(env.DB, userId).recentlySaid(),
  ]);
  const receipt = await host.submit(
    "insights",
    `insights:${operationId}`,
    `Daily upkeep.${
      moved ? ` These Reading items moved to the Archive after 30 days untouched:\n${moved}` : ""
    }\n\n${evidence}${said ? `\n\n${said}` : ""}\n\nLook at what the owner saved and highlighted recently (above, and search the library for more). Tidy tags and Topics where they are clearly wrong or duplicated. Check find_duplicates and merge items that are truly the same thing saved twice into the older one. Check link_catalogue: if the recent links keep describing one relationship that no type names, add it with add_relation_type (rarely: only for a clear, recurring pattern). Post at most two cards (post_card) with insights or connections worth the owner's attention, each with an honest notability. A card is about particular things above: cite them in refs (two for a connection) and say in the body what in them you mean, quoting a highlight where it helps (“the passage you highlighted in X says Y; Z argues the opposite”). A connection or a contradiction quotes both sides in refs, word for word: read an item with read_item before you quote it, and if the two do not say it, post nothing. Something that would be true of anyone's library on these Topics is not an insight. Do not recommend what to read next: Up next does that. If nothing is worth saying, say nothing.`,
  );
  // Only a run that was handed to the model has looked: anything else leaves the material new.
  if (receipt.status !== "submitted") return receipt;
  host.kv.put(INSIGHTS_AT, startedAt);
  return { runId, status: "submitted" };
}

/** What goes beside a review: each by itself, so one that fails leaves the other. */
async function asides(host: TaskHost, runId: string): Promise<void> {
  const env = host.env();
  const userId = host.userId();
  await askRecall(env.DB, userId, () => modelsFor(env, userId), runId).catch((error) => {
    // Fair use makes it wait like any optional work; the highlight is still due tomorrow.
    if (!(error instanceof BudgetRefused)) console.error("Recall questions failed", error);
  });
  const looked = host.kv.get<Record<string, number>>(SITES_LOOKED) ?? {};
  await suggestKeptSource(env.DB, userId, {
    looked,
    runId,
    ...(agentHost.findSources ? { find: agentHost.findSources } : {}),
  })
    .then((next) => host.kv.put(SITES_LOOKED, next))
    .catch((error) => console.error("Looking for a source to suggest failed", error));
}
