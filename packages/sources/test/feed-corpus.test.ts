/**
 * The feed corpus (docs/feed-corpus.md): real feeds saved in feed-corpus/, each with the result a
 * reader must get from it. A feed in feed-corpus/baseline.json must keep passing; a feed in
 * feed-corpus/pending.json is one the parser does not read correctly yet, with the first thing
 * that is wrong, and the test fails when such a feed passes, so that list only shrinks.
 *
 *   FEED_CORPUS=report pnpm --filter @library/sources test feed-corpus   every mismatch
 *   FEED_CORPUS=write  pnpm --filter @library/sources test feed-corpus   rewrite both lists
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blockWords, feedBlocks } from "@library/extractor/server";
import { type Block, inlineText } from "@library/schema";
import { describe, expect, it } from "vitest";
import { decodeFeed, feedConnector, MAX_FEED_BYTES } from "../src/feed/connector";
import { parseFeed } from "../src/feed/parse";

const CORPUS = new URL("../../../feed-corpus/", import.meta.url).pathname;

interface ExpectedEntry {
  key: string | null;
  url: string | null;
  title: string | null;
  author: string | null;
  published: string | null;
  /** Words in the entry's content, and how it starts. */
  words: number;
  start?: string;
  /** The kinds of block the content holds, of those in `BLOCK_KINDS`. */
  blocks?: string[];
  /** How many files the entry attaches. */
  enclosures?: number;
  /** The entry's own label, in a feed labelled `mixed`. */
  content?: Label;
}

type Label = "full" | "excerpt" | "none";

interface Expected {
  format: string;
  title: string | null;
  siteUrl: string | null;
  content: Label | "mixed";
  entries: ExpectedEntry[];
}

/** The kinds of block `blocks` names: what the reader must be able to show. */
const BLOCK_KINDS = new Set(["code", "heading", "image", "list", "quote", "table"]);

/** The share of corpus entries the full, excerpt or none rule must class like their label. */
const RULE_TARGET = 0.9;

/** The kinds of block in a list of blocks, nested ones included. */
function kinds(blocks: Block[], found = new Set<string>()): Set<string> {
  for (const block of blocks) {
    if (BLOCK_KINDS.has(block.type)) found.add(block.type);
    if (block.type === "quote") kinds(block.blocks, found);
    if (block.type === "list") for (const item of block.items) kinds(item, found);
  }
  return found;
}

/**
 * Whether two word counts agree. The expected counts come from a reference parser's text, which
 * splits words a little differently (alt text, code, punctuation between tags), so a small
 * difference is allowed.
 */
function wordsAgree(got: number, want: number): boolean {
  return Math.abs(got - want) <= Math.max(WORDS_SLACK, want * WORDS_SHARE);
}
const WORDS_SLACK = 5;
const WORDS_SHARE = 0.1;

/** Words in blocks, captions included, as the reference parser counted them. */
function words(blocks: Block[]): number {
  let captions = 0;
  const walk = (list: Block[]) => {
    for (const block of list) {
      if (
        (block.type === "image" || block.type === "video" || block.type === "audio") &&
        block.caption
      )
        captions += inlineText(block.caption).split(/\s+/).filter(Boolean).length;
      if (block.type === "quote") walk(block.blocks);
      if (block.type === "list") for (const item of block.items) walk(item);
    }
  };
  walk(blocks);
  return blockWords(blocks) + captions;
}

/** Every entry's label and the rule's class for it, for the rule's score. */
const classed: { slug: string; entry: number; label: Label; got: string }[] = [];

const slugs = readdirSync(CORPUS)
  .filter((name) => statSync(join(CORPUS, name)).isDirectory())
  .sort();

function json<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** An address as `URL` writes it, so "https://example.com" and "https://example.com/" are one. */
function address(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).href;
  } catch {
    return value;
  }
}

/** Letters and digits only: how text starts, whatever the spacing and punctuation. */
function letters(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** Everything in which the parser's reading of a feed differs from its expected.json. */
function mismatches(slug: string): string[] {
  const dir = join(CORPUS, slug);
  const meta = json<{ url: string; finalUrl?: string; headers: Record<string, string> }>(
    join(dir, "meta.json"),
  );
  const expected = json<Expected>(join(dir, "expected.json"));
  const file = existsSync(join(dir, "source.json")) ? "source.json" : "source.xml";
  const bytes = readFileSync(join(dir, file));
  const body = decodeFeed(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    meta.headers["content-type"] ?? null,
  );
  const location = meta.finalUrl ?? meta.url;
  let feed: ReturnType<typeof parseFeed>;
  try {
    feed = parseFeed(body, location);
  } catch (error) {
    return [`not parsed: ${(error as Error).message}`];
  }
  if (feed.format === "html") return ["read as a web page"];
  const wrong: string[] = [];
  const check = (what: string, got: unknown, want: unknown) => {
    if (got !== want)
      wrong.push(`${what}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
  };
  check("format", feed.format, expected.format);
  check("title", feed.title, expected.title);
  check("siteUrl", address(feed.siteUrl), address(expected.siteUrl));
  check("entries", feed.items.length, expected.entries.length);
  const state = { address: location, settings: {}, cursor: null };
  expected.entries.forEach((want, i) => {
    const item = feed.items[i];
    if (!item) return;
    const at = `entry ${i + 1}`;
    check(`${at} url`, address(item.url), address(want.url));
    check(`${at} title`, item.title, want.title);
    check(`${at} author`, item.author, want.author);
    check(
      `${at} published`,
      item.published === null
        ? null
        : new Date(item.published).toISOString().replace(/\.\d+Z$/, "Z"),
      want.published,
    );
    // The key is the feed's own id, else the entry's address.
    const draft = feedConnector.map(item, state);
    check(`${at} key`, draft?.key, want.key ?? want.url);
    const text = letters(item.content ?? item.summary);
    const start = letters(want.start).slice(0, 40);
    if (start && !text.startsWith(start)) check(`${at} start`, text.slice(0, 40), start);
    // The content as the reader gets it: blocks made from the entry's HTML.
    const blocks = item.html ? feedBlocks(item.html, item.url ?? location) : [];
    const counted = words(blocks);
    if (!wordsAgree(counted, want.words)) check(`${at} words`, counted, want.words);
    check(
      `${at} blocks`,
      [...kinds(blocks)].sort().join(","),
      [...(want.blocks ?? [])].sort().join(","),
    );
    check(`${at} enclosures`, item.enclosures.length, want.enclosures ?? 0);
    const label = want.content ?? (expected.content === "mixed" ? null : expected.content);
    if (label) classed.push({ slug, entry: i + 1, label, got: item.kind });
  });
  return wrong;
}

/**
 * Feeds whose servers sent more than one check takes, as their meta.json says: the corpus keeps
 * the first entries of each, so this is where such a feed shows. What is behind the limit is left
 * (decision 1621).
 */
const OVER_BYTES = [
  "cloudflare-changelog",
  "danluu",
  "ploeh",
  "podcast-changelog",
  "podcast-syntax",
];
/** Feeds of more entries than one check takes: the rest comes with the next checks (#1152). */
const OVER_ENTRIES = [
  "arxiv-cs-lg-rss",
  "cloudflare-changelog",
  "figma-blog",
  "generated-paulgraham",
  "huggingface-blog",
  "nodejs-blog",
  "openai-news",
  "ploeh",
  "podcast-changelog",
  "podcast-syntax",
  "supabase-blog",
  "swyx",
];
/** `MAX_NEW_ENTRIES` in apps/api/src/periodicals.ts. */
const ENTRIES_A_CHECK = 200;

describe("feed corpus", () => {
  const results = new Map(slugs.map((slug) => [slug, mismatches(slug)]));
  const passing = slugs.filter((slug) => results.get(slug)?.length === 0);

  if (process.env.FEED_CORPUS === "report")
    for (const [slug, wrong] of results)
      if (wrong.length) console.log(`${slug}\n${wrong.map((w) => `  ${w}`).join("\n")}`);
  if (process.env.FEED_CORPUS === "report") {
    const wrong = classed.filter((c) => c.label !== c.got);
    const right = classed.length - wrong.length;
    console.log(`full, excerpt or none: ${right} of ${classed.length} like their label`);
    for (const c of wrong)
      console.log(`  ${c.slug} entry ${c.entry}: ${c.got}, labelled ${c.label}`);
  }
  if (process.env.FEED_CORPUS === "write") {
    const pending = Object.fromEntries(
      slugs.filter((s) => !passing.includes(s)).map((s) => [s, results.get(s)?.[0] ?? ""]),
    );
    writeFileSync(join(CORPUS, "baseline.json"), `${JSON.stringify(passing, null, 2)}\n`);
    writeFileSync(join(CORPUS, "pending.json"), `${JSON.stringify(pending, null, 2)}\n`);
  }

  const baseline = json<string[]>(join(CORPUS, "baseline.json"));
  const pending = json<Record<string, string>>(join(CORPUS, "pending.json"));

  it("has every feed in the baseline or the pending list, and in one only", () => {
    expect([...baseline, ...Object.keys(pending)].sort()).toEqual(slugs);
  });

  it("still reads every feed in the baseline", () => {
    const broken = baseline.filter((slug) => results.get(slug)?.length);
    expect(
      broken.map((slug) => `${slug}: ${results.get(slug)?.[0]}`),
      "these feeds passed before and fail now",
    ).toEqual([]);
  });

  it("classes at least 90% of the entries full, excerpt or none like their label", () => {
    const share = classed.filter((c) => c.label === c.got).length / classed.length;
    expect(classed.length).toBeGreaterThan(800);
    expect(share).toBeGreaterThanOrEqual(RULE_TARGET);
  });

  it("knows which feeds are larger than one check takes", () => {
    const sent = slugs.map((slug) => ({
      slug,
      ...json<{ bytesSent?: number; entriesSent?: number }>(join(CORPUS, slug, "meta.json")),
    }));
    expect(sent.filter((s) => (s.bytesSent ?? 0) > MAX_FEED_BYTES).map((s) => s.slug)).toEqual(
      OVER_BYTES,
    );
    expect(sent.filter((s) => (s.entriesSent ?? 0) > ENTRIES_A_CHECK).map((s) => s.slug)).toEqual(
      OVER_ENTRIES,
    );
  });

  it("lists as pending only feeds that fail", () => {
    expect(
      Object.keys(pending).filter((slug) => passing.includes(slug)),
      "these feeds pass now: move them from feed-corpus/pending.json to baseline.json",
    ).toEqual([]);
  });
});
