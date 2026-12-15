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
