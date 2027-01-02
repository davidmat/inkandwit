/**
 * How large a request's body may be, by its route (decision 1491). A body past it is answered
 * 413 before its route reads it, so that a Worker, or a member's store, holds no more than the
 * route needs. A body that says its length is refused by it, unread. One that does not is counted
 * as it is read, and only after the session was checked where the route asks for one.
 */
import { MAX_CAPTURE_BYTES, MAX_UPLOAD_BYTES } from "@library/schema";
import { MAX_PAGE_HTML } from "@library/schema/inline";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "./auth";

/** A route anybody can call takes a sign-in's answer, a code or an address. */
export const OPEN_BODY = 16 * 1024;
/** What a route takes unless it is named below: the longest draft, note or quote fits. */
export const MAX_BODY = 1024 * 1024;
/** The most of a file with a list of subscriptions that is read. */
export const MAX_LIST_FILE_BYTES = 2_000_000;

/** The routes that take more. */
export const LARGE_BODIES: Readonly<Record<string, number>> = {
  // A page as the browser shows it, `MAX_PAGE_HTML` characters at most. A character is three
  // bytes at most (an emoji is four for two), and a quote or a line's end is two in JSON, so a
  // page the schema takes is not too large here, whatever its script.
  "POST /items": 3 * MAX_PAGE_HTML + MAX_BODY,
  // An image in base64, and the note with it.
  "POST /items/:id/captures": Math.ceil((MAX_CAPTURE_BYTES * 4) / 3) + MAX_BODY,
  // The file itself, which the route streams to storage and never holds.
  "POST /uploads": MAX_UPLOAD_BYTES,
  "POST /sources/import": MAX_LIST_FILE_BYTES,
};
/** Large bodies that are read as they stream, by a route that counts them itself. */
const STREAMED = new Set(["POST /uploads", "POST /sources/import"]);

/** The routes that need no session and take a body. */
const isOpen = (path: string) =>
  path.startsWith("/auth/") || path === "/extension/sessions" || path === "/app/sessions";

const nameOf = (method: string, path: string) =>
  `${method} ${path.replace(/^\/items\/[^/]+\/captures$/, "/items/:id/captures")}`;

/** The most bytes this route takes. */
export function bodyCap(method: string, path: string): number {
  if (isOpen(path)) return OPEN_BODY;
  return LARGE_BODIES[nameOf(method, path)] ?? MAX_BODY;
}

export const TOO_LARGE = "This is too large to send.";
const tooLarge = (c: Context) => c.json({ error: TOO_LARGE }, 413);

/** A body's bytes, or null when there are more than `limit`. */
export async function cappedBytes(request: Request, limit: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return whole;
}

/** Cloudflare's edge holds a request to the length it says, so what is said is believed. */
const said = (c: Context): number | null => {
  const length = c.req.header("Content-Length");
  return length !== undefined && /^\d+$/.test(length) ? Number(length) : null;
};

/** In front of every route: refuses a body by the length it says. */
export const refuseLargeBodies = createMiddleware<AppEnv>(async (c, next) => {
  const length = said(c);
  if (length !== null && length > bodyCap(c.req.method, c.req.path)) return tooLarge(c);
  if (length === null && isOpen(c.req.path)) return countBody(c, next);
  return next();
});

/**
 * In front of the routes behind a session: counts a body that says no length. What reaches a
 * member's store was counted at its door.
 */
export const countBody = createMiddleware<AppEnv>(async (c, next) => {
  const { method, path } = c.req;
  if (c.env.MEMBER !== undefined) return next();
  if (said(c) !== null || !c.req.raw.body || STREAMED.has(nameOf(method, path))) return next();
  const body = await cappedBytes(c.req.raw, bodyCap(method, path));
  if (!body) return tooLarge(c);
  c.req.raw = new Request(c.req.raw, { body });
  return next();
});
