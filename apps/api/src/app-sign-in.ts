/**
 * How the iPhone app signs in (decision 1102). The app opens the web app's own sign-in in the
 * system's sign-in sheet, so a passkey, Google and an invitation all work there as they do in a
 * browser, and gets a session of its own, which it sends as a bearer token.
 *
 * 1. The app makes a secret (the verifier) and opens `GET /app-sign-in?challenge=<its SHA-256>
 *    &state=<random>` in the sheet.
 * 2. Signed out: to the web app's sign-in, which comes back here; with `&join=1`, to its page for
 *    making an account (decision 1365), whose way on is the same. Signed in: a page that says
 *    whose library it is, with one link to the app that carries a one-time code. The member
 *    presses it, so no page can hand a session on unseen.
 * 3. The app exchanges the code and the verifier at `POST /app/sessions` for its session. The code
 *    works once, for two minutes, and only with the secret it was made for (PKCE, RFC 7636): an
 *    app that took the address of this one would hold a code it cannot use.
 */
import { AppSession, AppSignInCode } from "@library/schema";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import {
  APP_TOKEN,
  type AppEnv,
  bearer,
  forgetSession,
  SESSION_COOKIE,
  sessionClient,
  sessionUser,
} from "./auth";
import { base64url, now, randomToken, sha256Hex } from "./util";

export const APP_CODE_TTL_MS = 2 * 60_000;
/** The app stays signed in for half a year, as the extension does; then it asks once more. */
export const APP_SESSION_TTL_MS = 180 * 24 * 60 * 60 * 1000;

/** A SHA-256 in base64url: 43 characters. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * The address scheme the app answers to. Each environment has an app of its own, so staging's and
 * production's stand beside each other on one phone.
 */
export const appScheme = (env: { ENVIRONMENT: string }) =>
  env.ENVIRONMENT === "production" ? "inkandwit" : `inkandwit-${env.ENVIRONMENT}`;

/** What the code's row says it was made for, in the column the extension's origin is in. */
const madeFor = (challenge: string) => `app:${challenge}`;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function handOffPage(name: string, link: string, nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open the app · Ink &amp; Wit</title>
<style nonce="${nonce}">
  :root { color-scheme: light dark; --paper: #fafafa; --ink: #141414; --line: #141414; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 17px/1.5 "Bricolage Grotesque", system-ui, -apple-system, sans-serif; background: var(--paper); color: var(--ink); }
  main { max-width: 22rem; padding: 2rem; }
  h1 { font-size: 28px; line-height: 1.15; margin: 0 0 8px; }
  p { margin: 0 0 24px; overflow-wrap: anywhere; }
  a { display: block; padding: 14px 20px; text-align: center; font-weight: 700; text-decoration: none; background: #ff7fb6; color: #141414; border: 2px solid #ff7fb6; border-radius: 14px; }
  @media (prefers-color-scheme: dark) { :root { --paper: #121212; --ink: #f2f2f2; --line: #f2f2f2; } }
</style>
</head>
<body>
<main>
<h1>Open your library in the app</h1>
<p>You are signed in as ${escapeHtml(name)}.</p>
<a href="${escapeHtml(link)}">Continue</a>
</main>
</body>
</html>
`;
}

/** `GET /app-sign-in?challenge=&state=`, with `&join=1` from "Create an account". */
export async function appSignIn(c: Context<AppEnv>): Promise<Response> {
  const challenge = c.req.query("challenge") ?? "";
  const state = c.req.query("state") ?? "";
  if (!CHALLENGE.test(challenge) || !STATE.test(state))
    return c.json({ error: "Open this page from the Ink & Wit app." }, 400);
  const user = await sessionUser(c.env.DB, getCookie(c, SESSION_COOKIE));
  if (!user) {
    const back = new URL(c.req.url);
    const signIn = new URL(back.searchParams.has("join") ? "/sign-up" : "/", c.env.WEB_ORIGIN);
    // Who comes back from there has an account, and signs in to it where they still have to.
    back.searchParams.delete("join");
    signIn.searchParams.set("continue", back.href);
    return c.redirect(signIn.href, 302);
  }
  const code = randomToken();
  const at = now();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM extension_sign_ins WHERE expires_at < ?").bind(at),
    c.env.DB.prepare(
      "INSERT INTO extension_sign_ins (code_hash, user_id, origin, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(await sha256Hex(code), user.id, madeFor(challenge), at + APP_CODE_TTL_MS, at),
  ]);
  const nonce = randomToken();
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Content-Type-Options", "nosniff");
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  );
  const link = `${appScheme(c.env)}://signed-in?${new URLSearchParams({ code, state })}`;
  return c.html(handOffPage(user.name, link, nonce));
}

const NOT_VALID = "This sign-in is no longer valid. Sign in again.";

/** `POST /app/sessions`: the code and its secret for a session, once. */
export async function appSession(c: Context<AppEnv>): Promise<Response> {
  const body = AppSignInCode.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request" }, 400);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(body.data.verifier),
  );
  const at = now();
  // Deleting is the check: a code is gone with its first use, whoever asked.
  const row = await c.env.DB.prepare(
    `DELETE FROM extension_sign_ins WHERE code_hash = ?
     RETURNING user_id, origin, expires_at`,
  )
    .bind(await sha256Hex(body.data.code))
    .first<{ user_id: string; origin: string; expires_at: number }>();
  if (!row || row.expires_at <= at || row.origin !== madeFor(base64url(new Uint8Array(digest))))
    return c.json({ error: NOT_VALID }, 403);
  const token = `${APP_TOKEN}${randomToken()}`;
  const expiresAt = at + APP_SESSION_TTL_MS;
  // Written only for an account that is open when the statement runs.
  const made = await c.env.DB.prepare(
    `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, client)
     SELECT ?, id, ?, ?, 'app' FROM users WHERE id = ? AND paused_at IS NULL`,
  )
    .bind(await sha256Hex(token), at, expiresAt, row.user_id)
    .run();
  if (made.meta.changes !== 1) return c.json({ error: NOT_VALID }, 403);
  c.header("Cache-Control", "no-store");
  return c.json(AppSession.parse({ token, expiresAt }), 201);
}

/** `DELETE /app/sessions`: ends the session whose token the request carries. */
export async function endAppSession(c: Context<AppEnv>): Promise<Response> {
  const token = bearer(c.req.header("Authorization"));
  if (token && sessionClient(token) === "app") {
    const hash = await sha256Hex(token);
    forgetSession(hash, "app");
    await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ? AND client = 'app'")
      .bind(hash)
      .run();
  }
  return c.body(null, 204);
}
