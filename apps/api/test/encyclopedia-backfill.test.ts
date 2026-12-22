/**
 * Items saved before the Encyclopedia existed are marked for the compile run once (acceptance
 * round 1: production had source pages but the compile run never took its items in).
 */
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { dueForCompile } from "../src/agent/schedule";
import { backfillDaily, backfillPending } from "../src/encyclopedia/pending";
import { newId } from "../src/util";
import { createUser } from "./helpers";

// The test files share one database, and the scale test may have left thousands of items unmarked.
const EVERYTHING = 100_000;

it("marks an item that never had a mark, once, and the owner becomes due for a compile run", async () => {
  const { id: userId } = await createUser();
  const at = Date.now();
  const add = async (extra = "") => {
    const id = newId();
    await env.DB.prepare(
      `INSERT INTO items (id, user_id, type, url, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at${extra ? ", do_not_process" : ""})
       VALUES (?, ?, 'article', ?, 'Old', 'ready', 'done', ?, ?, ?, ?${extra ? ", 1" : ""})`,
    )
      .bind(id, userId, `https://old.example/${id}`, at, at, at, at)
      .run();
    return id;
  };
  const old = await add();
  const kept = await add("do_not_process");
  const marked = async (itemId: string) =>
    env.DB.prepare(
      "SELECT taken_at FROM encyclopedia_pending WHERE user_id = ? AND target_type = 'item' AND target_id = ?",
    )
      .bind(userId, itemId)
      .first<{ taken_at: number | null }>();
  expect(await backfillPending(env.DB, at, EVERYTHING)).toBeGreaterThanOrEqual(1);
  expect(await marked(old)).toEqual({ taken_at: null });
  expect(await marked(kept)).toBeNull();
  expect(await dueForCompile(env.DB, at, 10_000)).toContain(userId);
  // Once taken in, it is not marked again.
  await env.DB.prepare("UPDATE encyclopedia_pending SET taken_at = ? WHERE user_id = ?")
    .bind(at, userId)
    .run();
  await backfillPending(env.DB, at, EVERYTHING);
  expect(await marked(old)).toEqual({ taken_at: at });
});

it("looks once a day, in the day's first run, and whenever the admin asks", async () => {
  const { id: userId } = await createUser();
  const id = newId();
  const midnight = Date.UTC(2026, 11, 22);
  await env.DB.prepare(
    `INSERT INTO items (id, user_id, type, url, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at)
     VALUES (?, ?, 'article', ?, 'Old', 'ready', 'done', ?, ?, ?, ?)`,
  )
    .bind(id, userId, `https://old.example/${id}`, midnight, midnight, midnight, midnight)
    .run();
  const marks = async () =>
    (
      await env.DB.prepare("SELECT COUNT(*) AS n FROM encyclopedia_pending WHERE user_id = ?")
        .bind(userId)
        .first<{ n: number }>()
    )?.n;
  // At noon, and at the day's second run, nothing is looked for.
  expect(await backfillDaily(env.DB, midnight + 12 * 3600_000)).toBe(0);
  expect(await backfillDaily(env.DB, midnight + 15 * 60_000)).toBe(0);
  expect(await marks()).toBe(0);
  // In the day's first run it is, and "Run now" looks at any hour. The other test files leave
  // unmarked items of their own, so this one's is marked by one look or the other.
  expect(await backfillDaily(env.DB, midnight + 60_000)).toBeGreaterThanOrEqual(1);
  await backfillPending(env.DB, midnight, EVERYTHING);
  expect(await marks()).toBe(1);
  const second = newId();
  await env.DB.prepare(
    `INSERT INTO items (id, user_id, type, url, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at)
     VALUES (?, ?, 'article', ?, 'Old', 'ready', 'done', ?, ?, ?, ?)`,
  )
    .bind(second, userId, `https://old.example/${second}`, midnight, midnight, midnight, midnight)
    .run();
  expect(await backfillDaily(env.DB, midnight + 12 * 3600_000, true)).toBeGreaterThanOrEqual(1);
  expect(await marks()).toBe(2);
});
