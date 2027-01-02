/**
 * Reads RSS (0.9x, 1.0 and 2.0), Atom and JSON Feed (1.0 and 1.1) into one shape. Feeds in the wild
 * are often malformed: undeclared HTML entities, unescaped ampersands, unclosed tags, a byte-order
 * mark or blank lines before the declaration, dates in a dozen formats. The XML parser used here
 * (`xml.ts`) recovers from all of those, and each field is read on its own, so one bad entry or
 * field never loses the rest.
 */

import { enclosureKind } from "@library/schema/enclosures";
import { decodeHTML } from "entities";
import type { ContentKind } from "../connector";
import { SourceError } from "../connector";
import { SOURCE_FAILURES } from "../failures";
import {
  boundHtml,
  decodeLeftovers,
  HTML_CHARS,
  htmlToText,
  oneLine,
  textToHtml,
  tidy,
  titleLine,
} from "../text";
import { parseDate } from "./dates";
import { classify } from "./kind";
import { pageLinks } from "./links";
import {
  childElements,
  elementsNamed,
  elementText,
  type FeedElement,
  innerHtml,
  readXml,
} from "./xml";

export { parseDate } from "./dates";

export type FeedFormat = "rss" | "rdf" | "atom" | "json";

/** A file an entry attaches: podcast audio, a video, an image. */
export interface Enclosure {
  url: string;
  type: string | null;
  /** Bytes, when the feed gives a positive number. */
  length: number | null;
  /** How long an episode plays, in seconds, when the feed says. */
  duration?: number;
  /** The address of an episode's finished transcript, when the feed names one. */
  transcript?: string;
}

/** One entry as the feed gives it, before mapping. `summary` and `content` are plain text. */
export interface FeedItem {
  /** The guid, Atom id or JSON Feed id. */
  id: string | null;
  url: string | null;
  /**
   * Where the entry is when it has no `url` of its own: an id that is a web address, the first
   * file it attaches, or the feed's site.
   */
  elsewhere: string | null;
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
  title: string | null;
  /** The site's own feeds, and apart from them those of its comments. */
  feeds: string[];
  comments: string[];
}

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
  if (start < 0) throw new SourceError(SOURCE_FAILURES.page);
  const markup = text.slice(start);
  if (isWebPage(markup)) {
    const { title, feeds, comments } = pageLinks(markup, address);
    return { format: "html", title, feeds, comments };
  }
  return parseXmlFeed(markup, address);
}

/** Whether a body is a web page rather than a feed. */
export function isWebPage(body: string): boolean {
  const head = body.trimStart().slice(0, 2000).toLowerCase();
  return /<!doctype html|<html[\s>]/.test(head) && !/<(rss|feed|rdf:rdf)[\s>]/.test(head);
}

function parseXmlFeed(markup: string, address: string): Feed {
  const root = rootOf(readXml(markup));
  if (!root) throw new SourceError(SOURCE_FAILURES.page);
  if (root.name === "feed") return parseAtom(root, address);
  const channel = child(root, "channel") ?? root;
  const siteUrl = rssLink(channel, address);
  const base = siteUrl ?? address;
  // Items anywhere under the root: RSS 1.0 puts them next to the channel, and an unclosed
  // <item> makes the next one its child.
  const items = elementsNamed(root, "item");
  const image = child(channel, "image") ?? child(root, "image");
  return {
    format: root.name === "rss" ? "rss" : "rdf",
    title: oneLine(text(child(channel, "title"))),
    siteUrl,
    icon:
      absolute(text(child(image, "url")), base) ??
      absolute(attr(child(channel, "itunes:image"), "href"), base),
    items: items.map((item) => rssItem(item, base)),
  };
}

const ROOTS = new Set(["rss", "rdf:rdf", "rdf", "feed"]);

/** The feed's own element: the first that is one, however much was written before it. */
function rootOf(top: FeedElement): FeedElement | null {
  const ahead = [top];
  for (let next = ahead.pop(); next; next = ahead.pop()) {
    if (ROOTS.has(next.name)) return next;
    ahead.push(...childElements(next).reverse());
  }
  return null;
}

function rssItem(item: FeedElement, base: string): FeedItem {
  const guid = child(item, "guid");
  const guidText = text(guid)?.trim() || null;
  const permalink = attr(guid, "isPermaLink")?.toLowerCase() !== "false";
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
  const enclosures = unique([
    ...children(item, "enclosure").map((e) => enclosure(e, "url", base)),
    ...media.enclosures,
  ]);
  episodeFacts(item, enclosures, base);
  return {
    id: guidText ?? attr(item, "rdf:about") ?? null,
    url,
    elsewhere: elsewhere(guidText, enclosures, base),
    title: titleLine(text(child(item, "title"))),
    author:
      authors(children(item, "dc:creator").map(text)) ??
      authors(children(item, "author").map(text)) ??
      authors([text(child(item, "itunes:author"))]),
    published: parseDate(
      text(child(item, "pubdate")) ??
        text(child(item, "dc:date")) ??
        text(child(item, "published")) ??
        text(child(item, "updated")),
    ),
    updated: parseDate(text(child(item, "dcterms:modified")) ?? text(child(item, "updated"))),
    summary,
    content,
    html,
    fullContent: Boolean(fullHtml),
    image:
      media.image ??
      imageEnclosure(enclosures) ??
      absolute(attr(child(item, "itunes:image"), "href"), base),
    enclosures,
    kind: "full",
  };
}

/** Where an entry without a link is: its id, its first file, or the site it is from. */
function elsewhere(id: string | null, enclosures: Enclosure[], site: string): string | null {
  return webAddress(id, site) ?? enclosures[0]?.url ?? absolute(site, site);
}

/** Transcripts that say when each thing was said come first. */
const TRANSCRIPTS = [/vtt/i, /srt|subrip/i];

/** What a podcast's feed says of its episode goes with the recording. */
function episodeFacts(item: FeedElement, enclosures: Enclosure[], base: string): void {
  const recording = enclosures.find((e) => /^(?:audio|video)$/.test(enclosureKind(e)));
  if (!recording) return;
  const seconds = duration(text(child(item, "itunes:duration")));
  if (seconds) recording.duration = seconds;
  const named = children(item, "podcast:transcript");
  const timed = TRANSCRIPTS.map((format) =>
    named.find((t) => format.test(attr(t, "type") ?? "") || format.test(attr(t, "url") ?? "")),
  ).find((t) => t);
  const transcript = absolute(attr(timed ?? null, "url"), base);
  if (transcript) recording.transcript = transcript;
}

/** "3723", "62:03" or "1:02:03" in seconds. */
function duration(value: string | null): number | null {
  const parts = value?.trim().split(":") ?? [];
  if (!parts.length || parts.length > 3 || !parts.every((p) => /^\d{1,6}(?:\.\d+)?$/.test(p)))
    return null;
  const seconds = Math.round(parts.reduce((sum, part) => sum * 60 + Number(part), 0));
  return seconds > 0 && seconds < 7 * 24 * 3600 ? seconds : null;
}

/**
 * An RSS `<link>`: its text, or the `href` of an `<atom:link>` (which reads as `link` here) when
 * the feed has only that. A channel's `rel="self"` link is the feed, not the site.
 */
function rssLink(element: FeedElement, base: string): string | null {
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
function mediaOf(item: FeedElement, base: string): Media {
  const scopes = [item, ...children(item, "media:group")];
  const all = (tag: string) => scopes.flatMap((scope) => children(scope, tag));
  const description = all("media:description")
    .map((d) => tidy(text(d) ?? ""))
    .find((d) => d);
  const contents = all("media:content").filter((c) => attr(c, "url"));
  const isImage = (c: FeedElement) =>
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

function enclosure(element: FeedElement, attribute: string, base: string): Enclosure {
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
  return enclosures.find((e) => e.url && enclosureKind(e) === "image")?.url ?? null;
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

function parseAtom(root: FeedElement, address: string): Feed {
  const base = absolute(attr(root, "xml:base"), address) ?? address;
  const feedAuthor = atomAuthor(root);
  const siteUrl = atomLink(root, base);
  return {
    format: "atom",
    title: oneLine(atomText(child(root, "title"))),
    siteUrl,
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
      const htmlBase = (element: FeedElement) =>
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
      const enclosures = unique([
        ...children(entry, "link")
          .filter((l) => attr(l, "rel") === "enclosure")
          .map((l) => enclosure(l, "href", entryBase)),
        ...media.enclosures,
      ]);
      episodeFacts(entry, enclosures, entryBase);
      // `modified` and `issued` are what Atom 0.3 called them.
      const updated = parseDate(text(child(entry, "updated")) ?? text(child(entry, "modified")));
      return {
        id,
        url,
        elsewhere: elsewhere(id, enclosures, siteUrl ?? entryBase),
        title: oneLine(atomText(child(entry, "title"))),
        author:
          atomAuthor(entry) ??
          authors(children(entry, "dc:creator").map(text)) ??
          authors([text(child(entry, "itunes:author"))]) ??
          feedAuthor,
        published:
          parseDate(text(child(entry, "published")) ?? text(child(entry, "issued"))) ?? updated,
        updated,
        summary,
        content,
        html,
        fullContent: Boolean(fullHtml),
        image:
          media.image ??
          imageEnclosure(enclosures) ??
          absolute(attr(child(entry, "itunes:image"), "href"), entryBase),
        enclosures,
        kind: "full",
      };
    }),
  };
}

/** An Atom text construct as HTML: `xhtml` is serialised without its wrapping `div`. */
function atomHtml(element: FeedElement, base: string): string | null {
  const type = attr(element, "type")?.toLowerCase() ?? "text";
  if (type === "xhtml") {
    const kids = childElements(element);
    const only = kids.length === 1 && kids[0]?.name === "div" ? kids[0] : element;
    return markup(wholeBlocks(innerHtml(only, HTML_CHARS + 1)), base);
  }
  if (type === "text" || type === "text/plain") {
    const plain = tidy(decodeLeftovers(text(element) ?? ""));
    return plain ? textToHtml(plain) : null;
  }
  return markup(wholeBlocks(text(element)), base);
}

/** An Atom text construct as plain text: `html` content is markup to strip, `xhtml` is elements. */
function atomText(element: FeedElement | null): string | null {
  if (!element) return null;
  const type = attr(element, "type")?.toLowerCase() ?? "text";
  const value =
    type === "xhtml" || type === "text" || type === "text/plain"
      ? decodeLeftovers(text(element) ?? "")
      : htmlToText(decodeLeftovers(bounded(text(element)) ?? ""));
  return tidy(value) || null;
}

function atomAuthor(element: FeedElement): string | null {
  return authors(children(element, "author").map((a) => text(child(a, "name"))));
}

/** The alternate (page) link of an Atom feed or entry. */
function atomLink(element: FeedElement, base: string): string | null {
  const links = children(element, "link");
  const alternate =
    links.find((l) => (attr(l, "rel") ?? "alternate") === "alternate" && isHtml(l)) ??
    links.find((l) => (attr(l, "rel") ?? "alternate") === "alternate");
  return absolute(attr(alternate ?? null, "href"), base);
}

function isHtml(link: FeedElement): boolean {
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
    throw new SourceError(SOURCE_FAILURES.damaged);
  }
  if (typeof feed !== "object" || feed === null || !Array.isArray(feed.items))
    throw new SourceError(SOURCE_FAILURES.page);
  const feedAuthor = jsonAuthor(feed);
  const siteUrl = absolute(str(feed.home_page_url), address);
  return {
    format: "json",
    title: oneLine(str(feed.title)),
    siteUrl,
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
            const seconds = duration(
              typeof a.duration_in_seconds === "number" ? String(a.duration_in_seconds) : null,
            );
            return {
              url: absolute(str(a.url), address) ?? "",
              type: str(a.mime_type)?.trim().toLowerCase() || null,
              length: Number.isFinite(length) && length > 0 ? length : null,
              ...(seconds ? { duration: seconds } : {}),
            };
          });
        const files = unique(enclosures);
        const updated = parseDate(str(item.date_modified));
        return {
          id,
          url,
          elsewhere: elsewhere(id, files, siteUrl ?? address),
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
            imageEnclosure(files),
          enclosures: files,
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

function children(element: FeedElement | null, tag: string): FeedElement[] {
  return element ? childElements(element).filter((c) => c.name === tag) : [];
}

function child(element: FeedElement | null, tag: string): FeedElement | null {
  return (
    (element?.content.find((c) => typeof c !== "string" && c.name === tag) as
      | FeedElement
      | undefined) ?? null
  );
}

function text(element: FeedElement | null): string | null {
  return element ? elementText(element) : null;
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

function attr(element: FeedElement | null, attribute: string): string | null {
  const value = element?.attributes[attribute];
  return value == null ? null : decodeLeftovers(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
