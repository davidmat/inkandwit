/**
 * Shared work (decision 999, issue #554, docs/member-stores.md): work on public content that is
 * done once for everybody. This is the internal API of the shared work Worker, which the API
 * Worker reaches through a Service Binding. The Worker knows no member: nothing here says who
 * asked, whose item the work is for, or that anybody still holds it, and it is never told. It is
 * not given an address either, only hashes.
 */

/**
 * The kinds of work kept. A `fetch` is what our own servers were given at a public address, good
 * for a day from when it was made; every other kind is kept under a hash of its input, cannot go
 * stale, and goes thirty days after it was last asked for.
 */
export const SHARED_KINDS = [
  "fetch",
  "extract",
  "transcript",
  "describe",
  "gist",
  "embed",
] as const;
export type SharedKind = (typeof SHARED_KINDS)[number];

/** A fetch is good this long from the moment it was made, however often it is asked for. */
export const FETCH_GOOD_MS = 24 * 3600_000;
/** Work kept by a hash of its input goes this long after it was last asked for. */
export const WORK_KEPT_MS = 30 * 24 * 3600_000;
/** Nothing larger is kept: the work is then done for its member alone. */
export const SHARED_MAX_BYTES = 8 * 1024 * 1024;

/** How much one kind holds, for the admin portal. */
export interface SharedFigures {
  kind: SharedKind;
  entries: number;
  bytes: number;
}

/** Sources one call of `removeAll` takes: a call counts against the caller's limit, a source does not. */
export const SHARED_REMOVED_AT_ONCE = 1000;

/**
 * Every argument is a kind, a hash or the work itself. `key` is the hash the work is kept under
 * and `source` the hash of the address or public id the content came from (`sharedKey`), so that
 * all that was made from one page can be removed by its address without the address being kept.
 */
export interface SharedWorkApi {
  /** The work, when it was done and is still good; null otherwise, and for a removed source. */
  find(kind: SharedKind, key: string, source: string): Promise<string | null>;
  /** Keeps the work. False when it was not kept: too large, its source removed, or a fetch that is still good. */
  keep(kind: SharedKind, key: string, source: string, value: string): Promise<boolean>;
  /** Forgets one piece of work that turned out to be no good, so that it is done again. */
  drop(kind: SharedKind, key: string): Promise<void>;
  /** Removes all that came from a source, and keeps it out from then on. Answers how many entries went. */
  remove(source: string): Promise<number>;
  /** Removes many sources in one call, at most `SHARED_REMOVED_AT_ONCE`. Answers how many entries went. */
  removeAll(sources: string[]): Promise<number>;
  /** Lets a removed source in again. */
  allow(source: string): Promise<void>;
  /** Whether a source was removed. */
  removed(source: string): Promise<boolean>;
  figures(): Promise<SharedFigures[]>;
}

/** The hash a piece of work, or a source, is known by: SHA-256 of its parts, in hex. */
export async function sharedKey(...parts: string[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** What `sharedKey` gives. */
export const isSharedKey = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
