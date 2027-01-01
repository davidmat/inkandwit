/** The stages of what stands in an item's body: its recordings and its pictures. */
import type { Models } from "@library/ai";
import { describePicture } from "../body-pictures";
import { transcribeBlock } from "../body-transcripts";
import { fetchFile } from "../file-fetch";
import { integrationOn } from "../integrations/gateway";
import type { Library } from "../library";
import type { PipelineMessage } from "../pipeline";
import { enrichWhenHeard } from "./send";
import type { Claim, Item, StageDeps } from "./types";

/** Makes the transcript of one video or recording in the body. */
export async function mediaStage(
  env: Env,
  library: Library,
  models: Models,
  item: Item,
  message: Extract<PipelineMessage, { stage: "media" }>,
  claim: Claim,
  deps: StageDeps,
): Promise<void> {
  if (claim === "claimed")
    await transcribeBlock(env, library, models, item, message.src, message.requested, {
      fetchFile: deps.fetchFile ?? fetchFile,
      transcriptsOff: async () => !(await integrationOn(env.DB, "transcripts")),
    });
  // The last of the item's transcripts sends the enrichment that waited for them all.
  await enrichWhenHeard(env, library, item.id);
}

/** Describes one figure in the body. */
export async function pictureStage(
  env: Env,
  library: Library,
  models: Models,
  item: Item,
  message: Extract<PipelineMessage, { stage: "picture" }>,
  claim: Claim,
  deps: StageDeps,
): Promise<void> {
  if (claim === "claimed")
    await describePicture(env, library, models, item, message.picture, deps.fetchFile ?? fetchFile);
  await enrichWhenHeard(env, library, item.id);
}
