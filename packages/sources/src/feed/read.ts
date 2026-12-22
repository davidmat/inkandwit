/** Fetching a feed or a page that may name one, and decoding what came back. */
import { FetchError, publicFetch, readCapped } from "@library/schema/fetch";
import type { SourceIo } from "../connector";
import { SourceError } from "../connector";

export interface FeedCursor {
  etag?: string;
  lastModified?: string;
  /** Hash of the last body read. */
  hash?: string;
}

/** Feeds larger than this are refused: no real feed comes close. */
export const MAX_FEED_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

/** Why an address could not be read, for the code that words it for something other than a feed. */
export class ReadError extends SourceError {
  constructor(
    message: string,
    retry: boolean,
    /** "host": not on the public web. "network": no answer. A number: the status answered. */
    readonly failure: "host" | "network" | "size" | number,
  ) {
    super(message, retry);
  }
}

const ACCEPT =
  "application/feed+json, application/atom+xml, application/rss+xml, application/rdf+xml;q=0.9, application/xml;q=0.9, text/xml;q=0.9, application/json;q=0.8, text/html;q=0.5, */*;q=0.1";

/** Fetches a feed conditionally, from public hosts only and up to its size limit (decision 709). */
export async function readFeedAddress(
  address: string,
  cursor: FeedCursor | null,
  io: SourceIo,
  timeoutMs = TIMEOUT_MS,
): Promise<"unchanged" | { body: string; response: Response; url: string }> {
  const headers: Record<string, string> = {
    Accept: ACCEPT,
    "User-Agent": "Mozilla/5.0 (compatible; LibraryBot/1.0; feed reader)",
  };
  if (cursor?.etag) headers["If-None-Match"] = cursor.etag;
  if (cursor?.lastModified) headers["If-Modified-Since"] = cursor.lastModified;
  let response: Response;
  let url: URL;
  try {
    ({ response, url } = await publicFetch(address, {
      headers,
      timeoutMs,
      fetch: io.fetch as typeof fetch,
    }));
  } catch (error) {
    if (error instanceof FetchError && (error.failure === "host" || error.failure === "address"))
      throw new ReadError(`the feed is not on a public host (${error.message})`, false, "host");
    const detail = error instanceof FetchError ? (error.detail ?? error.message) : String(error);
    throw new ReadError(`the feed could not be reached (${detail})`, true, "network");
  }
  const drop = () => response.body?.cancel().catch(() => {});
  if (response.status === 304) {
    await drop();
    return "unchanged";
  }
  if (response.status === 404 || response.status === 410) {
    await drop();
    throw new ReadError(
      `the feed is gone (${response.status})`,
      response.status === 404,
      response.status,
    );
  }
  if (!response.ok) {
    await drop();
    throw new ReadError(`the feed answered ${response.status}`, true, response.status);
  }
  let bytes: Uint8Array;
  try {
    bytes = await readCapped(response, MAX_FEED_BYTES);
  } catch (error) {
    if (error instanceof FetchError && error.failure === "size")
      throw new ReadError("the feed is too large", false, "size");
    throw new ReadError(
      `the feed could not be read (${(error as Error).message})`,
      true,
      "network",
    );
  }
  return {
    body: decodeFeed(bytes.buffer as ArrayBuffer, response.headers.get("Content-Type")),
    response,
    url: url.href,
  };
}

/** Text in the charset the server or the XML declaration names; UTF-8 otherwise. */
export function decodeFeed(bytes: ArrayBuffer, contentType: string | null): string {
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 200));
  const charset =
    /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1] ??
    /<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(head)?.[1] ??
    "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
