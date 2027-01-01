/**
 * Signing in to the portal (decision 762; docs/admin-portal.md). There is one sign-in system: the
 * admin's own account and passkey. The portal keeps a random `state` in a short cookie and sends
 * the browser to the API's `/admin-sign-in`, which wants the web app's session of an admin whose
 * passkey was checked in the last five minutes, and comes back to `/auth` with a one-time ticket
 * bound to that state. The portal spends the ticket through `AdminService.signIn`, which starts a
 * session and keeps it: the portal holds only the cookie.
 *
 * Every page asks the service who the cookie's session belongs to, so a session ends the moment
 * its account stops being an admin, and after twelve hours whatever happens.
 */
import type { AdminApi, PortalAdmin, PortalVisit } from "@library/schema";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

/**
 * The session cookie. Deployed, it has the `__Host-` prefix, so no sibling host, the web app's
 * included, can set it (decision 577); `wrangler dev` serves plain HTTP, where a browser refuses
 * that prefix.
 */
export const sessionCookie = (env: Env) =>
  env.ENVIRONMENT === "local" ? "admin_session" : "__Host-admin_session";
export const stateCookie = (env: Env) =>
  env.ENVIRONMENT === "local" ? "admin_state" : "__Host-admin_state";

export type PortalEnv = { Bindings: Env; Variables: { admin: PortalVisit; token: string } };

export const library = (env: Env) => env.LIBRARY as unknown as AdminApi;

const secure = (env: Env) => env.ENVIRONMENT !== "local";

function randomToken(bytes = 24): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/**
 * Whether a request is a person going to a page. Only those are sent to sign in: a picture, a
 * stylesheet or the browser's own request for an icon would otherwise walk the whole hand-off
 * unseen and start a session nobody asked for, right after a sign-out too. A browser says what a
 * request is for (`Sec-Fetch-Mode`, `Sec-Fetch-Dest`); a client that says nothing is no browser.
 */
export function isNavigation(request: Request): boolean {
  const mode = request.headers.get("Sec-Fetch-Mode");
  const dest = request.headers.get("Sec-Fetch-Dest");
  return (mode === null || mode === "navigate") && (dest === null || dest === "document");
}

const NOT_A_PAGE = "Sign in at the portal's own page.";

/**
 * `GET /sign-in`: a fresh state, then to the API. `back` is the page to open afterwards, as
 * `wayBack` allowed it; it stays in this browser's cookie, and the API is not told.
 */
export function startSignIn(c: Context<PortalEnv>, back: string | null): Response {
  if (!isNavigation(c.req.raw)) return c.text(NOT_A_PAGE, 401);
  const state = randomToken();
  setCookie(c, stateCookie(c.env), back ? `${state}.${back}` : state, {
    httpOnly: true,
    secure: secure(c.env),
    // Lax, not Strict: the way back from the API is a redirect, which a browser may count as
    // coming from wherever the admin first followed a link to the portal.
    sameSite: "Lax",
    // A __Host- cookie must have the path "/".
    path: "/",
    maxAge: 600,
  });
  const to = new URL("/admin-sign-in", c.env.API_ORIGIN);
  to.searchParams.set("state", state);
  return c.redirect(to.href, 302);
}

/** What `GET /auth` found: a session to start, or why not. */
export type SignedIn = { admin: PortalAdmin; back: string } | { refused: string };

/** `GET /auth?ticket=&state=`: spends the ticket and sets the session cookie. */
export async function finishSignIn(c: Context<PortalEnv>): Promise<SignedIn> {
  if (!isNavigation(c.req.raw)) return { refused: NOT_A_PAGE };
  const state = c.req.query("state") ?? "";
  const ticket = c.req.query("ticket") ?? "";
  const cookie = getCookie(c, stateCookie(c.env)) ?? "";
  // A state has no dot in it: what follows the first one is the page to go back to.
  const dot = cookie.indexOf(".");
  const kept = dot < 0 ? cookie : cookie.slice(0, dot);
  deleteCookie(c, stateCookie(c.env), { path: "/", secure: secure(c.env) });
  // The state must be the one this browser started with, so a ticket cannot be planted.
  if (!state || state !== kept) return { refused: "This sign-in did not start here." };
  const session = await library(c.env).signIn(ticket, state);
  if (!session)
    return { refused: "This sign-in is no longer valid, or the account is not an admin's." };
  setCookie(c, sessionCookie(c.env), session.token, {
    httpOnly: true,
    secure: secure(c.env),
    sameSite: "Strict",
    path: "/",
    maxAge: Math.max(1, Math.floor((session.expiresAt - Date.now()) / 1000)),
  });
  return { admin: session.admin, back: dot < 0 ? "" : cookie.slice(dot + 1) };
}

/** Takes away the cookie of a session that is no more. */
export const forgetSession = (c: Context<PortalEnv>) =>
  deleteCookie(c, sessionCookie(c.env), { path: "/", secure: secure(c.env) });

/** `POST /sign-out`. */
export async function signOut(c: Context<PortalEnv>): Promise<Response> {
  await library(c.env).signOut(c.var.token);
  forgetSession(c);
  return c.redirect("/signed-out", 303);
}

/** Thrown when there is no session, or it ended between two steps of a request. */
export class SignedOut extends Error {}

/**
 * What to answer when there is no session: a person going to a page is sent to sign in, and any
 * other request is refused. A form that was sent is answered with a page (`index.tsx`, #741).
 * `back` is the page they were going to, when it is one (`way-back.ts`).
 */
export function toSignIn(c: Context<PortalEnv>, back: string | null): Response {
  return (c.req.method === "GET" || c.req.method === "HEAD") && isNavigation(c.req.raw)
    ? c.redirect(back ? `/sign-in?to=${encodeURIComponent(back)}` : "/sign-in", 302)
    : c.text("Sign in again.", 401);
}

/** Every page but the door's own: a live session of an account that is an admin now. */
export const requireAdmin: MiddlewareHandler<PortalEnv> = async (c, next) => {
  const token = getCookie(c, sessionCookie(c.env));
  const admin = token ? await library(c.env).session(token) : null;
  if (!token || !admin) throw new SignedOut();
  c.set("admin", admin);
  c.set("token", token);
  await next();
};
