/**
 * Who may be handed on to one of the admin's own sites, the portal and the test bench (decisions
 * 762 and 1494): an admin, in the web app's own session, who proved with a passkey who they are
 * less than five minutes ago, and who is going to a page.
 */
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { type AppEnv, SESSION_COOKIE } from "./auth";
import { now, sha256Hex } from "./util";

/** How old the session's passkey check may be when the portal or the bench is opened. */
export const PASSKEY_FRESH_MS = 5 * 60_000;

/** A hand-off's `state`, which the site that asks keeps in a cookie of its own. */
export const STATE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * The admin and the state to hand on, or the answer instead. Signed out: to the web app's
 * sign-in, which comes back here. Not an admin: 403. A passkey check older than five minutes, or
 * none in this session: to the web app's `/confirm`, which asks for the passkey and comes back.
 *
 * Only for a person going to a page: a browser says what a request is for, and a picture, a frame
 * or a script's fetch is never given a ticket.
 */
export async function adminAtTheDoor(
  c: Context<AppEnv>,
  site: string,
): Promise<{ adminId: string; state: string } | Response> {
  const state = c.req.query("state") ?? "";
  const [mode, dest] = [c.req.header("Sec-Fetch-Mode"), c.req.header("Sec-Fetch-Dest")];
  const page = (mode ?? "navigate") === "navigate" && (dest ?? "document") === "document";
  if (!STATE.test(state) || !page) return c.text(`This is not a sign-in to ${site}.`, 400);
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  const token = getCookie(c, SESSION_COOKIE);
  const at = now();
  // Read from the database each time: a session cached by this instance says nothing of its
  // passkey check, and this door should not open on a session that ended a moment ago.
  const session = token
    ? await c.env.DB.prepare(
        `SELECT u.id, u.admin, s.passkey_at FROM sessions s
         JOIN users u ON u.id = s.user_id AND u.paused_at IS NULL
         WHERE s.token_hash = ? AND s.client = 'web' AND s.expires_at > ?`,
      )
        .bind(await sha256Hex(token), at)
        .first<{ id: string; admin: number; passkey_at: number | null }>()
    : null;
  const back = (path: string) => {
    const to = new URL(path, c.env.WEB_ORIGIN);
    to.searchParams.set("continue", c.req.url);
    return c.redirect(to.href, 302);
  };
  if (!session) return back("/");
  if (session.admin !== 1) return c.text(`Only an admin can open ${site}.`, 403);
  if (session.passkey_at === null || at - session.passkey_at > PASSKEY_FRESH_MS)
    return back("/confirm");
  return { adminId: session.id, state };
}
