/** The feeds and the links of a web page, for finding a site's feeds. */
import { Parser } from "htmlparser2";
import { oneLine, truncate } from "../text";
import { MAX_DEPTH, PART } from "./xml";

const FEED_LINK_TYPES = new Set([
  "application/rss+xml",
  "application/atom+xml",
  "application/feed+json",
  "application/rdf+xml",
]);

/** A link in a page's text. */
export interface PageLink {
  href: string;
  words: string;
}

/** Links of a page's text that are looked at: a page with more is no less found out by them. */
const MAX_LINKS = 5_000;
const LINK_WORDS = 200;

/** What a page says of itself: its name, the feeds it names, and where its text leads. */
export interface PageLinks {
  title: string | null;
  /** The feeds it names as such, best first. */
  feeds: string[];
  /** Feeds of its comments, which are never the site's own. */
  comments: string[];
  /** Links in its head that may be a feed and do not say so well: to be read before it is believed. */
  maybe: string[];
  links: PageLink[];
}

const TITLE = 200;
/** Types a server gives a feed that say only what it is written in. */
const LOOSE_TYPES = new Set(["text/xml", "application/xml", "application/json", ""]);
const SAYS_FEED = /(?:^|[^a-z])(?:feeds?|rss2?|atom)(?:[^a-z]|$)/i;

/**
 * The feeds a page names in its head and the links in its text, read as the page goes by: a page
 * is looked through for these alone, so nothing of it is built.
 */
export function pageLinks(markup: string, address: string): PageLinks {
  const named: { href: string; type: string; title: string }[] = [];
  const links: PageLink[] = [];
  let link: PageLink | null = null;
  let base: string | null = null;
  let title: string | null = null;
  let inTitle = false;
  let depth = 0;
  const parser = new Parser({
    onopentag(name, attributes) {
      depth++;
      if (name === "title" && title === null) {
        title = "";
        inTitle = true;
      }
      if (name === "base" && attributes.href) base ??= webUrl(attributes.href, address);
      if (name === "a" && attributes.href && links.length < MAX_LINKS) {
        link = { href: attributes.href, words: "" };
        links.push(link);
      }
      if (name !== "link" || !attributes.href?.trim() || named.length >= MAX_LINKS) return;
      const rel = (attributes.rel ?? "").toLowerCase().split(/\s+/);
      if (!rel.includes("alternate") && !rel.includes("feed")) return;
      const type = (attributes.type ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
      named.push({ href: attributes.href, type, title: attributes.title ?? "" });
    },
    ontext(text) {
      if (inTitle && title !== null && title.length < TITLE) title += text;
      if (link && link.words.length < LINK_WORDS) link.words += text;
    },
    onclosetag(name) {
      depth--;
      if (name === "a") link = null;
      if (name === "title") inTitle = false;
    },
  });
  for (let at = 0; at < markup.length && depth <= MAX_DEPTH; at += PART)
    parser.write(markup.slice(at, at + PART));

  const from = base ?? address;
  const feeds = new Set<string>();
  // A JSON document beside a page is more often its data than its feed.
  const json = new Set<string>();
  const comments = new Set<string>();
  const maybe = new Set<string>();
  for (const { href, type, title: called } of named) {
    const url = webUrl(href, from);
    if (!url) continue;
    const { pathname, search } = new URL(url);
    const saysFeed = SAYS_FEED.test(called) || SAYS_FEED.test(pathname + search);
    const ofComments = /\/comments\//.test(pathname) || /\bcomments?\b/i.test(called);
    if (FEED_LINK_TYPES.has(type)) (ofComments ? comments : feeds).add(url);
    else if (type === "application/json" && saysFeed) json.add(url);
    else if (LOOSE_TYPES.has(type) && (type.endsWith("xml") || saysFeed)) maybe.add(url);
  }
  return {
    title: truncateTitle(title),
    feeds: [...feeds, ...json].filter((url, i, all) => all.indexOf(url) === i),
    comments: [...comments].filter((url) => !feeds.has(url)),
    maybe: [...maybe].filter((url) => !feeds.has(url) && !comments.has(url)),
    links: links.map((l) => ({ ...l, href: webUrl(l.href, from) ?? "" })).filter((l) => l.href),
  };
}

function truncateTitle(title: string | null): string | null {
  const line = title === null ? null : oneLine(title);
  return line && truncate(line, TITLE);
}

function webUrl(value: string, base: string): string | null {
  try {
    const url = new URL(value.trim(), base);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}
