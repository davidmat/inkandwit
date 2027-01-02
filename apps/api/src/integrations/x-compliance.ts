/**
 * X's developer policy asks that posts kept from the API be removed once they are deleted, made
 * private, or their account deactivated or suspended on X, within 24 hours. The cron step `x-compliance` (decision 668) sends the
 * IDs of every kept post to X's batch compliance endpoint every six hours and, when the job is done,
 * removes each capture that holds a post X reports, and the copy in every item saved from it.
 *
 * Only what came from the API is touched: an item saved with the extension holds the page as the
 * member saw it (decision 11) and keeps it.
 */
import type { Block } from "@library/schema";
import { xPost } from "@library/schema/urls";
import { changeRow } from "../changes";
import { Library } from "../library";
import { removePassages } from "../passages";
import { unindexStatements } from "../search";
import { deleteVectors } from "../vectors";
import { X_FILE_TIMEOUT_MS, type XApi } from "./x-api";
import { noteEdits } from "./x-edits";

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

export const REMOVED_BLOCKS: Block[] = [
  { type: "heading", level: 1, content: [{ text: "Removed from X" }] },
  { type: "paragraph", content: [{ text: NOTICE }] },
];

const REMOVED_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Removed from X</title></head><body><p>${NOTICE}</p></body></html>`;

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
  env: Pick<Env, "DB" | "SNAPSHOTS" | "VECTORS">,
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

  const rows = await env.DB.prepare("SELECT all_ids FROM x_captures WHERE removed_at IS NULL").all<{
    all_ids: string;
  }>();
  const ids = new Set<string>();
  for (const row of rows.results) for (const id of JSON.parse(row.all_ids) as string[]) ids.add(id);
  if (!ids.size) return { posts: 0 };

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
  return { started: 1, posts: ids.size };
}

/** An answer worth trying again on the next run (a rate limit or X being down). */
class Transient extends Error {}

function transient(status: number): boolean {
  return status === 429 || status >= 500;
}

async function collect(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "VECTORS">,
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
  let removed: { captures: number; items: number };
  let edits = 0;
  try {
    removed = await removeCaptures(env, removedIds(file), now);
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

/** Removes every capture holding one of `ids`, and the copy in each item saved from it. */
export async function removeCaptures(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "VECTORS">,
  ids: string[],
  now = Date.now(),
): Promise<{ captures: number; items: number }> {
  if (!ids.length) return { captures: 0, items: 0 };
  const gone = new Set(ids);
  const captures = await env.DB.prepare(
    "SELECT post_id, post_ids, all_ids FROM x_captures WHERE removed_at IS NULL",
  ).all<{ post_id: string; post_ids: string; all_ids: string }>();
  const hit = captures.results.filter((row) =>
    (JSON.parse(row.all_ids) as string[]).some((id) => gone.has(id)),
  );
  if (!hit.length) return { captures: 0, items: 0 };
  const threadIds = new Set(hit.flatMap((row) => JSON.parse(row.post_ids) as string[]));
  // Every server snapshot (a link save) of an item whose address is a post of a removed capture,
  // trashed items and older snapshots included: each stored copy of the API's text is overwritten.
  // The item's content is replaced only when its current snapshot is one of these; an item
  // captured again with the extension since keeps that capture.
  const rows = await env.DB.prepare(
    `SELECT i.id, i.user_id, i.url, s.r2_key, s.capture_method AS method,
       (SELECT id FROM snapshots WHERE item_id = i.id AND user_id = i.user_id AND deleted_at IS NULL
        ORDER BY created_at DESC LIMIT 1) = s.id AS current
     FROM items i JOIN snapshots s ON s.item_id = i.id AND s.user_id = i.user_id
     WHERE s.capture_method = 'server'
       AND (i.url LIKE '%x.com/%/status%' OR i.url LIKE '%twitter.com/%/status%')`,
  ).all<{ id: string; user_id: string; url: string; r2_key: string; current: number }>();
  const scrub = new Map<string, string>(); // item id -> its user, when its content goes
  for (const row of rows.results) {
    let target: { id: string } | null = null;
    try {
      target = xPost(new URL(row.url));
    } catch {
      continue;
    }
    if (!target || !threadIds.has(target.id)) continue;
    await env.SNAPSHOTS.put(row.r2_key, REMOVED_HTML, {
      httpMetadata: { contentType: "text/html; charset=utf-8" },
      customMetadata: { url: row.url, captureMethod: "server", removed: "x-compliance" },
    });
    if (row.current) scrub.set(row.id, row.user_id);
  }
  for (const [itemId, userId] of scrub) {
    await new Library(env.DB, userId).recordContent(itemId, {
      blocks: REMOVED_BLOCKS,
      extractor: { name: "x-compliance", version: "1" },
      quality: 0,
      trace: { removedBy: "x-compliance" },
      title: "Removed from X",
      author: null,
      language: "en",
    });
    // What models wrote from the post goes too: its summary, key points and the like, and the
    // item's embedding. The member's own notes stay: they are the member's writing.
    const renditions = await env.DB.prepare(
      "SELECT id FROM renditions WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL",
    )
      .bind(userId, itemId)
      .all<{ id: string }>();
    if (renditions.results.length)
      await env.DB.batch(
        renditions.results.flatMap(({ id }) => [
          env.DB.prepare(
            "UPDATE renditions SET data = NULL, deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?",
          ).bind(now, now, userId, id),
          changeRow(env.DB, userId, "rendition", id, {}, "delete"),
        ]),
      );
    // A highlight's passage is the post's words, so it goes too; the member's note on it stays.
    const passages = await env.DB.prepare(
      "SELECT id FROM highlights WHERE user_id = ? AND item_id = ? AND kind = 'text' AND deleted_at IS NULL AND quote <> ''",
    )
      .bind(userId, itemId)
      .all<{ id: string }>();
    if (passages.results.length)
      await env.DB.batch(
        passages.results.flatMap(({ id }) => [
          env.DB.prepare(
            "UPDATE highlights SET quote = '', prefix = '', suffix = '', start_offset = NULL, end_offset = NULL, updated_at = ? WHERE user_id = ? AND id = ?",
          ).bind(now, userId, id),
          changeRow(env.DB, userId, "highlight", id, {
            quote: "",
            prefix: "",
            suffix: "",
            startOffset: null,
            endOffset: null,
            updatedAt: now,
          }),
          ...unindexStatements(env.DB, userId, "highlight", id),
        ]),
      );
    await removePassages(env.DB, env.VECTORS, userId, itemId);
    await deleteVectors(env.VECTORS, [
      { kind: "item", id: itemId },
      ...passages.results.map(({ id }) => ({ kind: "highlight" as const, id })),
    ]);
  }
  const count = scrub.size;
  // The captures are marked removed last: if this run stops part way, the job is collected again
  // and finds them still, and scrubbing an item twice does no harm.
  await env.DB.batch(
    hit.map((row) =>
      env.DB.prepare("UPDATE x_captures SET thread = NULL, removed_at = ? WHERE post_id = ?").bind(
        now,
        row.post_id,
      ),
    ),
  );
  return { captures: hit.length, items: count };
}
