import type { Block } from "@library/schema";
import {
  HIGHLIGHT_CLASS,
  offsetAtTop,
  paint,
  rangeToPosition,
  scrollToOffset,
  unpaint,
} from "./dom";
import { onePlaysAtATime } from "./players";
import { type RenderOptions, renderBlocks } from "./render";
import { contentText, describe, type Position, type Selector } from "./text";

export interface ShownHighlight {
  id: string;
  position: Position;
  /** Whether the highlight has a note; marked so the reader can show it. */
  hasNote?: boolean;
}

export interface ReaderOptions extends RenderOptions {
  /** Called when the reader clicks or taps a highlight. */
  onHighlightClick?: (id: string, mark: HTMLElement) => void;
  /** Called with a transcript passage's start, in seconds, when the reader clicks the passage. */
  onTimeClick?: (seconds: number) => void;
}

/**
 * The reading view: renders content into `root`, turns selections into highlight selectors and
 * shows highlights. Plain DOM, so the web app, the extension and the native web view share it.
 */
export class ReaderView {
  /** The text model of the content (text.ts). */
  readonly text: string;
  private readonly shown = new Map<string, ShownHighlight>();
  private readonly stopWatching: () => void;
  private readonly onClick = (event: Event) => {
    const mark = (event.target as Element | null)?.closest?.<HTMLElement>(
      `mark.${HIGHLIGHT_CLASS}`,
    );
    const selection = this.root.ownerDocument.getSelection();
    // A drag that starts or ends on a highlight selects text; only a click opens the highlight.
    const selecting = Boolean(selection && !selection.isCollapsed);
    if (mark?.dataset.highlight && this.root.contains(mark)) {
      if (this.options.onHighlightClick) {
        // A highlight inside a link opens its dialog instead of following the link, and the end
        // of a drag over one inside a link does not follow it either.
        event.preventDefault();
        if (!selecting) this.options.onHighlightClick(mark.dataset.highlight, mark);
      }
      return;
    }
    // A click (not the end of a selection) on a transcript passage plays it.
    const timed = (event.target as Element | null)?.closest?.<HTMLElement>("p[data-start]");
    if (timed && this.root.contains(timed) && !selecting)
      this.options.onTimeClick?.(Number(timed.dataset.start));
  };

  constructor(
    readonly root: HTMLElement,
    blocks: Block[],
    private readonly options: ReaderOptions = {},
  ) {
    this.text = contentText(blocks);
    root.classList.add("reader");
    root.replaceChildren(renderBlocks(root.ownerDocument, blocks, options).fragment);
    root.addEventListener("click", this.onClick);
    this.stopWatching = onePlaysAtATime(root.ownerDocument);
  }

  /** The selector for a DOM range in the content, or null if it covers no content text. */
  selectorFor(range: Range): Selector | null {
    const position = rangeToPosition(this.root, range);
    return position ? describe(this.text, position) : null;
  }

  /** The selector for the document's current selection, if it is in the content. */
  currentSelection(): Selector | null {
    const selection = this.root.ownerDocument.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    return this.selectorFor(selection.getRangeAt(0));
  }

  /** Shows a highlight, replacing an earlier one with the same ID. */
  show(highlight: ShownHighlight): HTMLElement[] {
    this.hide(highlight.id);
    this.shown.set(highlight.id, highlight);
    return paint(
      this.root,
      highlight.id,
      highlight.position,
      highlight.hasNote ? ["has-note"] : [],
    );
  }

  hide(id: string): void {
    if (!this.shown.delete(id)) return;
    unpaint(this.root, id);
  }

  /** Shows exactly these highlights. */
  setHighlights(highlights: ShownHighlight[]): void {
    for (const id of [...this.shown.keys()]) this.hide(id);
    for (const highlight of highlights) this.show(highlight);
  }

  /** The first mark of a highlight, to scroll to or anchor a popover on. */
  markOf(id: string): HTMLElement | null {
    for (const mark of Array.from(this.root.querySelectorAll<HTMLElement>("mark[data-highlight]")))
      if (mark.dataset.highlight === id) return mark;
    return null;
  }

  /** Text-model offset of the content at the top of the viewport (below `top` pixels). */
  offsetAtTop(top = 0): number {
    return offsetAtTop(this.root, top);
  }

  scrollToOffset(offset: number): boolean {
    return scrollToOffset(this.root, offset);
  }

  destroy(): void {
    this.root.removeEventListener("click", this.onClick);
    this.stopWatching();
    this.root.replaceChildren();
    this.shown.clear();
  }
}
