/**
 * Errors the web app did not expect (decision 1273). What reaches the API is the error's class,
 * the route it happened on and the line of the built program it came from, so that a fault shows
 * on the portal's Health page before a member writes about it. The error's words stay in the
 * browser: they can quote what a member reads.
 */
import type { ClientError } from "@library/schema";

/** At most this many in one visit, and each of them once: a loop says no more than its first. */
const MOST = 5;

let send: ((error: ClientError) => Promise<void>) | null = null;
let place = () => "/";
const told = new Set<string>();

/** The first line of the stack that is of the app's own files; what an extension threw has none. */
export function frameOf(error: Error): string {
  const stack = error.stack ?? "";
  const from = error.message ? stack.indexOf(error.message) : -1;
  const lines = from < 0 ? stack : stack.slice(from + error.message.length);
  return lines.match(/\/assets\/([\w-]{1,60}\.js:\d{1,7}:\d{1,7})/)?.[1] ?? "";
}

/**
 * Whether a file of the app could not be loaded as a screen was opened: the page is of a version
 * that is gone, or the network went away (#949). Each browser has its own words for it.
 */
export function missingFile(error: unknown): boolean {
  return (
    error instanceof Error &&
    /^(Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS)/i.test(
      error.message,
    )
  );
}

/**
 * Whether it is a fault at all. An answer that failed is counted where it was made, and a network
 * that is away, or a page left while it loaded, is nobody's fault.
 */
function expected(error: Error): boolean {
  if (error.name === "ApiError" || error.name === "AbortError" || missingFile(error)) return true;
  return (
    error instanceof TypeError &&
    /^(Failed to fetch|Load failed|NetworkError|network error)/i.test(error.message)
  );
}

/** Sends one, unless it was sent before or the visit has said enough. */
function tell(seen: ClientError): void {
  const key = JSON.stringify(seen);
  if (!send || told.has(key) || told.size >= MOST) return;
  told.add(key);
  // Whether it arrived is of no use to anyone here.
  void send(seen).catch(() => {});
}

/**
 * Counts an answer the app could not read (decision 1643): the call and the field, by the names
 * the program gives them, as `UnparsedListItemsItemsType`. Never a value, which is a library's.
 */
export function reportUnparsed(call: string, path: readonly PropertyKey[]): void {
  // Two names are enough to find the field, and what lies deeper can be a key of somebody's data.
  const names = path.filter((part) => typeof part === "string").slice(0, 2);
  const kind = ["unparsed", call, ...names]
    .map((name) => name.replace(/[^A-Za-z0-9]/g, ""))
    .map((name) => name.slice(0, 1).toUpperCase() + name.slice(1))
    .join("")
    .slice(0, 41);
  tell({ kind, place: place(), frame: "" });
}

/** Counts an error. One the app did not draw a page for has to come from the app's own files. */
export function reportError(error: unknown, drawn = false): void {
  if (!send || !(error instanceof Error) || expected(error)) return;
  const frame = frameOf(error);
  if (!frame && !drawn) return;
  tell({
    kind: /^[A-Z][A-Za-z0-9]{1,40}$/.test(error.name) ? error.name : "Error",
    place: place(),
    frame,
  });
}

export function watchErrors(
  to: (error: ClientError) => Promise<void>,
  where: () => string,
  page: Pick<Window, "addEventListener"> = window,
): void {
  send = to;
  place = where;
  told.clear();
  page.addEventListener("error", (event) => reportError(event.error));
  page.addEventListener("unhandledrejection", (event) => reportError(event.reason));
}
