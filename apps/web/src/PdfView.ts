/**
 * The page view of a PDF (decision 17): each original page drawn by PDF.js, the text laid over it
 * to select (packages/reader's PdfTextLayer) and highlights drawn as boxes at their stored page
 * rectangles. It offers the same methods the item page uses on the reading view, so selections,
 * highlights and reading progress work the same way.
 */
import {
  describe,
  drawPageHighlights,
  offsetAtTop,
  PdfTextLayer,
  rangeToPosition,
  type Selector,
  scrollToOffset,
} from "@library/reader";
import type { PageRect, PdfLayout } from "@library/schema";

/**
 * Draws one page into a canvas `width` CSS pixels wide. `destroy`, when there is one, lets go of
 * the document (#275).
 */
export type PageRenderer = ((
  page: number,
  canvas: HTMLCanvasElement,
  width: number,
) => Promise<void>) & { destroy?: () => void };

export interface PdfHighlight {
  id: string;
  rects: PageRect[];
  hasNote?: boolean;
}

export class PdfView {
  private readonly pages: { box: HTMLElement; layer: PdfTextLayer; overlay: HTMLElement }[] = [];
  private shown: PdfHighlight[] = [];
  private readonly observer: IntersectionObserver | null;
  private readonly rendered = new Set<number>();
  private readonly onClick = (event: Event) => {
    const point = event as MouseEvent;
    const selection = this.root.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed) return;
    // Highlight boxes sit under the text layer, so a click is matched to them by position.
    for (const box of Array.from(
      this.root.querySelectorAll<HTMLElement>(".pdf-highlight[data-highlight]"),
    )) {
      const rect = box.getBoundingClientRect();
      if (
        point.clientX >= rect.left &&
        point.clientX <= rect.right &&
        point.clientY >= rect.top &&
        point.clientY <= rect.bottom
      ) {
        this.options.onHighlightClick?.(box.dataset.highlight as string, box);
        return;
      }
    }
  };

  constructor(
    readonly root: HTMLElement,
    layout: PdfLayout,
    /** The content's text model (text.ts), which the layout's offsets point into. */
    readonly text: string,
    private readonly render: PageRenderer,
    private readonly options: { onHighlightClick?: (id: string, box: HTMLElement) => void } = {},
  ) {
    const doc = root.ownerDocument;
    root.classList.add("pdf-document");
    root.replaceChildren();
    const width = root.clientWidth || 800;
    layout.pages.forEach((page, index) => {
      const box = doc.createElement("div");
      box.className = "pdf-page";
      box.dataset.page = String(index);
      box.style.width = "100%";
      box.style.aspectRatio = `${page.width} / ${page.height}`;
      const canvas = doc.createElement("canvas");
      const overlay = doc.createElement("div");
      overlay.className = "pdf-highlights";
      const layer = new PdfTextLayer(doc, layout, index, text);
      layer.fit((width * page.height) / page.width, width);
      box.append(canvas, overlay, layer.element);
      root.appendChild(box);
      this.pages.push({ box, layer, overlay });
    });
    // Pages are drawn as they come near the screen, so long documents open at once.
    const View = doc.defaultView?.IntersectionObserver;
    this.observer = View
      ? new View(
          (entries) => {
            for (const entry of entries)
              if (entry.isIntersecting)
                this.draw(Number((entry.target as HTMLElement).dataset.page));
          },
          { rootMargin: "800px 0px" },
        )
      : null;
    if (this.observer) for (const { box } of this.pages) this.observer.observe(box);
    else for (let i = 0; i < this.pages.length; i++) this.draw(i);
    root.addEventListener("click", this.onClick);
  }

  private draw(index: number): void {
    if (this.rendered.has(index)) return;
    this.rendered.add(index);
    const page = this.pages[index];
    const canvas = page?.box.querySelector("canvas");
    if (!page || !canvas) return;
    void this.render(index, canvas, page.box.clientWidth || this.root.clientWidth || 800).catch(
      () => this.rendered.delete(index),
    );
  }

  /** The selector for the current selection, if it is in the PDF's text. */
  currentSelection(): Selector | null {
    const selection = this.root.ownerDocument.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const position = rangeToPosition(this.root, selection.getRangeAt(0));
    return position ? describe(this.text, position) : null;
  }

  /** Shows exactly these highlights, each at its rectangles. */
  setHighlights(highlights: PdfHighlight[]): void {
    this.shown = highlights;
    this.pages.forEach(({ overlay }, index) => {
      drawPageHighlights(overlay, index, highlights);
    });
  }

  /**
   * Lets the owner drag a rectangle on a page to capture that region (decision 217). `done` gets
   * the region as fractions of the page, and the region drawn as a PNG (null when the page is not
   * drawn yet). Escape or `cancelRegion` stops it.
   */
  captureRegion(
    done: (rect: PageRect, image: { mediaType: "image/png"; data: string } | null) => void,
    cancelled?: () => void,
  ): void {
    this.cancelRegion();
    const doc = this.root.ownerDocument;
    this.root.classList.add("capturing");
    let start: { page: number; box: HTMLElement; x: number; y: number } | null = null;
    let marquee: HTMLElement | null = null;
    const at = (box: HTMLElement, event: PointerEvent) => {
      const r = box.getBoundingClientRect();
      const clamp = (n: number) => Math.min(1, Math.max(0, n));
      return {
        x: clamp((event.clientX - r.left) / (r.width || 1)),
        y: clamp((event.clientY - r.top) / (r.height || 1)),
      };
    };
    const down = (event: PointerEvent) => {
      const box = (event.target as HTMLElement).closest<HTMLElement>(".pdf-page");
      if (!box || !this.root.contains(box)) return;
      event.preventDefault();
      start = { page: Number(box.dataset.page), box, ...at(box, event) };
      marquee = doc.createElement("div");
      marquee.className = "pdf-marquee";
      box.appendChild(marquee);
    };
    const place = (event: PointerEvent) => {
      if (!start || !marquee) return null;
      const end = at(start.box, event);
      const rect = {
        page: start.page,
        x: Math.min(start.x, end.x),
        y: Math.min(start.y, end.y),
        w: Math.abs(end.x - start.x),
        h: Math.abs(end.y - start.y),
      };
      Object.assign(marquee.style, {
        left: `${rect.x * 100}%`,
        top: `${rect.y * 100}%`,
        width: `${rect.w * 100}%`,
        height: `${rect.h * 100}%`,
      });
      return rect;
    };
    const up = (event: PointerEvent) => {
      const rect = place(event);
      const box = start?.box;
      marquee?.remove();
      start = null;
      if (!rect || !box || rect.w < 0.01 || rect.h < 0.01) return;
      this.cancelRegion();
      const round = (n: number) => Math.round(n * 10000) / 10000;
      done(
        { page: rect.page, x: round(rect.x), y: round(rect.y), w: round(rect.w), h: round(rect.h) },
        cropCanvas(box.querySelector("canvas"), rect),
      );
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      this.cancelRegion();
      cancelled?.();
    };
    this.root.addEventListener("pointerdown", down);
    this.root.addEventListener("pointermove", place);
    this.root.addEventListener("pointerup", up);
    doc.addEventListener("keydown", key);
    this.stopRegion = () => {
      this.root.removeEventListener("pointerdown", down);
      this.root.removeEventListener("pointermove", place);
      this.root.removeEventListener("pointerup", up);
      doc.removeEventListener("keydown", key);
      marquee?.remove();
      this.root.classList.remove("capturing");
    };
  }

  private stopRegion: (() => void) | null = null;

  /** Stops capturing a region. */
  cancelRegion(): void {
    this.stopRegion?.();
    this.stopRegion = null;
  }

  /** The first box of a highlight, to scroll to. */
  markOf(id: string): HTMLElement | null {
    for (const box of Array.from(this.root.querySelectorAll<HTMLElement>(".pdf-highlight")))
      if (box.dataset.highlight === id) return box;
    return null;
  }

  highlights(): PdfHighlight[] {
    return this.shown;
  }

  /** The page at the top of the window, from 0: the PDF's reading position. */
  pageAtTop(top = 0): number {
    const index = this.pages.findIndex(({ box }) => box.getBoundingClientRect().bottom > top);
    return index === -1 ? Math.max(0, this.pages.length - 1) : index;
  }

  offsetAtTop(top = 0): number {
    return offsetAtTop(this.root, top);
  }

  scrollToOffset(offset: number): boolean {
    return scrollToOffset(this.root, offset);
  }

  destroy(): void {
    this.cancelRegion();
    this.observer?.disconnect();
    this.root.removeEventListener("click", this.onClick);
    this.root.replaceChildren();
  }
}

/** A region of a drawn page as a PNG; null when the page is not drawn or cannot be read. */
export function cropCanvas(
  canvas: HTMLCanvasElement | null,
  rect: { x: number; y: number; w: number; h: number },
): { mediaType: "image/png"; data: string } | null {
  if (!canvas?.width || !canvas.height) return null;
  try {
    const out = canvas.ownerDocument.createElement("canvas");
    const sx = Math.floor(rect.x * canvas.width);
    const sy = Math.floor(rect.y * canvas.height);
    out.width = Math.max(1, Math.round(rect.w * canvas.width));
    out.height = Math.max(1, Math.round(rect.h * canvas.height));
    out
      .getContext("2d")
      ?.drawImage(canvas, sx, sy, out.width, out.height, 0, 0, out.width, out.height);
    const url = out.toDataURL("image/png");
    if (!url.startsWith("data:image/png")) return null;
    return { mediaType: "image/png", data: url.slice(url.indexOf(",") + 1) };
  } catch {
    return null;
  }
}

/** Draws pages with PDF.js, loaded only when a PDF is opened. */
export async function pdfRenderer(data: ArrayBuffer): Promise<PageRenderer> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: new Uint8Array(data) });
  const pdf = await task.promise;
  const render: PageRenderer = async (index, canvas, width) => {
    const page = await pdf.getPage(index + 1);
    const base = page.getViewport({ scale: 1 });
    const ratio = window.devicePixelRatio || 1;
    const viewport = page.getViewport({ scale: (width / base.width) * ratio });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise;
  };
  // The parsed document and its worker go when the reader closes, not with the tab (#275).
  render.destroy = () => void task.destroy().catch(() => {});
  return render;
}
