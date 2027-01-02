import { type Block, inlineText } from "@library/schema";
import { isDrawingBlock } from "./drawing";

/**
 * Corpus scoring from docs/test-corpus.md. Compares extractor output with the expected blocks.
 * expected.md files hold text content only, a picture's caption included; what a page says of
 * itself and its pictures' and links' addresses are compared apart (`scoreDetails`).
 */

export const TARGETS = {
  recall: 0.98,
  leakage: 0.03,
  codeFidelity: 1,
  structure: 0.95,
} as const;

export interface PageScore {
  recall: number;
  leakage: number;
  codeFidelity: number;
  structure: number;
  /** Expected text that the output lacks, for debugging. */
  missing: string[];
  /** Output text that is not expected, for debugging. */
  leaked: string[];
  /** Expected code blocks that are absent or changed. */
  codeMismatches: string[];
}

interface Unit {
  kind: "text" | "heading" | "code" | "math" | "row" | "caption";
  text: string;
  norm: string;
  language?: string | null;
}

export function units(blocks: Block[]): Unit[] {
  const out: Unit[] = [];
  const add = (kind: Unit["kind"], text: string, language?: string | null) => {
    const norm = kind === "code" ? text : normalise(text);
    if (!norm) return;
    const unit: Unit = { kind, text, norm };
    if (kind === "code") unit.language = language ?? null;
    out.push(unit);
  };
  const walk = (list: Block[]) => {
    for (const block of list) {
      switch (block.type) {
        case "paragraph":
          add("text", inlineText(block.content));
          break;
        case "heading":
          add("heading", inlineText(block.content));
          break;
        case "code":
          add("code", block.text.replace(/\s+$/, ""), block.language);
          break;
        case "math":
          add("math", block.latex);
          break;
        case "quote":
          walk(block.blocks);
          break;
        case "list":
          for (const item of block.items) walk(item);
          break;
        case "table":
          for (const row of block.rows)
            add("row", row.cells.map((cell) => inlineText(cell.content)).join(" | "));
          break;
        case "image":
        case "video":
        case "audio":
          // A caption is text the reader sees, so it can supply expected text. It is part of its
          // picture (or its video or recording), never boilerplate, so it does not count towards leakage.
          if (block.caption) add("caption", inlineText(block.caption));
          break;
      }
    }
  };
  walk(blocks);
  return out;
}

/** Normalises text for comparison: Unicode form, quotes, dashes, whitespace, case, citation marks. */
export function normalise(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[​-‍⁠﻿­]/g, "")
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐‑‒–—―−]/g, "-")
    .replace(/\[(?:\d+|[a-z]|note \d+|citation needed|edit)\]/gi, "")
    .replace(/[\\$`*_|#>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function trigrams(text: string): Map<string, number> {
  const grams = new Map<string, number>();
  for (let i = 0; i < text.length - 2; i++) {
    const gram = text.slice(i, i + 3);
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }
  return grams;
}

function dice(
  a: Map<string, number>,
  b: Map<string, number>,
  sizeA: number,
  sizeB: number,
): number {
  if (!sizeA || !sizeB) return 0;
  let overlap = 0;
  for (const [gram, count] of a) overlap += Math.min(count, b.get(gram) ?? 0);
  return (2 * overlap) / (sizeA + sizeB);
}

const FUZZY = 0.9;

/**
 * Matches each expected unit against the output. An expected unit is present when an output unit
 * has the same text, contains it, or is at least 90% similar by character trigrams.
 * An output unit is expected when at least 90% of it is covered by expected text.
 */
function match(expected: Unit[], output: Unit[]) {
  const expectedFound = new Array<boolean>(expected.length).fill(false);
  const coverage = new Array<number>(output.length).fill(0);
  const outputNorms = output.map((unit) => unit.norm);
  const outputIndex = new Map<string, number[]>();
  outputNorms.forEach((norm, i) => {
    const list = outputIndex.get(norm) ?? [];
    list.push(i);
    outputIndex.set(norm, list);
  });
  const outGrams = output.map((unit) => trigrams(unit.norm));
  const outSizes = output.map((unit) => Math.max(0, unit.norm.length - 2));

  expected.forEach((unit, i) => {
    const exact = outputIndex.get(unit.norm);
    if (exact?.length) {
      expectedFound[i] = true;
      for (const j of exact) coverage[j] = Math.max(coverage[j] ?? 0, 1);
      return;
    }
    const grams = trigrams(unit.norm);
    const size = Math.max(0, unit.norm.length - 2);
    for (let j = 0; j < output.length; j++) {
      const out = outputNorms[j] ?? "";
      if (unit.norm.length >= 3 && out.includes(unit.norm)) {
        expectedFound[i] = true;
        coverage[j] = (coverage[j] ?? 0) + unit.norm.length / out.length;
        continue;
      }
      if (out.length >= 3 && unit.norm.includes(out)) {
        // The output split this unit: the piece is expected content.
        coverage[j] = Math.max(coverage[j] ?? 0, 1);
      }
      if (Math.abs(out.length - unit.norm.length) > unit.norm.length * 0.25) continue;
      const similarity = dice(grams, outGrams[j] ?? new Map(), size, outSizes[j] ?? 0);
      if (similarity >= FUZZY) {
        expectedFound[i] = true;
        coverage[j] = Math.max(coverage[j] ?? 0, 1);
      }
    }
  });

  // Units split across several output blocks: accept when the pieces together cover the text.
  expected.forEach((unit, i) => {
    if (expectedFound[i] || unit.norm.length < 40) return;
    // Count each character of the unit once, however many output pieces repeat it.
    const covered = new Uint8Array(unit.norm.length);
    for (const out of outputNorms) {
      if (out.length < 20) continue;
      for (let at = unit.norm.indexOf(out); at !== -1; at = unit.norm.indexOf(out, at + 1))
        covered.fill(1, at, at + out.length);
    }
    if (covered.reduce((sum, v) => sum + v, 0) >= unit.norm.length * 0.9) expectedFound[i] = true;
  });

  return { expectedFound, outputExpected: coverage.map((value) => value >= 0.9) };
}

const ALIASES: Record<string, string> = {
  javascript: "js",
  typescript: "ts",
  python: "py",
  python3: "py",
  py3: "py",
  shell: "sh",
  bash: "sh",
  zsh: "sh",
  console: "sh",
  shellsession: "sh",
  yml: "yaml",
  rs: "rust",
  golang: "go",
  "c++": "cpp",
  text: "text",
  plaintext: "text",
  txt: "text",
  markup: "html",
  xml: "html",
  jsx: "jsx",
  tsx: "tsx",
  postgresql: "sql",
  psql: "sql",
};

export function sameLanguage(
  expected: string | null | undefined,
  actual: string | null | undefined,
) {
  if (!expected || !actual) return !expected && !actual;
  const a = ALIASES[expected] ?? expected;
  const b = ALIASES[actual] ?? actual;
  return a === b;
}

function structureTokens(blocks: Block[]): string[] {
  const tokens: string[] = [];
  const walk = (list: Block[]) => {
    for (const block of list) {
      if (block.type === "heading") tokens.push(`h:${normalise(inlineText(block.content))}`);
      else if (block.type === "list") {
        tokens.push(block.ordered ? "ol" : "ul");
        for (const item of block.items) walk(item);
      } else if (block.type === "table") tokens.push("table");
      else if (block.type === "quote") walk(block.blocks);
    }
  };
  walk(blocks);
  return tokens;
}

function lcs(a: string[], b: string[]): number {
  const row = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let previous = 0;
    for (let j = 1; j <= b.length; j++) {
      const temp = row[j] ?? 0;
      row[j] = a[i - 1] === b[j - 1] ? previous + 1 : Math.max(row[j] ?? 0, row[j - 1] ?? 0);
      previous = temp;
    }
  }
  return row[b.length] ?? 0;
}

export function scorePage(expectedBlocks: Block[], outputBlocks: Block[]): PageScore {
  const expected = units(expectedBlocks);
  const output = units(outputBlocks);
  const { expectedFound, outputExpected } = match(expected, output);

  const missing = expected.filter((_, i) => !expectedFound[i]).map((unit) => unit.text);
  const leaked = output
    .filter((unit, i) => !outputExpected[i] && unit.kind !== "caption")
    .map((unit) => unit.text);
  const scoredOutput = output.filter((unit) => unit.kind !== "caption").length;

  const expectedCode = expected.filter((unit) => unit.kind === "code");
  const outputCode = output.filter((unit) => unit.kind === "code");
  const codeMismatches = expectedCode
    .filter(
      (unit) =>
        !outputCode.some(
          (out) => out.text === unit.text && sameLanguage(unit.language, out.language),
        ),
    )
    .map((unit) => `${unit.language ?? ""}: ${unit.text.slice(0, 80)}`);

  const expectedStructure = structureTokens(expectedBlocks);
  const outputStructure = structureTokens(outputBlocks);

  return {
    recall: expected.length ? (expected.length - missing.length) / expected.length : 1,
    leakage: scoredOutput ? leaked.length / scoredOutput : 0,
    codeFidelity: expectedCode.length
      ? (expectedCode.length - codeMismatches.length) / expectedCode.length
      : 1,
    structure: expectedStructure.length
      ? lcs(expectedStructure, outputStructure) / expectedStructure.length
      : 1,
    missing,
    leaked,
    codeMismatches,
  };
}

/**
 * A video, a recording, an embed or a drawing of a page, as `corpus/<slug>/media.json` lists it. A
 * drawing has no address of its own: only that it was kept, and where, is counted (decision 1062).
 */
export type MediaItem = { type: "video" | "audio" | "embed"; src: string } | { type: "diagram" };

/** The videos, recordings, embeds and drawings in a page's blocks, in order. */
export function mediaIn(blocks: Block[]): MediaItem[] {
  return blocks.flatMap((block): MediaItem[] => {
    switch (block.type) {
      case "video":
      case "audio":
        return [{ type: block.type, src: block.src }];
      case "embed":
        return [{ type: "embed", src: block.url }];
      case "image":
        return isDrawingBlock(block) ? [{ type: "diagram" }] : [];
      case "list":
        return block.items.flatMap(mediaIn);
      case "quote":
        return mediaIn(block.blocks);
      default:
        return [];
    }
  });
}

/** The Media measure (decisions 1045 and 1062): exactly the expected media, in order. */
export function mediaPasses(expected: MediaItem[], output: MediaItem[]): boolean {
  const key = (item: MediaItem) =>
    item.type === "diagram" ? item.type : `${item.type} ${item.src}`;
  return (
    expected.length === output.length &&
    expected.every((item, i) => key(item) === key(output[i] as MediaItem))
  );
}

/** What a careful reader says of a page, in its `meta.json` (decision 1878). */
export interface Expected {
  title: string;
  author: string | null;
  /** The day it was published, or last changed where the page names no other (YYYY-MM-DD). */
  published: string | null;
  language: string | null;
}

/** The addresses of a page's pictures, in order, and of a few of its links, by their words. */
export interface Addresses {
  pictures: string[];
  links: Record<string, string>;
}

/** What `scoreDetails` looks at. */
export const DETAILS = [
  "title",
  "author",
  "published",
  "language",
  "pictures",
  "links",
  "repeats",
] as const;
export type Detail = (typeof DETAILS)[number];

/** Shorter text may stand on a page twice by chance: a label, a heading, a line of a table. */
const MIN_REPEAT = 40;

function allBlocks(blocks: Block[]): Block[] {
  return blocks.flatMap((block) => [
    block,
    ...(block.type === "quote" ? allBlocks(block.blocks) : []),
    ...(block.type === "list" ? block.items.flatMap(allBlocks) : []),
  ]);
}

/** The addresses of the pictures in a page's blocks; a drawing has none. */
export function picturesIn(blocks: Block[]): string[] {
  return allBlocks(blocks).flatMap((block) =>
    block.type === "image" && !block.src.startsWith("data:") ? [block.src] : [],
  );
}

/** Every link in a page's blocks: its words and where it leads. */
export function linksIn(blocks: Block[]): { text: string; href: string }[] {
  const inlines = allBlocks(blocks).flatMap((block) => {
    if (block.type === "paragraph" || block.type === "heading") return [block.content];
    if (block.type === "table") return block.rows.flatMap((row) => row.cells.map((c) => c.content));
    return [];
  });
  return inlines.flatMap((content) => {
    const links: { text: string; href: string }[] = [];
    let open = false;
    for (const part of content) {
      const href = "text" in part ? part.href : undefined;
      const last = links.at(-1);
      if (href && "text" in part) {
        if (open && last?.href === href) last.text += part.text;
        else links.push({ text: part.text, href });
      }
      open = href !== undefined;
    }
    return links;
  });
}

/** The details an extraction gets wrong, each with what it says instead. */
export function scoreDetails(
  expected: { page: Expected; addresses: Addresses; blocks: Block[] },
  output: { [name in keyof Expected]: string | null } & { blocks: Block[] },
): Partial<Record<Detail, string>> {
  const wrong: Partial<Record<Detail, string>> = {};
  for (const name of ["title", "author", "published", "language"] as const)
    if (expected.page[name] !== output[name]) wrong[name] = String(output[name]);

  const pictures = picturesIn(output.blocks);
  if (pictures.join("\n") !== expected.addresses.pictures.join("\n")) {
    const { pictures: wanted } = expected.addresses;
    const missing = wanted.filter((src) => !pictures.includes(src));
    const extra = pictures.filter((src) => !wanted.includes(src));
    wrong.pictures = `missing ${JSON.stringify(missing)}, extra ${JSON.stringify(extra)}`;
  }
  const links = linksIn(output.blocks);
  const lost = Object.entries(expected.addresses.links).filter(
    ([text, href]) => !links.some((l) => normalise(l.text) === normalise(text) && l.href === href),
  );
  if (lost.length) wrong.links = JSON.stringify(Object.fromEntries(lost));

  const counts = (blocks: Block[]) => {
    const times = new Map<string, number>();
    for (const { norm } of units(blocks))
      if (norm.length >= MIN_REPEAT) times.set(norm, (times.get(norm) ?? 0) + 1);
    return times;
  };
  const wanted = counts(expected.blocks);
  const repeats = [...counts(output.blocks)].filter(
    ([text, times]) => times > Math.max(1, wanted.get(text) ?? 0),
  );
  if (repeats.length) wrong.repeats = repeats.map(([text]) => text.slice(0, 80)).join(" / ");
  return wrong;
}

export function passes(score: PageScore): boolean {
  return (
    score.recall >= TARGETS.recall &&
    score.leakage <= TARGETS.leakage &&
    score.codeFidelity >= TARGETS.codeFidelity &&
    score.structure >= TARGETS.structure
  );
}
