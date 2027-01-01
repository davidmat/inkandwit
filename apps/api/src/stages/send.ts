import { queueDescriptions } from "../body-pictures";
import { queueAutomaticTranscripts } from "../body-transcripts";
import type { Library } from "../library";
import type { PipelineMessage } from "../pipeline";

/**
 * Queues what is made of an item's body without being asked for: the transcripts of what it plays
 * and the descriptions of its figures.
 */
export async function queueBodyWork(
  env: Pick<Env, "DB" | "INGEST">,
  library: Library,
  itemId: string,
): Promise<void> {
  await queueAutomaticTranscripts(env, library, itemId);
  await queueDescriptions(env, library, itemId);
}

/**
 * Sends an item's enrichment if it waits, once every transcript of the item and every description
 * of a figure is made or given up on, so one summary knows them all. One whose transcripts take longer than a stalled job may
 * (`recoverStalledJobs`) is enriched without them, and again when they are there.
 */
export async function enrichWhenHeard(
  env: Pick<Env, "INGEST">,
  library: Library,
  itemId: string,
): Promise<void> {
  if ((await library.jobStatus(itemId, "enrich")) !== "queued") return;
  if (await library.wordsUnderWay(itemId)) return;
  await sendEnrich(env, library.userId, itemId);
}

export async function sendEnrich(
  env: Pick<Env, "INGEST">,
  userId: string,
  itemId: string,
): Promise<void> {
  await env.INGEST.send({ stage: "enrich", userId, itemId } satisfies PipelineMessage);
}

/** Queues the transcript of a video or audio item (enrichment follows it). */
export async function sendTranscribe(env: Env, library: Library, itemId: string): Promise<void> {
  await library.jobRow(itemId, "transcribe", "queued", Date.now()).run();
  await env.INGEST.send({
    stage: "transcribe",
    userId: library.userId,
    itemId,
  } satisfies PipelineMessage);
}

/** Queues the visual pass of a video: on the owner's request, or because it is queued. */
export async function queueVisualPass(
  env: Env,
  library: Library,
  itemId: string,
  requested: boolean,
): Promise<void> {
  const status = await library.jobStatus(itemId, "visual");
  if (!requested && status !== null) return; // asked for or done once already
  if (status === "queued" || status === "running") return;
  await library.jobRow(itemId, "visual", "queued", Date.now()).run();
  await env.INGEST.send({
    stage: "visual",
    userId: library.userId,
    itemId,
    requested,
  } satisfies PipelineMessage);
}
