/**
 * An article as its site publishes it for readers of feeds (decision 1970), looked up by the
 * article's own address: for a page the site does not give our server, while its feed is there for
 * programs to read. A feed holds the newest entries alone, so an older article is not found here.
 */
import { pageKey } from "@library/schema/urls";
import type { SourceIo } from "../connector";
import { hostFeeds } from "./hosts";
import { type FeedItem, isWebPage, parseFeed } from "./parse";
import { ReadError, readFeedAddress } from "./read";

/** One address may take this long. */
const READ_MS = 8_000;
/** Addresses asked at most, one after the other: the site has just turned us away once. */
const MAX_ASKED = 4;
/** Where a site whose feeds are not known usually has one. */
const USUAL = ["/feed", "/rss.xml", "/feed.xml", "/atom.xml"] as const;

export interface Published {
  title: string | null;
  author: string | null;
  published: number | null;
  /** The whole text, as HTML with absolute addresses. */
  html: string;
  image: string | null;
  /** The feed's own title. */
  site: string | null;
}

/** The article at an address, when a public feed of its site carries the whole of it. */
export async function publishedArticle(address: string, io: SourceIo): Promise<Published | null> {
  const at = new URL(address);
  const { feeds, known, closed } = hostFeeds(at);
  if (closed) return null;
  const usual = known || feeds.length ? [] : USUAL.map((path) => new URL(path, at).href);
  for (const from of [...feeds, ...usual].slice(0, MAX_ASKED)) {
    try {
      const read = await readFeedAddress(from, null, io, READ_MS);
      if (read.unchanged || isWebPage(read.body)) continue;
      const feed = parseFeed(read.body, read.url);
      if (feed.format === "html") continue;
      const item = feed.items.find((entry) => isOf(entry, at));
      // The feed was found, and there is no better one to ask.
      if (!item?.html || item.kind !== "full" || !item.fullContent) return null;
      const { title, author, published, html, image } = item;
      return { title, author, published, html, image, site: feed.title };
    } catch (error) {
      // A feed that is no feed is passed over. A site that wants to be left alone is, and one that
      // does not answer has no other address that would.
      if (
        error instanceof ReadError &&
        (error.failure === 429 || error.failure === "network" || error.failure === "host")
      )
        return null;
    }
  }
  return null;
}

/** The last part of a path, where it is long enough to name one article of its site. */
function nameOf({ pathname }: URL): string | null {
  const last = pathname.split("/").filter(Boolean).at(-1) ?? "";
  return last.length >= 16 ? last : null;
}

const bare = (host: string) => host.replace(/^www\./, "");

/** Whether two hosts are the same, or one is a name of the other's: `someone.medium.com`. */
function isOneSite(one: string, other: string): boolean {
  const [a, b] = [bare(one), bare(other)];
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

/** A name that ends in an article's own id, as all of Medium's do: no two pages share it. */
const HAS_ID = /-[0-9a-f]{10,12}$/;

/**
 * Whether an entry is the article at an address. A site can have it at two (Medium: under the
 * writer's own host, and under `medium.com/@writer`), and the name at the end is the same. On one host
 * a name without an id may be another page's too (`/tag/<name>`), and on another site it says nothing:
 * a feed can list what others wrote.
 */
function isOf(entry: FeedItem, at: URL): boolean {
  if (!entry.url) return false;
  if (pageKey(entry.url) === pageKey(at.href)) return true;
  try {
    const name = nameOf(at);
    const its = new URL(entry.url);
    if (name === null || nameOf(its) !== name || !isOneSite(its.hostname, at.hostname))
      return false;
    return HAS_ID.test(name) || bare(its.hostname) !== bare(at.hostname);
  } catch {
    return false;
  }
}
