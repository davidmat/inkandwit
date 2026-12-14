/**
 * Captures the feeds listed in feed-corpus/capture.txt that have no source file yet
 * (docs/feed-corpus.md, "Adding a feed"). Each feed is fetched once, the way the feed connector
 * fetches it, and saved as the server sent it, byte for byte (signed tokens and e-mail addresses aside, see
 * `scrub`), with the response headers a reader depends on. A long feed is cut to its first entries so the corpus stays small: the cut is made
 * in the bytes, after an entry's closing tag, so everything kept is still exactly what was sent.
 * Feeds that fail are skipped and reported. expected.json is written afterwards.
 *
 *   node scripts/capture-feeds.ts [slug ...]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkAddress, checkSlug, fetchPublic } from "./capture-rules.ts";

const CORPUS = new URL("../feed-corpus/", import.meta.url).pathname;
/** Entries kept from one feed, and fewer when they are still too large together. */
export const KEEP_ENTRIES = 8;
export const FEWER_ENTRIES = 3;
export const MAX_BYTES = 400_000;
const USER_AGENT = "Mozilla/5.0 (compatible; LibraryBot/1.0; feed reader)";
const ACCEPT =
  "application/feed+json, application/atom+xml, application/rss+xml, application/rdf+xml;q=0.9, application/xml;q=0.9, text/xml;q=0.9, application/json;q=0.8, text/html;q=0.5, */*;q=0.1";
const HEADERS = ["content-type", "etag", "last-modified", "cache-control"];

export interface FeedToCapture {
  slug: string;
  category: string;
  url: string;
}

/** The capture list: `<slug> <category> <url>` lines, as in corpus/capture.txt. */
export function parseFeedList(text: string): FeedToCapture[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [slug, category, url] = line.split(/\s+/);
      if (!slug || !category || !url) throw new Error(`bad capture line: ${line}`);
      return { slug: checkSlug(slug), category, url: checkAddress(url).href };
    });
}

export interface Trimmed {
  body: Buffer;
  /** Entries the server sent, and how many were kept. */
  entries: number;
  kept: number;
}

/**
 * Cuts an XML feed after its first `keep` entries. Works on the bytes as Latin-1, which maps
 * every byte to one character, so the kept part is unchanged whatever the feed's encoding.
 * Everything after the last entry (the closing tags) is kept as it was.
 */
export function trimXml(bytes: Buffer, keep: number): Trimmed {
  const text = bytes.toString("latin1");
  const closing = [...text.matchAll(/<\/(?:[A-Za-z][\w.-]*:)?(?:item|entry)\s*>/g)];
  if (closing.length <= keep) return { body: bytes, entries: closing.length, kept: closing.length };
  const end = (match: RegExpMatchArray) => (match.index ?? 0) + match[0].length;
  const cut = end(closing[keep - 1] as RegExpMatchArray);
  const tail = end(closing.at(-1) as RegExpMatchArray);
  return {
    body: Buffer.from(text.slice(0, cut) + text.slice(tail), "latin1"),
    entries: closing.length,
    kept: keep,
  };
}

/** Cuts a JSON Feed to its first `keep` items. The document is written again, so only JSON feeds lose their exact bytes. */
export function trimJson(bytes: Buffer, keep: number): Trimmed {
  const feed = JSON.parse(bytes.toString("utf8").replace(/^﻿/, "")) as { items?: unknown[] };
  const items = Array.isArray(feed.items) ? feed.items : [];
  if (items.length <= keep) return { body: bytes, entries: items.length, kept: items.length };
  feed.items = items.slice(0, keep);
  return {
    body: Buffer.from(`${JSON.stringify(feed, null, 2)}\n`),
    entries: items.length,
    kept: keep,
  };
}

const TOKEN = /eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}/g;
const ADDRESS = /(?<![@\w.+-])[\w.+-]*[A-Za-z0-9_]@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g;
/** What looks like an address and is not: `banner@2x.webp`, `git@github.com:owner/repo`. */
const NOT_AN_ADDRESS = /^git@|@\dx\.|\.(?:png|jpe?g|gif|webp|avif|jxl|svg|mp[34]|css|js)$/i;
/** What an e-mail address is replaced by: still an address, so author formats keep their shape. */
export const PLACEHOLDER_ADDRESS = "address@example.com";

/**
 * The two changes made to a feed's bytes before it is saved (decision 445). Signed tokens (JWTs)
 * that publishers leave in links, such as a subscriber's gift link, become the word "scrubbed",
 * and every e-mail address becomes `address@example.com`: feeds name their authors, and people
 * quoted in them, by address, and the repository is public. A fediverse handle (`@name@host`) is
 * not an address and stays. Nothing else is changed.
 */
export function scrub(bytes: Buffer): Buffer {
  const text = bytes.toString("latin1");
  const clean = text
    .replace(TOKEN, "scrubbed")
    .replace(ADDRESS, (address) => (NOT_AN_ADDRESS.test(address) ? address : PLACEHOLDER_ADDRESS));
  return clean === text ? bytes : Buffer.from(clean, "latin1");
}

function isJson(bytes: Buffer): boolean {
  return bytes.subarray(0, 64).toString("utf8").replace(/^﻿/, "").trimStart().startsWith("{");
}

export function trim(bytes: Buffer): Trimmed & { json: boolean } {
  const json = isJson(bytes);
  const cut = (keep: number) => (json ? trimJson(bytes, keep) : trimXml(bytes, keep));
  const first = cut(KEEP_ENTRIES);
  return { ...(first.body.byteLength > MAX_BYTES ? cut(FEWER_ENTRIES) : first), json };
}

async function main() {
  const only = new Set(process.argv.slice(2));
  const feeds = parseFeedList(readFileSync(join(CORPUS, "capture.txt"), "utf8")).filter(
    (e) =>
      (only.size ? only.has(e.slug) : true) &&
      !existsSync(join(CORPUS, e.slug, "source.xml")) &&
      !existsSync(join(CORPUS, e.slug, "source.json")),
  );
  const failed: string[] = [];
  for (const feed of feeds) {
    try {
      const response = await fetchPublic(feed.url, {
        headers: { Accept: ACCEPT, "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(45_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = scrub(Buffer.from(await response.arrayBuffer()));
      const head = bytes.subarray(0, 2000).toString("latin1").toLowerCase();
      if (/<!doctype html|<html[\s>]/.test(head) && !/<(rss|feed|rdf:rdf)[\s>]/.test(head))
        throw new Error("a web page, not a feed");
      const { body, entries, kept, json } = trim(bytes);
      if (entries === 0) throw new Error("no entries");
      if (body.byteLength > MAX_BYTES * 2) throw new Error(`too large (${body.byteLength} bytes)`);
      const dir = join(CORPUS, feed.slug);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, json ? "source.json" : "source.xml"), body);
      const headers: Record<string, string> = {};
      for (const name of HEADERS) {
        const value = response.headers.get(name);
        if (value) headers[name] = value;
      }
      const meta = {
        url: feed.url,
        ...(response.url && response.url !== feed.url ? { finalUrl: response.url } : {}),
        capturedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
        category: feed.category,
        headers,
        bytesSent: bytes.byteLength,
        entriesSent: entries,
        entriesKept: kept,
        capturedWith: `fetch (Node, GitHub Actions) as "${USER_AGENT}"`,
      };
      writeFileSync(join(dir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
      console.log(
        `captured ${feed.slug} (${kept} of ${entries} entries, ${body.byteLength} bytes)`,
      );
    } catch (error) {
      const reason = (error as Error).message.split("\n")[0];
      failed.push(`${feed.slug}: ${reason}`);
      console.log(`skipped ${feed.slug}: ${reason}`);
    }
  }
  console.log(`\n${feeds.length - failed.length} captured, ${failed.length} skipped`);
  if (process.env.GITHUB_STEP_SUMMARY)
    writeFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Feed capture\n\n${feeds.length - failed.length} captured, ${failed.length} skipped\n\n${failed.map((f) => `- ${f}`).join("\n")}\n`,
      { flag: "a" },
    );
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
