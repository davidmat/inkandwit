/**
 * The feed connector: RSS, Atom and JSON Feed (decision 54). Checks are conditional: the cursor
 * keeps the feed's ETag and Last-Modified for the next request and a hash of the last body, so a
 * feed that ignores validators but has not changed is still recognised as unchanged.
 */
import type { Checked, Connector, EntryDraft } from "../connector";
import { SourceError } from "../connector";
import { SOURCE_FAILURES } from "../failures";
import { boundHtml, hashText, truncate } from "../text";
import { discoverFeeds } from "./discover";
import { readOpml, writeOpml } from "./opml";
import { type FeedItem, parseFeed } from "./parse";
import { type FeedCursor, readFeedAddress as read } from "./read";

export { decodeFeed, type FeedCursor, MAX_FEED_BYTES, MAX_JSON_BYTES } from "./read";

const SUMMARY_CHARS = 400;
const CONTENT_CHARS = 100_000;
/** No real entry attaches more files than this. */
const MAX_ENCLOSURES = 20;
/**
 * Read of an address that is only to be recognised: a page names its feeds in its head, and a feed
 * says what it is called at its start. Add asks about several links at once.
 */
const RECOGNISE_BYTES = 512 * 1024;

export const feedConnector: Connector<FeedItem, FeedCursor> = {
  kind: "feed",
  label: "Feed",
  description:
    "An RSS, Atom or JSON Feed subscription. A site's address works too: a home page, an article, a YouTube channel, a GitHub repository.",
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
      const first = await read(address, null, io, undefined, RECOGNISE_BYTES);
      if (first.unchanged) return null;
      const parsed = parseFeed(first.body, first.url);
      if (parsed.format !== "html")
        return {
          settings: { address: first.moved ? first.url : withoutFragment(address) },
          title: parsed.title,
          self: true,
        };
      const named = parsed.feeds[0];
      return named ? { settings: { address: named }, title: parsed.title, self: false } : null;
    } catch {
      return null;
    }
  },

  finds: "feeds",

  makes: {
    what: "feed",
    page: (settings) => settings.address ?? "",
    settings: (address) => ({ address }),
  },

  discover(settings, io) {
    return discoverFeeds(settings.address ?? "", io);
  },

  async check(source, io) {
    const first = await read(source.address, source.cursor, io);
    const noFeed = () => new SourceError(SOURCE_FAILURES.page, false);
    // Where the feed said it moved for good: later checks ask there.
    let address = first.moved ? first.url : undefined;
    if (first.unchanged) return { unchanged: true, ...(address ? { address } : {}) };
    let { body, response } = first;
    let feed = parseFeed(body, first.url);
    let named: string | undefined;
    if (feed.format === "html") {
      // A site's page: follow the first feed it names, once.
      named = feed.feeds[0] ?? feed.comments[0];
      if (!named) throw noFeed();
      const next = await read(named, null, io);
      if (next.unchanged) return { unchanged: true };
      ({ body, response } = next);
      address = next.moved ? next.url : named;
      feed = parseFeed(body, next.url);
      if (feed.format === "html") throw noFeed();
    }
    const marker: Record<string, string> = { hash: hashText(body) };
    const etag = response.headers.get("ETag");
    const lastModified = response.headers.get("Last-Modified");
    if (etag) marker.etag = etag;
    if (lastModified) marker.lastModified = lastModified;
    // A feed that ignores validators but sent the same bytes has not changed.
    if (!named && source.cursor?.hash === marker.hash)
      return { unchanged: true, ...(address ? { address } : {}) };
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
    // An entry without a link is kept all the same, and opens where it can be found (#1153).
    const url = item.url ?? item.elsewhere;
    if (!url) return null;
    const key =
      item.id ??
      item.url ??
      hashText(`${item.title ?? ""}\n${item.published ?? item.summary ?? item.content ?? ""}`);
    const summary = item.summary ?? item.content;
    return {
      key: key.length > 300 ? `hash:${hashText(key)}` : key,
      url,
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

/** The site's `/favicon.ico`, when a feed names no icon. */
function favicon(site: string | null): string | null {
  try {
    return site ? new URL("/favicon.ico", site).href : null;
  } catch {
    return null;
  }
}

function withoutFragment(address: string): string {
  const url = new URL(address);
  url.hash = "";
  return url.href;
}
