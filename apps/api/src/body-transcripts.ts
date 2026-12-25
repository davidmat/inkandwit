/**
 * The pipeline stage `media` (docs/mixed-media.md, step 2; decisions 1049 to 1053): the transcript
 * of one video or recording in an item's body, put into its block. Its job is a `transcribe` job
 * whose target is the block's address; the item's own transcript has none.
 */

import { admits, BudgetRefused, type Cue, type Models, watchTranscript } from "@library/ai";
import type { BlockTranscript, Item } from "@library/schema";
import { platformVideo } from "@library/schema/urls";
import { passingPrefix } from "./account-removal";
import { effectiveConfig } from "./ai";
import { canHaveTranscript, type MediaBlock, mediaOf } from "./body-media";
import { fairUseLevel, restingNow } from "./fair-use";
import { WorkloadOff } from "./integrations/models";
import type { Library } from "./library";
import {
  type MediaDeps,
  readCaptions,
  StageSkipped,
  storeMedia,
  transcribeStored,
  transcriptBlocks,
  youtubeUrl,
} from "./media";
import type { PipelineMessage } from "./pipeline";
import { workedOnce } from "./shared-work";
import { sha256Hex } from "./util";

/** Videos and recordings of one item whose transcripts are made without being asked for. */
export const AUTOMATIC_TRANSCRIPTS = 3;

const passingKey = async (userId: string, itemId: string, src: string) =>
  `${passingPrefix(userId, itemId)}${await sha256Hex(src)}`;
/** What was heard so far, for the next try; the file itself is fetched again. */
const heardKey = (file: string) => `${file}.json`;

/**
 * Deletes what a stage that ended left behind: how far it got, and the file, which is still there
 * only when the run that fetched it died.
 */
export async function clearPassing(
  bucket: R2Bucket,
  userId: string,
  itemId: string,
  src: string,
): Promise<void> {
  const file = await passingKey(userId, itemId, src);
  await bucket.delete([file, heardKey(file)]);
}

/** What an address answers with when it is no file to listen to: a page, or a playlist. */
const NOT_A_FILE = /^text\/|html|json|xml|mpegurl/i;
/** Answers that will be the same on the next try. */
export const REFUSED = new Set([401, 403, 404, 410, 451]);

/** The words of a file: fetched, held while the speech model reads it, and deleted. */
async function listen(
  bucket: R2Bucket,
  models: Models,
  file: string,
  src: string,
  priority: "standard" | "optional",
  deps: MediaDeps,
): Promise<Cue[]> {
  try {
    const response = await deps.fetchFile(src);
    const type = response.headers.get("content-type") ?? "";
    if (REFUSED.has(response.status) || NOT_A_FILE.test(type)) {
      await response.body?.cancel().catch(() => {});
      throw new StageSkipped("its site does not give the file to the app");
    }
    await storeMedia(bucket, file, response);
    const heard = { key: file, partial: heardKey(file), priority };
    return (await transcribeStored(bucket, models, heard)).cues;
  } finally {
    await bucket.delete(file);
  }
}

/** What is said in a block, by the page's captions or a model. */
async function wordsOf(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "SHARED" | "WORKLOADS">,
  library: Library,
  models: Models,
  item: Item,
  block: MediaBlock,
  requested: boolean,
  deps: MediaDeps,
): Promise<Cue[]> {
  // The captions in the item's own language first: a page may give dozens.
  const own = (language: string | undefined) =>
    Number(!!item.language && !!language && language.split("-")[0] === item.language.split("-")[0]);
  const captions = [...(block.captions ?? [])].sort((a, b) => own(b.language) - own(a.language));
  const read = await readCaptions(
    captions.map((track) => track.src),
    deps,
  );
  if (read) return read;
  // Everything below sends the item's content to a model (decision 33).
  if (item.doNotProcess) throw new StageSkipped("the item is marked do not process");
  if (!canHaveTranscript({ ...block, captions: [] }, false))
    throw new StageSkipped("its captions could not be read");
  const priority = requested ? "standard" : "optional";
  // Asked before a file is fetched for nothing; each call asks again.
  if (!admits(await fairUseLevel(env.DB, library.userId), priority))
    throw new BudgetRefused("transcribe", priority);
  if (await deps.transcriptsOff?.()) throw new WorkloadOff("transcribe");
  // What a public page plays is heard once for everybody (decision 999).
  const config = await effectiveConfig(env);
  const from = { origin: await library.origin(item.id), url: item.url };
  if (platformVideo(block.src)) {
    const { cues, partial } = await workedOnce(
      env,
      "transcript",
      from,
      [block.src, "watch", config.watch.model],
      async () => {
        const { cues, partial } = await watchTranscript(models, block.src, priority);
        return { cues, partial: !!partial };
      },
      (heard) => !heard.partial && heard.cues.length > 0,
    );
    if (partial)
      console.warn(`transcript in the body of item ${item.id} is partial: ${cues.length} cues`);
    return cues;
  }
  return workedOnce(
    env,
    "transcript",
    from,
    [block.src, "transcribe", config.transcribe.model],
    async () => {
      const file = await passingKey(library.userId, item.id, block.src);
      return listen(env.SNAPSHOTS, models, file, block.src, priority, deps);
    },
    (cues) => cues.length > 0,
  );
}

/**
 * Makes the transcript of the block at `src` and puts it in the item's content. Nothing is left
 * to do when the item no longer holds the block, or its transcript came another way.
 */
export async function transcribeBlock(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "SHARED" | "WORKLOADS">,
  library: Library,
  models: Models,
  item: Item,
  src: string,
  requested: boolean,
  deps: MediaDeps,
): Promise<void> {
  const content = await library.getContent(item.id);
  const block = mediaOf(content?.blocks ?? []).find((media) => media.src === src);
  if (!block || block.transcript) {
    await library.jobDone(item.id, "transcribe", Date.now(), src).run();
    return;
  }
  let cues: Cue[];
  try {
    cues = await wordsOf(env, library, models, item, block, requested, deps);
  } catch (error) {
    // A transcript that waits for a switched-off service is made once it is on (decision 844).
    if (!(error instanceof BudgetRefused) || error instanceof WorkloadOff) throw error;
    // One a member asked for says why it is not made; one nobody asked for is offered instead.
    if (requested) throw new StageSkipped(restingNow());
    await library.forgetJob(item.id, "transcribe", src);
    return;
  }
  if (!cues.length) throw new StageSkipped("nothing is said in it");
  await library.recordTranscript(item.id, src, transcriptBlocks(cues));
  await clearPassing(env.SNAPSHOTS, library.userId, item.id, src);
}

/** Queues the transcript of one block, unless it is being made. */
export async function queueBlockTranscript(
  env: Pick<Env, "INGEST">,
  library: Library,
  itemId: string,
  src: string,
  requested: boolean,
): Promise<void> {
  const status = await library.jobStatus(itemId, "transcribe", src);
  if (status === "queued" || status === "running") return;
  await library.jobRow(itemId, "transcribe", "queued", Date.now(), src).run();
  await env.INGEST.send({
    stage: "media",
    userId: library.userId,
    itemId,
    src,
    requested,
  } satisfies PipelineMessage);
}

/** Each address of the body that can have a transcript, once, in order. */
function candidates(item: Item, blocks: MediaBlock[]): MediaBlock[] {
  // A video item's own player stands above the text, with a transcript of its own.
  const own = youtubeUrl(item);
  const seen = new Set<string>();
  return blocks.filter((block) => {
    if (block.src === own || seen.has(block.src)) return false;
    seen.add(block.src);
    return !!block.transcript || canHaveTranscript(block, item.doNotProcess);
  });
}

/**
 * Queues the transcripts nobody has to ask for: the first three videos and recordings of an item
 * on the Reading shelf, each once (decision 1050). Those that need a model are optional work, so
 * from 80% of the allowance only the page's own captions are read.
 */
export async function queueAutomaticTranscripts(
  env: Pick<Env, "DB" | "INGEST">,
  library: Library,
  itemId: string,
): Promise<void> {
  const content = await library.getContent(itemId);
  const media = mediaOf(content?.blocks ?? []);
  if (!media.length) return;
  const item = await library.getItem(itemId);
  if (item?.shelf !== "reading") return;
  const waiting = candidates(item, media)
    .slice(0, AUTOMATIC_TRANSCRIPTS)
    .filter((block) => !block.transcript);
  if (!waiting.length) return;
  const affordable = admits(await fairUseLevel(env.DB, library.userId), "optional");
  for (const block of waiting) {
    if (!affordable && !block.captions?.length) continue;
    // Made, failed or under way once already: from here on it is made when it is asked for.
    if ((await library.jobStatus(itemId, "transcribe", block.src)) !== null) continue;
    await queueBlockTranscript(env, library, itemId, block.src, false);
  }
}

/** How the transcript of each video and recording in the body stands, for the reader. */
export async function blockTranscripts(
  db: D1Database,
  library: Library,
  item: Item,
): Promise<BlockTranscript[]> {
  const content = await library.getContent(item.id);
  const media = candidates(item, mediaOf(content?.blocks ?? []));
  if (!media.length) return [];
  const { results } = await db
    .prepare(
      "SELECT target_id AS src, status, error FROM jobs WHERE user_id = ? AND item_id = ? AND stage = 'transcribe' AND target_id <> ''",
    )
    .bind(library.userId, item.id)
    .all<{ src: string; status: string; error: string | null }>();
  return media.map(({ src, transcript }): BlockTranscript => {
    const job = results.find((row) => row.src === src);
    if (transcript) return { src, status: "done", error: null };
    if (job?.status === "failed") return { src, status: "failed", error: job.error };
    const underWay = job?.status === "queued" || job?.status === "running";
    return { src, status: underWay ? "pending" : "none", error: null };
  });
}
