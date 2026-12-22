/**
 * Items saved before the Encyclopedia existed are marked for the compile run once (acceptance
 * round 1: production had source pages but the compile run never took its items in).
 */
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { dueForCompile } from "../src/agent/schedule";
import { backfillPending } from "../src/encyclopedia/pending";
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
