/**
 * Issue #260: the pipeline's stages in order and under retries. An enrichment waiting for a
 * transcript is not taken as stalled, an error after a stage finished does not run it again, a
 * delivery that finds extraction done queues what follows it, a new capture is enriched again,
 * and two saves of one feed entry make one item.
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { saveEntry } from "../src/acquire";
import { nameTaken } from "../src/enrichment";
import { Library } from "../src/library";
import { recoverStalledJobs, runStage, STALLED_AFTER_MS } from "../src/pipeline";
import { createUser, noFetch, queued, testEnv, vectors } from "./helpers";
import { article, clearQueue, saveAndProcess } from "./intelligence";

const stalled = () => Date.now() - STALLED_AFTER_MS - 1000;

async function processed(cookie: string, path: string) {
  return saveAndProcess(
    cookie,
    `https://example.com/${path}`,
    article("Ordered", [
      "A page read and enriched for this test, long enough to count. ".repeat(8),
    ]),
  );
}

const jobOf = (itemId: string, stage: string) =>
  env.DB.prepare("SELECT status, attempts FROM jobs WHERE item_id = ? AND stage = ?")
    .bind(itemId, stage)
    .first<{ status: string; attempts: number }>();

const setJob = (itemId: string, stage: string, status: string, at = Date.now()) =>
  env.DB.prepare(
    `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, created_at, updated_at)
     SELECT ?, user_id, id, ?, '', ?, ?, ? FROM items WHERE id = ?
     ON CONFLICT (item_id, stage, target_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
  )
    .bind(crypto.randomUUID(), stage, status, at, at, itemId)
    .run();

describe("the pipeline's stages (#260)", () => {
  it("leaves an enrichment waiting for its transcript, however long that takes", async () => {
    const { cookie } = await createUser();
    const itemId = await processed(cookie, "waits-for-transcript");
    await setJob(itemId, "enrich", "queued", stalled());
    await setJob(itemId, "transcribe", "running");
    clearQueue();
    await recoverStalledJobs(testEnv);
    expect(queued.filter((m) => m.stage === "enrich")).toEqual([]);
    // Once the transcript is done, an enrichment whose message was lost is picked up.
    await setJob(itemId, "transcribe", "done");
    await recoverStalledJobs(testEnv);
    expect(queued).toContainEqual(expect.objectContaining({ stage: "enrich", itemId }));
  });

  it("keeps a finished stage finished when an error comes after it", async () => {
    const { id, cookie } = await createUser();
    const itemId = await processed(cookie, "error-after-done");
    const library = new Library(env.DB, id);
    expect(await jobOf(itemId, "enrich")).toMatchObject({ status: "done" });
    await library.releaseAfterError(itemId, "enrich", "the source page could not be written");
    expect(await jobOf(itemId, "enrich")).toMatchObject({ status: "done" });
    await library.recordFailure(itemId, "enrich", "gave up");
    expect(await jobOf(itemId, "enrich")).toMatchObject({ status: "done" });
    expect((await library.getItem(itemId))?.enrichment).toBe("done");
  });

  it("enriches again when the item's vector cannot be written, so no item is left without one", async () => {
    const { id, cookie } = await createUser();
    const itemId = await processed(cookie, "vector-fails");
    const key = [...vectors.vectors.keys()].find((k) => k.endsWith(`item:${itemId}`));
    expect(key).toBeDefined();
    vectors.vectors.delete(key as string);
    await setJob(itemId, "enrich", "queued");
    const upsert = vectors.upsert.bind(vectors);
    vectors.upsert = async () => {
      throw new Error("Vectorize is down");
    };
    try {
      await expect(
        runStage(testEnv, { stage: "enrich", userId: id, itemId }, noFetch),
      ).rejects.toThrow(/Vectorize/);
    } finally {
      vectors.upsert = upsert;
    }
    // Not marked done: the queue's error handling puts it back, and the retry writes the vector.
    expect((await jobOf(itemId, "enrich"))?.status).not.toBe("done");
    await new Library(env.DB, id).releaseAfterError(itemId, "enrich", "Vectorize is down");
    await runStage(testEnv, { stage: "enrich", userId: id, itemId }, noFetch);
    expect(await jobOf(itemId, "enrich")).toMatchObject({ status: "done" });
    expect(vectors.vectors.has(key as string)).toBe(true);
  });

  it("tells a tag or Topic made meanwhile from other failures, so only that write is tried again", async () => {
    const { id } = await createUser();
    const at = Date.now();
    const insert = () =>
      env.DB.prepare(
        "INSERT INTO tags (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'same', ?, ?)",
      )
        .bind(crypto.randomUUID(), id, at, at)
        .run();
    await insert();
    const error = await insert().catch((e: unknown) => e);
    expect(nameTaken(error)).toBe(true);
    expect(nameTaken(new Error("UNIQUE constraint failed: items.id"))).toBe(false);
  });

  it("writes the source page again when a delivery finds the enrichment done", async () => {
    const { id, cookie } = await createUser();
    const itemId = await processed(cookie, "source-page-again");
    const sourcePage = () =>
      env.DB.prepare("SELECT id FROM pages WHERE item_id = ? AND deleted_at IS NULL")
        .bind(itemId)
        .first<{ id: string }>();
    const page = await sourcePage();
    expect(page).not.toBeNull();
    // As if the delivery that enriched stopped before writing it.
    for (const table of ["page_citations", "page_revisions", "page_links"])
      await env.DB.prepare(
        `DELETE FROM ${table} WHERE ${table === "page_links" ? "source_page_id" : "page_id"} = ?`,
      )
        .bind(page?.id)
        .run();
    await env.DB.prepare("DELETE FROM pages WHERE id = ?").bind(page?.id).run();
    expect(await sourcePage()).toBeNull();
    await runStage(testEnv, { stage: "enrich", userId: id, itemId }, noFetch);
    expect(await sourcePage()).not.toBeNull();
  });

  it("queues the enrichment when a delivery finds extraction done but nothing queued after it", async () => {
    const { id, cookie } = await createUser();
    const itemId = await processed(cookie, "lost-handoff");
    // As if the delivery that extracted stopped before sending the enrichment.
    await setJob(itemId, "enrich", "queued");
    clearQueue();
    await runStage(testEnv, { stage: "extract", userId: id, itemId }, noFetch);
    expect(queued).toContainEqual({ stage: "enrich", userId: id, itemId });
    // A video's transcript is queued the same way.
    await env.DB.prepare(
      "UPDATE items SET type = 'video', url = 'https://www.youtube.com/watch?v=lostHandoff' WHERE id = ?",
    )
      .bind(itemId)
      .run();
    await env.DB.prepare("DELETE FROM jobs WHERE item_id = ? AND stage = 'transcribe'")
      .bind(itemId)
      .run();
    clearQueue();
    await runStage(testEnv, { stage: "extract", userId: id, itemId }, noFetch);
    expect(queued).toContainEqual({ stage: "transcribe", userId: id, itemId });
  });

  it("enriches a new capture of a page again, unless the item is not to be processed", async () => {
    const { id, cookie } = await createUser();
    const library = new Library(env.DB, id);
    const itemId = await processed(cookie, "recaptured");
    expect(await library.restartCapture(itemId)).toBe(true);
    expect((await library.getItem(itemId))?.enrichment).toBe("pending");

    const kept = await processed(cookie, "recaptured-kept");
    await env.DB.prepare("UPDATE items SET do_not_process = 1, enrichment = 'skipped' WHERE id = ?")
      .bind(kept)
      .run();
    expect(await library.restartCapture(kept)).toBe(true);
    expect((await library.getItem(kept))?.enrichment).toBe("skipped");
  });

  it("puts the enrichment back when a restarted capture cannot be started", async () => {
    const { id, cookie } = await createUser();
    const library = new Library(env.DB, id);
    const itemId = await processed(cookie, "abandoned");
    const before = await library.getItem(itemId);
    if (!before) throw new Error("no item");
    expect(await library.restartCapture(itemId)).toBe(true);
    await library.abandonRestart(before);
    const after = await library.getItem(itemId);
    expect(after?.status).toBe(before.status);
    expect(after?.enrichment).toBe(before.enrichment);
    expect(after?.enrichment).not.toBe("pending");
  });
});

describe("saving a feed entry (#260)", () => {
  it("makes one item when it is saved twice at once", async () => {
    const { id } = await createUser();
    const at = Date.now();
    const sourceId = crypto.randomUUID();
    const entryId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sources (id, user_id, kind, address, title, status, next_check_at, created_at, updated_at)
         VALUES (?, ?, 'feed', 'https://twice.example/feed', 'Twice', 'ok', ?, ?, ?)`,
      ).bind(sourceId, id, at + 86_400_000, at, at),
      env.DB.prepare(
        `INSERT INTO entries (id, user_id, source_id, key, url, title, sort_at, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, 'k', 'https://twice.example/post', 'A post', ?, ?, ?, ?)`,
      ).bind(entryId, id, sourceId, at, at + 30 * 86_400_000, at, at),
    ]);
    const results = await Promise.all([
      saveEntry(testEnv, id, entryId),
      saveEntry(testEnv, id, entryId),
    ]);
    const ids = results.map((r) => (typeof r === "object" ? r.itemId : r));
    expect(ids[0]).toBe(ids[1]);
    const items = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM items WHERE user_id = ? AND url = 'https://twice.example/post'",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(items?.n).toBe(1);
  });
});
