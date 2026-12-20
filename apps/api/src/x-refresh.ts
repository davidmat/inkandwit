/**
 * X Articles kept in an older layout are read again into the items that hold them (#346, decision
 * 672), so no one has to save the link again, on every run of the cron step `x-compliance`. X is
 * read first; only once the new capture holds the Article's text in the current layout are the
 * items captured again (from that capture, without another read), so an item never loses text it
 * has to a read that came back with less. Once read, a capture is not picked again.
 */
import type { Item } from "@library/schema";
import { xPost } from "@library/schema/urls";
import { Library } from "./library";
import type { PipelineMessage } from "./pipeline";
import { ARTICLE_LAYOUT, type XApi, xArticleLacksText, xCapture } from "./x-api";
import { xReader } from "./x-booking";

/**
 * Most captures looked at in one run. Only captures kept before the layout was marked match, a
 * set that stops growing with this change, so a capture no item can take (all deleted, or saved
 * from the browser) costs a look, never an X read. They are taken in no set order, so such
 * captures never keep the others out of the run.
 */
const REFRESH_A_RUN = 50;

/**
 * Most X reads in one run. A capture whose read fails, or comes back while the day's limit is
 * reached, stays to be tried again; X bills a post once a day however often it is read, and this
 * keeps the retries of a bad day small.
 */
const READS_A_RUN = 3;

export async function refreshOldXArticles(
  env: Pick<Env, "DB" | "INGEST" | "WORKLOADS">,
  api: XApi,
): Promise<Record<string, number>> {
  const rows = await env.DB.prepare(
    `SELECT post_id FROM x_captures WHERE removed_at IS NULL
       AND thread LIKE '%"article":{%' AND thread NOT LIKE ?
       -- An Article X gave only the title of is read again when its link is saved again (decision
       -- 670), not here: a layout cannot bring text X does not give.
       AND thread NOT LIKE '%"html":""%'
     ORDER BY RANDOM() LIMIT ?`,
  )
    .bind(`%"layout":${ARTICLE_LAYOUT}%`, REFRESH_A_RUN)
    .all<{ post_id: string }>();
  let refreshed = 0;
  let unchanged = 0;
  let reads = 0;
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
    const held = items.results.filter((item) => {
      try {
        return xPost(new URL(item.url))?.id === postId;
      } catch {
        return false;
      }
    });
    // No item to bring up to date: no read.
    if (held.length === 0) continue;
    if (reads >= READS_A_RUN) break;
    reads++;
    const address = `https://x.com/i/status/${postId}`;
    try {
      // Booked to the member whose item it brings up to date: the first of them, when several
      // hold the post, as one read serves them all.
      const first = held[0];
      await xCapture(env.DB, api, address, {
        ...(first ? { reader: xReader(env, first.user_id) } : {}),
      });
    } catch (error) {
      console.error("Reading an X Article again failed; trying on the next run", error);
      continue;
    }
    // Title only, or not read (the day's limit): the items keep what they have.
    if (await xArticleLacksText(env.DB, address)) {
      unchanged++;
      continue;
    }
    for (const item of held) {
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
  return { refreshed, unchanged };
}
