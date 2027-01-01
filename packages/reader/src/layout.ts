/**
 * Where a span of a PDF's text model is drawn on its pages (DOM-free, so the API stores the same
 * rectangles the reader draws). Each layout span maps a run of the text model to a box; a span
 * covered in part gets the matching share of its box's width.
 */
import type { PageRect, PdfLayout } from "@library/schema";
import type { Position } from "./text";

export function rectsFor(layout: PdfLayout, position: Position): PageRect[] {
  const rects: PageRect[] = [];
  layout.pages.forEach((page, index) => {
    for (const span of page.spans) {
      const from = Math.max(position.start, span.o);
      const to = Math.min(position.end, span.o + span.l);
      if (to <= from) continue;
      const left = (from - span.o) / span.l;
      const right = (to - span.o) / span.l;
      // A right-to-left span may come with a negative width: the rectangle starts at its left edge.
      const x0 = span.w < 0 ? span.x + span.w : span.x;
      const width = Math.abs(span.w);
      const rect = {
        page: index,
        x: round(x0 + width * (span.w < 0 ? 1 - right : left)),
        y: round(span.y),
        w: round(width * (right - left)),
        h: round(span.h),
      };
      // Runs on one line next to each other, or overlapping, become one rectangle: the union of
      // both, whichever order they come in (#296).
      const last = rects.at(-1);
      if (
        last &&
        last.page === rect.page &&
        Math.abs(last.y - rect.y) < rect.h / 2 &&
        rect.x <= last.x + last.w + rect.h &&
        last.x <= rect.x + rect.w + rect.h
      ) {
        const x = Math.min(last.x, rect.x);
        const y = Math.min(last.y, rect.y);
        last.w = round(Math.max(last.x + last.w, rect.x + rect.w) - x);
        last.h = round(Math.max(last.y + last.h, rect.y + rect.h) - y);
        last.x = round(x);
        last.y = round(y);
      } else rects.push(rect);
    }
  });
  return rects;
}

function round(value: number): number {
  return Math.round(value * 100_000) / 100_000;
}

/** A part of a page, as shares of it. */
export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How many lines around the one under the finger say how wide its column is. */
const LINES_AROUND = 9;

/**
 * The column of text at a point of a page, as wide as its lines are: the block a double tap
 * enlarges to. Null where there is no text near.
 */
export function blockAt(layout: PdfLayout, page: number, x: number, y: number): Area | null {
  const sheet = layout.pages[page];
  if (!sheet) return null;
  const lines = linesOf(sheet);
  const away = (line: Area) => Math.max(line.y - y, y - (line.y + line.h), 0) / (line.h || 1);
  const near = (line: Area) => {
    const slack = (line.h * sheet.height) / sheet.width;
    return x >= line.x - slack && x <= line.x + line.w + slack;
  };
  const [start] = lines.filter(near).sort((a, b) => away(a) - away(b));
  if (!start || away(start) > 3) return null;
  const around = lines
    .filter((line) => line.x < start.x + start.w && start.x < line.x + line.w)
    .sort((a, b) => away(a) - away(b))
    .slice(0, LINES_AROUND);
  // A title over two columns, or the short last line of a paragraph, is not what most lines are.
  const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1] as number;
  const left = middle(around.map((line) => line.x));
  const right = middle(around.map((line) => line.x + line.w));
  const give = (right - left) * 0.15;
  const column = around.filter(
    (line) => line === start || (line.x >= left - give && line.x + line.w <= right + give),
  );
  const edge = (side: "x" | "y") => Math.min(...column.map((line) => line[side]));
  const end = (side: "x" | "y", size: "w" | "h") =>
    Math.max(...column.map((line) => line[side] + line[size]));
  return { x: edge("x"), y: edge("y"), w: end("x", "w") - edge("x"), h: end("y", "h") - edge("y") };
}

/** The lines of a page: runs beside each other are one, until the gap is a column's. */
function linesOf({ width, height, spans }: PdfLayout["pages"][number]): Area[] {
  const lines: Area[] = [];
  const runs = spans
    .filter((span) => span.w !== 0 && span.h > 0)
    .map((span) => ({
      x: Math.min(span.x, span.x + span.w),
      y: span.y,
      w: Math.abs(span.w),
      h: span.h,
    }))
    .sort((a, b) => a.x - b.x);
  for (const run of runs) {
    const gap = (1.2 * run.h * height) / width;
    const line = lines.find(
      (it) =>
        Math.abs(it.y + it.h / 2 - run.y - run.h / 2) < run.h / 2 && run.x <= it.x + it.w + gap,
    );
    if (!line) {
      lines.push(run);
      continue;
    }
    const bottom = Math.max(line.y + line.h, run.y + run.h);
    line.w = Math.max(line.x + line.w, run.x + run.w) - line.x;
    line.y = Math.min(line.y, run.y);
    line.h = bottom - line.y;
  }
  return lines;
}
