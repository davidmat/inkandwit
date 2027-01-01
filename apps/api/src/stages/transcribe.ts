/** The transcribe stage: the transcript of a video or an audio item. */
import type { Models } from "@library/ai";
import { fetchFile } from "../file-fetch";
import { integrationOn } from "../integrations/gateway";
import type { Library } from "../library";
import { transcribeItem } from "../media";
import { keepWithRoom } from "../storage";
import { enrichWhenHeard } from "./send";
import type { Claim, Item, StageDeps } from "./types";

/** Makes the item's transcript, and queues its enrichment. */
export async function transcribeStage(
  env: Env,
  library: Library,
  models: Models,
  item: Item,
  claim: Claim,
  deps: StageDeps,
): Promise<void> {
  if (claim !== "claimed") return;
  const { enrich } = await transcribeItem(env, library, models, item.id, {
    fetchFile: deps.fetchFile ?? fetchFile,
    transcriptsOff: async () => !(await integrationOn(env.DB, "transcripts")),
    keepFile: (response, store) => keepWithRoom(env.DB, library.userId, response, store),
  });
  if (enrich) await enrichWhenHeard(env, library, item.id);
}
