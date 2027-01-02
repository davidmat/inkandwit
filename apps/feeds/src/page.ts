/** Reading a page a feed is made from: politely, from public hosts only, and up to a limit. */
import type { FeedProblem } from "@library/schema";
import { FetchError, publicFetch, readCapped } from "@library/schema/fetch";
import { USER_AGENT } from "@library/schema/robot";
import { decodePage, isWebPage, robotsAllow, robotsFor } from "@library/sources/recipe";
import { withoutTracking } from "./store";

/** A page larger than this lists nothing a person would read. */
export const MAX_PAGE_BYTES = 3 * 1024 * 1024;
/** RFC 9309 asks for at least 500 KiB of a robots.txt to be read. */
const MAX_ROBOTS_BYTES = 512 * 1024;
const TIMEOUT_MS = 20_000;
export const ROBOTS_LIFETIME_MS = 24 * 3600_000;
/**
 * Most characters kept of a robots.txt, once what is about other robots is left out. A site with
 * more rules than this for everybody is taken to allow nothing.
 */
export const MAX_ROBOTS_KEPT = 16 * 1024;
const NOTHING = "User-agent: *\nDisallow: /";
/** Sites whose robots.txt is kept. The one read longest ago makes way: it is only read again. */
export const MAX_ROBOTS = 2_000;

export class PageError extends Error {
  constructor(readonly problem: FeedProblem) {
    super(problem);
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
let web: Fetch = (input, init) => fetch(input, init);
/** Tests answer pages with a stand-in for the web. */
export function useWeb(stand: Fetch | null) {
  web = stand ?? ((input, init) => fetch(input, init));
}

export interface ReadPage {
  /** Where the page was found, after redirects, without a fragment. */
  url: string;
  html: string;
  etag: string | null;
  lastModified: string | null;
}

/** A web address to make a feed of, in the one form it is kept in; null when it is none. */
export function pageAddress(address: string): string | null {
  try {
    const url = new URL(address.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password || url.href.length > 2_000) return null;
    url.hash = "";
    return withoutTracking(url.href);
  } catch {
    return null;
  }
}

/** Reads a page, unless its site asks robots not to. Throws `PageError`. */
export async function readPage(
  db: D1Database,
  address: string,
  since: { etag: string | null; lastModified: string | null } | null,
  at: number,
): Promise<ReadPage | "unchanged"> {
  const headers: Record<string, string> = {
    Accept: "text/html,*/*;q=0.1",
    "User-Agent": USER_AGENT,
  };
  if (since?.etag) headers["If-None-Match"] = since.etag;
  if (since?.lastModified) headers["If-Modified-Since"] = since.lastModified;
  const { response, url } = await get(address, headers, (hop) => checkRobots(db, hop.href, at));
  const drop = () => response.body?.cancel().catch(() => {});
  url.hash = "";
  try {
    if (response.status === 304) return "unchanged";
    if (response.status === 404 || response.status === 410) throw new PageError("gone");
    if ([401, 402, 403, 429, 451].includes(response.status)) throw new PageError("refused");
    if (!response.ok) throw new PageError("unreachable");
  } catch (error) {
    await drop();
    throw error;
  }
  const html = await body(response, MAX_PAGE_BYTES);
  if (!isWebPage(html)) throw new PageError("no-page");
  return {
    url: url.href,
    html,
    etag: response.headers.get("ETag"),
    lastModified: response.headers.get("Last-Modified"),
  };
}

/** `before` is asked about the address and each one it redirects to, ahead of its request. */
async function get(
  address: string,
  headers: Record<string, string>,
  before?: (url: URL) => Promise<void>,
) {
  try {
    return await publicFetch(address, {
      headers,
      timeoutMs: TIMEOUT_MS,
      ...(before ? { before } : {}),
      fetch: web as typeof fetch,
    });
  } catch (error) {
    if (error instanceof PageError) throw error;
    const host = error instanceof FetchError && ["host", "address"].includes(error.failure);
    throw new PageError(host ? "address" : "unreachable");
  }
}

async function body(response: Response, limit: number): Promise<string> {
  try {
    const bytes = await readCapped(response, limit);
    return decodePage(bytes.buffer as ArrayBuffer, response.headers.get("Content-Type"));
  } catch (error) {
    const size = error instanceof FetchError && error.failure === "size";
    throw new PageError(size ? "too-large" : "unreachable");
  }
}

/**
 * Throws when the site's robots.txt keeps this robot from the page. A site without one lets
 * everything be read. One that cannot be read now (the server failed) is a no for now, as RFC 9309
 * asks, unless a copy of the last day is kept.
 */
async function checkRobots(db: D1Database, address: string, at: number): Promise<void> {
  const { origin } = new URL(address);
  const kept = await db
    .prepare("SELECT body FROM robots WHERE origin = ? AND read_at > ?")
    .bind(origin, at - ROBOTS_LIFETIME_MS)
    .first<{ body: string }>();
  let robots = kept?.body;
  if (robots === undefined) {
    const { response } = await get(`${origin}/robots.txt`, { "User-Agent": USER_AGENT });
    if (response.ok) robots = await body(response, MAX_ROBOTS_BYTES);
    else {
      await response.body?.cancel().catch(() => {});
      if (response.status >= 500 || response.status === 429) throw new PageError("unreachable");
      robots = "";
    }
    robots = robotsFor(robots, MAX_ROBOTS_KEPT) ?? NOTHING;
    await db.batch([
      db
        .prepare(
          "INSERT INTO robots (origin, body, read_at) VALUES (?, ?, ?) ON CONFLICT(origin) DO UPDATE SET body = excluded.body, read_at = excluded.read_at",
        )
        .bind(origin, robots, at),
      db
        .prepare(
          `DELETE FROM robots WHERE origin IN
             (SELECT origin FROM robots WHERE origin <> ? ORDER BY read_at DESC LIMIT -1 OFFSET ?)`,
        )
        .bind(origin, MAX_ROBOTS - 1),
    ]);
  }
  if (!robotsAllow(robots, address)) throw new PageError("robots");
}
