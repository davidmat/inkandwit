import { type Block, type ExtractorInfo, type ItemType, inlineText } from "@library/schema";
import { Readability } from "@mozilla/readability";
import Defuddle from "defuddle";
import { codeLanguage, codeText, convertBlocks, htmlToBlocks, settlePlaces } from "./blocks";
import { parseDocument, parseFragment, prepareForExtraction } from "./dom";
import { withRoomForDrawings } from "./drawing";
import { markdownToBlocks } from "./markdown";
import { assessQuality, blockWords, isOnPage, MIN_WORDS, pageWords } from "./quality";
import { siteExtractors } from "./sites";
import { authorName, ensureTitle, shownTitle, siteNames, withoutSite } from "./title";

export { blockedText, botWall, isShortPage, visibleText } from "./blocked";
export { codeLanguage, codeText, htmlToBlocks } from "./blocks";
export { flattenShadowRoots, parseDocument, parseFragment } from "./dom";
export { withRoomForDrawings } from "./drawing";
export { EMBED_HOSTS } from "./embedded";
export { feedBlocks } from "./feed";
export { blocksToMarkdown, markdownToBlocks } from "./markdown";
export { assessQuality, blockWords } from "./quality";
export { siteExtractors } from "./sites";
export { postTitle } from "./sites/posts";
export type { SiteExtractor, SiteResult } from "./sites/types";
export {
  renderXCapture,
  type XArticle,
  type XMedia,
  type XPostData,
  type XRun,
  xSize,
  xVideoHtml,
} from "./sites/x";

/** Installed versions, recorded with every extraction. A test keeps them in step with package.json. */
export const DEFUDDLE_VERSION = "0.19.13";
export const READABILITY_VERSION = "0.6.0";
/** Version of the block conversion and model repair prompt in this package. */
export const EXTRACTOR_VERSION = "1";

export {
  type ExtractInput,
  type Extraction,
  type Repair,
  STAGES,
  type Stage,
  type StageOutcome,
} from "./types";

import { type ExtractInput, type Extraction, STAGES, type Stage, type StageOutcome } from "./types";

interface Candidate {
  blocks: Block[];
  title: string | null;
  type?: ItemType | undefined;
  author?: string | undefined;
  links?: { url: string; text: string }[] | undefined;
  published?: string | undefined;
  extractor: ExtractorInfo;
  quality: number;
}

/**
 * Runs the extraction chain: a site-specific extractor if one matches, then Defuddle, then
 * Readability if the result is thin, then model repair if both fail the quality check.
 */
export async function extract(input: ExtractInput): Promise<Extraction> {
  const url = new URL(input.url);
  const allowed = new Set(input.stages ?? STAGES);
  const trace: StageOutcome[] = [];
  // A file's bytes read as text are no page: nothing is read from them, and no model is asked.
  if (isFileBytes(input.html))
    return {
      blocks: [],
      title: null,
      author: null,
      published: null,
      language: null,
      type: null,
      extractor: { name: "none", version: EXTRACTOR_VERSION },
      quality: 0,
      trace: STAGES.map((stage) => ({ stage, outcome: "skipped" })),
    };
  let raw = parseDocument(input.html);
  // A page may leave its <html> out, and text has no element at all: both get one to be read in.
  if (raw.documentElement?.tagName.toUpperCase() !== "HTML") {
    const html = `<!doctype html><html><body>${input.html.replace(/^\s*<!doctype[^>]*>/i, "")}</body></html>`;
    input = { ...input, html };
    raw = parseDocument(html);
  }
  const words = pageWords(raw);
  // The address the page's own addresses are read against, where it names another than its own.
  const base = baseOf(raw, input.url);
  const site = siteExtractors.find((candidate) => candidate.matches(url));
  /** What the page says of itself. A content run of Defuddle answers it on the way. */
  let said: PageFacts | null = null;
  /** The page every generic extractor reads, parsed and prepared once. */
  let prepared: Document | null = null;
  const page = (): Document => {
    if (prepared) return prepared;
    // A site's extractor changes the page it reads.
    let document = site && allowed.has("site") ? parseDocument(input.html) : raw;
    try {
      prepareForExtraction(document, base);
    } catch {
      // One odd page must not stop the extractors, which read most pages well as they came.
      document = parseDocument(input.html);
    }
    prepared = document;
    return document;
  };
  let best: Candidate | null = null;

  const consider = (
    stage: Stage,
    extractor: ExtractorInfo,
    blocks: Block[],
    title: string | null,
    said: Pick<Candidate, "type" | "author" | "published"> = {},
  ) => {
    const quality = assessQuality(blocks, words);
    const candidate = { ...said, blocks, title, extractor, quality: quality.score };
    if (!best || candidate.quality > best.quality) best = candidate;
    trace.push({
      stage,
      extractor,
      outcome: quality.thin ? "thin" : "accepted",
      quality: quality.score,
    });
    return !quality.thin;
  };

  const finish = (candidate: Candidate): Extraction => {
    const meta = said ?? factsOf(page(), base);
    const ofSite = candidate.extractor.name.startsWith("site-");
    const title = candidate.title && oneLine(candidate.title);
    const shown = meta.heading ?? (title && withoutSite(title, meta.sites)) ?? meta.title;
    return {
      blocks: ensureTitle(
        withRoomForDrawings(candidate.blocks),
        // A page without any <h1> shows its title only in <title>; site extractors decide their own.
        ofSite
          ? siteTitle(candidate, meta.heading)
          : (meta.heading ?? (meta.hasH1 ? null : meta.title)),
      ),
      title: ofSite && title ? title : shown,
      author: authorName(candidate.author) ?? meta.author,
      published: dayOf(candidate.published) ?? meta.published,
      language: meta.language,
      type: candidate.type ?? null,
      ...(candidate.links ? { links: candidate.links } : {}),
      extractor: candidate.extractor,
      quality: candidate.quality,
      trace,
    };
  };

  // 1. Site-specific extractor.
  if (allowed.has("site")) {
    if (!site) trace.push({ stage: "site", outcome: "no-match" });
    else {
      const info = { name: site.name, version: site.version };
      try {
        const result = site.extract(raw, url);
        if (!result) trace.push({ stage: "site", extractor: info, outcome: "no-match" });
        else if (result.final) {
          const quality = assessQuality(result.blocks, words).score;
          trace.push({ stage: "site", extractor: info, outcome: "accepted", quality });
          return finish({
            blocks: result.blocks,
            title: result.title ?? null,
            type: result.type,
            author: result.author,
            links: result.links,
            published: result.published,
            extractor: info,
            quality,
          });
        } else {
          const { type, author, published } = result;
          const said = { type, author, published };
          if (consider("site", info, result.blocks, result.title ?? null, said) && best)
            return finish(best);
        }
      } catch (error) {
        trace.push({ stage: "site", extractor: info, outcome: "failed", error: String(error) });
      }
    }
  } else trace.push({ stage: "site", outcome: "skipped" });

  // 2. Defuddle.
  if (allowed.has("defuddle")) {
    const info = { name: "defuddle", version: DEFUDDLE_VERSION };
    try {
      // The page's code is read before Defuddle is given the page.
      const code = sourceCode(page());
      const result = runDefuddle(page(), base, true);
      said = factsOf(page(), base, result);
      const data = dataText(result.content);
      let blocks = data ?? convertBlocks(parseFragment(result.content), { baseUrl: base });
      const removals = (result.debug?.removals ?? []).filter(mayComeBack);
      if (!data && removals.length) {
        const full = runDefuddle(page(), base, false);
        blocks = restoreRemovals(
          blocks,
          convertBlocks(parseFragment(full.content), { baseUrl: base }),
          removals,
        );
      }
      blocks = withSourceCode(settlePlaces(blocks), code);
      const accepted = consider("defuddle", info, blocks, result.title || null);
      if (data) (trace.at(-1) as StageOutcome).source = "data";
      if (accepted && best) return finish(best);
    } catch (error) {
      trace.push({ stage: "defuddle", extractor: info, outcome: "failed", error: String(error) });
    }
  } else trace.push({ stage: "defuddle", outcome: "skipped" });

  // 3. Readability, because the result so far is thin.
  if (allowed.has("readability")) {
    const info = { name: "readability", version: READABILITY_VERSION };
    try {
      // Readability takes the page apart: what the page says of itself is read first.
      said ??= factsOf(page(), base);
      const article = new Readability<Node>(page(), {
        serializer: (node) => node,
      }).parse();
      const content = article?.content;
      if (!content) trace.push({ stage: "readability", extractor: info, outcome: "failed" });
      else {
        const blocks = htmlToBlocks(content as Element, { baseUrl: base });
        if (consider("readability", info, blocks, article.title ?? null) && best)
          return finish(best);
      }
    } catch (error) {
      trace.push({
        stage: "readability",
        extractor: info,
        outcome: "failed",
        error: String(error),
      });
    }
  } else trace.push({ stage: "readability", outcome: "skipped" });

  // 4. Model repair, because both generic extractors failed the quality check. It is not asked for
  // a page too short for any answer to pass, for one whose text is mostly found already, or for
  // one the model would be given only the beginning of.
  const found = (best as Candidate | null)?.blocks ?? [];
  const helps = words >= MIN_WORDS && blockWords(found) < words * MOST;
  const html = allowed.has("repair") && input.repair && helps ? repairInput(input.html) : "";
  if (input.repair && html && html.length <= REPAIR_INPUT_LIMIT) {
    const info = { name: "model-repair", version: EXTRACTOR_VERSION };
    try {
      const blocks = markdownToBlocks(await input.repair({ html, url: input.url }), base);
      if (!isOnPage(blocks, parseDocument(input.html)))
        throw new Error("the model's answer is not the page's text");
      if (consider("repair", info, blocks, null) && best) return finish(best);
    } catch (error) {
      trace.push({ stage: "repair", extractor: info, outcome: "failed", error: String(error) });
    }
  } else trace.push({ stage: "repair", outcome: "skipped" });

  // Every stage was thin: keep the best result so the item stays usable.
  const fallback: Candidate = best ?? {
    blocks: [],
    title: null,
    extractor: { name: "none", version: EXTRACTOR_VERSION },
    quality: 0,
  };
  return finish(fallback);
}

/** A page's text is mostly found when a result holds this share of its words. */
const MOST = 0.5;
/** Characters of a page the repair model is given at most; a longer page is not repaired. */
export const REPAIR_INPUT_LIMIT = 200_000;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The address a page's `<base>` names for the addresses in it, or the page's own. */
function baseOf(document: Document, url: string): string {
  const href = document.querySelector("base[href]")?.getAttribute("href");
  if (!href) return url;
  try {
    const base = new URL(href, url);
    return /^https?:$/.test(base.protocol) ? base.href : url;
  } catch {
    return url;
  }
}

/** The page's heading, unless the site's own title opens the content already. */
function siteTitle({ blocks, title }: Candidate, heading: string | null): string | null {
  const first = blocks[0];
  const opens = first?.type === "heading" && first.level === 1;
  return opens && inlineText(first.content) === title ? null : heading;
}

/** Whether a page's text is a PDF's, or holds what no text does: nulls, or many control characters. */
function isFileBytes(html: string): boolean {
  const start = html.slice(0, 1024);
  if (/^\s*%PDF-/.test(start) || start.includes("\0")) return true;
  let controls = 0;
  for (let i = 0; i < start.length; i++) {
    const code = start.charCodeAt(i);
    if (code === 0xfffd || (code < 32 && (code < 9 || code > 13) && code !== 27)) controls++;
  }
  return controls > start.length / 10;
}

/** Something Defuddle took out of the article, and the first 200 characters of its text. */
interface Removal {
  reason?: string;
  text?: string;
}

const SECTION = "related content section";
const SHORT_LIST = "blog metadata list";
const RESTORED = new Set([
  "trailing thin section",
  "trailing non-content",
  "table of contents",
  "related content intro",
  SECTION,
  SHORT_LIST,
]);

/** Headings an author puts above reading they recommend, not only a site above its own pages. */
const READING =
  /^(?:further reading|see also|related reading|read (?:more|also)|more to (?:read|explore))/i;

/** What a byline holds and a list an author wrote does not: a handle, a date, a reading time. */
const BYLINE =
  /@\w|\b(?:19|20)\d\d\b|\b\d+\s*min(?:ute)?s?\b|\b(?:share|tweet|follow|subscribe|posted|published|updated|written by)\b/i;

/** Whether a removal may be the author's, which is then looked at in the article's own blocks. */
function mayComeBack({ reason = "", text = "" }: Removal): boolean {
  if (!RESTORED.has(reason)) return false;
  if (reason === SECTION) return READING.test(text.trim());
  return reason !== SHORT_LIST || !BYLINE.test(text);
}

/** Runs Defuddle on the prepared page, which it copies and leaves as it is. */
function runDefuddle(page: Document, url: string, contentPatterns: boolean) {
  // Only its debug mode says what it removed, and changes how it works a little: both runs are in
  // it, so their blocks can be compared. What it then writes for its authors is kept from the log.
  const { log } = console;
  console.log = () => {};
  try {
    return new Defuddle(page, {
      url,
      useAsync: false,
      debug: true,
      removeContentPatterns: contentPatterns,
    }).parse();
  } finally {
    console.log = log;
  }
}

/**
 * The paragraphs of an article that came from the page's data (the `articleBody` of its JSON-LD),
 * which is plain text and no HTML; null for content that is HTML.
 */
function dataText(content: string): Block[] | null {
  if (!content.trim() || /<[a-z!/]/i.test(content)) return null;
  const text = parseFragment(content).textContent ?? "";
  return text
    .split(/\n\s*\n/.test(text.trim()) ? /\n\s*\n/ : /\n/)
    .map(oneLine)
    .filter(Boolean)
    .map((text) => ({ type: "paragraph", content: [{ text }] }));
}

/**
 * Some of Defuddle's content patterns remove real content (decisions 190 and 1876): a short last
 * section ("Security", "License"), an early list whose links point into the page, a short list
 * near either end, and a section of further reading. Those blocks are taken back from a run
 * without content patterns: a last section when it starts with a heading, a list of links when
 * its items are mostly prose, a short list when prose stands before it and no item is a link, and
 * a section of further reading when it is written in sentences.
 */
function restoreRemovals(blocks: Block[], full: Block[], removals: Removal[]): Block[] {
  // Content patterns also tidy spacing, so blocks are compared without whitespace.
  const squash = (text: string) => text.replace(/\s+/g, "");
  const key = (block: Block) => squash(JSON.stringify(block));
  const previews = removals
    .map(({ reason, text = "" }) => ({
      reason,
      text: squash(text).replace(/(?:\.\.\.|…)$/, ""),
    }))
    .filter(({ text }) => text.length > 0);
  if (!previews.length) return blocks;
  /** Why a block was removed, or null when it was not. */
  const removal = (block: Block) => {
    const text = squash(blockText(block));
    // A section's preview runs its heading and text together, so the text is inside it.
    return text.length === 0
      ? null
      : (previews.find(
          ({ text: p }) =>
            p.startsWith(text) || text.startsWith(p) || (text.length >= 20 && p.includes(text)),
        )?.reason ?? null);
  };
  const keys = blocks.map(key);
  const out: Block[] = [];
  let j = 0;
  /** The end of the section that is being taken back. */
  let until = 0;
  /** Whether a last section is coming back, whose heading came first. */
  let tail = false;
  full.forEach((block, i) => {
    const at = keys.indexOf(key(block), j);
    if (at !== -1) {
      // Blocks only the first run has (content patterns rewrote them) stay where they were.
      out.push(...blocks.slice(j, at + 1));
      j = at + 1;
      return;
    }
    if (i < until) {
      out.push(block);
      return;
    }
    const reason = removal(block);
    if (reason === null) return;
    if (reason === SECTION) {
      const end = block.type === "heading" ? sectionEnd(full, i) : i;
      if (!full.slice(i + 1, end).some(isProse)) return;
      until = end;
    } else if (reason === SHORT_LIST) {
      if (block.type !== "list" || hasLink(block) || !out.some(isProse)) return;
    } else {
      if (block.type === "list" && !proseList(block)) return;
      // After the last shared block, only a section (starting with its heading) comes back.
      if (j === blocks.length && block.type !== "heading" && !tail) return;
      if (j === blocks.length) tail = true;
    }
    out.push(block);
  });
  out.push(...blocks.slice(j));
  return out;
}

/** Where a heading's section ends: at the next heading that is not below it. */
function sectionEnd(blocks: Block[], at: number): number {
  const level = (block?: Block) => (block?.type === "heading" ? block.level : 7);
  const next = blocks.findIndex((block, i) => i > at && level(block) <= level(blocks[at]));
  return next === -1 ? blocks.length : next;
}

/** Whether a block is written in sentences: enough words, most of them in no link. */
function isProse(block: Block): boolean {
  if (block.type === "list") return block.items.some((item) => item.some(isProse));
  if (block.type !== "paragraph") return false;
  const count = (text: string) => text.split(/\s+/).filter(Boolean).length;
  const linked = block.content.reduce(
    (sum, part) => sum + ("text" in part && part.href ? count(part.text) : 0),
    0,
  );
  const words = count(inlineText(block.content));
  return words >= 8 && linked * 2 < words;
}

function hasLink(block: Block): boolean {
  if (block.type === "list") return block.items.some((item) => item.some(hasLink));
  return (
    (block.type === "paragraph" || block.type === "heading") &&
    block.content.some((part) => "text" in part && part.href !== undefined)
  );
}

function blockText(block: Block): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return inlineText(block.content);
    case "list":
      return block.items.map((item) => item.map(blockText).join("")).join("");
    case "quote":
      return block.blocks.map(blockText).join("");
    case "code":
      return block.text;
    default:
      return "";
  }
}

/**
 * A list whose items are sentences rather than section titles, so it is not a table of contents.
 * (Links into the page lose their href in blocks, so the words are what tell them apart.)
 */
function proseList(list: Block & { type: "list" }): boolean {
  const words = list.items.map(
    (item) => item.map(blockText).join(" ").split(/\s+/).filter(Boolean).length,
  );
  return words.reduce((sum, n) => sum + n, 0) / Math.max(1, words.length) >= 8;
}

type SourceCode = Map<string, { text: string; language: string | null }[]>;

/** The page's own code blocks, by their text. */
function sourceCode(page: Document): SourceCode {
  // Identical code can appear more than once with different labels (a JavaScript and a
  // TypeScript tab): each block takes the next unused source block with its text.
  const source: SourceCode = new Map();
  for (const pre of Array.from(page.querySelectorAll("pre"))) {
    const text = codeText(pre);
    const key = codeKey(text);
    source.set(key, [...(source.get(key) ?? []), { text, language: codeLanguage(pre) }]);
  }
  return source;
}

/**
 * Defuddle re-derives code languages (sometimes wrongly: Go labelled "markdown") and trims code
 * text, which loses the first line's indentation. The page's own code block wins when its text
 * matches.
 */
function withSourceCode(blocks: Block[], source: SourceCode): Block[] {
  const visit = (list: Block[]): Block[] =>
    list.map((block) => {
      if (block.type === "code") {
        const candidates = source.get(codeKey(block.text));
        const original = candidates && candidates.length > 1 ? candidates.shift() : candidates?.[0];
        return original ? { ...block, text: original.text, language: original.language } : block;
      }
      if (block.type === "list") return { ...block, items: block.items.map(visit) };
      if (block.type === "quote") return { ...block, blocks: visit(block.blocks) };
      return block;
    });
  return visit(blocks);
}

/** Code compared without whitespace, since extractors only ever change whitespace in code. */
function codeKey(text: string): string {
  return text.replace(/\s+/g, "");
}

interface PageFacts {
  /** The title as the page shows it. */
  heading: string | null;
  hasH1: boolean;
  title: string | null;
  /** The site's names, which are no part of a title. */
  sites: string[];
  author: string | null;
  published: string | null;
  language: string | null;
}

/** What the page says of itself, whichever extractor wins: from Defuddle's `result` on it. */
function factsOf(page: Document, url: string, result?: ReturnType<typeof runDefuddle>): PageFacts {
  const sites = siteNames(page);
  const hasH1 = page.querySelector("h1") !== null;
  try {
    const { title, author, published, language, site } = result ?? runDefuddle(page, url, true);
    if (site) sites.push(site);
    return {
      heading: shownTitle(page, sites),
      hasH1,
      title: withoutSite(title, sites) || null,
      sites,
      author: authorName(author),
      published: dayOf(published),
      language: language || null,
    };
  } catch {
    const title = withoutSite(page.querySelector("title")?.textContent ?? "", sites) || null;
    const heading = shownTitle(page, sites);
    return { heading, hasH1, title, sites, author: null, published: null, language: null };
  }
}

/**
 * The day a page says it was published (decision 327), as YYYY-MM-DD, or null when it says none or
 * the date cannot be right: before 1900, or later than tomorrow.
 */
export function dayOf(value: string | null | undefined, today = Date.now()): string | null {
  const text = value?.trim();
  if (!text) return null;
  // A date written first is that day as the author wrote it, whatever its time or offset: a page
  // published at 23:00 in California keeps its own day. It must be a real date, though: Date.UTC
  // rolls 2025-02-30 over to March. Anything else is read as written.
  const written = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  let time: number;
  if (written) {
    const [day, year = "", month = "", date = ""] = written;
    time = Date.UTC(+year, +month - 1, +date);
    if (new Date(time).toISOString().slice(0, 10) !== day) return null;
  } else time = Date.parse(text);
  if (Number.isNaN(time) || time < Date.UTC(1900, 0, 1) || time > today + 86_400_000) return null;
  return new Date(time).toISOString().slice(0, 10);
}

/** The page as the repair model is given it: without scripts, styles and most attributes. */
export function repairInput(html: string): string {
  const document = parseDocument(html);
  for (const el of Array.from(
    document.querySelectorAll("script, style, noscript, svg, link, meta, iframe"),
  ))
    el.remove();
  for (const el of Array.from(document.querySelectorAll("*")))
    for (const attr of Array.from(el.attributes))
      if (!["href", "src", "alt", "class", "lang"].includes(attr.name))
        el.removeAttribute(attr.name);
  const body = document.body?.innerHTML ?? html;
  return body.replace(/\s+/g, " ");
}
