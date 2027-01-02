/** A page's place in meaning-based search, kept in step with its status (#261). */

import { BudgetRefused } from "@library/ai";
import { modelsFor } from "../ai";
import { deleteVectors, pageEmbeddingText, upsertVector } from "../vectors";
import { Encyclopedia } from "./pages";

/**
 * Embeds a page for meaning-based search after the Librarian wrote it. Optional work: at 80% of
 * the budget the page is still found by keyword. A page no longer active (retired, merged) loses
 * its vectors instead, so it takes no place in meaning-based search (#261), and so does a page with
 * no text: a vector of its title alone is near almost any short query (#1037). That removal never
 * throws.
 */
export async function embedPage(env: Env, userId: string, pageId: string): Promise<void> {
  const page = await new Encyclopedia(env.DB, userId).row(pageId);
  if (page?.status !== "active" || !page.body.trim()) {
    // Best effort, like every other vector removal: the page's change has committed already, and
    // a stray vector only finds a page that search then leaves out.
    await deleteVectors(env.VECTORS, [
      { kind: "page", id: pageId },
      { kind: "concept_page", id: pageId },
    ]).catch((error) => console.error("page vectors not removed", pageId, error));
    return;
  }
  try {
    const [vector] = await (await modelsFor(env, userId)).embed(
      [pageEmbeddingText(page)],
      "optional",
    );
    if (vector) await upsertVector(env.VECTORS, userId, "page", pageId, vector);
    await deleteVectors(env.VECTORS, [{ kind: "concept_page", id: pageId }]);
  } catch (error) {
    if (!(error instanceof BudgetRefused)) throw error;
  }
}
