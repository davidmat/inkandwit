import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { extract } from "../src/index";
import { blocksToMarkdown, markdownToBlocks } from "../src/markdown";
import {
  type Addresses,
  type Detail,
  type Expected,
  type MediaItem,
  mediaIn,
  mediaPasses,
  type PageScore,
  passes,
  scoreDetails,
  scorePage,
} from "../src/scoring";

export const corpusDir = new URL("../../../corpus/", import.meta.url).pathname;
export const baselinePath = join(corpusDir, "baseline.json");

export function corpusPages(): string[] {
  return readdirSync(corpusDir)
    .filter((name) => statSync(join(corpusDir, name)).isDirectory())
    .sort();
}

export interface PageResult extends PageScore {
  slug: string;
  extractor: string;
  /** Every measure met, Media included. */
  passed: boolean;
  /** The Media measure (decision 1045): what `media.json` lists, and what the output holds. */
  media: { passed: boolean; expected: MediaItem[]; found: MediaItem[] };
  /** The details it gets wrong, each with what the extractor says (decision 1878). */
  details: Partial<Record<Detail, string>>;
}

/** The page's hand-written `media.json`; a page without one has no video, recording or embed. */
function expectedMedia(dir: string): MediaItem[] {
  const path = join(dir, "media.json");
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as MediaItem[]) : [];
}

/** Extracts one saved page and scores it against its expected.md. Offline: no repair stage. */
export async function scoreCorpusPage(slug: string): Promise<PageResult> {
  const dir = join(corpusDir, slug);
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8")) as {
    url: string;
    expect: Expected;
  };
  const addresses = JSON.parse(readFileSync(join(dir, "addresses.json"), "utf8")) as Addresses;
  const html = readFileSync(join(dir, "source.html"), "utf8");
  const expected = markdownToBlocks(readFileSync(join(dir, "expected.md"), "utf8"));
  const result = await extract({ html, url: meta.url });
  const score = scorePage(expected, result.blocks);
  const media = { expected: expectedMedia(dir), found: mediaIn(result.blocks) };
  const mediaPassed = mediaPasses(media.expected, media.found);
  if (process.env.CORPUS_DUMP) {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(process.env.CORPUS_DUMP, { recursive: true });
    writeFileSync(join(process.env.CORPUS_DUMP, `${slug}.md`), blocksToMarkdown(result.blocks));
  }
  return {
    slug,
    extractor: `${result.extractor.name}@${result.extractor.version}`,
    passed: passes(score) && mediaPassed,
    media: { passed: mediaPassed, ...media },
    details: scoreDetails({ page: meta.expect, addresses, blocks: expected }, result),
    ...score,
  };
}

/** Pages left out of the corpus-wide averages until the extractor passes them (decision 136). */
export function readPending(): string[] {
  const path = join(corpusDir, "pending.json");
  if (!existsSync(path)) return [];
  return (JSON.parse(readFileSync(path, "utf8")) as { pending: string[] }).pending;
}

/** What is known to be wrong, and why: for each page its details, as `scoreDetails` names them. */
export function readPendingDetails(): Record<string, Partial<Record<Detail, string>>> {
  return JSON.parse(readFileSync(join(corpusDir, "pending-details.json"), "utf8"));
}

export function readBaseline(): string[] {
  if (!existsSync(baselinePath)) return [];
  return (JSON.parse(readFileSync(baselinePath, "utf8")) as { passing: string[] }).passing;
}

export function averages(results: PageResult[]) {
  const mean = (pick: (r: PageResult) => number) =>
    results.reduce((sum, r) => sum + pick(r), 0) / Math.max(1, results.length);
  return {
    recall: mean((r) => r.recall),
    leakage: mean((r) => r.leakage),
    codeFidelity: mean((r) => r.codeFidelity),
    structure: mean((r) => r.structure),
  };
}
