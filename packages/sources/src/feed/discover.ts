/**
 * Finding a site's feeds from any address on it (decisions 1010 and 1011): the address itself when
 * it is a feed; else the feeds its site is known to keep, the ones the page names, and the links in
 * it that look like feeds; and when none of those is one, the same on the site's front page and the
 * addresses feeds usually have. Every feed offered was read, so what is offered works.
 */
import type { Discovered, Discovery, SourceIo } from "../connector";
import { truncate } from "../text";
import { hostFeeds, youTubePageFeed } from "./hosts";
import { type PageLink, pageLinks } from "./links";
import { type Feed, type FeedFormat, isWebPage, parseFeed } from "./parse";
import { ReadError, readFeedAddress } from "./read";

/** One address may take this long: a slow guess must not hold up the feeds already found. */
const READ_MS = 8_000;
/** Addresses read at the same time. */
const AT_ONCE = 4;
/** Addresses tried from one page: a page can link to hundreds of feeds. */
const MAX_TRIED = 12;
/** Addresses one look reads in all, the one it was given included; what a look counts as rests on it. */
export const MAX_READS = 24;
/** Links in a page's text taken as feeds. */
const MAX_LINKED = 8;
/** Feeds offered. */
export const MAX_FOUND = 10;
const LATEST = 3;
const TITLE_CHARS = 200;

/** Where feeds usually are, under a site or a section of it. */
const USUAL = [
  "feed",
  "rss",
  "atom.xml",
  "feed.xml",
  "index.xml",
  "rss.xml",
  "feed.rss",
  "feed.json",
] as const;

const FORMAT: Record<FeedFormat, string> = {
  rss: "RSS",
  rdf: "RSS",
  atom: "Atom",
  json: "JSON Feed",
};

/** A feed that was read: what to subscribe to, where it ended up, and what it holds. */
interface Read {
  address: string;
  url: string;
  feed: Feed;
}

export async function discoverFeeds(address: string, io: SourceIo): Promise<Discovery> {
  let given: URL;
  try {
    given = new URL(address);
  } catch {
    return { found: [], problem: "This is not a web address." };
  }
  given.hash = "";
  const { closed } = hostFeeds(given);
  if (closed) return { found: [], problem: closed };
  const tried = new Set<string>([given.href]);
  let problem: string | null = null;
  let page: { body: string; url: string } | null = null;
  try {
    const first = await readFeedAddress(given.href, null, io, READ_MS);
    if (!first.unchanged) {
      const feed = asFeed(first.body, first.url);
      if (feed)
        return {
          found: [offer({ address: lasting(given.href, first), url: first.url, feed }, true)],
          problem,
        };
      page = first;
    }
  } catch (error) {
    problem = problemOf(error);
    // Nothing at that host answers, or it may not be asked: no other address on it will do better.
    if (error instanceof ReadError && (error.failure === "host" || error.failure === "network"))
      return { found: [], problem };
  }

  const at = new URL(page?.url ?? given.href);
  const rules = [hostFeeds(given), hostFeeds(at)];
  const known = rules.some((r) => r.known);
  const found = await readAll(
    [...rules.flatMap((r) => r.feeds), ...(page ? pageFeeds(page.body, at) : [])],
    tried,
    io,
  );
  if (found.length) return { found: choose(found), problem };
  // A site known to keep a feed here, whose page may open while its feed does not (Reddit).
  if (rules.some((r) => r.feeds.length))
    problem ??= "This site has a feed for this address, but does not let it be read.";
  if (known) return { found: [], problem };

  // Nothing yet: the site's front page, then the usual addresses, the nearest section first.
  if ((at.pathname !== "/" || at.search) && tried.size < MAX_READS) {
    const front = new URL("/", at);
    tried.add(front.href);
    const read = await readFeedAddress(front.href, null, io, READ_MS).catch(() => null);
    if (read && !read.unchanged && isWebPage(read.body)) {
      const named = await readAll(pageFeeds(read.body, new URL(read.url)), tried, io);
      if (named.length) return { found: choose(named), problem };
    }
  }
  for (const base of sections(at)) {
    const usual = await readAll(
      USUAL.map((path) => new URL(path, base).href),
      tried,
      io,
    );
    if (usual.length) return { found: choose(usual), problem };
  }
  return { found: [], problem };
}

/**
 * The address to subscribe to: the one that was asked, which outlives wherever it points today,
 * unless it said that it is somewhere else for good.
 */
const lasting = (asked: string, read: { url: string; moved: boolean }) =>
  read.moved ? read.url : asked;

/** Why the address could not be read, for the owner. */
function problemOf(error: unknown): string {
  const failure = error instanceof ReadError ? error.failure : "network";
  if (failure === "host") return "This address is not on the public web.";
  if (failure === "network") return "The site did not answer.";
  if (failure === "size") return "The page is too large to read.";
  if (failure === 404 || failure === 410) return "There is no page at this address.";
  if (typeof failure === "number" && failure >= 500)
    return "The site could not show this page just now.";
  return "The site refused to show this page.";
}

/** The feed in a body, or null when it holds a page or anything else. */
function asFeed(body: string, url: string): Feed | null {
  if (isWebPage(body)) return null;
  try {
    const feed = parseFeed(body, url);
    return feed.format === "html" ? null : feed;
  } catch {
    return null;
  }
}

/**
 * Reads the addresses not tried before, a few at a time, and keeps the ones that are feeds in the
 * order given.
 */
async function readAll(addresses: string[], tried: Set<string>, io: SourceIo): Promise<Read[]> {
  const next = [...new Set(addresses)]
    .filter((a) => !tried.has(a))
    .slice(0, Math.max(0, Math.min(MAX_TRIED, MAX_READS - tried.size)));
  for (const address of next) tried.add(address);
  const reads: (Read | null)[] = next.map(() => null);
  let at = 0;
  const worker = async () => {
    while (at < next.length) {
      const i = at++;
      const address = next[i] as string;
      try {
        const read = await readFeedAddress(address, null, io, READ_MS);
        const feed = read.unchanged ? null : asFeed(read.body, read.url);
        if (feed) reads[i] = { address: lasting(address, read), url: read.url, feed };
      } catch {
        // An address that is no feed, or did not answer, is not offered.
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return reads.filter((r): r is Read => r !== null);
}

/** The feeds a page leads to: its channel's, the ones it names, WordPress's own, and links. */
function pageFeeds(body: string, url: URL): string[] {
  const channel = youTubePageFeed(url, body);
  const { feeds, comments, maybe, links } = pageLinks(body, url.href);
  const named = [...feeds, ...comments];
  // WordPress keeps its feeds in the same place whether or not the theme names them.
  const wordpress =
    /\/wp-(?:content|includes)\//.test(body) && !named.length
      ? [new URL("/feed/", url).href, new URL("/comments/feed/", url).href]
      : [];
  return [
    ...(channel ? [channel] : []),
    ...feeds,
    ...maybe,
    ...comments,
    ...wordpress,
    ...linkedFeeds(links, url),
  ];
}

/** Links in a page's text that look like the site's own feeds, or are called one. */
function linkedFeeds(links: PageLink[], url: URL): string[] {
  const found: string[] = [];
  for (const link of links) {
    let to: URL;
    try {
      to = new URL(link.href, url);
    } catch {
      continue;
    }
    if (to.protocol !== "https:" && to.protocol !== "http:") continue;
    to.hash = "";
    const name = link.words.replace(/\s+/g, " ").trim();
    const called = /^(?:rss|atom|json feed)(?: feed)?$/i.test(name);
    if (!called && !(looksLikeFeed(to) && sameSite(to.hostname, url.hostname))) continue;
    if (!found.includes(to.href)) found.push(to.href);
    if (found.length === MAX_LINKED) break;
  }
  return found;
}

const looksLikeFeed = (url: URL) =>
  /(?:^|\/)(?:feeds?|rss|atom)\/?$|\.(?:rss|atom|rdf)$|(?:^|[/._-])(?:feed|rss|atom)\.(?:xml|json)$|\/index\.xml$/i.test(
    url.pathname,
  ) || /^(?:rss2?|atom)$/i.test(url.searchParams.get("feed") ?? "");

/** The same host, or one under the other (`blog.example.com` and `example.com`). */
function sameSite(a: string, b: string): boolean {
  const [x, y] = [a, b].map((h) => h.toLowerCase().replace(/^www\./, "")) as [string, string];
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

/** The places to try the usual addresses under: the address's first section, then the site. */
function sections(url: URL): string[] {
  const first = url.pathname.split("/").filter(Boolean)[0];
  const root = new URL("/", url).href;
  return first && !first.includes(".") ? [new URL(`/${first}/`, url).href, root] : [root];
}

/**
 * What to offer: one line per feed, not per address or format. The same entries under two
 * addresses are one feed, the one that carries more whole articles. Feeds of comments go after the
 * others, and one with nothing in it yet goes last: the first is the one that is taken.
 */
function choose(reads: Read[]): Discovered[] {
  const kept: Read[] = [];
  for (const read of reads) {
    const i = kept.findIndex((k) => k.url === read.url || shared(k.feed, read.feed) > 0);
    const twin = kept[i];
    if (!twin) {
      kept.push(read);
      continue;
    }
    const among = shared(twin.feed, read.feed);
    if (wholeEntries(read.feed, among) > wholeEntries(twin.feed, among)) kept[i] = read;
  }
  const rank = (r: Read) => (r.feed.items.length === 0 ? 2 : isComments(r) ? 1 : 0);
  return kept
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, MAX_FOUND)
    .map((r) => offer(r, false));
}

/** Entries compared to tell whether two feeds are one. */
const COMPARED = 20;
/** Entries in common that make two feeds one, whatever their names and lengths. */
const ENOUGH = 5;

/**
 * How many entries two addresses of one feed start with, link for link; none when they are two
 * feeds. A few entries in common say little: a tag's only post is often the site's newest too. So
 * short lists are one feed only when they are equally long and carry the same name.
 */
function shared(a: Feed, b: Feed): number {
  const both = Math.min(a.items.length, b.items.length, COMPARED);
  if (both < ENOUGH && (a.items.length !== b.items.length || a.title !== b.title)) return 0;
  for (let i = 0; i < both; i++) {
    const url = a.items[i]?.url;
    if (!url || url !== b.items[i]?.url) return 0;
  }
  return both;
}

const wholeEntries = (feed: Feed, among: number) =>
  feed.items.slice(0, among).filter((i) => i.kind === "full").length;

const isComments = ({ url, feed }: Read) =>
  /\/comments\//.test(new URL(url).pathname) || /^comments\b/i.test(feed.title ?? "");

function offer({ address, feed }: Read, self: boolean): Discovered {
  const latest = feed.items
    .map((item) => ({
      title: truncate(item.title ?? item.summary ?? item.content ?? item.url ?? "", TITLE_CHARS),
      publishedAt: item.published,
    }))
    .filter((entry) => entry.title);
  // Newest first where the feed dates its entries; as it lists them where it does not.
  if (latest.every((entry) => entry.publishedAt !== null))
    latest.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  return {
    settings: { address },
    title: feed.title ? truncate(feed.title, TITLE_CHARS) : null,
    detail: FORMAT[feed.format],
    latest: latest.slice(0, LATEST),
    self,
  };
}
