/** The connect stage: a new highlight is embedded and linked. */
import type { Models } from "@library/ai";
import { agentRuntime } from "../agent/runtime";
import { connectHighlight } from "../connect";
import { Highlights } from "../highlights";
import type { Library } from "../library";
import { describeCapture } from "../media-captures";
import type { PipelineMessage } from "../pipeline";
import { freshReferences } from "../references";
import type { Claim, Item } from "./types";

/** Describes a capture first, so its description is embedded and linked with it. */
export async function connectStage(
  env: Env,
  library: Library,
  models: Models,
  item: Item,
  message: Extract<PipelineMessage, { stage: "connect" }>,
  claim: Claim,
  last: boolean,
): Promise<void> {
  if (claim === "claimed") {
    // A capture is described first, so its description is embedded and linked with it.
    const highlight = await new Highlights(env.DB, library.userId).get(message.highlightId);
    if (highlight?.capture) await describeCapture(env, library, models, highlight, last);
    await connectHighlight(env.DB, env.VECTORS, library, models, item.id, message.highlightId);
    await notifyReferences(env, library.userId, message.highlightId);
  }
}

/**
 * Tells the Librarian about references cited in a new highlight, so it can follow them (decision
 * 43). Only highlights that cite something new wake it; a failure never fails the stage.
 */
async function notifyReferences(env: Env, userId: string, highlightId: string): Promise<void> {
  try {
    if (!(await freshReferences(env.DB, userId, highlightId)).length) return;
    await agentRuntime(env).run(
      userId,
      { kind: "references", highlightId },
      `references:${highlightId}`,
    );
  } catch (error) {
    console.error("could not hand the highlight's references to the Librarian", error);
  }
}
