/**
 * X Articles kept in an older layout are read again into the items that hold them (#346, decision
 * 672), so no one has to save the link again: a few at a time, on every run of the cron step
 * `x-compliance`. Once read, a capture holds the current layout and is not picked again.
 */
import type { Item } from "@library/schema";
import { xPost } from "@library/schema/urls";
import { Library } from "./library";
import type { PipelineMessage } from "./pipeline";
import { ARTICLE_LAYOUT } from "./x-api";

/** Most captures looked at in one run: the read is billed, so it goes a little at a time. */
const REFRESH_A_RUN = 10;

export async function refreshOldXArticles(
  env: Pick<Env, "DB" | "INGEST">,
): Promise<Record<string, number>> {
  const rows = await env.DB.prepare(
    `SELECT post_id FROM x_captures WHERE removed_at IS NULL
       AND thread LIKE '%"article":{%' AND thread NOT LIKE ?
     ORDER BY fetched_at LIMIT ?`,
  )
    .bind(`%"layout":${ARTICLE_LAYOUT}%`, REFRESH_A_RUN)
    .all<{ post_id: string }>();
  let refreshed = 0;
  for (const { post_id: postId } of rows.results) {
    const items = await env.DB.prepare(
      `SELECT id, user_id, url, status, error, enrichment FROM items
       WHERE deleted_at IS NULL AND status = 'ready' AND url LIKE ?`,
    )
      .bind(`%/status/${postId}%`)
      .all<{
        id: string;
        user_id: string;
        url: string;
        status: Item["status"];
        error: string | null;
        enrichment: Item["enrichment"];
      }>();
    for (const item of items.results) {
      let target: ReturnType<typeof xPost> = null;
      try {
        target = xPost(new URL(item.url));
      } catch {}
      if (target?.id !== postId) continue;
      const library = new Library(env.DB, item.user_id);
      if (!(await library.restartCapture(item.id))) continue;
      try {
        await env.INGEST.send({
          stage: "snapshot",
          userId: item.user_id,
          itemId: item.id,
        } satisfies PipelineMessage);
        refreshed++;
      } catch {
        // It keeps what it had; the next run tries again.
        await library.abandonRestart(item);
      }
    }
  }
  return { refreshed };
}
