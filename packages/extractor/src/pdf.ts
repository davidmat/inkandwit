/**
 * PDF extraction (docs/architecture.md, "Media": store the file, render pages client-side, extract
 * text with positions so highlights map to page coordinates). Text is read with PDF.js (through
 * unpdf, its build for serverless runtimes) and becomes ordinary content blocks, so search,
 * enrichment and highlights work as for any item. Beside the blocks it returns the page layout:
 * where each run of the text model is drawn on its page.
 */
import type { Block, PdfLayout, PdfLink, PdfSpan } from "@library/schema";
import { getDocumentProxy } from "unpdf";
import { UnreadableFile } from "./file-faults";
import {
  authorOf,
  bodyType,
  Hyphens,
  inColumns,
  type Line,
  lineSize,
  lineText,
  type Page,
  paragraphs,
  type Run,
  titleOf,
  withoutFurniture,
} from "./pdf-text";

/** Recorded with the content as the extractor's version; bump when the output changes. */
export const PDF_EXTRACTOR = { name: "pdf", version: "2" } as const;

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
  /** Pages whose words were read, from the first; fewer than `layout.pages` in a very long one. */
  pagesRead: number;
}

interface TextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
  fontName?: string;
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
        font: item.fontName ?? "",
      };
      const turned = Math.abs(t[1] ?? 0) > Math.abs(t[0] ?? 0);
      const sameLine =
        current &&
        !endOfLine &&
        current.turned === turned &&
        Math.abs(current.baseline - baseline) < 0.5 * Math.max(current.size, size);
      if (current && sameLine) {
        current.runs.push(run);
        // A mark raised at the beginning of a line does not say where the line stands.
        if (size > current.size) Object.assign(current, { size, baseline });
      } else {
        current = { runs: [run], baseline, size, turned };
        lines.push(current);
      }
      endOfLine = false;
    }
    if (item.hasEOL) endOfLine = true;
  }
  return lines
    .filter((line) => line.runs.some((run) => run.str.trim()))
    .map((line) => ({ ...line, size: lineSize(line.runs) }));
}

/** Limits on what one PDF may make the Worker hold (#251, decisions 710 and 1883). */
export const PDF_LIMITS = {
  /** Pages kept; the rest of the file is not shown. */
  pages: 2_000,
  /** Text runs read, over every page. */
  runs: 400_000,
  /** Bytes of text read: what an item holds. Pages after them are kept without their words. */
  textBytes: 1_700_000,
  /** Links kept, over every page. */
  links: 20_000,
} as const;

export type PdfLimits = { [K in keyof typeof PDF_LIMITS]: number };

/**
 * Extracts a PDF's text as content blocks, and its page layout. `data` is used up: PDF.js takes
 * the buffer itself, since a copy of a large file would not fit beside it. A file that can never
 * be read ends in an `UnreadableFile`.
 */
export async function extractPdf(
  data: Uint8Array,
  limits: PdfLimits = PDF_LIMITS,
): Promise<PdfExtraction> {
  let pdf: Pdf;
  try {
    pdf = await getDocumentProxy(data);
  } catch (error) {
    throw faultOf(error);
  }
  try {
    return await extractFrom(pdf, limits);
  } catch (error) {
    throw faultOf(error);
  } finally {
    // Frees the document and its worker side, whatever happened above.
    await pdf.cleanup().catch(() => {});
    await pdf.loadingTask.destroy().catch(() => {});
  }
}

type Pdf = Awaited<ReturnType<typeof getDocumentProxy>>;

/** PDF.js's own errors about the file, told by name: each of its builds has classes of its own. */
function faultOf(error: unknown): unknown {
  const { name, message } = error as Error;
  if (name === "PasswordException") return new UnreadableFile("password", message);
  if (/^(?:InvalidPDF|FormatError|MissingPDF|XRef)/.test(name) || /is empty/.test(message))
    return new UnreadableFile("damaged", message);
  return error;
}

/** Bytes a string takes in UTF-8, near enough: what a page of it costs the database. */
const bytesOf = (text: string) => {
  let bytes = text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7ff) bytes += 2;
    else if (code > 0x7f) bytes += 1;
  }
  return bytes;
};

async function extractFrom(pdf: Pdf, limits: PdfLimits): Promise<PdfExtraction> {
  let language: string | null = null;
  const pages: (Page & { drawn: boolean; links: PdfLink[] })[] = [];
  let runs = 0;
  let bytes = 0;
  let links = 0;
  let pagesRead = 0;
  let full = false;
  for (let n = 1; n <= Math.min(pdf.numPages, limits.pages); n++) {
    const page = await pdf.getPage(n);
    try {
      const viewport = page.getViewport({ scale: 1 });
      // A page with no area (a broken MediaBox) keeps its text, but nothing can be placed on it.
      const drawn =
        Number.isFinite(viewport.width) &&
        Number.isFinite(viewport.height) &&
        viewport.width > 0 &&
        viewport.height > 0;
      const sheet = {
        lines: [] as Line[],
        width: drawn ? viewport.width : 1,
        height: drawn ? viewport.height : 1,
        drawn,
        links: [] as PdfLink[],
      };
      pages.push(sheet);
      if (full) continue;
      const content = await page.getTextContent();
      language ??= content.lang || null;
      const items = content.items.filter((i) => "str" in i) as TextItem[];
      runs += items.length;
      bytes += items.reduce((sum, item) => sum + bytesOf(item.str) + 1, 0);
      if (runs > limits.runs || bytes > limits.textBytes) {
        full = true;
        continue;
      }
      pagesRead = n;
      sheet.lines = pageLines(items, viewport.transform);
      if (drawn && links < limits.links) {
        sheet.links = await linksOf(page, viewport);
        links += sheet.links.length;
      }
    } finally {
      page.cleanup();
    }
  }

  const body = bodyType(pages);
  const info = (await pdf.getMetadata().catch(() => null))?.info as
    | { Title?: unknown; Author?: unknown }
    | undefined;
  const sheets = withoutFurniture(pages, body).map(inColumns);
  const title = titleOf(info?.Title, sheets[0], body);
  await markOutline(pdf, sheets);

  const blocks: Block[] = [];
  const spans: PdfSpan[][] = pages.map(() => []);
  const hyphens = new Hyphens(sheets);
  let position = 0;
  for (const paragraph of paragraphs(sheets, body)) {
    let text = "";
    const placed: { run: Run; page: number; start: number; length: number }[] = [];
    for (const { line, page } of paragraph.lines) {
      const { text: own, starts } = lineText(line);
      if (text) {
        if (hyphens.goes(text, own)) {
          text = text.slice(0, -1);
          const last = placed.at(-1);
          // The hyphen stays on the page and goes from the text.
          if (last && last.start + last.length > text.length) {
            const length = text.length - last.start;
            last.run = { ...last.run, width: (last.run.width * length) / last.length };
            last.length = length;
          }
        } else if (!/[\p{L}\p{N}]-$/u.test(text) && !/\s$/.test(text)) text += " ";
      }
      line.runs.forEach((run, i) => {
        placed.push({
          run,
          page,
          start: text.length + (starts[i] ?? 0),
          length: run.str.length,
        });
      });
      text += own;
      // What ends the line is not drawn, and would stand before the next one's space or hyphen.
      text = text.trimEnd();
    }
    const lead = text.length - text.trimStart().length;
    const blockText = text.trimStart();
    if (!blockText) continue;
    if (blocks.length) position += 1; // "\n" between blocks
    const content = [{ text: blockText }];
    blocks.push(
      paragraph.level
        ? { type: "heading", level: paragraph.level as 1 | 2 | 3 | 4 | 5 | 6, content }
        : { type: "paragraph", content },
    );
    for (const { run, page, start, length } of placed) {
      const from = Math.max(0, start - lead);
      const to = Math.min(blockText.length, start - lead + length);
      const sheet = pages[page];
      if (to <= from || !run.str.trim() || !sheet?.drawn) continue;
      spans[page]?.push({
        o: position + from,
        l: to - from,
        x: round(run.x / sheet.width),
        y: round(run.top / sheet.height),
        w: round(run.width / sheet.width),
        h: round(run.size / sheet.height),
      });
    }
    position += blockText.length;
  }
  return {
    blocks,
    layout: {
      pages: pages.map(({ width, height, links }, index) => ({
        width,
        height,
        spans: spans[index] ?? [],
        ...(links.length ? { links } : {}),
      })),
    },
    title,
    author: authorOf(info?.Author),
    language,
    pageCount: pdf.numPages,
    truncated: pdf.numPages > limits.pages,
    pagesRead,
  };
}

type PdfPage = Awaited<ReturnType<Pdf["getPage"]>>;

/** The links drawn on a page to addresses on the web, each with where it stands. */
async function linksOf(
  page: PdfPage,
  viewport: ReturnType<PdfPage["getViewport"]>,
): Promise<PdfLink[]> {
  const notes = (await page.getAnnotations().catch(() => [])) as {
    subtype?: string;
    url?: string;
    rect?: number[];
  }[];
  return notes.flatMap(({ subtype, url, rect }) => {
    if (subtype !== "Link" || !url || !/^https?:\/\//i.test(url) || url.length > 2_000) return [];
    if (rect?.length !== 4) return [];
    // The box's corners in the page's own coordinates, as a run's place is worked out.
    const at = (x: number, y: number) => multiply(viewport.transform, [1, 0, 0, 1, x, y]).slice(4);
    const [x1 = 0, y1 = 0] = at(rect[0] ?? 0, rect[1] ?? 0);
    const [x2 = 0, y2 = 0] = at(rect[2] ?? 0, rect[3] ?? 0);
    const link = {
      href: url,
      x: round(Math.min(x1, x2) / viewport.width),
      y: round(Math.min(y1, y2) / viewport.height),
      w: round(Math.abs(x2 - x1) / viewport.width),
      h: round(Math.abs(y2 - y1) / viewport.height),
    };
    return Object.values(link).every((value) => typeof value === "string" || Number.isFinite(value))
      ? [link]
      : [];
  });
}

/** Entries of an outline that are looked up. */
const MAX_OUTLINE = 2_000;

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Marks the lines the document's own outline (its bookmarks) names as the headings they are. An
 * entry leads to a page; the heading is the line there that says the same.
 */
async function markOutline(pdf: Pdf, pages: Page[]): Promise<void> {
  type Entry = { title: string; dest: string | unknown[] | null; items: Entry[] };
  const outline = (await pdf.getOutline().catch(() => null)) as Entry[] | null;
  const waiting = (outline ?? []).map((entry) => ({ entry, deep: 0 }));
  for (let i = 0; i < waiting.length && i < MAX_OUTLINE; i++) {
    const { entry, deep } = waiting[i] as (typeof waiting)[number];
    for (const inner of entry.items ?? []) waiting.push({ entry: inner, deep: deep + 1 });
    const title = letters(entry.title ?? "");
    if (!title) continue;
    try {
      const dest =
        typeof entry.dest === "string" ? await pdf.getDestination(entry.dest) : entry.dest;
      const ref = dest?.[0];
      const index =
        typeof ref === "number"
          ? ref
          : ref
            ? await pdf.getPageIndex(ref as Parameters<Pdf["getPageIndex"]>[0])
            : -1;
      const lines = pages[index]?.lines ?? [];
      for (const [at, line] of lines.entries()) {
        const one = letters(lineText(line).text);
        const two = lines[at + 1];
        // The line may have the chapter's number in front, or the entry may.
        const says = (text: string) =>
          text === title ||
          (text.endsWith(title) &&
            /^(?:chapter|section|part|appendix)?[\divxlca-z]{0,5}$/.test(
              text.slice(0, -title.length),
            )) ||
          (title.endsWith(text) &&
            text.length > 3 &&
            /^(?:chapter)?[\d]{1,5}$/.test(title.slice(0, -text.length)));
        const found = says(one)
          ? [line]
          : one.length > 3 &&
              two &&
              title.startsWith(one) &&
              says(one + letters(lineText(two).text))
            ? [line, two]
            : [];
        if (!found.length || found.some((it) => it.outlined !== undefined)) continue;
        for (const it of found) it.outlined = deep;
        break;
      }
    } catch {
      // An entry that leads nowhere names no heading.
    }
  }
}

function round(value: number): number {
  return Math.round(value * 100_000) / 100_000;
}
