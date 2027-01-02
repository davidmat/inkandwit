/**
 * Pages captured while the admin had page rendering switched off (issue #430, decision 1031).
 *
 * Such a capture is not held for the switch: one the plain fetch got nothing of fails, and a page
 * that is a script shell is kept with the little it says (decision 844). Its snapshot job is
 * marked (`jobs.unrendered_at`), by what happened and not by the words of an error. Once the
 * switch is on again the schedule's step `stalled` tries the marked items, a few a run, so that
 * turning it on does not open a browser for all of them at once.
 *
 * - A failed item goes through the pipeline again, as its reader's Retry sends it.
 * - An item that is ready keeps what it has until there is more: its page is read here first, and
 *   only a page with a page's worth of text is captured into it.
 *
 * Each item is tried once. A new run of its snapshot stage clears the mark, so an item its member
 * has saved again is not in the list, and one that meets the switch off again is marked again.
 * Items in the Archive or in Deleted are left out, and so are those of an account that is paused or
 * leaving: they wait, and are tried if they come back.
 */
import type { Item } from "@library/schema";
import { integrationOn } from "./integrations/gateway";
import { Library } from "./library";
import { accountOpenIn } from "./members";
import {
  fetchPage,
  incomingKey,
  MIN_FETCHED_TEXT,
  type PipelineMessage,
  visibleTextLength,
} from "./pipeline";
import { now } from "./util";

/** Most failed items sent through the pipeline again in one run. */
export const RETRIES_A_RUN = 5;
/** Most ready items whose page is read again in one run: the step waits for each page. */
export const READS_A_RUN = 3;

type Marked = Pick<Item, "id" | "url" | "status" | "error" | "enrichment"> & {
  user_id: string;
  unrendered_at: number;
};

type Needs = Pick<Env, "DB" | "INGEST" | "SNAPSHOTS" | "BROWSER">;

/** The marked items in this state, oldest mark first: of every account in the database, of its member in a store. */
async function marked(
  db: D1Database,
  status: "failed" | "ready",
  limit: number,
): Promise<Marked[]> {
  const { results } = await db
    .prepare(
      `SELECT i.id, i.user_id, i.url, i.status, i.error, i.enrichment, j.unrendered_at
       FROM jobs j JOIN items i ON i.id = j.item_id AND i.user_id = j.user_id
       WHERE j.unrendered_at IS NOT NULL AND j.stage = 'snapshot' AND i.status = ?
         AND i.deleted_at IS NULL AND i.shelf <> 'stacks' AND ${accountOpenIn(db, "j.user_id")}
       ORDER BY j.unrendered_at LIMIT ?`,
    )
    .bind(status, limit)
    .all<Marked>();
  return results;
}

/**
 * Starts the item's capture again, with the page if it was read already. False when the item was
 * no longer finished, or could not be queued: it then keeps what it had.
 */
async function captureAgain(env: Needs, item: Marked, html?: string): Promise<boolean> {
  const library = new Library(env.DB, item.user_id);
  if (!(await library.restartCapture(item.id))) return false;
  try {
    if (html !== undefined)
      await env.SNAPSHOTS.put(incomingKey(item.user_id, item.id), html, {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
        customMetadata: { captureMethod: "server" },
      });
    await env.INGEST.send({
      stage: "snapshot",
      userId: item.user_id,
      itemId: item.id,
    } satisfies PipelineMessage);
    return true;
  } catch (error) {
    console.error("could not capture an item again", item.id, (error as Error).message);
    await library.abandonRestart(item);
    return false;
  }
}

/**
 * Tries again what was captured without a browser, once page rendering is on. Safe to run twice:
 * a failed item is claimed by the restart of its capture, a ready one by taking its mark.
 */
export async function retryUnrendered(
  env: Needs,
  fetchImpl: typeof fetch = fetch,
): Promise<{ retried: number; reread: number }> {
  let retried = 0;
  let reread = 0;
  if (!(await integrationOn(env.DB, "rendering"))) return { retried, reread };
  for (const item of await marked(env.DB, "failed", RETRIES_A_RUN))
    if (await captureAgain(env, item)) retried++;
  for (const item of await marked(env.DB, "ready", READS_A_RUN)) {
    const library = new Library(env.DB, item.user_id);
    if (!(await library.takeUnrendered(item.id, item.unrendered_at))) continue;
    try {
      const html = await fetchPage(env, item.url, fetchImpl, async (why) => {
        if (why === "off") await library.markUnrendered(item.id, now());
      });
      // A page that is short in a browser too: the item has what there is.
      if (visibleTextLength(html) < MIN_FETCHED_TEXT) continue;
      if (await captureAgain(env, item, html)) reread++;
      // Not queued: it is tried on the next run.
      else await library.markUnrendered(item.id, item.unrendered_at);
    } catch (error) {
      // Gone, down or behind a bot check by now: the item keeps what it has.
      console.error("could not read a page again", item.id, (error as Error).message);
    }
  }
  return { retried, reread };
}
