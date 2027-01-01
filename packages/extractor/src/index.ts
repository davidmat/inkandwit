import { type Block, type ExtractorInfo, type ItemType, inlineText } from "@library/schema";
import { Readability } from "@mozilla/readability";
import Defuddle from "defuddle";
import { codeLanguage, codeText, htmlToBlocks } from "./blocks";
import { parseDocument, parseFragment, prepareForExtraction } from "./dom";
import { withRoomForDrawings } from "./drawing";
import { markdownToBlocks } from "./markdown";
import { assessQuality, pageWords } from "./quality";
import { siteExtractors } from "./sites";

export { blockedText, botWall, isShortPage } from "./blocked";
export { codeLanguage, codeText, htmlToBlocks } from "./blocks";
export { flattenShadowRoots, parseDocument, parseFragment } from "./dom";
export { withRoomForDrawings } from "./drawing";
export { EMBED_HOSTS } from "./embedded";
export { feedBlocks } from "./feed";
export { blocksToMarkdown, markdownToBlocks } from "./markdown";
export { assessQuality, blockWords } from "./quality";
export { siteExtractors } from "./sites";
export type { SiteExtractor, SiteResult } from "./sites/types";
export {
  renderXCapture,
  type XArticle,
  type XMedia,
  type XPostData,
  type XRun,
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
  // A page may leave its <html> out, and text has no element at all: both get one to be read in.
  if (parseDocument(input.html).documentElement?.tagName.toUpperCase() !== "HTML")
    input = {
      ...input,
      html: `<!doctype html><html><body>${input.html.replace(/^\s*<!doctype[^>]*>/i, "")}</body></html>`,
    };
  const meta = metadata(input.html, input.url);
  const words = pageWords(parseDocument(input.html));
  let best: Candidate | null = null;

  const consider = (
    stage: Stage,
    extractor: ExtractorInfo,
    blocks: Block[],
    title: string | null,
  ) => {
    const quality = assessQuality(blocks, words);
    const candidate = { blocks, title, extractor, quality: quality.score };
    if (!best || candidate.quality > best.quality) best = candidate;
    trace.push({
      stage,
      extractor,
      outcome: quality.thin ? "thin" : "accepted",
      quality: quality.score,
    });
    return !quality.thin;
  };

  const finish = (candidate: Candidate): Extraction => ({
    blocks: ensureTitle(
      withRoomForDrawings(candidate.blocks),
      // A page without any <h1> shows its title only in <title>; site extractors decide their own.
      meta.heading ??
        (meta.hasH1 || candidate.extractor.name.startsWith("site-") ? null : meta.title),
    ),
    title: githubRepo(url.href, input.html) ?? candidate.title ?? meta.heading ?? meta.title,
    author: candidate.author ?? meta.author,
    published: meta.published,
    language: meta.language,
    type: candidate.type ?? null,
    ...(candidate.links ? { links: candidate.links } : {}),
    extractor: candidate.extractor,
    quality: candidate.quality,
    trace,
  });

  // 1. Site-specific extractor.
  if (allowed.has("site")) {
    const site = siteExtractors.find((candidate) => candidate.matches(url));
    if (!site) trace.push({ stage: "site", outcome: "no-match" });
    else {
      const info = { name: site.name, version: site.version };
      try {
        const result = site.extract(parseDocument(input.html), url);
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
            extractor: info,
            quality,
          });
        } else if (consider("site", info, result.blocks, result.title ?? null) && best)
          return finish(best);
      } catch (error) {
        trace.push({ stage: "site", extractor: info, outcome: "failed", error: String(error) });
      }
    }
  } else trace.push({ stage: "site", outcome: "skipped" });

  // 2. Defuddle.
  if (allowed.has("defuddle")) {
    const info = { name: "defuddle", version: DEFUDDLE_VERSION };
    try {
      const result = runDefuddle(input.html, input.url, true);
      let blocks = htmlToBlocks(parseFragment(result.content), { baseUrl: input.url });
      const removals = result.debug?.removals ?? [];
      if (removals.some((r) => RESTORED.has(r.reason ?? ""))) {
        const full = runDefuddle(input.html, input.url, false);
        blocks = restoreRemovals(
          blocks,
          htmlToBlocks(parseFragment(full.content), { baseUrl: input.url }),
          removals,
        );
      }
      blocks = withSourceCode(blocks, input.html);
      if (consider("defuddle", info, blocks, result.title || null) && best) return finish(best);
    } catch (error) {
      trace.push({ stage: "defuddle", extractor: info, outcome: "failed", error: String(error) });
    }
  } else trace.push({ stage: "defuddle", outcome: "skipped" });

  // 3. Readability, because the result so far is thin.
  if (allowed.has("readability")) {
    const info = { name: "readability", version: READABILITY_VERSION };
    try {
      const page = parseDocument(input.html);
      prepareForExtraction(page, input.url);
      const article = new Readability<Node>(page, {
        serializer: (node) => node,
      }).parse();
      const content = article?.content;
      if (!content) trace.push({ stage: "readability", extractor: info, outcome: "failed" });
      else {
        const blocks = htmlToBlocks(content as Element, { baseUrl: input.url });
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

  // 4. Model repair, because both generic extractors failed the quality check.
  if (allowed.has("repair") && input.repair) {
    const info = { name: "model-repair", version: EXTRACTOR_VERSION };
    try {
      const markdown = await input.repair({ html: repairInput(input.html), url: input.url });
      const blocks = markdownToBlocks(markdown);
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

const RESTORED = new Set([
  "trailing thin section",
  "trailing non-content",
  "table of contents",
  "related content intro",
]);

function runDefuddle(html: string, url: string, contentPatterns: boolean) {
  const page = parseDocument(html);
  prepareForExtraction(page, url);
  return new Defuddle(page, {
    url,
    useAsync: false,
    debug: contentPatterns,
    removeContentPatterns: contentPatterns,
  }).parse();
}

/**
 * Two of Defuddle's content patterns remove real content on documentation pages: a "trailing
 * thin section" (a short last section, such as "Security" or "License") and a "table of
 * contents" (any early list whose links point into the page, such as a list of use cases that
 * each link to their section). Those blocks are taken back from a run without content patterns:
 * a trailing section when it starts with a heading, a list when its items are mostly prose.
 */
function restoreRemovals(
  blocks: Block[],
  full: Block[],
  removals: { reason?: string; text?: string }[],
): Block[] {
  // Content patterns also tidy spacing, so blocks are compared without whitespace.
  const squash = (text: string) => text.replace(/\s+/g, "");
  const key = (block: Block) => squash(JSON.stringify(block));
  const previews = removals
    .filter((r) => RESTORED.has(r.reason ?? ""))
    .map((r) => squash(r.text ?? "").replace(/(?:\.\.\.|…)$/, ""))
    .filter((text) => text.length > 0);
  if (!previews.length) return blocks;
  const removed = (block: Block) => {
    const text = squash(blockText(block));
    // A section's preview runs its heading and text together, so the text is inside it.
    return (
      text.length > 0 &&
      previews.some(
        (p) => p.startsWith(text) || text.startsWith(p) || (text.length >= 20 && p.includes(text)),
      )
    );
  };
  const keys = blocks.map(key);
  const out: Block[] = [];
  let j = 0;
  for (const block of full) {
    const at = keys.indexOf(key(block), j);
    if (at !== -1) {
      // Blocks only the first run has (content patterns rewrote them) stay where they were.
      out.push(...blocks.slice(j, at + 1));
      j = at + 1;
    } else if (removed(block) && (block.type !== "list" || proseList(block))) {
      // After the last shared block, only a section (starting with its heading) comes back.
      if (j === blocks.length && out.length === j && block.type !== "heading") break;
      out.push(block);
    }
  }
  out.push(...blocks.slice(j));
  return out;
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

/**
 * Defuddle re-derives code languages (sometimes wrongly: Go labelled "markdown") and trims code
 * text, which loses the first line's indentation. The page's own code block wins when its text
 * matches.
 */
function withSourceCode(blocks: Block[], html: string): Block[] {
  // Identical code can appear more than once with different labels (a JavaScript and a
  // TypeScript tab): each block takes the next unused source block with its text.
  const source = new Map<string, { text: string; language: string | null }[]>();
  const page = parseDocument(html);
  prepareForExtraction(page);
  for (const pre of Array.from(page.querySelectorAll("pre"))) {
    const text = codeText(pre);
    const key = codeKey(text);
    source.set(key, [...(source.get(key) ?? []), { text, language: codeLanguage(pre) }]);
  }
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

/** A heading's text without its permalink mark ("First Steps¶"). */
function headingText(heading: Element): string {
  const clone = heading.cloneNode(true) as Element;
  for (const link of Array.from(
    clone.querySelectorAll("a.headerlink, a.anchor, .anchor-link, a.header-anchor"),
  ))
    link.remove();
  return (clone.textContent ?? "")
    .replace(/\s+/g, " ")
    .replace(/\s*[¶§#🔗]$/u, "")
    .trim();
}

/** The page's own metadata, independent of which extractor wins. */
function metadata(html: string, url: string) {
  const document = parseDocument(html);
  prepareForExtraction(document);
  const pageTitle = (document.querySelector("title")?.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim();
  // The visible article title: the first <h1> whose text the document title contains.
  const inTitle = (text: string) =>
    text.length > 0 && pageTitle.toLowerCase().includes(text.toLowerCase());
  const heading =
    Array.from(document.querySelectorAll("h1"))
      .map((h1) => headingText(h1))
      .filter(inTitle)
      .sort((a, b) => b.length - a.length)[0] ??
    // Blogs that keep <h1> for the site's name set the post's title as an <h2>.
    Array.from(document.querySelectorAll("h2"))
      .map((h2) => headingText(h2))
      .find((text) => inTitle(text) && text.length * 2 >= pageTitle.length) ??
    // Some pages show their title as an image: its alt text is the title.
    Array.from(document.querySelectorAll("img[alt]"))
      .map((img) => (img.getAttribute("alt") ?? "").trim())
      .find((alt) => alt.length > 0 && alt.toLowerCase() === pageTitle.toLowerCase()) ??
    null;
  try {
    const result = new Defuddle(document, { url, useAsync: false }).parse();
    return {
      heading,
      hasH1: document.querySelector("h1") !== null,
      title: result.title || null,
      author: result.author || null,
      published: dayOf(result.published),
      language: result.language || null,
    };
  } catch {
    return {
      heading,
      hasH1: document.querySelector("h1") !== null,
      title: pageTitle || null,
      author: null,
      published: null,
      language: null,
    };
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

/**
 * Canonical content starts with the article's title as a heading. Defuddle removes a first heading
 * that repeats the title, and some pages show the title only in <title>, so it is put back here.
 */
function ensureTitle(blocks: Block[], title: string | null): Block[] {
  if (!title) return blocks;
  // The title is there when the article opens with it, or has it as its first top heading. A
  // section heading further down that repeats the title does not count.
  const first =
    blocks[0]?.type === "heading"
      ? blocks[0]
      : blocks.find((b) => b.type === "heading" && b.level === 1);
  const same = (text: string) =>
    text.trim().replace(/\s+/g, " ").toLowerCase() ===
    title.trim().replace(/\s+/g, " ").toLowerCase();
  if (first?.type === "heading" && same(inlineText(first.content))) return blocks;
  return [{ type: "heading", level: 1, content: [{ text: title }] }, ...blocks];
}

/** Strips scripts, styles and attributes so the page fits the repair model's input. */
export function repairInput(html: string, limit = 200_000): string {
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
  return body.replace(/\s+/g, " ").slice(0, limit);
}

/**
 * A GitHub repository's home page is titled `owner/name` (issue #105): its page title adds the
 * description ("request/request: Simplified HTTP request client."), and its README's heading may
 * be the project's name alone. Only a page that says it is that repository (GitHub's
 * `octolytics-dimension-repository_nwo` meta) counts, so github.com's other two-part addresses
 * (`apps/foo`, `enterprise/...`) keep their own titles. Null for anything else.
 */
export function githubRepo(url: string, html: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com") return null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const nwo =
    /<meta[^>]+name=["']octolytics-dimension-repository_nwo["'][^>]*content=["']([^"']+)["']/i.exec(
      html,
    )?.[1] ??
    /<meta[^>]+content=["']([^"']+)["'][^>]*name=["']octolytics-dimension-repository_nwo["']/i.exec(
      html,
    )?.[1];
  const path = `${parts[0]}/${(parts[1] as string).replace(/\.git$/, "")}`;
  return nwo && nwo.toLowerCase() === path.toLowerCase() ? nwo : null;
}
