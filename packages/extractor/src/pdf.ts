/**
 * PDF extraction (docs/architecture.md, "Media": store the file, render pages client-side, extract
 * text with positions so highlights map to page coordinates). Text is read with PDF.js (through
 * unpdf, its build for serverless runtimes) and becomes ordinary content blocks, so search,
 * enrichment and highlights work as for any item. Beside the blocks it returns the page layout:
 * where each run of the text model is drawn on its page.
 */
import type { Block, PdfLayout, PdfSpan } from "@library/schema";
import { getDocumentProxy } from "unpdf";

/** Recorded with the content as the extractor's version; bump when the output changes. */
export const PDF_EXTRACTOR = { name: "pdf", version: "1" } as const;

export interface PdfExtraction {
  blocks: Block[];
  layout: PdfLayout;
  title: string | null;
  author: string | null;
  language: string | null;
  /** The file's own page count; more than `layout.pages` when a limit cut the rest off. */
  pageCount: number;
  /** Whether a limit (`PDF_LIMITS`) left pages out. */
  truncated: boolean;
}

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

/** A run of text on one line, in page coordinates (top-left origin, PDF points). */
interface Run {
  str: string;
  x: number;
  top: number;
  width: number;
  size: number;
}

interface Line {
  runs: Run[];
  baseline: number;
  size: number;
}

/** Multiplies two PDF transformation matrices (as PDF.js's Util.transform). */
function multiply(m1: number[], m2: number[]): number[] {
  const [a1 = 1, b1 = 0, c1 = 0, d1 = 1, e1 = 0, f1 = 0] = m1;
  const [a2 = 1, b2 = 0, c2 = 0, d2 = 1, e2 = 0, f2 = 0] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] as number;
}

/** Groups a page's text items into lines, in the order PDF.js reads them. */
function pageLines(items: TextItem[], viewport: number[]): Line[] {
  const lines: Line[] = [];
  let current: Line | null = null;
  let endOfLine = false;
  for (const item of items) {
    const t = multiply(viewport, item.transform);
    const size = Math.hypot(t[2] ?? 0, t[3] ?? 0) || item.height || 1;
    const baseline = t[5] ?? 0;
    if (item.str) {
      const run: Run = {
        str: item.str,
        x: t[4] ?? 0,
        top: baseline - size,
        width: item.width,
        size,
      };
      const sameLine =
        current && !endOfLine && Math.abs(current.baseline - baseline) < 0.5 * current.size;
      if (current && sameLine) {
        current.runs.push(run);
        current.size = Math.max(current.size, size);
      } else {
        current = { runs: [run], baseline, size };
        lines.push(current);
      }
      endOfLine = false;
    }
    if (item.hasEOL) endOfLine = true;
  }
  return lines.filter((line) => line.runs.some((run) => run.str.trim()));
}

/** A line's text, with a space where runs are apart, and where each run starts in it. */
function lineText(line: Line): { text: string; starts: number[] } {
  let text = "";
  const starts: number[] = [];
  let previous: Run | null = null;
  for (const run of line.runs) {
    if (previous) {
      const gap = run.x - (previous.x + previous.width);
      if (gap > 0.15 * run.size && !/\s$/.test(text) && !/^\s/.test(run.str)) text += " ";
    }
    starts.push(text.length);
    text += run.str;
    previous = run;
  }
  return { text, starts };
}

interface Paragraph {
  lines: Line[];
  size: number;
}

/** Splits a page's lines into paragraphs at wide gaps and changes of type size. */
function paragraphs(lines: Line[]): Paragraph[] {
  const result: Paragraph[] = [];
  let current: Paragraph | null = null;
  let previous: Line | null = null;
  for (const line of lines) {
    const gap = previous ? line.baseline - previous.baseline : 0;
    const sizeChanged = previous ? Math.abs(line.size - previous.size) > 0.2 * previous.size : true;
    const wide = previous ? gap > 1.7 * previous.size || gap < 0 : true;
    if (!current || sizeChanged || wide) {
      current = { lines: [], size: line.size };
      result.push(current);
    }
    current.lines.push(line);
    previous = line;
  }
  return result;
}

/**
 * Extracts a PDF's text as content blocks and its page layout. A paragraph in larger type than the
 * body text, short and on at most two lines, becomes a heading. Lines are joined with a space, or
 * directly after a hyphen (which is kept, so the text model has exactly the characters drawn).
 */
export async function extractPdf(
  data: Uint8Array,
  limits: PdfLimits = PDF_LIMITS,
): Promise<PdfExtraction> {
  // PDF.js takes ownership of the buffer it is given, so it gets a copy.
  const pdf = await getDocumentProxy(new Uint8Array(data));
  try {
    return await extractFrom(pdf, limits);
  } finally {
    // Frees the document and its worker side, whatever happened above.
    await pdf.cleanup().catch(() => {});
    await pdf.loadingTask.destroy().catch(() => {});
  }
}

/** Limits on what one PDF may make the Worker hold (#251, decision 710); past them, the rest is left out. */
export const PDF_LIMITS = {
  pages: 2_000,
  /** Text runs across every page read. */
  runs: 1_000_000,
} as const;

export type PdfLimits = { [K in keyof typeof PDF_LIMITS]: number };

async function extractFrom(
  pdf: Awaited<ReturnType<typeof getDocumentProxy>>,
  limits: PdfLimits,
): Promise<PdfExtraction> {
  const blocks: Block[] = [];
  const layout: PdfLayout = { pages: [] };
  let language: string | null = null;
  const pages: { lines: Line[]; width: number; height: number; drawn: boolean }[] = [];
  let runs = 0;
  let truncated = pdf.numPages > limits.pages;
  for (let n = 1; n <= Math.min(pdf.numPages, limits.pages); n++) {
    const page = await pdf.getPage(n);
    try {
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      language ??= content.lang || null;
      const items = content.items.filter((i) => "str" in i) as TextItem[];
      runs += items.length;
      if (runs > limits.runs) {
        truncated = true;
        break;
      }
      // A page with no area (a broken MediaBox) keeps its text, but nothing can be placed on it.
      const drawn =
        Number.isFinite(viewport.width) &&
        Number.isFinite(viewport.height) &&
        viewport.width > 0 &&
        viewport.height > 0;
      pages.push({
        lines: pageLines(items, viewport.transform),
        width: drawn ? viewport.width : 1,
        height: drawn ? viewport.height : 1,
        drawn,
      });
    } finally {
      page.cleanup();
    }
  }
  const bodySize = median(pages.flatMap((p) => p.lines.map((l) => l.size)));

  let position = 0;
  for (const page of pages) {
    const spans: PdfSpan[] = [];
    for (const paragraph of paragraphs(page.lines)) {
      let text = "";
      const runStarts: { run: Run; start: number }[] = [];
      for (const line of paragraph.lines) {
        if (text) text += text.endsWith("-") ? "" : " ";
        const { text: own, starts } = lineText(line);
        line.runs.forEach((run, i) => {
          runStarts.push({ run, start: text.length + (starts[i] ?? 0) });
        });
        text += own;
      }
      const trimmed = text.trimEnd();
      const lead = trimmed.length - trimmed.trimStart().length;
      const blockText = trimmed.trimStart();
      if (!blockText) continue;
      const heading =
        paragraph.size >= 1.25 * bodySize && paragraph.lines.length <= 2 && blockText.length < 150;
      if (blocks.length) position += 1; // "\n" between blocks
      blocks.push(
        heading
          ? { type: "heading", level: 2, content: [{ text: blockText }] }
          : { type: "paragraph", content: [{ text: blockText }] },
      );
      for (const { run, start } of runStarts) {
        const from = Math.max(0, start - lead);
        const to = Math.min(blockText.length, start - lead + run.str.length);
        if (to <= from || !run.str.trim() || !page.drawn) continue;
        spans.push({
          o: position + from,
          l: to - from,
          x: round(run.x / page.width),
          y: round(run.top / page.height),
          w: round(run.width / page.width),
          h: round(run.size / page.height),
        });
      }
      position += blockText.length;
    }
    layout.pages.push({ width: page.width, height: page.height, spans });
  }

  const info = (await pdf.getMetadata().catch(() => null))?.info as
    | { Title?: unknown; Author?: unknown }
    | undefined;
  const firstHeading = blocks.find((b) => b.type === "heading");
  const title =
    (typeof info?.Title === "string" && info.Title.trim()) ||
    (firstHeading?.type === "heading" ? (firstHeading.content[0] as { text: string }).text : null);
  const author = typeof info?.Author === "string" && info.Author.trim() ? info.Author.trim() : null;
  return {
    blocks,
    layout,
    title: title || null,
    author,
    language,
    pageCount: pdf.numPages,
    truncated,
  };
}

function round(value: number): number {
  return Math.round(value * 100_000) / 100_000;
}
