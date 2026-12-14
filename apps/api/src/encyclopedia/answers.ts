/**
 * Saving a Chat answer as an answer page (decision 228). Only the part from the library is kept,
 * and only its sentences that cite an item or a highlight: what the Librarian added from outside
 * the library never reaches the Encyclopedia, and the page passes the same checks as every other
 * revision (decision 259).
 */
import type { ChatMessage } from "@library/schema";
import { EncyclopediaActions } from "./actions";
import { sentencesOf } from "./text";

const PAGE_MARK = /\s*\[page:[A-Za-z0-9-]+\]/g;

/** The body of an answer page: the answer's cited sentences, paragraph by paragraph. */
export function answerPageBody(answer: string): string {
  return answer
    .replace(PAGE_MARK, "")
    .split(/\n\s*\n/)
    .map((paragraph) =>
      sentencesOf(paragraph)
        .filter((s) => s.refs.length > 0)
        .map((s) => s.text)
        .join(" "),
    )
    .filter(Boolean)
    .join("\n\n");
}

export async function saveAnswerPage(
  db: D1Database,
  userId: string,
  answer: ChatMessage,
  question: string,
): Promise<{ pageId: string; activityId: string } | { error: string }> {
  const body = answerPageBody(answer.body);
  if (!body)
    return {
      error:
        "nothing in this answer cites the library, so there is nothing to keep as a page (what came from outside the library is never kept)",
    };
  const base = question.trim().replace(/\s+/g, " ").slice(0, 120) || "An answer";
  const actions = new EncyclopediaActions(db, userId, null, {
    role: "librarian",
    origin: { via: "chat", messageId: answer.id },
  });
  let result = await actions.createPage({
    kind: "answer",
    title: base,
    summary: sentencesOf(body)[0]?.text.replace(/\s*\[(item|highlight|note):[^\]]+\]/g, "") ?? base,
    body,
    reason: "The owner saved this answer from Chat as a page.",
    cause: "chat",
  });
  // A question asked twice gets a second page, told apart by its day.
  if ("error" in result && /exists/.test(result.error))
    result = await actions.createPage({
      kind: "answer",
      title: `${base} (${new Date(answer.createdAt).toISOString().slice(0, 10)}, ${answer.id.slice(0, 4)})`,
      summary: base,
      body,
      reason: "The owner saved this answer from Chat as a page.",
      cause: "chat",
    });
  if ("error" in result) return { error: result.error };
  return { pageId: result.pageId, activityId: result.activityId };
}
