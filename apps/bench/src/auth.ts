/**
 * Signing in to the bench (decision 332). The bench keeps a random `state` in a short cookie and
 * sends the browser to the API's `/bench-sign-in`, which checks the Library session and the admin
 * flag and comes back to `/auth` with a one-time ticket bound to that state. The bench spends the
 * ticket through `BenchService.signIn` and starts its own session. Every minute a page asks the
 * API again whether the user is still the admin.
 */
import { BENCH_SESSION_TTL_MS, type BenchApi, type BenchUser } from "@library/schema";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

/**
 * The session cookie. Deployed, it has the `__Host-` prefix, so a sibling host such as staging
 * cannot set it with a `Domain` (decision 577); `wrangler dev` serves plain HTTP, where a browser
 * refuses that prefix.
 */
export const sessionCookie = (env: Env) =>
  env.ENVIRONMENT === "local" ? "bench_session" : "__Host-bench_session";
/** The sign-in's state cookie, with the same prefix as the session's when deployed (#280). */
export const stateCookie = (env: Env) =>
  env.ENVIRONMENT === "local" ? "bench_state" : "__Host-bench_state";
export const RECHECK_MS = 60_000;

export type BenchEnv = { Bindings: Env; Variables: { user: BenchUser } };

export const library = (env: Env) => env.LIBRARY as unknown as BenchApi;

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

const secure = (env: Env) => env.ENVIRONMENT !== "local";

/** `GET /sign-in`: a fresh state, then to the API. */
export function startSignIn(c: Context<BenchEnv>): Response {
  const state = randomToken(24);
  setCookie(c, stateCookie(c.env), state, {
    httpOnly: true,
    secure: secure(c.env),
    sameSite: "Lax",
    // A __Host- cookie must have the path "/".
    path: "/",
    maxAge: 300,
  });
  const to = new URL("/bench-sign-in", c.env.API_ORIGIN);
  to.searchParams.set("state", state);
  return c.redirect(to.href, 302);
}

/** `GET /auth?ticket=&state=`: spends the ticket and starts a session. */
export async function finishSignIn(c: Context<BenchEnv>): Promise<Response> {
  const state = c.req.query("state") ?? "";
  const ticket = c.req.query("ticket") ?? "";
  const kept = getCookie(c, stateCookie(c.env)) ?? "";
  deleteCookie(c, stateCookie(c.env), { path: "/", secure: secure(c.env) });
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  // The state must be the one this browser started with, so a ticket cannot be planted.
  if (!state || state !== kept)
    return c.text("This sign-in did not start here. Sign in again.", 403);
  const user = await library(c.env).signIn(ticket, state);
  if (!user) return c.text("Only the Library's admin can open the bench.", 403);
  const token = randomToken();
  const at = Date.now();
  await c.env.DB.prepare(
    "INSERT INTO sessions (token_hash, user_id, name, created_at, expires_at, checked_at, opening) VALUES (?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      await sha256Hex(token),
      user.userId,
      user.name,
      at,
      at + BENCH_SESSION_TTL_MS,
      at,
      user.opening,
    )
    .run();
  setCookie(c, sessionCookie(c.env), token, {
    httpOnly: true,
    secure: secure(c.env),
    sameSite: "Lax",
    path: "/",
    maxAge: BENCH_SESSION_TTL_MS / 1000,
  });
  return c.redirect("/", 302);
}

/** `POST /sign-out`. */
export async function signOut(c: Context<BenchEnv>): Promise<Response> {
  const token = getCookie(c, sessionCookie(c.env));
  if (token)
    await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(await sha256Hex(token))
      .run();
  deleteCookie(c, sessionCookie(c.env), { path: "/", secure: secure(c.env) });
  return c.redirect("/signed-out", 303);
}

/**
 * Every other page: a live session of a user who is still the admin. A form post must come from
 * the bench's own pages.
 */
export const requireAdmin: MiddlewareHandler<BenchEnv> = async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("Origin");
    if (origin !== new URL(c.env.BENCH_ORIGIN).origin)
      return c.text("Cross-site request refused.", 403);
  }
  const token = getCookie(c, sessionCookie(c.env));
  const toSignIn = () =>
    c.req.method === "GET" ? c.redirect("/sign-in", 302) : c.text("Sign in again.", 401);
  if (!token) return toSignIn();
  const hash = await sha256Hex(token);
  const at = Date.now();
  const session = await c.env.DB.prepare(
    "SELECT user_id, name, checked_at, opening FROM sessions WHERE token_hash = ? AND expires_at > ?",
  )
    .bind(hash, at)
    .first<{ user_id: string; name: string; checked_at: number; opening: string | null }>();
  if (!session) return toSignIn();
  if (at - session.checked_at > RECHECK_MS) {
    if (!(await library(c.env).isAdmin(session.user_id, session.opening ?? undefined))) {
      // An opening that was ended, or an account that is no admin's any more: this session goes,
      // and signing in again tells the two apart.
      await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
      deleteCookie(c, sessionCookie(c.env), { path: "/", secure: secure(c.env) });
      return toSignIn();
    }
    await c.env.DB.prepare("UPDATE sessions SET checked_at = ? WHERE token_hash = ?")
      .bind(at, hash)
      .run();
  }
  c.set("user", { userId: session.user_id, name: session.name });
  c.header("Cache-Control", "no-store");
  await next();
};
