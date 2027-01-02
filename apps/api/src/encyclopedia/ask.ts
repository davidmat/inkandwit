import { type AgentRuntime, agentRuntime } from "../agent/runtime";
import { now } from "../util";
import { Comments, MAX_TRIES } from "./comments";

/** What a comment's thread says when the Librarian was asked about it and never answered. */
export const UNANSWERED =
  "I did not manage to answer this, so nothing was changed for it. Reply here to have me try again.";

/**
 * Hands a comment to the Librarian at once (decision 216). A run that cannot start now (fair use,
 * a library being moved) leaves the comment open, and `askAgain` asks again.
 */
export async function askAboutComment(env: Env, userId: string, commentId: string): Promise<void> {
  await agentRuntime(env)
    .run(userId, { kind: "comment", commentId }, `comment:${commentId}:${Date.now()}`)
    .catch((error) => console.error("Comment run failed", commentId, error));
}

/**
 * Asks again about a member's comments whose run did not start or did not answer (decision 1836):
 * an hour after the last try, and a day after fair use held it back. After `MAX_TRIES` the
 * thread says so and closes, so that no comment is asked about for ever. For an open account only,
 * which the caller sees to. The shared schedule and a member's store both call it.
 */
export async function askAgain(
  env: Env,
  userId: string,
  at = now(),
  runtime: AgentRuntime = agentRuntime(env),
): Promise<number> {
  const comments = new Comments(env.DB, userId);
  let asked = 0;
  for (const comment of await comments.due(at)) {
    if (comment.tries >= MAX_TRIES) {
      await comments.answer(comment.id, UNANSWERED);
      continue;
    }
    try {
      await runtime.run(
        userId,
        { kind: "comment", commentId: comment.id },
        `comment:${comment.id}:${at}`,
      );
      asked++;
    } catch (error) {
      console.error("Comment run failed", comment.id, error);
      // Counted here in case the run failed before it counted itself (`answerComment`).
      await comments.tried(comment.id, at);
    }
  }
  return asked;
}
