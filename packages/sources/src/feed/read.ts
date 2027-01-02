/** Fetching a feed or a page that may name one, and decoding what came back. */
import { decodeBytes, FetchError, publicFetch, readUpTo } from "@library/schema/fetch";
import { USER_AGENT } from "@library/schema/robot";
import type { SourceIo } from "../connector";
import { SourceError } from "../connector";
import { SOURCE_FAILURES, type SourceFailure } from "../failures";

export interface FeedCursor {
  etag?: string;
  lastModified?: string;
  /** Hash of the last body read. */
  hash?: string;
}

/**
 * At most this much of a feed is read. Archives that keep every post in their feed are larger (in
 * the feed corpus 5 of 120, up to 21 MB), and the newest entries come first in nearly every one: what
 * is behind this is left, and the feed cut after its last whole entry (decision 1621).
 */
export const MAX_FEED_BYTES = 5 * 1024 * 1024;
/** JSON cannot be cut, so a JSON Feed is read whole up to this and refused past it. */
export const MAX_JSON_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
/** A site may ask for this much time at most. */
const MAX_WAIT_MS = 7 * 24 * 3600_000;

/** Why an address could not be read, for the code that words it for something other than a feed. */
export class ReadError extends SourceError {
  constructor(
    reason: SourceFailure,
    retry: boolean,
    /** "host": not on the public web. "network": no answer. A number: the status answered. */
    readonly failure: "host" | "network" | "size" | number,
    waitMs?: number,
  ) {
    super(SOURCE_FAILURES[reason], retry, waitMs);
  }
}

/** What came back from an address; `moved` when it said that it is there for good (301, 308). */
export type FeedRead = { url: string; moved: boolean } & (
  | { unchanged: true }
  | { unchanged: false; body: string; response: Response }
);

const ACCEPT =
  "application/feed+json, application/atom+xml, application/rss+xml, application/rdf+xml;q=0.9, application/xml;q=0.9, text/xml;q=0.9, application/json;q=0.8, text/html;q=0.5, */*;q=0.1";

/** Fetches a feed conditionally, from public hosts only and up to its size limit (decision 709). */
export async function readFeedAddress(
  address: string,
  cursor: FeedCursor | null,
  io: SourceIo,
  timeoutMs = TIMEOUT_MS,
  /** Read less, where the start is enough to know what an address is. */
  maxBytes = MAX_FEED_BYTES,
): Promise<FeedRead> {
  const headers: Record<string, string> = {
    Accept: ACCEPT,
    "User-Agent": USER_AGENT,
  };
  if (cursor?.etag) headers["If-None-Match"] = cursor.etag;
  if (cursor?.lastModified) headers["If-Modified-Since"] = cursor.lastModified;
  let response: Response;
  let url: URL;
  let moved: boolean;
  try {
    ({ response, url, moved } = await publicFetch(address, {
      headers,
      timeoutMs,
      fetch: io.fetch as typeof fetch,
    }));
  } catch (error) {
    throw fetchFailure(error);
  }
  const { status } = response;
  if (status === 304 || !response.ok) await response.body?.cancel().catch(() => {});
  if (status === 304) return { unchanged: true, url: url.href, moved };
  if (!response.ok)
    throw new ReadError(
      statusReason(status),
      status !== 410,
      status,
      status === 429 || status === 503
        ? waitAsked(response.headers.get("Retry-After"), io.now)
        : undefined,
    );
  let bytes: Uint8Array;
  let whole: boolean;
  try {
    ({ bytes, whole } = await readUpTo(response, (start) =>
      isJson(start) ? Math.min(MAX_JSON_BYTES, maxBytes * 2) : maxBytes,
    ));
  } catch (error) {
    throw fetchFailure(error);
  }
  if (!whole) {
    if (isJson(bytes)) throw new ReadError("size", false, "size");
    bytes = upToLastEntry(bytes);
  }
  return {
    unchanged: false,
    body: decodeFeed(bytes, response.headers.get("Content-Type")),
    response,
    url: url.href,
    moved,
  };
}

function fetchFailure(error: unknown): ReadError {
  const failure = error instanceof FetchError ? error.failure : null;
  if (failure === "host" || failure === "address") return new ReadError("host", false, "host");
  return new ReadError(failure === "timeout" ? "slow" : "unanswered", true, "network");
}

function statusReason(status: number): SourceFailure {
  if (status === 404 || status === 410) return "missing";
  if (status === 429) return "busy";
  return status === 401 || status === 403 || status === 451 ? "refused" : "error";
}

/** `Retry-After`, in seconds or as a date, as the time to wait. */
function waitAsked(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
  return ms > 0 ? Math.min(ms, MAX_WAIT_MS) : undefined;
}

/** Whether the first thing in a body is a JSON object. */
function isJson(bytes: Uint8Array): boolean {
  const from = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  for (let i = from; i < bytes.length; i++) {
    const byte = bytes[i] as number;
    if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) return byte === 0x7b;
  }
  return false;
}

/** A feed's bytes up to the end of its last whole entry; all of them when none ends. */
function upToLastEntry(bytes: Uint8Array): Uint8Array {
  for (let i = bytes.lastIndexOf(0x3c); i > 0; i = bytes.lastIndexOf(0x3c, i - 1)) {
    if (bytes[i + 1] !== 0x2f) continue;
    const tag = String.fromCharCode(...bytes.subarray(i, i + 40));
    const end = /^<\/(?:[\w.-]+:)?(?:item|entry)\s*>/i.exec(tag);
    if (end) return bytes.subarray(0, i + end[0].length);
  }
  return bytes;
}

/** A feed's text, in the charset its bytes, the server or its XML declaration tell. */
export function decodeFeed(bytes: ArrayBuffer | Uint8Array, contentType: string | null): string {
  const read = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const head = new TextDecoder("latin1").decode(read.subarray(0, 200));
  return decodeBytes(read, [
    /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1],
    /<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(head)?.[1],
  ]);
}
