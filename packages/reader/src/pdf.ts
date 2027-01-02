/**
 * The text layer of a PDF page: invisible text placed over the rendered page, so the owner can
 * select it. Each run is a leaf with its text-model offset (`data-o`, as in render.ts), so the
 * reader's own selection mapping (dom.ts) turns a selection into a highlight position.
 */
import type { PageRect, PdfLayout, PdfLink } from "@library/schema";
import { safeHref } from "./render";

export { rectsFor } from "./layout";

/** The custom property, on the document's root, that holds how wide a page is. */
export const PAGE_WIDTH = "--pdf-page-width";
/** The size a run is measured at, in pixels: large, so that rounding takes no part in it. */
const MEASURED_AT = 100;

export class PdfTextLayer {
  readonly element: HTMLElement;
  private isStretched = false;

  /**
   * `page` is the page's index in `layout` and `text` the content's text model (text.ts); the
   * layer fills its positioned parent.
   */
  constructor(
    doc: Document,
    layout: PdfLayout,
    readonly page: number,
    text: string,
  ) {
    this.element = doc.createElement("div");
    this.element.className = "pdf-text-layer";
    const { spans = [], links = [], width = 1, height = 1 } = layout.pages[page] ?? {};
    /** How high a page is for each pixel it is wide. */
    const tall = height / width;
    for (const span of spans) {
      const el = doc.createElement("span");
      el.dataset.o = String(span.o);
      // A run's type is as high as its box, whatever width the page is drawn at.
      el.style.fontSize = `calc(var(${PAGE_WIDTH}) * ${(span.h * tall).toFixed(6)})`;
      // How wide its box is for that size.
      el.dataset.w = String(span.w / (span.h * tall || 1));
      el.style.left = `${span.x * 100}%`;
      el.style.top = `${span.y * 100}%`;
      el.style.width = `${span.w * 100}%`;
      el.style.height = `${span.h * 100}%`;
      el.textContent = text.slice(span.o, span.o + span.l);
      this.element.appendChild(el);
    }
    // The links the file itself has, over the words they stand on (decision 1887).
    for (const link of links) {
      const href = safeHref(link.href);
      if (!href) continue;
      const a = doc.createElement("a");
      a.className = "pdf-link";
      a.href = href;
      a.rel = "noopener noreferrer";
      a.draggable = false;
      a.setAttribute("aria-label", wordsUnder(link, spans, text) || href);
      a.style.left = `${link.x * 100}%`;
      a.style.top = `${link.y * 100}%`;
      a.style.width = `${link.w * 100}%`;
      a.style.height = `${link.h * 100}%`;
      this.element.appendChild(a);
    }
  }

  /**
   * Stretches each run to be as wide as its box, so that a selection lies on the drawn words. How
   * much is the same at every size, so it is measured once, when the page comes near.
   */
  stretch(): void {
    if (this.isStretched) return;
    this.isStretched = true;
    const canvas = this.element.ownerDocument.createElement("canvas");
    const context = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (!context) return;
    context.font = `${MEASURED_AT}px sans-serif`;
    for (const el of Array.from(this.element.querySelectorAll("span"))) {
      const measured = context.measureText(el.textContent ?? "").width;
      if (measured > 0)
        el.style.transform = `scaleX(${(Number(el.dataset.w) * MEASURED_AT) / measured})`;
    }
  }
}

/** The words a link lies over: of a run that is longer than the link, its share of it. */
function wordsUnder(link: PdfLink, spans: PdfLayout["pages"][number]["spans"], text: string) {
  const words: string[] = [];
  for (const { o, l, x, y, w, h } of spans) {
    const middle = y + h / 2;
    if (!w || middle < link.y || middle > link.y + link.h) continue;
    const from = Math.max(0, Math.round((l * (link.x - x)) / w));
    const to = Math.min(l, Math.round((l * (link.x + link.w - x)) / w));
    if (to > from) words.push(text.slice(o + from, o + to));
  }
  return words.join(" ").replace(/\s+/g, " ").trim();
}

/** Draws highlight rectangles on one page's overlay. */
export function drawPageHighlights(
  overlay: HTMLElement,
  page: number,
  highlights: { id: string; rects: PageRect[]; hasNote?: boolean }[],
): void {
  const doc = overlay.ownerDocument;
  overlay.replaceChildren();
  for (const highlight of highlights)
    for (const rect of highlight.rects) {
      if (rect.page !== page) continue;
      const box = doc.createElement("div");
      box.className = `pdf-highlight${highlight.hasNote ? " has-note" : ""}`;
      box.dataset.highlight = highlight.id;
      box.style.left = `${rect.x * 100}%`;
      box.style.top = `${rect.y * 100}%`;
      box.style.width = `${rect.w * 100}%`;
      box.style.height = `${rect.h * 100}%`;
      overlay.appendChild(box);
    }
}
