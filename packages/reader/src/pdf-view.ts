/**
 * The page view of a PDF (decision 17): each original page drawn by the caller (PDF.js on the web,
 * the system in the iPhone app), the text laid over it to select (`PdfTextLayer`) and highlights
 * drawn as boxes at their stored page rectangles. It offers the same methods as the reading view,
 * so selections, highlights and reading progress work the same way.
 */
import type { PageRect, PdfLayout } from "@library/schema";
import { type Heading, rangeToPosition } from "./dom";
import { type Area, blockAt } from "./layout";
import { drawPageHighlights, PAGE_WIDTH, PdfTextLayer } from "./pdf";
import { chooseRegion } from "./pdf-region";
import { describe, type Selector } from "./text";

/**
 * Draws one page into a canvas `width` CSS pixels wide. `destroy`, when there is one, lets go of
 * the document (#275). `part`, when there is one, draws only a part of the page, for a page that
 * is enlarged: then the whole page would be `width` pixels wide. One that drew the page but for a
 * picture on it answers "partly", and the page says so.
 */
export type PageRenderer = ((
  page: number,
  canvas: HTMLCanvasElement,
  width: number,
) => Promise<unknown>) & {
  destroy?: () => void;
  part?: (page: number, canvas: HTMLCanvasElement, width: number, area: Area) => Promise<void>;
};

/** What is drawn sharper over an enlarged page. */
interface Detail {
  canvas: HTMLCanvasElement;
  area: Area;
  scale: number;
}

/** How long an enlarged page keeps still before it is drawn sharp. */
const ENLARGED_MS = 150;
/** How long the column keeps its new width before the pages are drawn at it. */
const RESIZED_MS = 150;
/** How much is drawn beyond what is in sight, as a share of it, so that a small drag stays sharp. */
const BEYOND = 0.25;

export interface PdfHighlight {
  id: string;
  rects: PageRect[];
  hasNote?: boolean;
}

export interface PdfViewOptions {
  onHighlightClick?: (id: string, box: HTMLElement) => void;
  /**
   * Lets go of a page's picture and of the words laid over it once it is far from the screen, and
   * draws them again when it comes near: a phone has no room for those of a long document.
   */
  letsGo?: boolean;
}

export class PdfView {
  private readonly pages: {
    box: HTMLElement;
    canvas: HTMLCanvasElement;
    /** The words to select, while the page is near the screen (decision 1886). */
    layer: PdfTextLayer | null;
    /** The page's words as plain text, unseen, for the browser's own search while it is far. */
    words: HTMLElement;
    overlay: HTMLElement;
  }[] = [];
  /** Pages that went far while something on them was selected: their words go once it is not. */
  private readonly held = new Set<number>();
  private shown: PdfHighlight[] = [];
  private readonly observer: IntersectionObserver | null;
  /** The pages that are drawn or being drawn, each with the size it is drawn at. */
  private readonly rendered = new Map<number, string>();
  /** The width of a page, in pixels: the column's. */
  private width: number;
  private readonly resized: ResizeObserver | null;
  private redrawing: ReturnType<typeof setTimeout> | undefined;
  private stopRatio = () => {};
  private readonly details = new Map<number, Detail>();
  /** Goes up with each look at what is enlarged, so a drawing that comes late is left out. */
  private look = 0;
  private settling: ReturnType<typeof setTimeout> | undefined;
  private readonly onEnlarged = () => {
    clearTimeout(this.settling);
    this.settling = setTimeout(() => this.sharpen(), ENLARGED_MS);
  };
  private readonly onClick = (event: Event) => {
    const point = event as MouseEvent;
    // A link of the file's own is followed, or offered by who draws the page.
    if ((event.target as Element | null)?.closest?.("a[href]")) return;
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
    private readonly layout: PdfLayout,
    /** The content's text model (text.ts), which the layout's offsets point into. */
    readonly text: string,
    private readonly render: PageRenderer,
    private readonly options: PdfViewOptions = {},
  ) {
    const doc = root.ownerDocument;
    root.classList.add("pdf-document");
    root.replaceChildren();
    this.width = root.clientWidth || 800;
    root.style.setProperty(PAGE_WIDTH, `${this.width}px`);
    layout.pages.forEach((page, index) => {
      const box = doc.createElement("div");
      box.className = "pdf-page";
      box.dataset.page = String(index);
      box.style.width = "100%";
      box.style.aspectRatio = `${page.width} / ${page.height}`;
      const canvas = doc.createElement("canvas");
      const overlay = doc.createElement("div");
      overlay.className = "pdf-highlights";
      const words = doc.createElement("div");
      words.className = "pdf-words";
      // Found by "find on this page" where the browser can look there; not drawn in any.
      words.setAttribute("hidden", "until-found");
      words.textContent = wordsOf(layout, index, text);
      box.append(canvas, overlay, words);
      root.appendChild(box);
      this.pages.push({ box, canvas, layer: null, words, overlay });
    });
    // Pages are drawn as they come near the screen, so long documents open at once.
    const View = doc.defaultView?.IntersectionObserver;
    this.observer = View
      ? new View(
          (entries) => {
            for (const entry of entries) {
              const index = Number((entry.target as HTMLElement).dataset.page);
              if (entry.isIntersecting) this.draw(index);
              else if (options.letsGo) this.letGo(index);
            }
            for (const index of [...this.held]) this.dropLayer(index);
          },
          { rootMargin: "800px 0px" },
        )
      : null;
    if (this.observer) for (const { box } of this.pages) this.observer.observe(box);
    else for (let i = 0; i < this.pages.length; i++) this.draw(i);
    root.addEventListener("click", this.onClick);
    const Resized = doc.defaultView?.ResizeObserver;
    this.resized = Resized ? new Resized(() => this.fit()) : null;
    this.resized?.observe(root);
    this.watchRatio();
    if (render.part) {
      const window = doc.defaultView;
      for (const event of ["resize", "scroll"])
        window?.visualViewport?.addEventListener(event, this.onEnlarged);
      window?.addEventListener("scroll", this.onEnlarged, { passive: true });
    }
  }

  /**
   * Draws what is in sight of an enlarged page again, as sharp as the screen shows it, over the
   * page's own picture. Only what is in sight, so it takes no more room however far it is enlarged.
   */
  private sharpen(): void {
    const look = ++this.look;
    const seen = this.root.ownerDocument.defaultView?.visualViewport;
    const part = this.render.part;
    if (!seen || !part || seen.scale < 1.1) {
      for (const index of [...this.details.keys()]) this.blur(index);
      return;
    }
    this.pages.forEach(({ box }, index) => {
      const rect = box.getBoundingClientRect();
      const inSight = within(rect, seen, 0);
      if (!inSight) {
        this.blur(index);
        return;
      }
      const held = this.details.get(index);
      if (held && held.scale === seen.scale && covers(held.area, inSight)) return;
      const area = within(rect, seen, BEYOND) as Area;
      const canvas = box.ownerDocument.createElement("canvas");
      canvas.className = "pdf-detail";
      void part(index, canvas, rect.width * seen.scale, area).then(
        () => {
          if (look !== this.look || !box.isConnected) {
            canvas.width = canvas.height = 0;
            return;
          }
          this.blur(index);
          canvas.style.left = `${area.x * 100}%`;
          canvas.style.top = `${area.y * 100}%`;
          canvas.style.width = `${area.w * 100}%`;
          canvas.style.height = `${area.h * 100}%`;
          // Under the highlights and the words, over the page's own picture.
          this.pages[index]?.canvas.after(canvas);
          this.details.set(index, { canvas, area, scale: seen.scale });
        },
        () => {},
      );
    });
  }

  /** Takes the sharper drawing away: the page's own picture is still under it. */
  private blur(index: number): void {
    const canvas = this.details.get(index)?.canvas;
    if (!canvas) return;
    this.details.delete(index);
    canvas.remove();
    // The browser may keep a canvas that is out of the page for a while, with all its points.
    canvas.width = canvas.height = 0;
  }

  private get size(): string {
    return `${this.width}@${this.root.ownerDocument.defaultView?.devicePixelRatio ?? 1}`;
  }

  /**
   * The column is wider or narrower: the words follow at once, since their size hangs on one value,
   * and the pages on screen are drawn again once the width keeps still (#895).
   */
  private fit(): void {
    const width = this.root.clientWidth;
    if (!width || width === this.width) return;
    this.width = width;
    this.root.style.setProperty(PAGE_WIDTH, `${width}px`);
    this.drawAgain();
  }

  private drawAgain(): void {
    clearTimeout(this.redrawing);
    this.redrawing = setTimeout(() => {
      for (const index of [...this.rendered.keys()]) this.draw(index);
      if (!this.details.size) return;
      // What was drawn sharp over an enlarged page was of its old size.
      for (const index of [...this.details.keys()]) this.blur(index);
      this.sharpen();
    }, RESIZED_MS);
  }

  /** The browser's zoom, or another screen, has more or fewer points to a pixel. */
  private watchRatio(): void {
    const window = this.root.ownerDocument.defaultView;
    if (!window?.matchMedia) return;
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const onChange = () => {
      this.stopRatio();
      this.watchRatio();
      this.drawAgain();
    };
    query.addEventListener?.("change", onChange);
    this.stopRatio = () => query.removeEventListener?.("change", onChange);
  }

  /**
   * Draws a page at the size it has, into a canvas of its own: what is shown of it stays until the
   * new picture is there, and two drawings never share a canvas.
   */
  private draw(index: number): void {
    const page = this.pages[index];
    const { size } = this;
    if (!page || this.rendered.get(index) === size) return;
    this.rendered.set(index, size);
    this.held.delete(index);
    this.layerOf(index)?.stretch();
    const canvas = page.box.ownerDocument.createElement("canvas");
    void this.render(index, canvas, this.width).then(
      (how) => {
        // It was let go of, or has another size, since.
        if (this.rendered.get(index) !== size) {
          canvas.width = canvas.height = 0;
          return;
        }
        const old = page.canvas;
        page.canvas = canvas;
        old.replaceWith(canvas);
        old.width = old.height = 0;
        this.say(page.box, how === "partly" ? "Part of this page could not be drawn." : null);
      },
      () => {
        if (this.rendered.get(index) !== size) return;
        this.rendered.delete(index);
        this.say(page.box, "This page could not be drawn.");
      },
    );
  }

  /** Says on a page what is missing from it: white alone reads as an empty page (#894). */
  private say(box: HTMLElement, words: string | null): void {
    box.querySelector(".pdf-failed")?.remove();
    if (!words) return;
    const line = box.ownerDocument.createElement("p");
    line.className = "pdf-failed";
    line.textContent = words;
    box.append(line);
  }

  private letGo(index: number): void {
    const page = this.pages[index];
    this.dropLayer(index);
    if (!this.rendered.delete(index) || !page) return;
    page.canvas.width = page.canvas.height = 0;
  }

  /** The words over a page, laid there now when they were not. */
  private layerOf(index: number): PdfTextLayer | null {
    const page = this.pages[index];
    if (!page) return null;
    if (!page.layer) {
      page.layer = new PdfTextLayer(page.box.ownerDocument, this.layout, index, this.text);
      page.words.replaceWith(page.layer.element);
    }
    return page.layer;
  }

  /** Takes a page's words away, unless the member has some of them selected. */
  private dropLayer(index: number): void {
    const page = this.pages[index];
    if (!page?.layer) return;
    const { element } = page.layer;
    const selection = element.ownerDocument.getSelection();
    const isSelected =
      selection?.rangeCount &&
      !selection.isCollapsed &&
      selection.getRangeAt(0).intersectsNode(element);
    if (isSelected || element.contains(element.ownerDocument.activeElement)) {
      this.held.add(index);
      return;
    }
    this.held.delete(index);
    page.words.setAttribute("hidden", "until-found");
    element.replaceWith(page.words);
    page.layer = null;
  }

  /** The selector for the current selection, if it is in the PDF's text. */
  currentSelection(): Selector | null {
    const selection = this.root.ownerDocument.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    // A selection of everything ends on pages whose words are not laid out: they are, to be read.
    const inIt = this.pages.flatMap(({ box }, index) =>
      this.layout.pages[index]?.spans.length && range.intersectsNode(box) ? [index] : [],
    );
    for (const index of new Set([inIt[0], inIt.at(-1)]))
      if (index !== undefined && !this.pages[index]?.layer) {
        this.layerOf(index);
        this.held.add(index);
      }
    const position = rangeToPosition(this.root, range);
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
   * Lets the owner choose a region of a page to capture (decision 217): `chooseRegion` has the
   * ways. `done` gets the region as fractions of the page, and the region drawn as a PNG (null when
   * the page is not drawn yet). Escape or `cancelRegion` stops it.
   */
  captureRegion(
    done: (rect: PageRect, image: { mediaType: "image/png"; data: string } | null) => void,
    cancelled?: () => void,
  ): void {
    this.cancelRegion();
    this.stopRegion = chooseRegion(
      this.root,
      this.pages.map(({ box }) => box),
      (rect) => {
        this.cancelRegion();
        done(rect, cropCanvas(this.pages[rect.page]?.canvas ?? null, rect));
      },
      () => {
        this.cancelRegion();
        cancelled?.();
      },
    );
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

  /** The column of text at a point of the window, where it is there; null where there is none. */
  blockAt(x: number, y: number): DOMRect | null {
    for (const [index, { box }] of this.pages.entries()) {
      const page = box.getBoundingClientRect();
      if (y < page.top || y > page.bottom) continue;
      const block = blockAt(
        this.layout,
        index,
        (x - page.left) / page.width,
        (y - page.top) / page.height,
      );
      return (
        block &&
        new DOMRect(
          page.left + block.x * page.width,
          page.top + block.y * page.height,
          block.w * page.width,
          block.h * page.height,
        )
      );
    }
    return null;
  }

  /** The pages, in order: what a PDF has for contents. */
  headings(): Heading[] {
    return this.pages.map(({ box }, index) => ({
      level: 1,
      text: `Page ${index + 1}`,
      element: box,
    }));
  }

  get pageCount(): number {
    return this.pages.length;
  }

  /** The page at the top of the window, from 0: the PDF's reading position. */
  pageAtTop(top = 0): number {
    const index = this.pages.findIndex(({ box }) => box.getBoundingClientRect().bottom > top);
    return index === -1 ? Math.max(0, this.pages.length - 1) : index;
  }

  /** The offset of the first words below `top`, told from where the layout has them. */
  offsetAtTop(top = 0): number {
    for (let index = this.pageAtTop(top); index < this.pages.length; index++) {
      const page = this.pages[index]?.box.getBoundingClientRect();
      for (const { o, l, y, h } of this.layout.pages[index]?.spans ?? []) {
        const start = (page?.top ?? 0) + y * (page?.height ?? 0);
        const height = h * (page?.height ?? 0);
        if (start + height <= top) continue;
        if (start >= top || !height) return o;
        return o + Math.min(Math.floor((l * (top - start)) / height), Math.max(l - 1, 0));
      }
    }
    const last = this.layout.pages.findLast(({ spans }) => spans.length)?.spans.at(-1);
    return last ? last.o + last.l : 0;
  }

  /** Brings the words at an offset to the top. False when the file has none. */
  scrollToOffset(offset: number): boolean {
    const { pages } = this.layout;
    let index = pages.findLastIndex(({ spans: [first] }) => first && first.o <= offset);
    if (index === -1) index = pages.findIndex(({ spans }) => spans.length);
    const layer = index === -1 ? null : this.layerOf(index);
    if (!layer) return false;
    const run = Math.max(0, pages[index]?.spans.findLastIndex(({ o }) => o <= offset) ?? 0);
    layer.element.querySelectorAll("span")[run]?.scrollIntoView({ block: "start" });
    return true;
  }

  destroy(): void {
    this.cancelRegion();
    this.observer?.disconnect();
    this.resized?.disconnect();
    this.stopRatio();
    clearTimeout(this.redrawing);
    this.rendered.clear();
    clearTimeout(this.settling);
    this.look += 1;
    const window = this.root.ownerDocument.defaultView;
    for (const event of ["resize", "scroll"])
      window?.visualViewport?.removeEventListener(event, this.onEnlarged);
    window?.removeEventListener("scroll", this.onEnlarged);
    for (const index of [...this.details.keys()]) this.blur(index);
    this.root.removeEventListener("click", this.onClick);
    this.root.replaceChildren();
  }
}

/** The words of a page in one line of text. */
function wordsOf(layout: PdfLayout, index: number, text: string): string {
  const spans = layout.pages[index]?.spans ?? [];
  let from = Number.POSITIVE_INFINITY;
  let to = 0;
  for (const { o, l } of spans) {
    from = Math.min(from, o);
    to = Math.max(to, o + l);
  }
  return to > from ? text.slice(from, to) : "";
}

/**
 * The part of a page that is in sight, as shares of the page, with some more on each side. Null
 * when none of it is.
 */
function within(page: DOMRect, seen: VisualViewport, beyond: number): Area | null {
  const side = (start: number, size: number, from: number, length: number) => {
    const low = Math.max(0, (from - length * beyond - start) / size);
    const high = Math.min(1, (from + length * (1 + beyond) - start) / size);
    return { low, length: high - low };
  };
  if (!page.width || !page.height) return null;
  const x = side(page.left, page.width, seen.offsetLeft, seen.width);
  const y = side(page.top, page.height, seen.offsetTop, seen.height);
  if (x.length <= 0 || y.length <= 0) return null;
  return { x: x.low, y: y.low, w: x.length, h: y.length };
}

const covers = (area: Area, part: Area): boolean =>
  area.x <= part.x + 0.001 &&
  area.y <= part.y + 0.001 &&
  area.x + area.w >= part.x + part.w - 0.001 &&
  area.y + area.h >= part.y + part.h - 0.001;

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
