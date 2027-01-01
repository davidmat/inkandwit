import type { Block, BlockTranscript } from "@library/schema";
import { drawDiagrams } from "./diagrams";
import {
  type Heading,
  HIGHLIGHT_CLASS,
  headingsOf,
  keepSelection,
  leafLength,
  leaves,
  offsetAtTop,
  paint,
  rangeToPosition,
  scrollToOffset,
  unfold,
  unwrap,
} from "./dom";
import { paintWaiting } from "./painters";
import {
  type LongRecording,
  type MediaTime,
  offerMoment,
  watchRecordings,
  watchTimes,
} from "./played";
import { onePlaysAtATime, playFrom, stopHearing } from "./players";
import { type RenderOptions, renderBlocks } from "./render";
import { reachWideTables } from "./tables";
import { contentText, describe, type Position, type Selector } from "./text";
import { drawTranscriptState, TRANSCRIPT_STATE } from "./transcripts";
import { followPlaces } from "./within";

export interface ShownHighlight {
  id: string;
  position: Position;
  /** Whether the highlight has a note; marked so the reader can show it. */
  hasNote?: boolean;
}

export interface ReaderOptions extends RenderOptions {
  /** Called when the reader clicks or taps a highlight. */
  onHighlightClick?: (id: string, mark: HTMLElement) => void;
  /**
   * Called with a passage's start, in seconds, when the reader clicks a passage of the item's own
   * transcript. A passage under a player in the text plays that player, without a call.
   */
  onTimeClick?: (seconds: number) => void;
  /**
   * Offered each video of YouTube or Vimeo in the text that is played, from a second in it: true
   * when the app plays it in a player of its own, and nothing is then put in the page.
   */
  onPlayVideo?: (src: string, seconds: number) => boolean;
  /**
   * Called when a picture in the text is pressed, or chosen with the keyboard: each can then be
   * reached with Tab. A drawing has no address of its own, and is not offered (decision 1059).
   */
  onImagePress?: (image: HTMLImageElement) => void;
  /** Called with a player's address when the reader asks for its transcript. */
  onGetTranscript?: (src: string) => void;
  /**
   * Captures the moment a video in the text is at. With it, a video that has been played or moved
   * offers "Capture moment" (decision 1054).
   */
  onCaptureMoment?: (src: string, at: number) => void | Promise<void>;
  /** The second the player at an address starts at, where a place is kept (decision 1055). */
  placeOf?: (src: string) => number | undefined;
  /** Called with where a player in the text is: while it plays, when it stops, when it is moved. */
  onMediaTime?: (time: MediaTime) => void;
  /**
   * Called with the long recordings in the text whenever they change: the app puts its moves in
   * the room under each player (decision 1056).
   */
  onRecordings?: (recordings: LongRecording[]) => void;
  /**
   * Called when a link inside the text moved the reader to another place in it, with the way back;
   * with null when none is to be offered, as at a note with its own "↩" (decision 1678).
   */
  onMoved?: (back: (() => void) | null) => void;
}

const TRANSCRIPT = ".reader-transcript";
/** A picture of the page itself, and not a drawing kept in the text. */
const PICTURE = ".reader-image:not(.reader-drawing) img";
const NOTED = "has-note";
/** Sent from the text when its code and its formulas were painted after it was drawn. */
export const PAINTED = "reader-painted";

/** The figures of the videos and recordings in the text, in order. */
const players = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>("figure[data-media]"));

/** The figure whose transcript an element is in. */
const playerOf = (element: HTMLElement) =>
  element.closest(TRANSCRIPT)?.closest<HTMLElement>("figure[data-media]") ?? null;

/**
 * The reading view: renders content into `root`, turns selections into highlight selectors and
 * shows highlights. Plain DOM, so the web app, the extension and the native web view share it.
 */
export class ReaderView {
  /** The text model of the content (text.ts). */
  text: string;
  private readonly shown = new Map<string, ShownHighlight>();
  /** The marks of each highlight, in the text's order, so none is looked for in a long text. */
  private readonly marks = new Map<string, HTMLElement[]>();
  private readonly stops: (() => void)[];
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
    const image = this.pressable(event.target);
    if (image && !selecting) return this.options.onImagePress?.(image);
    // A click (not the end of a selection) on a transcript passage plays it.
    const timed = (event.target as Element | null)?.closest?.<HTMLElement>("p[data-start]");
    if (!timed || !this.root.contains(timed) || selecting) return;
    const seconds = Number(timed.dataset.start);
    const figure = playerOf(timed);
    if (figure) this.play(figure, seconds);
    else this.options.onTimeClick?.(seconds);
  };
  private readonly onKey = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const image = this.pressable(event.target);
    if (!image) return;
    event.preventDefault();
    this.options.onImagePress?.(image);
  };
  /** Before the poster's own button hears it. */
  private readonly onPoster = (event: Event) => {
    const button = (event.target as Element | null)?.closest?.(".reader-play");
    const figure = button?.closest<HTMLElement>("figure[data-media]");
    if (figure && this.playsElsewhere(figure, Number(figure.dataset.place) || 0))
      event.stopPropagation();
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
    root.addEventListener("click", this.onPoster, true);
    root.addEventListener("keydown", this.onKey);
    if (options.onImagePress)
      for (const image of Array.from(root.querySelectorAll<HTMLImageElement>(PICTURE))) {
        image.tabIndex = 0;
        image.setAttribute("role", "button");
        image.setAttribute("aria-label", image.alt ? `${image.alt} (capture)` : "Capture image");
      }
    const { onCaptureMoment, onMediaTime, onRecordings, placeOf } = options;
    for (const figure of players(root)) {
      const place = placeOf?.(figure.dataset.media ?? "");
      if (place) figure.dataset.place = String(place);
    }
    this.stops = [
      onePlaysAtATime(root.ownerDocument),
      drawDiagrams(root),
      reachWideTables(root),
      followPlaces(root, options.onMoved),
      this.paintLater(),
    ];
    if (onCaptureMoment || onMediaTime)
      this.stops.push(
        watchTimes(root, (figure, time) => {
          if (onCaptureMoment && figure.classList.contains("reader-video"))
            offerMoment(figure, onCaptureMoment);
          onMediaTime?.(time);
        }),
      );
    if (onRecordings) this.stops.push(watchRecordings(root, onRecordings));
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

  /** Paints the code and the formulas whose library is not here yet, once it is. */
  private paintLater(): () => void {
    return paintWaiting(this.root, (paintText) => {
      const shown = [...this.shown.values()];
      keepSelection(this.root, () => {
        for (const { id } of shown) this.hide(id);
        paintText();
        for (const highlight of shown) this.show(highlight);
      });
      // What is above the reader's place may be taller now: the page puts it back (PAINTED).
      this.root.dispatchEvent(new Event(PAINTED, { bubbles: true }));
    });
  }

  private pressable(target: EventTarget | null): HTMLImageElement | null {
    const element = target as Element | null;
    return this.options.onImagePress && element?.matches?.(PICTURE)
      ? (element as HTMLImageElement)
      : null;
  }

  /** Shows a highlight, replacing an earlier one with the same ID. */
  show(highlight: ShownHighlight): HTMLElement[] {
    this.hide(highlight.id);
    this.shown.set(highlight.id, highlight);
    const marks = paint(
      this.root,
      highlight.id,
      highlight.position,
      highlight.hasNote ? [NOTED] : [],
    );
    this.marks.set(highlight.id, marks);
    return marks;
  }

  hide(id: string): void {
    if (!this.shown.delete(id)) return;
    unwrap(this.marks.get(id) ?? []);
    this.marks.delete(id);
  }

  /** Shows exactly these highlights. One that stays as it was is not touched (#899). */
  setHighlights(highlights: ShownHighlight[]): void {
    const wanted = new Map(highlights.map((highlight) => [highlight.id, highlight]));
    const gone = [...this.shown.values()].filter(({ id, position }) => {
      const to = wanted.get(id)?.position;
      return to?.start !== position.start || to.end !== position.end;
    });
    const stays = new Set(this.shown.keys());
    for (const { id } of gone) stays.delete(id);
    const came = [...wanted.values()].filter(({ id }) => !stays.has(id));
    for (const id of stays) {
      const highlight = wanted.get(id) as ShownHighlight;
      if (Boolean(this.shown.get(id)?.hasNote) !== Boolean(highlight.hasNote))
        for (const mark of this.marks.get(id) ?? [])
          mark.classList.toggle(NOTED, highlight.hasNote ?? false);
      this.shown.set(id, highlight);
    }
    if (!gone.length && !came.length) return;
    keepSelection(this.root, () => {
      for (const { id } of gone) this.hide(id);
      for (const highlight of came) this.show(highlight);
    });
  }

  /** The first mark of a highlight, to scroll to or anchor a popover on. */
  markOf(id: string): HTMLElement | null {
    return this.marks.get(id)?.[0] ?? null;
  }

  /**
   * The first mark of a highlight, out of the transcript it may be folded away in or the diagram
   * drawn in its place.
   */
  reveal(id: string): HTMLElement | null {
    const mark = this.markOf(id);
    if (mark) unfold(mark);
    return mark;
  }

  /**
   * Plays the player in the text whose transcript holds this highlight, from a second in it.
   * False when the highlight is in no such transcript: its time is the item's own player's.
   */
  playFrom(id: string, seconds: number): boolean {
    const mark = this.markOf(id);
    const figure = mark && playerOf(mark);
    return figure ? this.play(figure, seconds) : false;
  }

  private play(figure: HTMLElement, seconds: number): boolean {
    return this.playsElsewhere(figure, seconds) || playFrom(figure, seconds);
  }

  private playsElsewhere(figure: HTMLElement, seconds: number): boolean {
    const src = figure.dataset.media ?? "";
    if (!this.options.onPlayVideo || !figure.querySelector(".reader-platform")) return false;
    return this.options.onPlayVideo(src, seconds);
  }

  /**
   * Scrolls to the player at this address and plays it from a second in it: a moment captured
   * from it was opened. False when the text holds none there.
   */
  playAt(src: string, seconds: number): boolean {
    const figure = players(this.root).find((player) => player.dataset.media === src);
    if (!figure) return false;
    figure.scrollIntoView({ block: "center" });
    this.play(figure, seconds);
    return true;
  }

  /** Whether the text holds a video or a recording. */
  hasPlayers(): boolean {
    return players(this.root).length > 0;
  }

  /** Whether the transcript of the player at this address is in the text. */
  hasTranscript(src: string): boolean {
    return players(this.root).some(
      (figure) => figure.dataset.media === src && figure.querySelector(TRANSCRIPT) !== null,
    );
  }

  /**
   * Says under each player how its transcript stands: a button to ask for it, that it is being
   * made, or why there is none. A player that is not named, or whose transcript is in the text,
   * says nothing.
   */
  setTranscripts(states: BlockTranscript[]): void {
    const ask = this.options.onGetTranscript;
    for (const figure of players(this.root))
      drawTranscriptState(
        figure,
        states.find((state) => state.src === figure.dataset.media),
        ask,
      );
  }

  /**
   * Takes the same content with transcripts that arrived, without drawing it again: what plays
   * goes on, and the page stays where it is. False, with nothing changed, when anything else
   * changed too. The caller shows the highlights again at their new positions.
   */
  addTranscripts(blocks: Block[]): boolean {
    const drawn = this.root.ownerDocument.createElement("div");
    drawn.append(renderBlocks(this.root.ownerDocument, blocks, this.options).fragment);
    const before = players(this.root);
    const after = players(drawn);
    if (before.length !== after.length) return false;
    const arrived = after.flatMap((figure, i) => {
      const transcript = figure.querySelector(TRANSCRIPT);
      const place = before[i] as HTMLElement;
      return transcript && !place.querySelector(TRANSCRIPT) ? [{ place, transcript }] : [];
    });
    for (const { transcript } of arrived) transcript.remove();
    const old = leaves(this.root);
    const moved = leaves(drawn);
    const same =
      old.length === moved.length &&
      before.every((figure, i) => figure.dataset.media === after[i]?.dataset.media) &&
      old.every((leaf, i) => leafLength(leaf) === leafLength(moved[i] as HTMLElement));
    if (!same) return false;
    for (const [i, leaf] of old.entries()) leaf.dataset.o = moved[i]?.dataset.o ?? "";
    for (const { place, transcript } of arrived) {
      const focused = place
        .querySelector(TRANSCRIPT_STATE)
        ?.contains(place.ownerDocument.activeElement);
      drawTranscriptState(place, undefined);
      place.append(transcript);
      // Who asked for it and stayed is at it now.
      if (focused) transcript.querySelector("summary")?.focus({ preventScroll: true });
    }
    this.text = contentText(blocks);
    return true;
  }

  /** The headings of the text, in order: its contents. */
  headings(): Heading[] {
    return headingsOf(this.root);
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
    this.root.removeEventListener("click", this.onPoster, true);
    this.root.removeEventListener("keydown", this.onKey);
    for (const stop of this.stops) stop();
    stopHearing(this.root);
    this.root.replaceChildren();
    this.shown.clear();
    this.marks.clear();
  }
}
