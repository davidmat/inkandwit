/**
 * X Articles kept in an older layout, and posts whose video was kept as a poster, are read again
 * into the items that hold them (#346 and #514, decisions 672, 1044 and 1058), so no one has to
 * save the link again, on every run of the cron step `x-compliance`.
 *
 * The rule (decision 1610): a read that is not whole never takes the place of a copy that is, and
 * an item never loses text to a read that came back with less. So X is read first, and the new
 * copy is kept only when it is whole: every post of the thread read, each Article with its text.
 * The items of every post of the thread are captured again (from that copy, without another read)
 * only when it also holds every post the old one held. A capture X answered with less for is left
 * as it was and tried again a week later; once it is replaced it is not picked again.
 */
import type { Item } from "@library/schema";
import { xPost } from "@library/schema/urls";
import { Library } from "../library";
import type { PipelineMessage } from "../pipeline";
import { integrationOn } from "./gateway";
import { ARTICLE_LAYOUT, replacedCopy, type XApi, XPostUnavailable, xCapture } from "./x-api";
import { xUpkeep } from "./x-booking";

/**
 * Most captures looked at in one run. Only captures kept in an older layout match, a set
 * that stops growing once a new layout is deployed, so a capture no item can take (all deleted, or saved
 * from the browser) costs a look, never an X read. They are taken in no set order, so such
 * captures never keep the others out of the run.
 */
const REFRESH_A_RUN = 50;

/** How long a capture X answered with less than a whole thread for waits for its next read. */
const SHORT_WAIT_MS = 7 * 86_400_000;

/**
 * Most X reads in one run. A capture whose read fails, or comes back while the day's limit is
 * reached, stays to be tried again; X bills a post once a day however often it is read, and this
 * keeps the retries of a bad day small.
 */
const READS_A_RUN = 3;

type Held = Pick<Item, "id" | "url" | "status" | "error" | "enrichment"> & { user_id: string };

/** Posts asked about in one statement: D1 binds at most a hundred values. */
const POSTS_A_STATEMENT = 50;

/**
 * The items made from a link to one of these posts whose page the server read, each with the
 * post it is for. An item saved from the browser holds the post as its owner saw it, which is
 * fuller than the API's (decision 466), and is left as it is. Read across every account on
 * purpose: one capture serves them all. The statement names the posts, so it gives back their
 * items only, however many items of X the accounts hold together; a caller with many posts asks
 * for all of them at once, since each statement reads the table of items through.
 */
export async function itemsOfPosts(
  db: D1Database,
  postIds: string[],
): Promise<(Held & { post: string })[]> {
  const wanted = [...new Set(postIds)];
  const found: (Held & { post: string })[] = [];
  for (let from = 0; from < wanted.length; from += POSTS_A_STATEMENT) {
    const ids = wanted.slice(from, from + POSTS_A_STATEMENT);
    const asked = new Set(ids);
    const items = await db
      .prepare(
        `SELECT i.id, i.user_id, i.url, i.status, i.error, i.enrichment FROM items i
         WHERE i.deleted_at IS NULL AND i.status = 'ready'
           AND (${ids.map(() => "i.url LIKE ?").join(" OR ")})
           AND (SELECT s.capture_method FROM snapshots s
                WHERE s.user_id = i.user_id AND s.item_id = i.id AND s.deleted_at IS NULL
                ORDER BY s.created_at DESC LIMIT 1) = 'server'`,
      )
      .bind(...ids.map((id) => `%/status/${id}%`))
      .all<Held>();
    for (const item of items.results) {
      // The pattern also takes a longer id that begins with this one: the address decides.
      let post: string | null = null;
      try {
        post = xPost(new URL(item.url))?.id ?? null;
      } catch {
        // Not an address: not a post's item.
      }
      if (post !== null && asked.has(post)) found.push({ ...item, post });
    }
  }
  return found;
}

/**
 * Captures items again from the capture that is kept now, without another read of X. An item
 * that cannot be queued keeps what it had. Returns how many were queued. For a paused account
 * the stage waits, as every stage does: the pipeline runs nothing for it, and the sweep for
 * stalled stages queues it again after a resume.
 */
export async function captureAgain(
  env: Pick<Env, "DB" | "INGEST">,
  items: Held[],
): Promise<number> {
  let queued = 0;
  for (const item of items) {
    const library = new Library(env.DB, item.user_id);
    if (!(await library.restartCapture(item.id))) continue;
    try {
      await env.INGEST.send({
        stage: "snapshot",
        userId: item.user_id,
        itemId: item.id,
      } satisfies PipelineMessage);
      queued++;
    } catch {
      // It keeps what it had; the next run tries again.
      await library.abandonRestart(item);
    }
  }
  return queued;
}

export async function refreshOldXArticles(
  env: Pick<Env, "DB" | "INGEST" | "WORKLOADS">,
  api: XApi,
  now = Date.now(),
): Promise<Record<string, number>> {
  // Switched off in the portal (decision 844): nothing is read from X, so this waits.
  if (!(await integrationOn(env.DB, "x"))) return {};
  const rows = await env.DB.prepare(
    `SELECT post_id, post_ids,
       (SELECT json_group_array(json_extract(value, '$.id')) FROM json_each(thread)) AS holds
     FROM x_captures WHERE removed_at IS NULL
       AND (read_short_at IS NULL OR read_short_at <= ?)
       AND ((thread LIKE '%"article":{%' AND thread NOT LIKE ?
       -- An Article X gave only the title of is read again when its link is saved again (decision
       -- 670), not here: a layout cannot bring text X does not give.
       AND thread NOT LIKE '%"html":""%')
       -- A video kept as its poster, from before X was asked for its file (decision 1058). A
       -- thread is read whole, so one video that was asked means all of its videos were.
       OR (thread LIKE '%"kind":"video"%' AND thread NOT LIKE '%"asked":1%'))
     ORDER BY RANDOM() LIMIT ?`,
  )
    .bind(now - SHORT_WAIT_MS, `%"layout":${ARTICLE_LAYOUT}%`, REFRESH_A_RUN)
    .all<{ post_id: string; post_ids: string; holds: string }>();
  const threads = new Map(
    rows.results.map((row) => [row.post_id, JSON.parse(row.post_ids) as string[]]),
  );
  // Asked once for the run's Articles together, not once an Article.
  const holding = new Map<string, (Held & { post: string })[]>();
  for (const item of await itemsOfPosts(env.DB, [...threads.values()].flat()))
    holding.set(item.post, [...(holding.get(item.post) ?? []), item]);
  let refreshed = 0;
  let unchanged = 0;
  let reads = 0;
  for (const { post_id: postId, holds } of rows.results) {
    // Every post of the thread: a member may have saved any of them.
    const held = (threads.get(postId) ?? []).flatMap((post) => holding.get(post) ?? []);
    // No item to bring up to date: no read.
    if (held.length === 0) continue;
    if (reads >= READS_A_RUN) break;
    reads++;
    const address = `https://x.com/i/status/${postId}`;
    const asked = api.requests;
    let answered = true;
    try {
      // Booked to no member: nobody saved anything just now, and one read serves every member
      // who holds the post. It counts in the month for everyone, and waits at the ceiling.
      await xCapture(env.DB, api, address, { reader: xUpkeep(env), again: true, now });
    } catch (error) {
      // A post X no longer shows is an answer; X limited or down is none.
      answered = error instanceof XPostUnavailable;
      console.error("Reading a kept X post again failed; trying on a later run", error);
    }
    const copy = await replacedCopy(env.DB, postId, now);
    if (!copy) {
      // Less than a whole thread, or not read (the day's limit, or the month's ceiling): the kept
      // copy and the items stay as they are. Only what X answered waits, so that a thread it
      // cannot give whole is not asked and paid for on every run.
      if (answered && api.requests > asked)
        await env.DB.prepare("UPDATE x_captures SET read_short_at = ? WHERE post_id = ?")
          .bind(now, postId)
          .run();
      unchanged++;
      continue;
    }
    // A post that is gone from the thread stays in the items that have it.
    if (!(JSON.parse(holds) as string[]).every((post) => copy.includes(post))) {
      unchanged++;
      continue;
    }
    refreshed += await captureAgain(
      env,
      held.filter((item) => copy.includes(item.post)),
    );
  }
  return { refreshed, unchanged };
}
