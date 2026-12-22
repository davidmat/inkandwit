/**
 * Items saved before the Encyclopedia existed are marked for the compile run once (acceptance
 * round 1: production had source pages but the compile run never took its items in).
 */
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { dueForCompile } from "../src/agent/schedule";
import { BACKFILL_LOOK, backfillDaily, backfillPending } from "../src/encyclopedia/pending";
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

it("looks once a day, in the first run that finds no look of the day, and whenever the admin asks", async () => {
  const { id: userId } = await createUser();
  const id = newId();
  // A day of this test's own: the other files' runs leave their looks on today.
  const midnight = Date.UTC(2031, 4, 5);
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
  const looks = async (day: number) =>
    (
      await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM job_runs WHERE job = ? AND queued_at >= ? AND queued_at < ?",
      )
        .bind(BACKFILL_LOOK, day, day + 86_400_000)
        .first<{ n: number }>()
    )?.n;
  // The day's first run looks whatever the hour (the steps before it may have taken long). The
  // other test files leave unmarked items of their own, so this one's is marked by this look or
  // by the one that takes everything.
  expect(await backfillDaily(env.DB, midnight + 47 * 60_000)).toBeGreaterThanOrEqual(1);
  await backfillPending(env.DB, midnight, EVERYTHING);
  expect(await marks()).toBe(1);
  expect(await looks(midnight)).toBe(1);
  const second = newId();
  await env.DB.prepare(
    `INSERT INTO items (id, user_id, type, url, title, status, shelf, shelf_changed_at, touched_at, created_at, updated_at)
     VALUES (?, ?, 'article', ?, 'Old', 'ready', 'done', ?, ?, ?, ?)`,
  )
    .bind(second, userId, `https://old.example/${second}`, midnight, midnight, midnight, midnight)
    .run();
  // The day's later runs look for nothing.
  expect(await backfillDaily(env.DB, midnight + 12 * 3600_000)).toBe(0);
  expect(await marks()).toBe(1);
  expect(await looks(midnight)).toBe(1);
  // "Run now" looks at any hour.
  expect(await backfillDaily(env.DB, midnight + 12 * 3600_000, true)).toBeGreaterThanOrEqual(1);
  expect(await marks()).toBe(2);
});
