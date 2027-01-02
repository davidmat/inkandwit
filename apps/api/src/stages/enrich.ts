/** The enrich stage: an item's summary, tags and place among the Topics. */
import type { Models } from "@library/ai";
import { pendingStatements } from "../encyclopedia/pending";
import { writeSourcePage } from "../encyclopedia/sources";
import { enrichItem } from "../enrichment";
import type { Library } from "../library";
import { visualPassAutomatic } from "../media";
import { onceFor } from "../shared-work";
import { now } from "../util";
import { queueVisualPass } from "./send";
import type { Claim, Item } from "./types";

/** Enriches the item, and runs again what follows it. */
export async function enrichStage(
  env: Env,
  library: Library,
  models: Models,
  item: Item,
  claim: Claim,
): Promise<void> {
  if (claim === "claimed")
    // The mark for the next compile run is written with the enrichment, in one batch.
    await enrichItem(
      env.DB,
      env.VECTORS,
      library,
      models,
      item.id,
      () => pendingStatements(env.DB, library.userId, "item", item.id, "saved", now()),
      await onceFor(env, library, item.id),
    );
  else if ((await library.jobStatus(item.id, "enrich")) !== "done") return;
  // What follows a finished enrichment is safe to run twice, so a delivery that finds it done
  // runs it again, in case the one that enriched stopped before it (issue #260): the item's
  // source page, written without a model, and a queued video's visual pass (decision 16).
  await writeSourcePage(env.DB, library.userId, item.id);
  const enriched = await library.getItem(item.id);
  if (enriched && visualPassAutomatic(enriched))
    await queueVisualPass(env, library, item.id, false);
}
