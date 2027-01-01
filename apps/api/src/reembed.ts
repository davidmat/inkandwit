/**
 * Re-embedding the library after the embedding model changed (decision 179). Vectors from two
 * models cannot be compared, so every item, highlight, note and Encyclopedia page (other than source pages, whose items are
 * embedded) is embedded again
 * with the new model, one account at a time, in batches on the pipeline queue. While an account's
 * run is unfinished its search uses keywords only.
 */

import type { Models } from "@library/ai";
import { itemEmbeddingText } from "@library/ai";
import { describedText } from "@library/reader/text";
import type { ReembedProgress } from "@library/schema";
import { effectiveConfig } from "./ai";
import { Library } from "./library";
import { passagesAgain } from "./passages";
import { registerOf } from "./store/database";
import { libraryOf } from "./store/remote";
import { deleteVectors, pageEmbeddingText, upsertVector, type VectorKind } from "./vectors";

/** The order a run writes vectors in; "passage" is the texts of the items once more, in passages. */
const KINDS = ["item", "highlight", "note", "page", "passage"] as const;
/** Things embedded per queue message, and texts cut into passages, each up to a thousand. */
export const REEMBED_BATCH = 24;
const PASSAGE_BATCH = 6;
/**
 * The first batch waits this long, so every isolate has read the new setting (it keeps settings
 * for up to ten seconds) before the run starts.
 */
const START_DELAY_SECONDS = 30;

export type ReembedMessage = { stage: "reembed"; userId: string; model: string };

/** Counts what an account has to embed. */
async function countFor(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare(
      // An item counts twice: itself, and its text in passages.
      `SELECT
         2 * (SELECT COUNT(*) FROM items i JOIN contents c ON c.item_id = i.id AND c.deleted_at IS NULL
            WHERE i.user_id = ?1 AND i.deleted_at IS NULL AND i.do_not_process = 0)
       + (SELECT COUNT(*) FROM highlights h JOIN items i ON i.id = h.item_id
            WHERE h.user_id = ?1 AND h.deleted_at IS NULL AND i.do_not_process = 0)
       + (SELECT COUNT(*) FROM notes n LEFT JOIN items i ON i.id = n.item_id
            WHERE n.user_id = ?1 AND n.deleted_at IS NULL AND COALESCE(i.do_not_process, 0) = 0)
       + (SELECT COUNT(*) FROM pages WHERE user_id = ?1 AND deleted_at IS NULL AND status = 'active' AND kind <> 'source') AS total`,
    )
    .bind(userId)
    .first<{ total: number }>();
  return row?.total ?? 0;
}

/** Starts a run for every account, replacing any unfinished one. */
export async function startReembed(env: Env, model: string, at = Date.now()): Promise<number> {
  const { results } = await env.DB.prepare(
    "SELECT id, store FROM users WHERE removal_at IS NULL",
  ).all<{ id: string; store: "shared" | "moving" | "own" }>();
  for (const { id, store } of results) {
    // Counted where the library is: a store of its own is asked, and the run is the register's.
    const total = await countFor(libraryOf(env, id, store), id);
    await env.DB.prepare(
      `INSERT INTO reembeds (user_id, model, kind, cursor, done, total, started_at, updated_at, finished_at)
       VALUES (?, ?, ?, '', 0, ?, ?, ?, NULL)
       ON CONFLICT (user_id) DO UPDATE SET model = excluded.model, kind = excluded.kind,
         cursor = '', done = 0, total = excluded.total, started_at = excluded.started_at,
         updated_at = excluded.updated_at, finished_at = NULL`,
    )
      .bind(id, model, KINDS[0], total, at, at)
      .run();
    await env.INGEST.send({ stage: "reembed", userId: id, model } satisfies ReembedMessage, {
      delaySeconds: START_DELAY_SECONDS,
    });
  }
  return results.length;
}

/** Whether an account's vectors are being rewritten, so meaning-based search would mislead. */
export async function reembedding(library: D1Database, userId: string): Promise<boolean> {
  // The runs are the register's, wherever the caller's library is (decision 1007).
  const row = await registerOf(library)
    .prepare("SELECT 1 AS running FROM reembeds WHERE user_id = ? AND finished_at IS NULL")
    .bind(userId)
    .first<{ running: number }>();
  return Boolean(row);
}

/** Ends the run of an account that is being deleted: nothing of it is embedded again. */
export async function dropReembed(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare("DELETE FROM reembeds WHERE user_id = ? AND finished_at IS NULL")
    .bind(userId)
    .run();
}

/** Progress of the latest run over every account, or null if the model never changed. */
export async function reembedProgress(db: D1Database): Promise<ReembedProgress | null> {
  const row = await db
    .prepare(
      `SELECT model, SUM(done) AS done, SUM(total) AS total, MIN(started_at) AS started,
         SUM(finished_at IS NULL) AS open, MAX(finished_at) AS finished
       FROM reembeds WHERE model = (SELECT model FROM reembeds ORDER BY started_at DESC LIMIT 1)`,
    )
    .first<{
      model: string | null;
      done: number;
      total: number;
      started: number;
      open: number;
      finished: number | null;
    }>();
  if (!row?.model) return null;
  const running = row.open > 0;
  return {
    model: row.model,
    done: Math.min(row.done, row.total),
    total: row.total,
    running,
    startedAt: row.started,
    finishedAt: running ? null : row.finished,
  };
}

interface Run {
  model: string;
  kind: string;
  cursor: string;
  done: number;
}

/**
 * Texts to embed for the next batch of one kind, after the cursor, in id order. A page nothing was
 * written on has none: it loses the vector it may still have (#1037).
 */
async function batchOf(
  db: D1Database,
  userId: string,
  kind: VectorKind,
  cursor: string,
): Promise<{ id: string; text: string | null; metadata: Record<string, string> }[]> {
  if (kind === "item") {
    const { results } = await db
      .prepare(
        `SELECT i.id, i.title, i.type, r.data AS summary FROM items i
         JOIN contents c ON c.item_id = i.id AND c.deleted_at IS NULL
         LEFT JOIN renditions r ON r.item_id = i.id AND r.kind = 'summary' AND r.deleted_at IS NULL
         WHERE i.user_id = ? AND i.deleted_at IS NULL AND i.do_not_process = 0 AND i.id > ?
         ORDER BY i.id LIMIT ?`,
      )
      .bind(userId, cursor, REEMBED_BATCH)
      .all<{ id: string; title: string | null; type: string; summary: string | null }>();
    const library = new Library(db, userId);
    const out = [];
    for (const row of results) {
      const content = await library.getContent(row.id);
      const summary = row.summary ? (JSON.parse(row.summary) as unknown) : null;
      out.push({
        id: row.id,
        text: itemEmbeddingText(
          { title: row.title, text: content ? describedText(content.blocks) : "" },
          typeof summary === "string" ? summary : null,
        ),
        metadata: { type: row.type },
      });
    }
    return out;
  }
  if (kind === "highlight") {
    const { results } = await db
      .prepare(
        `SELECT h.id, h.quote, h.description, h.item_id, n.body AS note FROM highlights h
         JOIN items i ON i.id = h.item_id
         LEFT JOIN notes n ON n.target_type = 'highlight' AND n.target_id = h.id AND n.deleted_at IS NULL
         WHERE h.user_id = ? AND h.deleted_at IS NULL AND i.do_not_process = 0 AND h.id > ?
         GROUP BY h.id ORDER BY h.id LIMIT ?`,
      )
      .bind(userId, cursor, REEMBED_BATCH)
      .all<{
        id: string;
        quote: string;
        description: string | null;
        item_id: string;
        note: string | null;
      }>();
    return results.map((r) => ({
      id: r.id,
      // As the connect stage embeds it: a capture is known by its text and its description.
      text: [r.quote, r.description, r.note].filter(Boolean).join("\n\n"),
      metadata: { itemId: r.item_id },
    }));
  }
  if (kind === "note") {
    const { results } = await db
      .prepare(
        `SELECT n.id, n.body, n.item_id FROM notes n LEFT JOIN items i ON i.id = n.item_id
         WHERE n.user_id = ? AND n.deleted_at IS NULL AND COALESCE(i.do_not_process, 0) = 0
           AND n.id > ?
         ORDER BY n.id LIMIT ?`,
      )
      .bind(userId, cursor, REEMBED_BATCH)
      .all<{ id: string; body: string; item_id: string | null }>();
    return results.map((r) => ({
      id: r.id,
      text: r.body,
      metadata: r.item_id ? { itemId: r.item_id } : {},
    }));
  }
  const { results } = await db
    .prepare(
      `SELECT id, title, summary, body FROM pages
       WHERE user_id = ? AND deleted_at IS NULL AND status = 'active' AND kind <> 'source' AND id > ?
       ORDER BY id LIMIT ?`,
    )
    .bind(userId, cursor, REEMBED_BATCH)
    .all<{ id: string; title: string; summary: string; body: string }>();
  return results.map((r) => ({
    id: r.id,
    text: r.body.trim() ? pageEmbeddingText(r) : null,
    metadata: {},
  }));
}

/**
 * One batch of a run. A message for a run that was replaced (another model since) does nothing.
 * The run's row moves on only if nobody moved it first, so a duplicate delivery does not start a
 * second chain of messages.
 */
export async function reembedBatch(
  env: Env,
  models: Models,
  message: ReembedMessage,
  modelInUse: string,
): Promise<void> {
  // The run's row is the register's, and what it embeds is the library's, wherever that is.
  const register = registerOf(env.DB);
  const run = await register
    .prepare(
      "SELECT model, kind, cursor, done FROM reembeds WHERE user_id = ? AND finished_at IS NULL",
    )
    .bind(message.userId)
    .first<Run>();
  if (!run || run.model !== message.model) return;
  // This isolate still has the old setting: try again once it has the new one.
  if (modelInUse !== message.model) throw new Error("the new embedding model is not in use yet");

  const kind = run.kind as (typeof KINDS)[number];
  if (kind === "passage") {
    const items = await textsAfter(env.DB, message.userId, run.cursor);
    for (const { id } of items) await passagesAgain(env, models, message.userId, id);
    await moveOn(env, message, run, items, PASSAGE_BATCH);
    return;
  }
  const batch = await batchOf(env.DB, message.userId, kind, run.cursor);
  const texts = batch.filter((entry) => entry.text !== null);
  const empty = batch.filter((entry) => entry.text === null);
  await deleteVectors(
    env.VECTORS,
    empty.flatMap(({ id }) => [
      { kind, id },
      { kind: "concept_page" as const, id },
    ]),
  );
  if (texts.length) {
    const vectors = await models.embed(
      texts.map((b) => b.text || " "),
      "essential",
    );
    const written: string[] = [];
    for (const [i, entry] of texts.entries()) {
      const vector = vectors[i];
      if (!vector) continue;
      await upsertVector(env.VECTORS, message.userId, kind, entry.id, vector, entry.metadata);
      written.push(entry.id);
    }
    // A page embedded before pages had their own kind still has a vector under the old one, from
    // the old model: it would come back in search beside the new one (#261). Only once the new one
    // is written, so a page is never left with none.
    if (kind === "page" && written.length)
      await deleteVectors(
        env.VECTORS,
        written.map((id) => ({ kind: "concept_page" as const, id })),
      );
  }
  await moveOn(env, message, run, batch, REEMBED_BATCH);
}

/** The next items whose text is cut into passages, in id order. */
async function textsAfter(
  db: D1Database,
  userId: string,
  cursor: string,
): Promise<{ id: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT i.id FROM items i JOIN contents c ON c.item_id = i.id AND c.deleted_at IS NULL
       WHERE i.user_id = ? AND i.deleted_at IS NULL AND i.do_not_process = 0 AND i.id > ?
       ORDER BY i.id LIMIT ?`,
    )
    .bind(userId, cursor, PASSAGE_BATCH)
    .all<{ id: string }>();
  return results;
}

/** Moves the run past a batch, and sends the message for the next one. */
async function moveOn(
  env: Env,
  message: ReembedMessage,
  run: Run,
  batch: { id: string }[],
  full: number,
): Promise<void> {
  const kind = run.kind as (typeof KINDS)[number];
  const finishedKind = batch.length < full;
  const nextKind = finishedKind ? (KINDS[KINDS.indexOf(kind) + 1] ?? "done") : kind;
  const nextCursor = finishedKind ? "" : (batch.at(-1)?.id ?? "");
  const moved = await registerOf(env.DB)
    .prepare(
      `UPDATE reembeds SET kind = ?, cursor = ?, done = done + ?, updated_at = ?, finished_at = ?
     WHERE user_id = ? AND model = ? AND kind = ? AND cursor = ? AND finished_at IS NULL`,
    )
    .bind(
      nextKind,
      nextCursor,
      batch.length,
      Date.now(),
      nextKind === "done" ? Date.now() : null,
      message.userId,
      message.model,
      run.kind,
      run.cursor,
    )
    .run();
  if (moved.meta.changes && nextKind !== "done") await env.INGEST.send(message);
}

/**
 * A library put back from a backup (docs/backups.md) has no vectors, since none are in a backup:
 * the keeper leaves a run without a model, which gets the one in use here.
 */
async function nameRestored(
  env: Pick<Env, "DB" | "WORKLOADS" | "MEMBER_STORE" | "ENVIRONMENT">,
): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT r.user_id, u.store FROM reembeds r JOIN users u ON u.id = r.user_id
     WHERE r.model = '' AND r.finished_at IS NULL LIMIT 100`,
  ).all<{ user_id: string; store: "shared" | "moving" | "own" }>();
  if (!results.length) return;
  const { embed } = await effectiveConfig(env, { fresh: true });
  for (const { user_id, store } of results)
    await env.DB.prepare(
      "UPDATE reembeds SET model = ?, total = ? WHERE user_id = ? AND model = '' AND finished_at IS NULL",
    )
      .bind(embed.model, await countFor(libraryOf(env, user_id, store), user_id), user_id)
      .run();
}

/**
 * Starts again every run that has not moved for `stalledAfter` (#261): its queue message was
 * dropped after its retries (an embedding outage, say), and nothing else would send another, so
 * the account's search would stay on keywords for good. Part of the stalled-stage sweep.
 */
export async function recoverStalledReembeds(
  env: Pick<Env, "DB" | "INGEST" | "WORKLOADS" | "MEMBER_STORE" | "ENVIRONMENT">,
  stalledAfter: number,
  at = Date.now(),
): Promise<number> {
  await nameRestored(env);
  const { results } = await env.DB.prepare(
    `SELECT user_id, model, updated_at FROM reembeds
     WHERE finished_at IS NULL AND COALESCE(updated_at, started_at) < ? LIMIT 100`,
  )
    .bind(at - stalledAfter)
    .all<{ user_id: string; model: string; updated_at: number | null }>();
  let requeued = 0;
  for (const run of results) {
    // Only the sweep that moves the run's time sends its message, so two sweeps send one.
    const claimed = await env.DB.prepare(
      `UPDATE reembeds SET updated_at = ?
       WHERE user_id = ? AND model = ? AND finished_at IS NULL AND COALESCE(updated_at, started_at) < ?`,
    )
      .bind(at, run.user_id, run.model, at - stalledAfter)
      .run();
    if (!claimed.meta.changes) continue;
    try {
      await env.INGEST.send({
        stage: "reembed",
        userId: run.user_id,
        model: run.model,
      } satisfies ReembedMessage);
      requeued++;
    } catch (error) {
      console.error("stalled re-embedding", run.user_id, (error as Error).message);
      // Not sent: the claim is given back, so the next sweep retries rather than waiting again.
      await env.DB.prepare(
        `UPDATE reembeds SET updated_at = ?
         WHERE user_id = ? AND model = ? AND finished_at IS NULL AND updated_at = ?`,
      )
        .bind(run.updated_at, run.user_id, run.model, at)
        .run();
    }
  }
  return requeued;
}
