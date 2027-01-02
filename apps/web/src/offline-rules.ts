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
  // The kinds of source Feeds can subscribe to, the same for every member (#953).
  "/connectors",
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
  "/membership",
  "/membership/card",
  // The account's address, invitations and passkeys: read fresh, never from a kept copy.
  "/membership/email",
  "/membership/ways",
  "/membership/data-requests",
  // The admin's message: what was put away on another device must not come back.
  "/announcement",
  "/membership/extensions",
  "/membership/assistants",
  "/membership/export",
  "/membership/export/archive",
  "/invites",
  "/interests",
  "/memories",
  "/librarian/runs",
  "/activity",
  "/acquisitions",
  "/items/{id}/media",
  // A page's old versions: looked up now and then, and the page itself is kept.
  "/pages/{id}/revisions/{revision}",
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

/** Items of a list's first page: the Library's `PAGE_SIZE`, which a test compares it with. */
export const FIRST_PAGE = 50;
/** The newest items of the Reading shelf that are kept ahead of reading. */
export const READING_AHEAD = 100;
/**
 * The ceilings of what a device keeps (decision 1645), listed in docs/web-standards.md. What is on
 * the Reading shelf's newest `READING_AHEAD` goes last of all.
 */
/** API answers, by number: past this the ones kept the longest ago go. */
export const ANSWERS_LIMIT = 2_000;
/** The largest file kept, and how much the files may take in all. */
export const FILE_LIMIT = 25 * 1024 * 1024;
export const FILES_LIMIT = 500 * 1024 * 1024;
/** Article pictures: how many, the largest one, and how much they may take in all. */
export const IMAGES_LIMIT = 1500;
export const IMAGE_LIMIT = 10 * 1024 * 1024;
export const IMAGES_BYTES_LIMIT = 300 * 1024 * 1024;
/** Pictures read ahead for one text, so that a gallery does not push out everything else. */
export const PICTURES_AHEAD = 40;

/**
 * How long a read waits for the network before a kept copy is shown in its place (decision 1644),
 * and how long the next ones wait while the network still has not answered anything.
 */
export const ANSWER_WAIT_MS = 4_000;
export const STALLED_WAIT_MS = 500;

/** On an answer that is a kept copy: when it was kept. */
export const KEPT_AT = "x-library-kept-at";
/** On an answer the worker gave from what it keeps, so that the app can say so. */
export const KEPT_MARK = "x-library-kept";
/** The size of a kept file or picture. */
export const BYTES = "x-library-bytes";
/** In place of a file that is not kept: it is too large, or there was no room (with its size). */
export const NOT_KEPT_MARK = "x-library-not-kept";
export const WANTED_BYTES = "x-library-wanted-bytes";

/** Whether a path is about one of these items: the item itself, its text, its file. */
export function isAbout(path: string, items: ReadonlySet<string>): boolean {
  const id = path.match(/^\/items\/([^/]+)/)?.[1];
  return id !== undefined && items.has(decodeURIComponent(id));
}

/**
 * Whether an answer is not the file of the app it was asked for: Cloudflare answers a name under
 * `/assets/` that no longer exists with the app's page and 200 (#949).
 */
export const notAnAsset = (path: string, response: Response): boolean =>
  path.startsWith("/assets/") && !!response.headers.get("content-type")?.includes("text/html");

/**
 * What has to go for a file to be kept: nothing when there is room, files that are not of the
 * newest on Reading when that makes room, the ones kept the longest ago first, and null when even
 * that does not (#951). `kept` is in the order the files were kept.
 */
export function makeRoom(
  kept: readonly { url: string; bytes: number }[],
  wanted: number,
  reading: ReadonlySet<string>,
  limit = FILES_LIMIT,
): string[] | null {
  let over = kept.reduce((sum, file) => sum + file.bytes, 0) + wanted - limit;
  const going: string[] = [];
  for (const file of kept) {
    if (over <= 0) break;
    if (file.bytes === 0 || isAbout(new URL(file.url).pathname, reading)) continue;
    going.push(file.url);
    over -= file.bytes;
  }
  return over > 0 ? null : going;
}

/** What a screen says when the network is away and nothing is kept for it. */
export const OFFLINE_MESSAGE = "You are offline, and this is not kept on this device.";

/** The caches that hold one user's copies: API answers, files and pictures. */
export const userCaches = (user: string) =>
  [`library-api-${user}`, `library-files-${user}`, `library-images-${user}`] as const;

/** True for a cache that holds some user's copies (never the app's own files). */
export const isUserCache = (name: string) => /^library-(api|files|images)-/.test(name);
