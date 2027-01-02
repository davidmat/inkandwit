/**
 * `Idempotency-Key` on the routes the web app's outbox and the iPhone app use (epic #131 part 4,
 * decision 485).
 * A key belongs to one user, method and path, with a hash of the body. Its row is written as
 * running before the change is applied; a repeat while it runs gets 409 with `Retry-After`
 * (the one 409 the outbox sends again), a repeat after it settled gets the kept answer, and the
 * same key with another method, path or body gets 422. Only answers that settle the change are
 * kept: a 5xx, 401, 408 or 429 removes the row, so a repeat runs the change again.
 */
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./auth";
import { now, sha256Hex } from "./util";

/**
 * The changes the outbox may queue that a repeat would apply twice (docs/web-standards.md,
 * "Changes made offline"). Its `PUT`s (progress, shelf) set a value, so a repeat changes nothing
 * and they keep no row: progress is the most frequent write in the app.
 */
const ROUTES: [method: string, path: RegExp][] = [
  ["POST", /^\/items$/],
  // Sent again after somebody undid the first, either would delete or bring back once more.
  ["DELETE", /^\/items\/[^/]+$/],
  ["POST", /^\/items\/[^/]+\/restore$/],
  // Sent again, the item would count as opened twice.
  ["POST", /^\/items\/[^/]+\/opened$/],
  // Sent again after its item was deleted, it would be saved once more.
  ["POST", /^\/entries\/[^/]+\/save$/],
  ["POST", /^\/items\/[^/]+\/highlights$/],
  ["POST", /^\/items\/[^/]+\/captures$/],
  ["DELETE", /^\/highlights\/[^/]+$/],
  ["POST", /^\/notes$/],
  ["PATCH", /^\/notes\/[^/]+$/],
  ["DELETE", /^\/notes\/[^/]+$/],
  // Sent again, an edit would find its own first try and take it for somebody else's.
  ["PATCH", /^\/drafts\/[^/]+$/],
  ["POST", /^\/drafts$/],
  // Sent again after the Collection was changed or removed elsewhere, each would undo that.
  ["POST", /^\/collections$/],
  ["PATCH", /^\/collections\/[^/]+$/],
  ["DELETE", /^\/collections\/[^/]+$/],
  ["POST", /^\/collections\/[^/]+\/items$/],
  ["DELETE", /^\/collections\/[^/]+\/items\/[^/]+$/],
];

export const KEEP_MS = 7 * 24 * 3600_000;
/** A row still running after this long is taken as failed. */
export const RUNNING_MS = 60_000;
const MAX_KEY = 200;

export function idempotentRoute(method: string, path: string): boolean {
  return ROUTES.some(([m, p]) => m === method && p.test(path));
}

/** Answers that would not change on a retry, and so are kept for the key. */
export function settles(status: number): boolean {
  return status < 500 && status !== 401 && status !== 408 && status !== 429;
}

interface KeyRow {
  method: string;
  path: string;
  body_hash: string;
  state: "running" | "done";
  status: number | null;
  content_type: string | null;
  body: string | null;
  created_at: number;
}

export const idempotency: MiddlewareHandler<AppEnv> = async (c, next) => {
  const key = c.req.header("Idempotency-Key");
  const method = c.req.method;
  const path = new URL(c.req.url).pathname;
  if (key === undefined || !idempotentRoute(method, path)) return next();
  if (!key || key.length > MAX_KEY)
    return c.json({ error: "the Idempotency-Key is empty or too long" }, 400);
  const db = c.env.DB;
  const user = c.var.userId;
  const bodyHash = await sha256Hex(await c.req.arrayBuffer());
  const at = now();
  // This request's claim: a request that ran past RUNNING_MS lost the key to a later one, and
  // must then neither settle nor drop the later one's row.
  const claim = crypto.randomUUID();
  // One round trip: this is asked before every change of a reader's.
  const [, , claimed] = await db.batch([
    db
      .prepare("DELETE FROM idempotency_keys WHERE user_id = ? AND created_at < ?")
      .bind(user, at - KEEP_MS),
    // A row left running by a request that died is taken as failed.
    db
      .prepare(
        "DELETE FROM idempotency_keys WHERE user_id = ? AND key = ? AND state = 'running' AND created_at < ?",
      )
      .bind(user, key, at - RUNNING_MS),
    db
      .prepare(
        `INSERT INTO idempotency_keys (user_id, key, method, path, body_hash, state, claim, created_at)
         VALUES (?, ?, ?, ?, ?, 'running', ?, ?) ON CONFLICT (user_id, key) DO NOTHING`,
      )
      .bind(user, key, method, path, bodyHash, claim, at),
  ]);
  if (claimed?.meta.changes !== 1) {
    const row = await db
      .prepare(
        "SELECT method, path, body_hash, state, status, content_type, body, created_at FROM idempotency_keys WHERE user_id = ? AND key = ?",
      )
      .bind(user, key)
      .first<KeyRow>();
    if (!row) return c.json({ error: "the change is being applied; send it again" }, 409, retry());
    if (row.method !== method || row.path !== path || row.body_hash !== bodyHash)
      return c.json({ error: "this Idempotency-Key was used for another request" }, 422);
    if (row.state === "running")
      return c.json({ error: "the change is being applied; send it again" }, 409, retry());
    const headers = new Headers({ "Idempotent-Replayed": "true" });
    if (row.content_type) headers.set("Content-Type", row.content_type);
    return new Response(row.body === null || row.body === "" ? null : row.body, {
      status: row.status ?? 200,
      headers,
    });
  }
  const forget = () =>
    db
      .prepare("DELETE FROM idempotency_keys WHERE user_id = ? AND key = ? AND claim = ?")
      .bind(user, key, claim)
      .run();
  try {
    await next();
  } catch (error) {
    await forget();
    throw error;
  }
  const response = c.res;
  if (!settles(response.status)) {
    await forget();
    return;
  }
  const body = await response.clone().text();
  await db
    .prepare(
      "UPDATE idempotency_keys SET state = 'done', status = ?, content_type = ?, body = ? WHERE user_id = ? AND key = ? AND claim = ?",
    )
    .bind(response.status, response.headers.get("Content-Type"), body, user, key, claim)
    .run();
};

function retry() {
  return { "Retry-After": "1" };
}
