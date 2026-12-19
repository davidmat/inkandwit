/**
 * What one caller may ask of the API in a minute (milestone 19, criterion 17; decision 811):
 * sign-in, registration and recovery by the caller's address, the landing page's request form by
 * address, saving by member. Each limit is a Workers Rate Limiting binding (`ratelimits` in
 * `wrangler.jsonc`), which counts per Cloudflare location and approximately: it stops a caller
 * who hammers a door, and promises no exact number.
 */
import type { Context, MiddlewareHandler } from "hono";

export type Limit =
  | "SIGN_IN_LIMIT"
  | "REGISTER_LIMIT"
  | "REQUEST_LIMIT"
  | "RECOVER_LIMIT"
  | "SAVE_LIMIT";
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

/** Refuses a caller whose address is past this limit, before the route does any work. */
export const limitByAddress =
  (limit: Limit): MiddlewareHandler<{ Bindings: Env }> =>
  async (c, next) => {
    if (!(await withinLimit(c.env, limit, callerAddress(c.req.raw)))) return tooMany(c);
    return next();
  };

/**
 * Whether this member may save one more thing now. Every door a save comes through asks: the
 * web app and the extension, an upload, an entry or a suggestion saved, and an assistant.
 */
export const savingAllowed = (env: Limits, userId: string): Promise<boolean> =>
  withinLimit(env, "SAVE_LIMIT", userId);
