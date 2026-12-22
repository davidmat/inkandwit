/**
 * What one caller may ask of the API in a minute (milestone 19, criterion 17; decision 811):
 * sign-in, registration and recovery by the caller's address, the landing page's request form by
 * address, saving by member. Each limit is a Workers Rate Limiting binding (`ratelimits` in
 * `wrangler.jsonc`), which counts per Cloudflare location and approximately: it stops a caller
 * who hammers a door, and promises no exact number. The day's limit on saves is another thing:
 * the admin's setting, counted in the database, and asked where a new item is made (`DayFull`).
 */
import type { Context, MiddlewareHandler } from "hono";
import { DAY_FULL, DayFull } from "./fair-use";

export type Limit =
  | "SIGN_IN_LIMIT"
  | "REGISTER_LIMIT"
  | "REQUEST_LIMIT"
  | "RECOVER_LIMIT"
  | "SAVE_LIMIT"
  | "CHECK_LIMIT"
  | "EXPORT_LIMIT";
type Limits = Pick<Env, Limit>;

/**
 * The caller's address, which Cloudflare's edge puts on every request from the internet and a
 * caller cannot set. A request without it (a local run, a test, a call over a Service Binding)
 * did not come from the internet, and is not counted in one shared bucket.
 */
export const callerAddress = (request: Request): string | null =>
  request.headers.get("CF-Connecting-IP");

/** Counts one call for this key, and says whether the caller is still within the limit. */
export async function withinLimit(env: Limits, limit: Limit, key: string | null): Promise<boolean> {
  if (!key) return true;
  return (await env[limit].limit({ key })).success;
}

export const TOO_MANY = "Too many tries in a short time. Wait a minute and try again.";

/** The refusal: 429, with when to try again. The outbox sends a queued change again after it. */
export const tooMany = (c: Context) => c.json({ error: TOO_MANY }, 429, { "Retry-After": "60" });

/**
 * Whether a member may have these many links read for Add this minute (decision 851): each link
 * counts once, on a limit of its own, so a check never uses up the allowance for saving.
 */
export async function checksWithin(env: Limits, userId: string, links: number): Promise<boolean> {
  const counted = await Promise.all(
    Array.from({ length: links }, () => env.CHECK_LIMIT.limit({ key: userId })),
  );
  return counted.every((answer) => answer.success);
}

/** Refuses a caller whose address is past this limit, before the route does any work. */
export const limitByAddress =
  (limit: Limit): MiddlewareHandler<{ Bindings: Env }> =>
  async (c, next) => {
    if (!(await withinLimit(c.env, limit, callerAddress(c.req.raw)))) return tooMany(c);
    return next();
  };

/** Why a save is refused: past the minute's limit (try again), or past the day's (final). */
export interface SaveRefusal {
  error: string;
  status: 429 | 403;
}

export { DAY_FULL };

/**
 * Why this member may not save one more thing this minute, or null when they may. Every door a
 * save comes through asks first: the web app and the extension, an upload, an entry or a
 * suggestion saved, and an assistant. Past the minute's limit the answer is 429, which a client
 * sends again.
 *
 * The day's limit (fair use, decision 841) is not asked here: a door does not know yet whether
 * the save is of something new, and a page the member already keeps is answered with its item
 * on any day. `Library.createItem` asks it and throws `DayFull`, which a door answers with
 * `dayFull`: 403, a refusal that is final, because sent again it would hold the outbox's other
 * changes back until tomorrow.
 */
export async function savingRefused(env: Limits, userId: string): Promise<SaveRefusal | null> {
  if (!(await withinLimit(env, "SAVE_LIMIT", userId))) return { error: TOO_MANY, status: 429 };
  return null;
}

/** The refusal for the day, when that is what a save threw; any other error is thrown on. */
export function dayFull(error: unknown): SaveRefusal & { status: 403 } {
  if (error instanceof DayFull) return { error: DAY_FULL, status: 403 };
  throw error;
}

/** The refusal of a save, as a route answers it. */
export const refuseSave = (c: Context, refusal: SaveRefusal) =>
  refusal.status === 429 ? tooMany(c) : c.json({ error: refusal.error }, 403);
