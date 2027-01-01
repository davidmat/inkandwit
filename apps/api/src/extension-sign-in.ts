/**
 * How the Chrome extension signs in (decision 507). The extension has no host permission, so the
 * browser sends it no cookie for the API: it holds a session of its own and sends it as a bearer
 * token.
 *
 * 1. The extension's own page opens `GET /extension-sign-in?extension=<its ID>` in a new tab. That
 *    is a navigation to the API, so the browser sends the web app's session cookie.
 * 2. Signed out: to the web app's sign-in, which comes back here. Signed in: a small page that
 *    hands a one-time code to the tab that opened it, and only if that tab is the extension named
 *    (`postMessage` with the extension's origin as the target).
 * 3. The extension exchanges the code at `POST /extension/sessions` for its session. The code
 *    works once, for two minutes, and only from the extension it was made for.
 * 4. The extension answers the small page, which says "connected" only then and closes (#780).
 */
import {
  EXTENSION_CONNECTED_MESSAGE,
  EXTENSION_SIGN_IN_MESSAGE,
  type ExtensionConnections,
  ExtensionSession,
  ExtensionSignInCode,
} from "@library/schema";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import {
  type AppEnv,
  allowedOrigins,
  bearer,
  forgetSession,
  SESSION_COOKIE,
  sessionUser,
} from "./auth";
import { now, randomToken, sha256Hex } from "./util";

export const CODE_TTL_MS = 2 * 60_000;
/** An extension stays signed in for half a year; then one click connects it again. */
export const EXTENSION_SESSION_TTL_MS = 180 * 24 * 60 * 60 * 1000;

/** The extension origins this API accepts: the allowed origins without the web app. */
export function extensionOrigins(env: Parameters<typeof allowedOrigins>[0]): Set<string> {
  const origins = allowedOrigins(env);
  origins.delete(env.WEB_ORIGIN);
  return origins;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** The page that hands the code to the extension's tab. No data of the library is on it. */
function handOffPage(origin: string, code: string, nonce: string): string {
  const message = JSON.stringify({ type: EXTENSION_SIGN_IN_MESSAGE, code }).replace(
    /</g,
    "\\u003c",
  );
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect the extension · Ink &amp; Wit</title>
<style nonce="${nonce}">
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 17px/1.5 "Bricolage Grotesque", system-ui, -apple-system, "Segoe UI", sans-serif; background: #fafafa; color: #141414; }
  main { max-width: 28rem; padding: 2rem; }
  h1 { font-size: 28px; line-height: 1.15; margin: 0 0 8px; }
  p { margin: 0; }
  @media (prefers-color-scheme: dark) { body { background: #121212; color: #f2f2f2; } }
</style>
</head>
<body>
<main>
<h1>Ink &amp; Wit</h1>
<p id="status" role="status">Connecting the extension…</p>
</main>
<script nonce="${nonce}">
  const status = document.getElementById("status");
  if (window.opener) {
    // Only the extension knows whether it is connected: it answers once it has used the code. One
    // from before 2027 does not answer, and its own tab says how it went.
    addEventListener("message", (event) => {
      if (event.origin !== ${JSON.stringify(origin)} || event.data?.type !== ${JSON.stringify(EXTENSION_CONNECTED_MESSAGE)}) return;
      if (event.data.connected === true) {
        status.textContent = "The extension is connected. This tab closes by itself.";
        setTimeout(() => window.close(), 1500);
      } else {
        status.textContent = "The extension is not connected. Go back to its tab and try again.";
      }
    });
    window.opener.postMessage(${message}, ${JSON.stringify(origin)});
    status.textContent = "Go back to the extension's tab: it says when it is connected.";
  } else {
    status.textContent = "Open this page from the extension: click its button in the toolbar, then Connect.";
  }
</script>
<noscript><p>${escapeHtml("This page needs JavaScript to connect the extension.")}</p></noscript>
</body>
</html>
`;
}

/** `GET /extension-sign-in?extension=<extension ID>`. */
export async function extensionSignIn(c: Context<AppEnv>): Promise<Response> {
  const id = c.req.query("extension") ?? "";
  const origin = `chrome-extension://${id}`;
  if (!/^[a-p]{32}$/.test(id) || !extensionOrigins(c.env).has(origin))
    return c.json({ error: "not an Ink & Wit extension" }, 400);
  const user = await sessionUser(c.env.DB, getCookie(c, SESSION_COOKIE));
  if (!user) {
    const signIn = new URL("/", c.env.WEB_ORIGIN);
    signIn.searchParams.set("continue", c.req.url);
    return c.redirect(signIn.href, 302);
  }
  const code = randomToken();
  const at = now();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM extension_sign_ins WHERE expires_at < ?").bind(at),
    c.env.DB.prepare(
      "INSERT INTO extension_sign_ins (code_hash, user_id, origin, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(await sha256Hex(code), user.id, origin, at + CODE_TTL_MS, at),
  ]);
  const nonce = randomToken();
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Content-Type-Options", "nosniff");
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  );
  return c.html(handOffPage(origin, code, nonce));
}

/** `POST /extension/sessions`: the code for a session, once, from the extension it was made for. */
export async function extensionSession(c: Context<AppEnv>): Promise<Response> {
  const body = ExtensionSignInCode.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request" }, 400);
  const origin = c.req.header("Origin") ?? "";
  if (!extensionOrigins(c.env).has(origin)) return c.json({ error: "origin not allowed" }, 403);
  const at = now();
  // Deleting is the check: a code is gone with its first use, whoever asked.
  const row = await c.env.DB.prepare(
    `DELETE FROM extension_sign_ins WHERE code_hash = ?
     RETURNING user_id, origin, expires_at`,
  )
    .bind(await sha256Hex(body.data.code))
    .first<{ user_id: string; origin: string; expires_at: number }>();
  if (!row || row.expires_at <= at || row.origin !== origin)
    return c.json({ error: "This code is not valid. Connect the extension again." }, 403);
  const user = await c.env.DB.prepare("SELECT id FROM users WHERE id = ? AND paused_at IS NULL")
    .bind(row.user_id)
    .first<{ id: string }>();
  if (!user) return c.json({ error: "This code is not valid. Connect the extension again." }, 403);
  const token = randomToken();
  const expiresAt = at + EXTENSION_SESSION_TTL_MS;
  await c.env.DB.prepare(
    "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, client) VALUES (?, ?, ?, ?, 'extension')",
  )
    .bind(await sha256Hex(token), user.id, at, expiresAt)
    .run();
  c.header("Cache-Control", "no-store");
  return c.json(ExtensionSession.parse({ token, expiresAt }), 201);
}

/** `DELETE /extension/sessions`: ends the session whose token the request carries. */
export async function endExtensionSession(c: Context<AppEnv>): Promise<Response> {
  const token = bearer(c.req.header("Authorization"));
  if (token) {
    const hash = await sha256Hex(token);
    forgetSession(hash, "extension");
    await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ? AND client = 'extension'")
      .bind(hash)
      .run();
  }
  return c.body(null, 204);
}

/**
 * A connection's id: the start of its session's hash. It names the session to its owner and
 * gives nothing toward its token (#240).
 */
const CONNECTION_ID_LENGTH = 16;

/** The account's connected extensions and iPhone apps, newest first (#240, decision 1102). */
export async function extensionConnections(
  db: D1Database,
  userId: string,
  at = now(),
): Promise<ExtensionConnections> {
  const { results } = await db
    .prepare(
      `SELECT substr(token_hash, 1, ${CONNECTION_ID_LENGTH}) AS id, client, created_at, expires_at
       FROM sessions WHERE user_id = ? AND client IN ('extension', 'app') AND expires_at > ?
       ORDER BY created_at DESC`,
    )
    .bind(userId, at)
    .all<{ id: string; client: "extension" | "app"; created_at: number; expires_at: number }>();
  return {
    connections: results.map((row) => ({
      id: row.id,
      client: row.client,
      connectedAt: row.created_at,
      expiresAt: row.expires_at,
    })),
  };
}

/**
 * Disconnects one of the account's extensions or iPhone apps: its session ends, and it asks to be
 * connected again. False when the account has no such connection.
 */
export async function disconnectExtension(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  if (!/^[0-9a-f]+$/.test(id) || id.length !== CONNECTION_ID_LENGTH) return false;
  const { results } = await db
    .prepare(
      `DELETE FROM sessions WHERE user_id = ? AND client IN ('extension', 'app')
         AND substr(token_hash, 1, ${CONNECTION_ID_LENGTH}) = ?
       RETURNING token_hash, client`,
    )
    .bind(userId, id)
    .all<{ token_hash: string; client: "extension" | "app" }>();
  for (const row of results) forgetSession(row.token_hash, row.client);
  return results.length > 0;
}
