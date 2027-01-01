/**
 * What the web app keeps on the device for reading offline, and under which names (epic #131,
 * part 3; decisions 483 and 525). Shared by the service worker (`sw.ts`), the app and the tests,
 * so the list of kept routes is one constant.
 */

/**
 * The API reads that are kept on the device: what is read (items, highlights, Collections, the
 * Encyclopedia, Feeds, the Bulletin, the Writing desk) and `/me`, which tells the worker
 * who is signed in. Anything else is never kept, so a new route stays off the device until it
 * is added here; a test fails until every GET in the contract is in one of the two lists.
 */
export const KEPT = [
  "/me",
  // Where the extension and the connector are found: the same for every member, and what the
  // welcome of an empty library shows, also when it is opened offline.
  "/setup",
  "/items",
  "/shelves",
  "/up-next",
  "/items/{id}",
  "/items/{id}/content",
  "/items/{id}/file",
  "/items/{id}/assets/{name}",
  "/items/{id}/layout",
  "/items/{id}/enrichment",
  "/items/{id}/highlights",
  "/items/{id}/collections",
  "/items/{id}/links",
  "/highlights/{id}/media",
  "/highlights/{id}/links",
  "/collections",
  "/collections/{id}",
  "/relation-types",
  "/topics",
  "/topics/{id}",
  "/encyclopedia",
  "/page-kinds",
  "/pages",
  "/pages/{id}",
  "/sources",
  "/sources/{id}",
  "/entries",
  "/entries/{id}",
  "/entries/{id}/content",
  "/bulletin",
  "/cards/{id}",
  "/pitches",
  "/pitches/{id}",
  "/drafts",
  "/drafts/{id}",
] as const;

/**
 * Reads never kept: sign-in, the account and its settings, Search, Chat and
 * anything that streams, the Librarian's working data, video and audio, and the API's own.
 */
export const NOT_KEPT = [
  "/health",
  "/openapi.json",
  "/assistant-sign-in",
  "/bench-sign-in",
  "/admin-sign-in",
  "/extension-sign-in",
  "/app-sign-in",
  "/auth/*",
  "/webmcp/*",
  "/search",
  "/chat",
  "/chat/{id}/stream",
  "/changes",
  // The iPhone app's own copy of the library: the web app never asks for it.
  "/sync",
  "/connectors",
  "/membership",
  "/membership/card",
  // The account's address, invitations and passkeys: read fresh, never from a kept copy.
  "/membership/email",
  "/membership/ways",
  "/membership/data-requests",
  "/membership/extensions",
  "/membership/export",
  "/membership/export/archive",
  "/invites",
  "/interests",
  "/memories",
  "/librarian/runs",
  "/activity",
  "/acquisitions",
  "/items/{id}/media",
  // Whether a page is shared with the admin: who can see it is asked, never remembered.
  "/items/{id}/report",
  "/sources/export",
  "/push/key",
  "/push/devices",
] as const;

function pattern(template: string): RegExp {
  const body = template
    .replace(/[.]/g, "\\.")
    .replace(/\{[^}]+\}/g, "[^/]+")
    .replace(/\/\*$/, "(/.*)?");
  return new RegExp(`^${body}$`);
}

const KEPT_PATTERNS = KEPT.map(pattern);
const NOT_KEPT_PATTERNS = NOT_KEPT.map(pattern);

/**
 * Whether an API read at this path is kept: only those on `KEPT`, never one on `NOT_KEPT`, nor what
 * was found for words typed (`q`), which would leave a copy for every few letters.
 */
export function keptRoute(path: string, query?: URLSearchParams): boolean {
  if (query?.has("q")) return false;
  return !NOT_KEPT_PATTERNS.some((p) => p.test(path)) && KEPT_PATTERNS.some((p) => p.test(path));
}

/** Whether a contract path (with `{id}` parameters) is in either list, for the test. */
export function classified(template: string): boolean {
  const path = template.replace(/\{[^}]+\}/g, "x");
  return [...KEPT_PATTERNS, ...NOT_KEPT_PATTERNS].some((p) => p.test(path));
}

/**
 * An item's stored file (a PDF's or an EPUB's original), a picture kept from it, or a capture's
 * media (#272).
 */
export function isFileRoute(path: string): boolean {
  return (
    /^\/items\/[^/]+\/(file|assets\/[^/]+)$/.test(path) || /^\/highlights\/[^/]+\/media$/.test(path)
  );
}

/** The newest items of the Reading shelf that are kept ahead of reading. */
export const READING_AHEAD = 100;
/** The largest file kept, and how much the files may take in all. */
export const FILE_LIMIT = 25 * 1024 * 1024;
export const FILES_LIMIT = 500 * 1024 * 1024;
/** How many article pictures are kept; the oldest go first. */
export const IMAGES_LIMIT = 1500;

/** What a screen says when the network is away and nothing is kept for it. */
export const OFFLINE_MESSAGE = "You are offline, and this is not kept on this device.";

/** The caches that hold one user's copies: API answers, files and pictures. */
export const userCaches = (user: string) =>
  [`library-api-${user}`, `library-files-${user}`, `library-images-${user}`] as const;

/** True for a cache that holds some user's copies (never the app's own files). */
export const isUserCache = (name: string) => /^library-(api|files|images)-/.test(name);
