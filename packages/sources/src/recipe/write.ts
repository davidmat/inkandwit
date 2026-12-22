/** Writes a feed made from a page, as Atom and as JSON Feed (decision 1014). */
import type { PageEntry } from "./recipe";

export interface WrittenFeed {
  /** The feed's own address, and with it its identity. */
  id: string;
  title: string;
  /** The page it is made from. */
  siteUrl: string;
  /** When an entry last came or changed. */
  updated: number;
  entries: (PageEntry & { published: number })[];
}

export function writeAtom(feed: WrittenFeed, self: string): string {
  const entries = feed.entries.map((entry) =>
    [
      "<entry>",
      `<id>${xml(entry.url)}</id>`,
      `<title>${xml(entry.title)}</title>`,
      `<link rel="alternate" type="text/html" href="${xml(entry.url)}"/>`,
      `<published>${iso(entry.published)}</published>`,
      `<updated>${iso(entry.published)}</updated>`,
      ...(entry.summary ? [`<summary>${xml(entry.summary)}</summary>`] : []),
      "</entry>",
    ].join("\n"),
  );
  return `${[
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `<id>${xml(feed.id)}</id>`,
    `<title>${xml(feed.title)}</title>`,
    `<link rel="self" type="application/atom+xml" href="${xml(self)}"/>`,
    `<link rel="alternate" type="text/html" href="${xml(feed.siteUrl)}"/>`,
    `<updated>${iso(feed.updated)}</updated>`,
    `<author><name>${xml(new URL(feed.siteUrl).hostname)}</name></author>`,
    ...entries,
    "</feed>",
  ].join("\n")}\n`;
}

export function writeJsonFeed(feed: WrittenFeed, self: string): string {
  return JSON.stringify({
    version: "https://jsonfeed.org/version/1.1",
    title: feed.title,
    home_page_url: feed.siteUrl,
    feed_url: self,
    items: feed.entries.map((entry) => ({
      id: entry.url,
      url: entry.url,
      title: entry.title,
      ...(entry.summary ? { summary: entry.summary } : {}),
      // JSON Feed wants one of its content fields in every item.
      content_text: entry.summary ?? entry.title,
      date_published: iso(entry.published),
    })),
  });
}

const iso = (at: number) => new Date(at).toISOString();

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

/** Text for XML: its five special characters escaped, and the control characters it forbids gone. */
function xml(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what XML 1.0 forbids.
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
      .replace(/[&<>"]/g, (c) => ESCAPES[c] as string)
  );
}
