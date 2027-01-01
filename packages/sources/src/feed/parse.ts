/**
 * Reads RSS (0.9x, 1.0 and 2.0), Atom and JSON Feed (1.0 and 1.1) into one shape. Feeds in the wild
 * are often malformed: undeclared HTML entities, unescaped ampersands, unclosed tags, a byte-order
 * mark or blank lines before the declaration, dates in a dozen formats. The XML parser used here
 * (linkedom's, in XML mode) recovers from all of those, and each field is read on its own, so one
 * bad entry or field never loses the rest.
 */

import { decodeHTML } from "entities";
import { DOMParser, parseHTML } from "linkedom";
import type { ContentKind } from "../connector";
import { SourceError } from "../connector";
import {
  boundHtml,
  decodeLeftovers,
  HTML_CHARS,
  htmlToText,
  oneLine,
  textToHtml,
  tidy,
} from "../text";
import { classify } from "./kind";

/**
 * The parts of linkedom's DOM read here. Declared locally because the API Worker compiles
 * without the DOM library.
 */
export interface XmlElement {
  tagName: string;
  textContent: string | null;
  innerHTML: string;
  children: Iterable<XmlElement>;
  childNodes: Iterable<XmlNode>;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): Iterable<XmlElement>;
}

/** Anything an element holds: only elements have a name and children. */
interface XmlNode {
  nodeType: number;
  textContent: string | null;
  tagName?: string;
  childNodes?: Iterable<XmlNode>;
}

const ELEMENT = 1;
const TEXT = 3;
const CDATA = 4;

export interface XmlDocument {
  getElementsByTagName(tag: string): ArrayLike<XmlElement>;
  querySelectorAll(selector: string): Iterable<XmlElement>;
}

export type FeedFormat = "rss" | "rdf" | "atom" | "json";

/** A file an entry attaches: podcast audio, a video, an image. */
export interface Enclosure {
  url: string;
  type: string | null;
  /** Bytes, when the feed gives a positive number. */
  length: number | null;
}

/** One entry as the feed gives it, before mapping. `summary` and `content` are plain text. */
export interface FeedItem {
  /** The guid, Atom id or JSON Feed id. */
  id: string | null;
  url: string | null;
  title: string | null;
  author: string | null;
  published: number | null;
  /** The entry's own modification time. */
  updated: number | null;
  /** The feed's short description of the entry. */
  summary: string | null;
  /** The entry's full content, where the feed carries it. */
  content: string | null;
  /**
   * The entry's content as HTML: the full content, else the summary, with relative addresses
   * resolved (decision 431: it is turned into blocks by the API and never sent to a client).
   */
  html: string | null;
  /** Whether `html` came from a full-content element rather than a summary. */
  fullContent: boolean;
  /** The lead image. */
  image: string | null;
  enclosures: Enclosure[];
  /** Full, excerpt or none, classed with the feed's other entries (decision 440). */
  kind: ContentKind;
}

export interface Feed {
  format: FeedFormat;
  title: string | null;
  siteUrl: string | null;
  /** The feed's icon or logo. */
  icon: string | null;
  items: FeedItem[];
}

/** A web page instead of a feed, and the feeds it names. */
export interface FeedPage {
  format: "html";
  feeds: string[];
}

const FEED_LINK_TYPES = new Set([
  "application/rss+xml",
  "application/atom+xml",
  "application/feed+json",
  "application/rdf+xml",
  "application/json",
]);

/** Parses a feed; `address` is where it came from, for relative links. */
export function parseFeed(body: string, address: string): Feed | FeedPage {
  const feed = readFeed(body, address);
  if (feed.format === "html") return feed;
  const kinds = classify(feed.items);
  feed.items.forEach((item, i) => {
    item.kind = kinds[i] ?? "full";
  });
  return feed;
}

function readFeed(body: string, address: string): Feed | FeedPage {
  const text = body.replace(/^﻿/, "").trimStart();
  if (text.startsWith("{")) return parseJsonFeed(text, address);
  const start = text.indexOf("<");
  if (start < 0) throw new SourceError("the address did not return a feed");
  const markup = text.slice(start);
  if (isWebPage(markup)) return { format: "html", feeds: feedLinks(markup, address) };
  return parseXmlFeed(cutDeep(markup), address);
}

/** No feed nests its elements like this; one that closes none of its entries does, in time. */
const MAX_DEPTH = 10_000;
const TAG = /<!\[CDATA\[|<!--|<(\/?)([a-z][^\s/<>]*)[^<>]*>/gi;

/**
 * A feed up to where its elements nest deeper than `MAX_DEPTH`: what opening an element costs the
 * parser grows with the elements around it. What is cut is read as a feed that did not arrive whole.
 * A closing tag closes what was left open inside its element too, as it does for the parser: an
 * entry's own `<br>` counts until the entry's field ends and no longer.
 */
function cutDeep(markup: string): string {
  const open: string[] = [];
  const named = new Map<string, number>();
  TAG.lastIndex = 0;
  for (let tag = TAG.exec(markup); tag; tag = TAG.exec(markup)) {
    const written = tag[0];
    if (written.startsWith("<!")) {
      const end = markup.indexOf(written === "<!--" ? "-->" : "]]>", TAG.lastIndex);
      if (end < 0) break;
      TAG.lastIndex = end + 3;
      continue;
    }
    const called = tag[2] ?? "";
    if (!tag[1]) {
      if (written.endsWith("/>")) continue;
      open.push(called);
      named.set(called, (named.get(called) ?? 0) + 1);
      if (open.length > MAX_DEPTH) return markup.slice(0, tag.index);
    } else if (named.get(called)) {
      let closed: string | undefined;
      do {
        closed = open.pop() ?? called;
        named.set(closed, (named.get(closed) ?? 1) - 1);
      } while (closed !== called);
    }
  }
  return markup;
}

/** Whether a body is a web page rather than a feed. */
export function isWebPage(body: string): boolean {
  const head = body.trimStart().slice(0, 2000).toLowerCase();
  return /<!doctype html|<html[\s>]/.test(head) && !/<(rss|feed|rdf:rdf)[\s>]/.test(head);
}

function parseXmlFeed(markup: string, address: string): Feed {
  const doc = new DOMParser().parseFromString(markup, "text/xml") as unknown as XmlDocument;
  const root =
    first(doc, "rss") ?? first(doc, "rdf:RDF") ?? first(doc, "feed") ?? first(doc, "atom:feed");
  if (!root) throw new SourceError("the address did not return a feed");
  const tag = name(root);
  if (tag === "feed") return parseAtom(root, address);
  const channel = child(root, "channel") ?? root;
  const siteUrl = rssLink(channel, address);
  const base = siteUrl ?? address;
  // Items anywhere under the root: RSS 1.0 puts them next to the channel, and an unclosed
  // <item> makes the next one its child.
  const items = descendants(root, "item");
  const image = child(channel, "image") ?? child(root, "image");
  return {
    format: tag === "rdf:rdf" ? "rdf" : "rss",
    title: oneLine(text(child(channel, "title"))),
    siteUrl,
    icon:
      absolute(text(child(image, "url")), base) ??
      absolute(attr(child(channel, "itunes:image"), "href"), base),
    items: items.map((item) => rssItem(item, base)),
  };
}

function rssItem(item: XmlElement, base: string): FeedItem {
  const guid = child(item, "guid");
  const guidText = text(guid)?.trim() || null;
  const permalink = guid?.getAttribute("isPermaLink")?.toLowerCase() !== "false";
  const url =
    rssLink(item, base) ??
    (permalink ? webAddress(guidText, base) : null) ??
    absolute(attr(item, "rdf:about"), base);
  const describedAs = text(child(item, "description"));
  const encodedAs = text(child(item, "content:encoded"));
  const description = bounded(describedAs);
  const encoded = bounded(encodedAs);
  const media = mediaOf(item, base);
  const summary = description
    ? htmlToText(decodeLeftovers(description)) || null
    : (media.description ?? (oneLine(text(child(item, "itunes:summary"))) || null));
  const content = encoded ? htmlToText(decodeLeftovers(encoded)) || null : null;
  const contentBase = url ?? base;
  const fullHtml = markup(wholeBlocks(encodedAs), contentBase);
  const html =
    fullHtml ??
    markup(wholeBlocks(describedAs), contentBase) ??
    (summary ? textToHtml(summary) : null);
  const enclosures = [
    ...children(item, "enclosure").map((e) => enclosure(e, "url", base)),
    ...media.enclosures,
  ];
  return {
    id: guidText ?? attr(item, "rdf:about") ?? null,
    url,
    title: oneLine(text(child(item, "title"))),
    author:
      authors(children(item, "dc:creator").map(text)) ??
      authors(children(item, "author").map(text)) ??
      authors([text(child(item, "itunes:author"))]),
    published: parseDate(
      text(child(item, "pubDate")) ??
        text(child(item, "dc:date")) ??
        text(child(item, "published")) ??
        text(child(item, "updated")),
    ),
    updated: parseDate(
      text(child(item, "atom:updated")) ??
        text(child(item, "dcterms:modified")) ??
        text(child(item, "updated")),
    ),
    summary,
    content,
    html,
    fullContent: Boolean(fullHtml),
    image: media.image ?? imageEnclosure(enclosures),
    enclosures: unique(enclosures),
    kind: "full",
  };
}

/**
 * An RSS `<link>`: its text, or the `href` of an `<atom:link>` (which reads as `link` here) when
 * the feed has only that. A channel's `rel="self"` link is the feed, not the site.
 */
function rssLink(element: XmlElement, base: string): string | null {
  const links = children(element, "link");
  const written = links.map((l) => text(l)?.trim()).find((t) => t);
  const href = links
    .filter((l) => (attr(l, "rel") ?? "alternate") === "alternate")
    .map((l) => attr(l, "href"))
    .find((h) => h);
  return absolute(written ?? href ?? null, base);
}

/**
 * One name per author, joined with a comma. RSS authors are often "name@example.com (Name)" or
 * "Name (name@example.com)"; an address alone is no name.
 */
function authors(values: (string | null)[]): string | null {
  const names = values.map(authorName).filter((n): n is string => n !== null);
  return names.length ? [...new Set(names)].join(", ") : null;
}

function authorName(value: string | null): string | null {
  const author = oneLine(value);
  if (!author) return null;
  const space = author.indexOf(" ");
  const rest = author.slice(space + 1);
  if (space > 0 && isAddress(author.slice(0, space)) && /^\(.+\)$/.test(rest))
    return rest.slice(1, -1).trim() || null;
  // "Name (address)", also inside a list of names, and addresses spelled "name at example.com".
  const unaddressed = author
    .replace(/ ?[(<]([^()<>]*)[)>]/g, (whole, inner: string) =>
      /\.[^.]/.test(inner) && isAddress(inner.trim().replace(" at ", "@")) ? "" : whole,
    )
    .replace(/ ,/g, ",")
    .trim();
  return !unaddressed || isAddress(unaddressed) ? null : unaddressed;
}

/** "name@example.com": one word with an "@" inside it. */
function isAddress(value: string): boolean {
  const at = value.indexOf("@");
  return at > 0 && at < value.length - 1 && !/\s/.test(value);
}

interface Media {
  description: string | null;
  image: string | null;
  enclosures: Enclosure[];
}

/** Media RSS on an item, directly or in `media:group` (YouTube). */
function mediaOf(item: XmlElement, base: string): Media {
  const scopes = [item, ...children(item, "media:group")];
  const all = (tag: string) => scopes.flatMap((scope) => children(scope, tag));
  const description = all("media:description")
    .map((d) => tidy(text(d) ?? ""))
    .find((d) => d);
  const contents = all("media:content").filter((c) => attr(c, "url"));
  const isImage = (c: XmlElement) =>
    attr(c, "medium") === "image" || (attr(c, "type") ?? "").startsWith("image/");
  const thumbnail = all("media:thumbnail")
    .map((t) => absolute(attr(t, "url"), base))
    .find((u) => u);
  const pictured = contents.filter(isImage).map((c) => absolute(attr(c, "url"), base));
  return {
    description: description ? decodeLeftovers(description) : null,
    image: pictured.find((u) => u) ?? thumbnail ?? null,
    enclosures: contents.map((c) => enclosure(c, "url", base)),
  };
}

function enclosure(element: XmlElement, attribute: string, base: string): Enclosure {
  const length = Number(attr(element, "length") ?? attr(element, "fileSize"));
  return {
    url: absolute(attr(element, attribute), base) ?? "",
    type: attr(element, "type")?.trim().toLowerCase() || null,
    length: Number.isFinite(length) && length > 0 ? length : null,
  };
}

/** Enclosures with an address, each address once. */
function unique(enclosures: Enclosure[]): Enclosure[] {
  const seen = new Set<string>();
  return enclosures.filter((e) => e.url && !seen.has(e.url) && seen.add(e.url));
}

function imageEnclosure(enclosures: Enclosure[]): string | null {
  return enclosures.find((e) => e.url && e.type?.startsWith("image/"))?.url ?? null;
}

/**
 * A feed's HTML as a string to convert. HTML escaped twice (`&amp;lt;p&amp;gt;`) reads as text
 * holding escaped tags after the first decoding, so it is decoded once more. Relative addresses
 * are resolved against `base`.
 */
function markup(value: string | null, base: string): string | null {
  if (!value?.trim()) return null;
  let html = value.trim();
  if (isEscaped(html)) html = decodeHTML(html);
  // Text without a tag is plain text: its line breaks are its paragraphs.
  if (!/<[a-z!/]/i.test(html)) {
    const plain = tidy(decodeHTML(html));
    return plain ? textToHtml(plain) : null;
  }
  if (!htmlToText(html) && !/<(?:img|video|audio|iframe|picture)\b/i.test(html)) return null;
  return resolveAddresses(html, base);
}

/** Whether a text holds no tag but one written with entities (`&lt;p&gt;`). */
function isEscaped(text: string): boolean {
  if (/<[a-z!/]/i.test(text)) return false;
  const open = text.search(/&lt;\/?[a-z]/i);
  return open >= 0 && /&gt;/i.test(text.slice(open));
}

const ADDRESS_ATTRIBUTE = /(\s(?:href|src|poster|cite)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;

/** Makes `href`, `src`, `poster` and `cite` absolute in every tag (text in code is left alone). */
function resolveAddresses(html: string, base: string): string {
  return html.replace(/<[a-z][^<>]*>/gi, (tag) =>
    tag.replace(ADDRESS_ATTRIBUTE, (whole, start: string, double?: string, single?: string) => {
      const value = (double ?? single ?? "").trim();
      // Absolute addresses, fragments and other schemes stay as written.
      if (!value || value.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(value)) return whole;
      try {
        const url = new URL(decodeHTML(value), base).href.replace(/"/g, "%22");
        return `${start}"${url.replace(/&/g, "&amp;")}"`;
      } catch {
        return whole;
      }
    }),
  );
}

function parseAtom(root: XmlElement, address: string): Feed {
  const base = absolute(attr(root, "xml:base"), address) ?? address;
  const feedAuthor = atomAuthor(root);
  return {
    format: "atom",
    title: oneLine(atomText(child(root, "title"))),
    siteUrl: atomLink(root, base),
    icon:
      absolute(text(child(root, "icon"))?.trim(), base) ??
      absolute(text(child(root, "logo"))?.trim(), base),
    items: children(root, "entry").map((entry) => {
      const entryBase = absolute(attr(entry, "xml:base"), base) ?? base;
      const id = text(child(entry, "id"))?.trim() || null;
      const url = atomLink(entry, entryBase) ?? webAddress(id, entryBase);
      const media = mediaOf(entry, entryBase);
      const contentElement = child(entry, "content");
      const summaryElement = child(entry, "summary");
      const content =
        contentElement && attr(contentElement, "src") ? null : atomText(contentElement);
      const summary = atomText(summaryElement) ?? media.description;
      // Addresses in content resolve against its own xml:base, then the entry's link.
      const htmlBase = (element: XmlElement) =>
        absolute(attr(element, "xml:base"), entryBase) ??
        (attr(entry, "xml:base") ? entryBase : (url ?? entryBase));
      const fullHtml =
        contentElement && !attr(contentElement, "src")
          ? atomHtml(contentElement, htmlBase(contentElement))
          : null;
      const html =
        fullHtml ??
        (summaryElement ? atomHtml(summaryElement, htmlBase(summaryElement)) : null) ??
        (summary ? textToHtml(summary) : null);
      const enclosures = [
        ...children(entry, "link")
          .filter((l) => attr(l, "rel") === "enclosure")
          .map((l) => enclosure(l, "href", entryBase)),
        ...media.enclosures,
      ];
      const updated = parseDate(text(child(entry, "updated")));
      return {
        id,
        url,
        title: oneLine(atomText(child(entry, "title"))),
        author:
          atomAuthor(entry) ??
          authors(children(entry, "dc:creator").map(text)) ??
          authors([text(child(entry, "itunes:author"))]) ??
          feedAuthor,
        published: parseDate(text(child(entry, "published"))) ?? updated,
        updated,
        summary,
        content,
        html,
        fullContent: Boolean(fullHtml),
        image: media.image ?? imageEnclosure(enclosures),
        enclosures: unique(enclosures),
        kind: "full",
      };
    }),
  };
}

/** An Atom text construct as HTML: `xhtml` is serialised without its wrapping `div`. */
function atomHtml(element: XmlElement, base: string): string | null {
  const type = attr(element, "type")?.toLowerCase() ?? "text";
  if (type === "xhtml") {
    const kids = [...element.children];
    const inner =
      kids.length === 1 && kids[0] && name(kids[0]).replace(/^xhtml:/, "") === "div"
        ? kids[0].innerHTML
        : element.innerHTML;
    return markup(inner.replace(/<(\/?)xhtml:/g, "<$1"), base);
  }
  if (type === "text" || type === "text/plain") {
    const plain = tidy(decodeLeftovers(text(element) ?? ""));
    return plain ? textToHtml(plain) : null;
  }
  return markup(wholeBlocks(text(element)), base);
}

/** An Atom text construct as plain text: `html` content is markup to strip, `xhtml` is elements. */
function atomText(element: XmlElement | null): string | null {
  if (!element) return null;
  const type = element.getAttribute("type")?.toLowerCase() ?? "text";
  const value =
    type === "xhtml" || type === "text" || type === "text/plain"
      ? decodeLeftovers(text(element) ?? "")
      : htmlToText(decodeLeftovers(bounded(text(element)) ?? ""));
  return tidy(value) || null;
}

function atomAuthor(element: XmlElement): string | null {
  return authors(children(element, "author").map((a) => text(child(a, "name"))));
}

/** The alternate (page) link of an Atom feed or entry. */
function atomLink(element: XmlElement, base: string): string | null {
  const links = children(element, "link");
  const alternate =
    links.find((l) => (attr(l, "rel") ?? "alternate") === "alternate" && isHtml(l)) ??
    links.find((l) => (attr(l, "rel") ?? "alternate") === "alternate");
  return absolute(attr(alternate ?? null, "href"), base);
}

function isHtml(link: XmlElement): boolean {
  const type = attr(link, "type");
  return !type || type.includes("html");
}

interface JsonFeedItem {
  id?: unknown;
  url?: unknown;
  external_url?: unknown;
  title?: unknown;
  content_html?: unknown;
  content_text?: unknown;
  summary?: unknown;
  date_published?: unknown;
  date_modified?: unknown;
  image?: unknown;
  banner_image?: unknown;
  attachments?: unknown;
  author?: { name?: unknown };
  authors?: { name?: unknown }[];
}

function parseJsonFeed(body: string, address: string): Feed {
  let feed: {
    version?: unknown;
    title?: unknown;
    home_page_url?: unknown;
    icon?: unknown;
    favicon?: unknown;
    items?: unknown;
    author?: { name?: unknown };
    authors?: { name?: unknown }[];
  };
  try {
    feed = JSON.parse(body);
  } catch {
    throw new SourceError("the feed is not valid JSON");
  }
  if (typeof feed !== "object" || feed === null || !Array.isArray(feed.items))
    throw new SourceError("the address did not return a feed");
  const feedAuthor = jsonAuthor(feed);
  return {
    format: "json",
    title: oneLine(str(feed.title)),
    siteUrl: absolute(str(feed.home_page_url), address),
    icon: absolute(str(feed.favicon), address) ?? absolute(str(feed.icon), address),
    items: (feed.items as unknown[])
      .filter((item): item is JsonFeedItem => typeof item === "object" && item !== null)
      .map((item) => {
        const html = wholeBlocks(str(item.content_html));
        const plain = bounded(str(item.content_text));
        const id =
          typeof item.id === "number" ? String(item.id) : (str(item.id)?.trim() ?? null) || null;
        const url = absolute(str(item.url), address) ?? absolute(str(item.external_url), address);
        const summary = str(item.summary)?.trim() || null;
        const htmlText = (html ? htmlToText(html) : null) || null;
        const plainText = plain?.trim() || null;
        const content = htmlText ?? plainText;
        // An entry of pictures alone (a comic, a photo) has HTML but no text, and is still whole;
        // HTML with no text beside a summary or the entry's text (a tracking pixel, an icon) is
        // not: the text is it.
        const fullHtml =
          html && (htmlText || (!summary && !plainText)) ? markup(html, url ?? address) : null;
        const enclosures = (Array.isArray(item.attachments) ? item.attachments : [])
          .filter((a): a is Record<string, unknown> => typeof a === "object" && a !== null)
          .map((a) => {
            const length = Number(a.size_in_bytes);
            return {
              url: absolute(str(a.url), address) ?? "",
              type: str(a.mime_type)?.trim().toLowerCase() || null,
              length: Number.isFinite(length) && length > 0 ? length : null,
            };
          });
        const updated = parseDate(str(item.date_modified));
        return {
          id,
          url,
          title: oneLine(str(item.title)),
          author: jsonAuthor(item) ?? feedAuthor,
          published: parseDate(str(item.date_published)) ?? updated,
          updated,
          summary,
          content,
          html: fullHtml ?? (content ? textToHtml(content) : summary ? textToHtml(summary) : null),
          fullContent: Boolean(fullHtml ?? content),
          image:
            absolute(str(item.image), address) ??
            absolute(str(item.banner_image), address) ??
            imageEnclosure(enclosures),
          enclosures: unique(enclosures),
          kind: "full" as const,
        };
      }),
  };
}

function jsonAuthor(value: { author?: { name?: unknown }; authors?: { name?: unknown }[] }) {
  const authors = Array.isArray(value.authors) ? value.authors : [];
  const names = authors.map((a) => oneLine(str(a?.name))).filter((n): n is string => n !== null);
  return names.length ? names.join(", ") : oneLine(str(value.author?.name));
}

/** The feeds a web page names in `<link rel="alternate">`, most specific type first. */
function feedLinks(markup: string, address: string): string[] {
  return namedFeeds(pageDocument(markup), address);
}

/** A web page's document. */
export function pageDocument(markup: string): XmlDocument {
  return (parseHTML(markup) as unknown as { document: XmlDocument }).document;
}

/** The feeds a page's document names. */
export function namedFeeds(document: XmlDocument, address: string): string[] {
  const found = new Set<string>();
  for (const link of document.querySelectorAll("link[rel][href]")) {
    const rel = (link.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
    const type = (link.getAttribute("type") ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
    if (!rel.includes("alternate") || !FEED_LINK_TYPES.has(type)) continue;
    const url = absolute(link.getAttribute("href"), address);
    if (url) found.add(url);
  }
  return [...found];
}

/** Day and month names a date may carry in other languages or abbreviations. */
const MONTHS: Record<string, string> = {
  sept: "Sep",
  june: "Jun",
  july: "Jul",
};

/**
 * Dates as feeds write them: RFC 822 (with or without a weekday, two-digit years, zone names),
 * ISO 8601 (with or without a zone or seconds), and a few common slips. Null when unreadable.
 */
export function parseDate(value: string | null | undefined): number | null {
  if (!value) return null;
  let date = value.trim().replace(/\s+/g, " ");
  if (!date) return null;
  // ISO 8601 without a zone is read as UTC, not local time.
  if (/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(date))
    date = date.length === 10 ? `${date}T00:00:00Z` : `${date.replace(" ", "T")}Z`;
  else {
    date = date
      .replace(/^[A-Za-z]+,\s*/, "") // the weekday, in any language or spelling
      .replace(/\b(Sept|June|July)\b/gi, (m) => MONTHS[m.toLowerCase()] ?? m)
      .replace(/\bUT\b/, "GMT")
      .replace(/^(\d{1,2} [A-Za-z]{3} )(\d{2})( )/, (_m, a: string, y: string, b: string) => {
        const year = Number(y);
        return `${a}${year < 50 ? 2000 + year : 1900 + year}${b}`;
      });
  }
  const parsed = Date.parse(date);
  if (Number.isNaN(parsed)) return null;
  // Years before the web, or far in the future, are mistakes.
  const year = new Date(parsed).getUTCFullYear();
  return year < 1990 || year > 2200 ? null : parsed;
}

function absolute(value: string | null | undefined, base: string): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed, base);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** A guid or id that is itself a web address. */
function webAddress(value: string | null, base: string): string | null {
  return value && /^https?:\/\//i.test(value) ? absolute(value, base) : null;
}

function name(element: XmlElement): string {
  const tag = element.tagName.toLowerCase();
  return tag.startsWith("atom:") ? tag.slice(5) : tag;
}

function children(element: XmlElement | null, tag: string): XmlElement[] {
  if (!element) return [];
  const wanted = tag.toLowerCase();
  return [...element.children].filter((c) => name(c) === wanted);
}

function descendants(element: XmlElement, tag: string): XmlElement[] {
  const wanted = tag.toLowerCase();
  return [...element.querySelectorAll("*")].filter((c) => name(c) === wanted);
}

function child(element: XmlElement | null, tag: string): XmlElement | null {
  return children(element, tag)[0] ?? null;
}

function first(doc: XmlDocument, tag: string): XmlElement | null {
  return doc.getElementsByTagName(tag)[0] ?? null;
}

/**
 * An element's text. In a feed whose entries are not closed, each one lies inside the one before
 * it: a field's text ends where the next entry begins, or every entry would be read once for each
 * entry ahead of it.
 */
function text(element: XmlElement | null): string | null {
  if (!element) return null;
  let read = "";
  const ahead: XmlNode[] = [...element.childNodes].reverse();
  for (let node = ahead.pop(); node; node = ahead.pop()) {
    if (node.nodeType === TEXT || node.nodeType === CDATA) read += node.textContent ?? "";
    else if (node.nodeType === ELEMENT) {
      if (/^(?:item|(?:atom:)?entry)$/i.test(node.tagName ?? "")) break;
      for (const inside of [...(node.childNodes ?? [])].reverse()) ahead.push(inside);
    }
  }
  return read;
}

/** An entry's words, cut to what is read of one before any of it is. */
function bounded(value: string | null): string | null {
  return value && value.length > HTML_CHARS
    ? (boundHtml(value) ?? value.slice(0, HTML_CHARS))
    : value;
}

/**
 * An entry's markup, cut after a whole block; null when it is too long and no block ends in it.
 * Markup written with entities is decoded first, or no block would be seen to end.
 */
function wholeBlocks(value: string | null): string | null {
  if (!value || value.length <= HTML_CHARS) return value;
  return boundHtml(isEscaped(value) ? decodeHTML(value) : value);
}

/**
 * An attribute's value with its entities decoded: the XML parser used here leaves `&amp;` in
 * attribute values as written.
 */
function attr(element: XmlElement | null, attribute: string): string | null {
  const value = element?.getAttribute(attribute);
  return value == null ? null : decodeHTML(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
