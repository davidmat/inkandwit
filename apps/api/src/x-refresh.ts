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

/**
 * Most captures looked at in one run. Only captures kept before the layout was marked match, a
 * set that stops growing with this change, so a capture no item can take (all deleted, or saved
 * from the browser) costs a look, never an X read.
 */
const REFRESH_A_RUN = 50;

export async function refreshOldXArticles(
  env: Pick<Env, "DB" | "INGEST">,
): Promise<Record<string, number>> {
  const rows = await env.DB.prepare(
    `SELECT post_id FROM x_captures WHERE removed_at IS NULL
       AND thread LIKE '%"article":{%' AND thread NOT LIKE ?
       -- An Article X gave only the title of is read again when its link is saved again (decision
       -- 670), not here: a layout cannot bring text X does not give.
       AND thread NOT LIKE '%"html":""%'
     ORDER BY fetched_at LIMIT ?`,
  )
    .bind(`%"layout":${ARTICLE_LAYOUT}%`, REFRESH_A_RUN)
    .all<{ post_id: string }>();
  let refreshed = 0;
  for (const { post_id: postId } of rows.results) {
    const items = await env.DB.prepare(
      // Only an item whose page the server read: one saved from the browser holds the Article as
      // the owner saw it, which is fuller than the API's (decision 466).
      `SELECT i.id, i.user_id, i.url, i.status, i.error, i.enrichment FROM items i
       WHERE i.deleted_at IS NULL AND i.status = 'ready' AND i.url LIKE ?
         AND (SELECT s.capture_method FROM snapshots s
              WHERE s.user_id = i.user_id AND s.item_id = i.id AND s.deleted_at IS NULL
              ORDER BY s.created_at DESC LIMIT 1) = 'server'`,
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
