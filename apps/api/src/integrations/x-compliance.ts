/**
 * X's developer policy asks that posts kept from the API be removed once they are deleted, made
 * private, or their account deactivated or suspended on X, within 24 hours. The cron step `x-compliance` (decision 668) sends the
 * IDs of every kept post to X's batch compliance endpoint every six hours and, when the job is done,
 * removes each capture that holds a post X reports, and the copy in every item saved from it. What
 * is left of a thread is read again without the post, into the same items (decision 1906).
 *
 * Only what came from the API is touched: an item saved with the extension holds the page as the
 * member saw it (decision 11) and keeps it.
 */
import type { XPostData } from "@library/extractor/server";
import type { Block } from "@library/schema";
import { changeRow } from "../changes";
import { Library } from "../library";
import { removePassages } from "../passages";
import { unindexStatements } from "../search";
import { deleteVectors } from "../vectors";
import { integrationOn } from "./gateway";
import {
  anyCopy,
  captureIds,
  postOf,
  replacedCopy,
  X_FILE_TIMEOUT_MS,
  type XApi,
  XPostUnavailable,
  xCapture,
  xCopyFallsShort,
} from "./x-api";
import { xUpkeep } from "./x-booking";
import { noteEdits } from "./x-edits";
import {
  captureAgain,
  captureOneAgain,
  everyLibrary,
  type Held,
  itemsOfPosts,
  type Libraries,
} from "./x-refresh";

/**
 * How often a compliance job is started. X's policy asks for removal within 24 hours: a post
 * deleted just after a job started is in the next one, so the worst case is twice this plus the
 * time X takes to finish a job (minutes, usually), about 12 hours (decision 668).
 */
export const COMPLIANCE_EVERY_MS = 6 * 3600_000;

/** A job X has not finished, or whose file cannot be read, by then is given up and started again. */
export const JOB_GIVEN_UP_AFTER_MS = 6 * 3600_000;

const NOTICE =
  "This post was deleted or made private on X, or its account was closed. Ink & Wit read it through the X API, and X's terms ask for that copy to be removed, so it has been.";

/** The saved post is still on X, and what else its copy held is not (decision 1906). */
const PART_NOTICE =
  "A post in this thread, or one it quotes, was deleted or made private on X. X's terms ask for the copy that held it to be removed, so it has been. The rest of the thread is read again as soon as X gives it.";

const removedBlocks = (notice: string): Block[] => [
  { type: "heading", level: 1, content: [{ text: "Removed from X" }] },
  { type: "paragraph", content: [{ text: notice }] },
];

export const REMOVED_BLOCKS = removedBlocks(NOTICE);
export const PART_REMOVED_BLOCKS = removedBlocks(PART_NOTICE);

const REMOVED_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Removed from X</title></head><body><p>${NOTICE}</p></body></html>`;

/** What writes an emptied item's content, and marks a snapshot that was overwritten. */
const REMOVER = "x-compliance";

type Compliance = Libraries & Pick<Env, "SNAPSHOTS" | "VECTORS" | "INGEST" | "WORKLOADS">;

interface JobAnswer {
  data?: { id: string; status: string; upload_url?: string; download_url?: string };
}

interface ComplianceResult {
  id: string;
  action?: string;
  reason?: string;
}

/** The posts X's compliance file names with one action. */
function idsWith(file: string, action: string): string[] {
  const ids: string[] = [];
  for (const line of file.split("\n")) {
    if (!line.trim()) continue;
    try {
      const result = JSON.parse(line) as ComplianceResult;
      if (result.id && result.action === action) ids.push(result.id);
    } catch {
      // A line X could not write is skipped; the next job covers the post again.
    }
  }
  return ids;
}

/**
 * The posts X's compliance file says to remove: the `delete` action, whatever its reason (deleted,
 * protected, deactivated, suspended). Only that action removes: `rehydrate` (an edited post, read
 * again below) and `scrub_geo` (no location is kept) leave the copy, and so does any action X
 * adds later.
 */
export function removedIds(file: string): string[] {
  return idsWith(file, "delete");
}

/** The posts X's compliance file says were edited: their copies are read again (`x-edits.ts`). */
export function editedIds(file: string): string[] {
  return idsWith(file, "rehydrate");
}

/**
 * One run of the step: collect a finished job, or start the next job. Safe to run twice: a job
 * is applied once (its row moves to `done`), and a new one starts only six hours after the last (a failed one counts).
 */
export async function runXCompliance(
  env: Compliance,
  api: XApi | null,
  fetchImpl: typeof fetch = fetch,
  force = false,
  now = Date.now(),
): Promise<Record<string, number>> {
  if (!api) return { skipped: 1 };
  const pending = await env.DB.prepare(
    "SELECT id, download_url, created_at FROM x_compliance_jobs WHERE status = 'uploaded' ORDER BY created_at LIMIT 1",
  ).first<{ id: string; download_url: string; created_at: number }>();
  if (pending) {
    // A job that cannot be collected must not hold up the next check: it is given up when
    // X refuses its status or its file (an expired address), or after six hours in any case.
    try {
      if (now - pending.created_at > JOB_GIVEN_UP_AFTER_MS)
        throw new Error("X did not finish the job within six hours");
      return await collect(env, api, fetchImpl, pending, now);
    } catch (error) {
      const message = (error as Error).message;
      const final = !(error instanceof Transient);
      if (!final) throw error;
      await env.DB.prepare(
        "UPDATE x_compliance_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?",
      )
        .bind(message, now, pending.id)
        .run();
      return { failed: 1 };
    }
  }

  const last = await env.DB.prepare("SELECT MAX(created_at) AS at FROM x_compliance_jobs").first<{
    at: number | null;
  }>();
  if (!force && last?.at && now - last.at < COMPLIANCE_EVERY_MS) return { waiting: 1 };

  const covered = await coverItems(env, now);
  const rows = await env.DB.prepare("SELECT all_ids FROM x_captures WHERE removed_at IS NULL").all<{
    all_ids: string;
  }>();
  const ids = new Set<string>();
  for (const row of rows.results) for (const id of JSON.parse(row.all_ids) as string[]) ids.add(id);
  if (!ids.size) return { posts: 0, ...covered };

  const job = (await api.createComplianceJob()) as JobAnswer;
  const created = job.data;
  if (!created?.id || !created.upload_url || !created.download_url)
    throw new Error("X did not answer the compliance job with its upload and download addresses");
  // Recorded before the upload: a job X made counts toward the spacing even when its upload
  // fails, so an outage of X's upload host does not start a new job every 15 minutes.
  await env.DB.prepare(
    "INSERT INTO x_compliance_jobs (id, status, download_url, post_count, created_at) VALUES (?, 'uploaded', ?, ?, ?)",
  )
    .bind(created.id, created.download_url, ids.size, now)
    .run();
  let failure: string | null = null;
  try {
    const upload = await fetchImpl(created.upload_url, {
      method: "PUT",
      headers: { "Content-Type": "text/plain", ...api.fileHeaders(created.upload_url) },
      body: `${[...ids].join("\n")}\n`,
      signal: AbortSignal.timeout(X_FILE_TIMEOUT_MS),
    });
    if (!upload.ok) failure = `X's compliance upload answered ${upload.status}`;
  } catch (error) {
    failure = `X's compliance upload failed: ${(error as Error).message}`;
  }
  if (failure) {
    await env.DB.prepare(
      "UPDATE x_compliance_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?",
    )
      .bind(failure, now, created.id)
      .run();
    throw new Error(failure);
  }
  return { started: 1, posts: ids.size, ...covered };
}

/** An answer worth trying again on the next run (a rate limit or X being down). */
class Transient extends Error {}

function transient(status: number): boolean {
  return status === 429 || status >= 500;
}

async function collect(
  env: Compliance,
  api: XApi,
  fetchImpl: typeof fetch,
  job: { id: string; download_url: string; created_at: number },
  now: number,
): Promise<Record<string, number>> {
  let state: JobAnswer;
  try {
    state = (await api.get(`/compliance/jobs/${job.id}`, {})) as JobAnswer;
  } catch (error) {
    const status = Number(/answered (\d+)/.exec((error as Error).message)?.[1] ?? 0);
    if (!status || transient(status)) throw new Transient((error as Error).message);
    throw error;
  }
  const status = state.data?.status;
  if (status === "failed" || status === "expired") {
    await env.DB.prepare(
      "UPDATE x_compliance_jobs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?",
    )
      .bind(`X reported the job ${status}`, now, job.id)
      .run();
    return { failed: 1 };
  }
  if (status !== "complete") return { running: 1 };
  // A dropped connection or a timeout: the file is fetched again on the next run.
  const unreachable = (error: unknown) =>
    new Transient(`X's compliance download failed: ${(error as Error).message}`);
  const download = await fetchImpl(job.download_url, {
    headers: api.fileHeaders(job.download_url),
    signal: AbortSignal.timeout(X_FILE_TIMEOUT_MS),
  }).catch((error) => {
    throw unreachable(error);
  });
  if (!download.ok) {
    const message = `X's compliance download answered ${download.status}`;
    throw transient(download.status) ? new Transient(message) : new Error(message);
  }
  const file = await download.text().catch((error) => {
    throw unreachable(error);
  });
  // Applying is ours to finish: an error here (D1, R2) leaves the job `uploaded`, so the next run
  // collects it again instead of dropping what X reported (removal is safe to repeat).
  let removed: Awaited<ReturnType<typeof removeCaptures>>;
  let edits = 0;
  try {
    removed = await removeCaptures(env, removedIds(file), now, api);
    // After the removals, so that an edited post in a capture that just went is not kept.
    edits = await noteEdits(env.DB, editedIds(file), now);
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE x_compliance_jobs SET status = 'done', removed = ?, finished_at = ? WHERE id = ?",
      ).bind(removed.captures, now, job.id),
      // Only the captures kept before the job's IDs were sent were in it.
      env.DB.prepare(
        "UPDATE x_captures SET checked_at = ? WHERE removed_at IS NULL AND fetched_at <= ?",
      ).bind(now, job.created_at),
    ]);
  } catch (error) {
    throw new Transient(`Applying X's compliance file failed: ${(error as Error).message}`);
  }
  return { applied: 1, ...removed, ...(edits ? { edits } : {}) };
}

/**
 * Most captures read again while a removal is applied. Each is a thread with a post that went, in
 * an item somebody has; what is left waits, with its items emptied, for the runs that follow.
 */
const READS_A_REMOVAL = 10;
/** And in each run after it, as for edited posts and old Articles. */
const READS_A_RUN = 3;
/** Posts of one thread X is asked for, before it is taken to be gone whole. */
const POSTS_ASKED = 3;
/** How long the rest of a thread is waited for. */
const REST_WAIT_MS = 7 * 86_400_000;

/** What is left of a thread whose posts X reported in part (`x_captures.reread`). */
interface Rest {
  posts: string[];
  without: string[];
}

/**
 * Reads what is left of a thread, as the app's own upkeep: the posts of the new copy, which holds
 * none of the reported ones; "gone" when X shows no other post of it either; null when it could
 * not be read whole now.
 */
async function readRest(
  env: Compliance,
  api: XApi,
  { posts, without }: Rest,
  now: number,
): Promise<{ key: string; posts: string[] } | "gone" | null> {
  for (const key of posts.slice(0, POSTS_ASKED)) {
    try {
      await xCapture(env.DB, api, `https://x.com/i/status/${key}`, {
        reader: xUpkeep(env),
        again: true,
        without: new Set(without),
        now,
      });
    } catch (error) {
      if (error instanceof XPostUnavailable) continue;
      console.error("Reading the rest of an X thread failed; trying on a later run", error);
      return null;
    }
    const copy = await replacedCopy(env.DB, key, now);
    return copy ? { key, posts: copy } : null;
  }
  return posts.length > POSTS_ASKED ? null : "gone";
}

/**
 * Removes every capture holding one of `ids`, and the copy in each item saved from it. Of a thread
 * that lost a post, or a post it quotes, the rest is read again first: its items are captured from
 * the new copy, so the highlights in the posts that remain stay. An item is emptied when its own
 * post is gone, or when the rest cannot be read now; then it is captured once it can be.
 */
export async function removeCaptures(
  env: Compliance,
  ids: string[],
  now = Date.now(),
  api: XApi | null = null,
): Promise<{ captures: number; items: number; trimmed?: number }> {
  if (!ids.length) return { captures: 0, items: 0 };
  const gone = new Set(ids);
  const captures = await env.DB.prepare(
    `SELECT post_id, post_ids, all_ids,
       (SELECT json_group_array(json_extract(value, '$.id')) FROM json_each(thread)) AS holds
     FROM x_captures WHERE removed_at IS NULL`,
  ).all<{ post_id: string; post_ids: string; all_ids: string; holds: string }>();
  const hit = captures.results.filter((row) =>
    (JSON.parse(row.all_ids) as string[]).some((id) => gone.has(id)),
  );
  if (!hit.length) return { captures: 0, items: 0 };
  const threadIds = new Set(hit.flatMap((row) => JSON.parse(row.post_ids) as string[]));
  // Every server snapshot (a link save) of an item whose address is a post of a removed capture,
  // trashed items and older snapshots included: each stored copy of the API's text is overwritten.
  // The item's content is replaced only when its current snapshot is one of these; an item
  // captured again with the extension since keeps that capture.
  const rows = (
    await everyLibrary(
      env,
      async (library) =>
        (
          await library
            .prepare(
              `SELECT i.id, i.user_id, i.url, i.status, i.error, i.enrichment, i.deleted_at, s.r2_key,
                 (SELECT id FROM snapshots WHERE item_id = i.id AND user_id = i.user_id AND deleted_at IS NULL
                  ORDER BY created_at DESC LIMIT 1) = s.id AS current
               FROM items i JOIN snapshots s ON s.item_id = i.id AND s.user_id = i.user_id
               WHERE s.capture_method = 'server'
                 AND (i.url LIKE '%x.com/%/status%' OR i.url LIKE '%twitter.com/%/status%')`,
            )
            .all<
              Omit<Held, "library"> & { deleted_at: number | null; r2_key: string; current: number }
            >()
        ).results,
    )
  ).flatMap((row) => {
    const post = postOf(row.url);
    return post && threadIds.has(post) ? [{ ...row, post }] : [];
  });

  // What is left of each thread that an item holds, read again without the posts that are gone.
  const kept = new Set<string>(); // the posts a new copy holds
  const copies: string[] = []; // the captures those copies are in
  const waiting = new Map<string, Rest>();
  let reads = 0;
  for (const row of hit) {
    const posts = (JSON.parse(row.holds) as string[]).filter((id) => !gone.has(id));
    const named = new Set(JSON.parse(row.post_ids) as string[]);
    const held = rows.some(({ current, post }) => current && named.has(post) && !gone.has(post));
    if (!posts.length || !held || !api) continue;
    // Another capture of the same thread, read a moment ago.
    if (posts.every((id) => kept.has(id))) continue;
    const rest: Rest = {
      // The capture's own post first: its new copy then takes the old one's place.
      posts: posts.sort((a, b) => Number(b === row.post_id) - Number(a === row.post_id)),
      without: (JSON.parse(row.all_ids) as string[]).filter((id) => gone.has(id)),
    };
    const copy = reads++ < READS_A_REMOVAL ? await readRest(env, api, rest, now) : null;
    if (copy === null) waiting.set(row.post_id, rest);
    else if (copy !== "gone") {
      copies.push(copy.key);
      for (const id of copy.posts) kept.add(id);
    }
  }
  const comesBack = new Set([...waiting.values()].flatMap(({ posts }) => posts));

  let items = 0;
  let trimmed = 0;
  try {
    const again: (Held & { post: string })[] = [];
    const empty = new Map<string, Held & { post: string }>();
    for (const row of rows) {
      await env.SNAPSHOTS.put(row.r2_key, REMOVED_HTML, {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
        customMetadata: { url: row.url, captureMethod: "server", removed: REMOVER },
      });
      if (!row.current) continue;
      if (kept.has(row.post) && row.deleted_at === null) again.push(row);
      else empty.set(row.id, row);
    }
    for (const item of again)
      if (await captureOneAgain(env, item)) trimmed++;
      else empty.set(item.id, item);
    for (const item of empty.values()) {
      const part = comesBack.has(item.post) || kept.has(item.post);
      await emptyItem(env, item, part ? PART_REMOVED_BLOCKS : REMOVED_BLOCKS, now);
      items++;
    }
  } catch (error) {
    // The job is collected again: a new copy has to be found by it as the old one was, so that
    // the items this run did not reach are.
    await env.DB.batch(
      copies.map((key) =>
        env.DB.prepare(
          `UPDATE x_captures SET all_ids =
             (SELECT json_group_array(value) FROM (SELECT value FROM json_each(x_captures.all_ids)
                UNION SELECT value FROM json_each(?)))
           WHERE post_id = ?`,
        ).bind(JSON.stringify(ids), key),
      ),
    ).catch(() => {});
    throw error;
  }
  // The captures are marked removed last: if this run stops part way, the job is collected again
  // and finds them still, and scrubbing an item twice does no harm.
  const old = hit.filter((row) => !copies.includes(row.post_id));
  if (old.length)
    await env.DB.batch(
      old.map((row) => {
        const rest = waiting.get(row.post_id);
        return env.DB.prepare(
          "UPDATE x_captures SET thread = NULL, removed_at = ?, reread = ? WHERE post_id = ?",
        ).bind(now, rest ? JSON.stringify(rest) : null, row.post_id);
      }),
    );
  return { captures: hit.length, items, ...(trimmed ? { trimmed } : {}) };
}

/**
 * Takes a post's words out of an item: its content, what models wrote from it, the passages of
 * its highlights and their vectors. The member's own notes stay: they are the member's writing.
 */
async function emptyItem(
  env: Pick<Env, "VECTORS">,
  { id: itemId, user_id: userId, library: db }: Pick<Held, "id" | "user_id" | "library">,
  blocks: Block[],
  now: number,
): Promise<void> {
  await new Library(db, userId).recordContent(itemId, {
    blocks,
    extractor: { name: REMOVER, version: "1" },
    quality: 0,
    trace: { removedBy: REMOVER },
    title: "Removed from X",
    author: null,
    language: "en",
  });
  // What models wrote from the post: its summary, key points and the like.
  const renditions = await db
    .prepare("SELECT id FROM renditions WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL")
    .bind(userId, itemId)
    .all<{ id: string }>();
  if (renditions.results.length)
    await db.batch(
      renditions.results.flatMap(({ id }) => [
        db
          .prepare(
            "UPDATE renditions SET data = NULL, deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?",
          )
          .bind(now, now, userId, id),
        changeRow(db, userId, "rendition", id, {}, "delete"),
      ]),
    );
  // A highlight's passage is the post's words, so it goes too; the member's note on it stays.
  const passages = await db
    .prepare(
      "SELECT id FROM highlights WHERE user_id = ? AND item_id = ? AND kind = 'text' AND deleted_at IS NULL AND quote <> ''",
    )
    .bind(userId, itemId)
    .all<{ id: string }>();
  if (passages.results.length)
    await db.batch(
      passages.results.flatMap(({ id }) => [
        db
          .prepare(
            "UPDATE highlights SET quote = '', prefix = '', suffix = '', start_offset = NULL, end_offset = NULL, updated_at = ? WHERE user_id = ? AND id = ?",
          )
          .bind(now, userId, id),
        changeRow(db, userId, "highlight", id, {
          quote: "",
          prefix: "",
          suffix: "",
          startOffset: null,
          endOffset: null,
          updatedAt: now,
        }),
        ...unindexStatements(db, userId, "highlight", id),
      ]),
    );
  await removePassages(db, env.VECTORS, userId, itemId);
  await deleteVectors(env.VECTORS, [
    { kind: "item", id: itemId },
    ...passages.results.map(({ id }) => ({ kind: "highlight" as const, id })),
  ]);
}

/**
 * Reads the threads that lost a post and could not be read again then, and captures their emptied
 * items from the new copies. Safe to run twice: what was read waits no more.
 */
export async function readWhatIsLeft(
  env: Compliance,
  api: XApi,
  now = Date.now(),
): Promise<Record<string, number>> {
  // Switched off in the portal (decision 844): nothing is read from X, so this waits.
  if (!(await integrationOn(env.DB, "x"))) return {};
  const rows = await env.DB.prepare(
    "SELECT post_id, reread, removed_at FROM x_captures WHERE reread IS NOT NULL ORDER BY RANDOM() LIMIT ?",
  )
    .bind(READS_A_RUN)
    .all<{ post_id: string; reread: string; removed_at: number | null }>();
  let restored = 0;
  for (const row of rows.results) {
    const copy = await readRest(env, api, JSON.parse(row.reread) as Rest, now);
    if (copy !== null && copy !== "gone")
      restored += await captureAgain(env, await itemsOfPosts(env, copy.posts));
    // Read, gone, or waited for long enough.
    if (copy !== null || now - (row.removed_at ?? 0) > REST_WAIT_MS)
      await env.DB.prepare("UPDATE x_captures SET reread = NULL WHERE post_id = ?")
        .bind(row.post_id)
        .run();
  }
  return restored ? { restored } : {};
}

/**
 * Whether saving a kept link again reads X again (decisions 1900 and 1908): the kept copy is not
 * whole or may have grown, or the item was emptied for a post that went and what X still has of
 * the thread is kept by now. The item is the member's own: whoever asks found it in their library.
 */
export async function xHasMore(
  library: D1Database,
  userId: string,
  itemId: string,
  url: string,
): Promise<boolean> {
  if (!postOf(url)) return false;
  if (await xCopyFallsShort(library, url)) return true;
  const emptied = await library
    .prepare(
      "SELECT 1 AS found FROM contents WHERE user_id = ? AND item_id = ? AND extractor_name = ?",
    )
    .bind(userId, itemId, REMOVER)
    .first<{ found: number }>();
  return emptied !== null && (await anyCopy(library, url)) !== null;
}

/** Most items looked into before one check: each costs a read of its snapshot. */
const COVERED_A_RUN = 50;

/**
 * Makes sure that X is asked about every post an item holds (decision 1909). The kept copies are in
 * no backup, so after a restore an item can hold posts that no copy names any more, or that were
 * removed since the backup. The posts are in the item's own snapshot, as the API gave them: a copy
 * that names them is kept again, for the check alone, since nothing says that it is whole. An item
 * whose snapshot this step overwrote got its text back from a backup, and is emptied again.
 */
async function coverItems(env: Compliance, now: number): Promise<Record<string, number>> {
  const items = await everyLibrary(
    env,
    async (library) =>
      (
        await library
          .prepare(
            `SELECT i.id, i.user_id, i.url, s.r2_key, s.created_at
             FROM contents c
             JOIN items i ON i.id = c.item_id AND i.user_id = c.user_id
             JOIN snapshots s ON s.user_id = c.user_id AND s.item_id = c.item_id
             WHERE c.extractor_name = 'site-x' AND i.status = 'ready' AND s.capture_method = 'server'
               AND s.id = (SELECT id FROM snapshots WHERE item_id = i.id AND user_id = i.user_id AND deleted_at IS NULL
                           ORDER BY created_at DESC LIMIT 1)`,
          )
          .all<{ id: string; user_id: string; url: string; r2_key: string; created_at: number }>()
      ).results,
  );
  if (!items.length) return {};
  const { results: copies } = await env.DB.prepare(
    "SELECT post_ids FROM x_captures WHERE removed_at IS NULL",
  ).all<{ post_ids: string }>();
  const named = new Set(copies.flatMap((row) => JSON.parse(row.post_ids) as string[]));
  const unnamed = items
    .filter((item) => !named.has(postOf(item.url) ?? ""))
    // In no set order, so that the few that cannot be told never keep the others out.
    .map((item) => ({ item, order: Math.random() }))
    .sort((a, b) => a.order - b.order)
    .slice(0, COVERED_A_RUN);
  let covered = 0;
  let emptied = 0;
  for (const { item } of unnamed) {
    const post = postOf(item.url);
    const file = post ? await env.SNAPSHOTS.get(item.r2_key) : null;
    if (!post || !file) continue;
    if (file.customMetadata?.removed === REMOVER) {
      await emptyItem(env, item, REMOVED_BLOCKS, now);
      emptied++;
      continue;
    }
    const thread = capturedPosts(await file.text());
    if (!thread) continue; // read as a page, not through the API
    await env.DB.prepare(
      `INSERT INTO x_captures (post_id, thread, post_ids, all_ids, fetched_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (post_id) DO UPDATE SET thread = excluded.thread, post_ids = excluded.post_ids,
         all_ids = excluded.all_ids, fetched_at = excluded.fetched_at, removed_at = NULL, reread = NULL
       WHERE x_captures.removed_at IS NOT NULL`,
    )
      .bind(
        post,
        JSON.stringify(thread),
        JSON.stringify([...new Set([post, ...thread.map(({ id }) => id)])]),
        JSON.stringify([...new Set([post, ...captureIds(thread)])]),
        item.created_at,
      )
      .run();
    covered++;
  }
  return { ...(covered ? { covered } : {}), ...(emptied ? { emptied } : {}) };
}

/** The posts in a capture document (`renderXCapture`), or null when it is a page. */
function capturedPosts(html: string): XPostData[] | null {
  const json = /<script type="application\/json" id="library-x-thread">(.*?)<\/script>/s.exec(
    html,
  )?.[1];
  if (!json) return null;
  try {
    const { posts } = JSON.parse(json) as { posts?: XPostData[] };
    return posts?.length ? posts : null;
  } catch {
    return null;
  }
}
