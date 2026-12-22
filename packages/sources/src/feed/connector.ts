/**
 * The feed connector: RSS, Atom and JSON Feed (decision 54). Checks are conditional: the cursor
 * keeps the feed's ETag and Last-Modified for the next request and a hash of the last body, so a
 * feed that ignores validators but has not changed is still recognised as unchanged.
 */
import { FetchError, publicFetch, readCapped } from "@library/schema/fetch";
import type { Checked, Connector, EntryDraft, SourceIo } from "../connector";
import { SourceError } from "../connector";
import { hashText, truncate } from "../text";
import { readOpml, writeOpml } from "./opml";
import { type FeedItem, parseFeed } from "./parse";

export interface FeedCursor {
  etag?: string;
  lastModified?: string;
  /** Hash of the last body read. */
  hash?: string;
}

/** Feeds larger than this are refused: no real feed comes close. */
export const MAX_FEED_BYTES = 5 * 1024 * 1024;
const SUMMARY_CHARS = 400;
const CONTENT_CHARS = 100_000;
/** An entry's HTML is cut at a block's end past this; the API turns it into blocks. */
export const HTML_CHARS = 1_000_000;
const TIMEOUT_MS = 30_000;
/** No real entry attaches more files than this. */
const MAX_ENCLOSURES = 20;

const ACCEPT =
  "application/feed+json, application/atom+xml, application/rss+xml, application/rdf+xml;q=0.9, application/xml;q=0.9, text/xml;q=0.9, application/json;q=0.8, text/html;q=0.5, */*;q=0.1";

export const feedConnector: Connector<FeedItem, FeedCursor> = {
  kind: "feed",
  label: "Feed",
  description:
    "An RSS, Atom or JSON Feed subscription. A site's address works too when it names its feed.",
  fields: [
    {
      name: "address",
      label: "Feed or site address",
      type: "url",
      required: true,
      placeholder: "https://example.com/feed.xml",
    },
  ],

  prepare(settings) {
    const address = settings.address;
    if (!address) throw new SourceError("Feed or site address is required");
    const url = new URL(address);
    url.hash = "";
    return { address: url.href, settings: {} };
  },

  async recognise(address, io) {
    try {
      const first = await read(address, null, io);
      if (first === "unchanged") return null;
      const parsed = parseFeed(first.body, first.url);
      if (parsed.format !== "html")
        return { settings: { address: first.url }, title: parsed.title, self: true };
      const named = parsed.feeds[0];
      return named
        ? { settings: { address: named }, title: pageTitle(first.body), self: false }
        : null;
    } catch {
      return null;
    }
  },

  async check(source, io) {
    const first = await read(source.address, source.cursor, io);
    if (first === "unchanged") return { unchanged: true };
    let { body, response } = first;
    let address: string | undefined;
    let feed = parseFeed(body, first.url);
    if (feed.format === "html") {
      // A site's page: follow the first feed it names, once.
      const named = feed.feeds[0];
      if (!named) throw new SourceError("no feed found at this address", false);
      const next = await read(named, null, io);
      if (next === "unchanged") return { unchanged: true };
      ({ body, response } = next);
      address = named;
      feed = parseFeed(body, next.url);
      if (feed.format === "html") throw new SourceError("no feed found at this address", false);
    }
    const marker: Record<string, string> = { hash: hashText(body) };
    const etag = response.headers.get("ETag");
    const lastModified = response.headers.get("Last-Modified");
    if (etag) marker.etag = etag;
    if (lastModified) marker.lastModified = lastModified;
    // A feed that ignores validators but sent the same bytes has not changed.
    if (!address && source.cursor?.hash === marker.hash) return { unchanged: true };
    return {
      unchanged: false,
      raw: feed.items,
      title: feed.title,
      siteUrl: feed.siteUrl,
      icon: feed.icon ?? favicon(feed.siteUrl ?? response.url ?? source.address),
      ...(address ? { address } : {}),
      marker,
    };
  },

  map(item): EntryDraft | null {
    if (!item.url) return null;
    const key = item.id ?? item.url ?? hashText(`${item.title ?? ""}\n${item.published ?? ""}`);
    const summary = item.summary ?? item.content;
    return {
      key: key.length > 300 ? `hash:${hashText(key)}` : key,
      url: item.url,
      title: item.title,
      author: item.author,
      publishedAt: item.published,
      summary: summary ? truncate(summary, SUMMARY_CHARS) : null,
      content: item.content ? truncate(item.content, CONTENT_CHARS) : null,
      html: item.html ? boundHtml(item.html) : null,
      updatedAt: item.updated,
      contentKind: item.kind,
      image: item.image,
      enclosures: item.enclosures.slice(0, MAX_ENCLOSURES),
    };
  },

  importList: readOpml,
  listFormat: { name: "OPML", accept: ".opml,.xml,text/x-opml,application/xml,text/xml" },

  exportList(sources, at) {
    return {
      body: writeOpml(sources, at),
      mediaType: "text/x-opml; charset=utf-8",
      filename: "library-subscriptions.opml",
    };
  },

  cursor(previous, checked: Checked<FeedItem>): FeedCursor {
    if (checked.unchanged) return previous ?? {};
    const { etag, lastModified, hash } = checked.marker;
    return {
      ...(etag ? { etag } : {}),
      ...(lastModified ? { lastModified } : {}),
      ...(hash ? { hash } : {}),
    };
  },
};

/**
 * HTML up to `HTML_CHARS`, cut after the last closing tag of a block before the limit, so a
 * huge or hostile entry never reaches the API whole. Nothing when no block ends before it.
 */
export function boundHtml(html: string): string | null {
  if (html.length <= HTML_CHARS) return html;
  const head = html.slice(0, HTML_CHARS);
  let end = -1;
  for (const match of head.matchAll(
    /<\/(?:p|div|section|article|li|ul|ol|pre|blockquote|table|figure|h[1-6])\s*>/gi,
  ))
    end = match.index + match[0].length;
  return end > 0 ? head.slice(0, end) : null;
}

/** The site's `/favicon.ico`, when a feed names no icon. */
function favicon(site: string | null): string | null {
  try {
    return site ? new URL("/favicon.ico", site).href : null;
  } catch {
    return null;
  }
}

/** Fetches a feed conditionally, from public hosts only and up to its size limit (decision 709). */
async function read(
  address: string,
  cursor: FeedCursor | null,
  io: SourceIo,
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
      timeoutMs: TIMEOUT_MS,
      fetch: io.fetch as typeof fetch,
    }));
  } catch (error) {
    if (error instanceof FetchError && (error.failure === "host" || error.failure === "address"))
      throw new SourceError(`the feed is not on a public host (${error.message})`, false);
    const detail = error instanceof FetchError ? (error.detail ?? error.message) : String(error);
    throw new SourceError(`the feed could not be reached (${detail})`);
  }
  const drop = () => response.body?.cancel().catch(() => {});
  if (response.status === 304) {
    await drop();
    return "unchanged";
  }
  if (response.status === 404 || response.status === 410) {
    await drop();
    throw new SourceError(`the feed is gone (${response.status})`, response.status === 404);
  }
  if (!response.ok) {
    await drop();
    throw new SourceError(`the feed answered ${response.status}`);
  }
  let bytes: Uint8Array;
  try {
    bytes = await readCapped(response, MAX_FEED_BYTES);
  } catch (error) {
    if (error instanceof FetchError && error.failure === "size")
      throw new SourceError("the feed is too large", false);
    throw new SourceError(`the feed could not be read (${(error as Error).message})`);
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

/** A numeric entity's character; one that names no character is left as it was written. */
function character(code: number, written: string): string {
  if (!Number.isSafeInteger(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
    return written;
  return String.fromCodePoint(code);
}

/** A page's own title, from its `<title>`, with entities decoded; null when it has none. */
function pageTitle(html: string): string | null {
  const raw = /<title[^>]*>([^<]*)<\/title>/i.exec(html.slice(0, 100_000))?.[1];
  if (!raw) return null;
  const text = raw
    .replace(/&#(\d+);/g, (whole, n) => character(Number(n), whole))
    .replace(/&#x([0-9a-f]+);/gi, (whole, n) => character(Number.parseInt(n, 16), whole))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return text ? truncate(text, 200) : null;
}
