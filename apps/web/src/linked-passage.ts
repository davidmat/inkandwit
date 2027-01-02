/**
 * An item opened by a link to one of its highlights or notes (#887): a citation in the
 * Encyclopedia, or a result of Search. The page opens at that passage, with its panel open, and not
 * where the text was left.
 */
import { anchorIgnoringWhitespace, PdfView, paint, showsSource, unpaint } from "@library/reader";
import type { Highlight, Note } from "@library/schema";
import { useEffect, useRef } from "react";
import { notify } from "./notify";
import type { View } from "./reading-place";

/**
 * What the address names: `#highlight-<id>`, `#note-<id>`, or `#words-<the words>`, a passage of
 * the text that nobody marked. The words are in the fragment, which a browser sends to no server.
 */
export type Passage = { type: "highlight" | "note"; id: string } | { type: "words"; id: string };

/** The fragment that opens the reader at these words of an item. */
export const wordsHash = (words: string) => `#words-${encodeURIComponent(words)}`;

/** The mark that shows the words a link named: no highlight, so it has no panel. */
const LINKED = "linked-words";

/** The passage an address's fragment names, if it names one. */
export function passageIn(hash: string): Passage | null {
  const words = /^#?words-(.+)$/s.exec(hash)?.[1];
  if (words) {
    try {
      return { type: "words", id: decodeURIComponent(words) };
    } catch {
      // The router had read it already, and the words hold a "%" of their own.
      return { type: "words", id: words };
    }
  }
  const [, type, id] = /^#?(highlight|note)-([\w-]+)$/.exec(hash) ?? [];
  return type && id ? { type: type as Passage["type"], id } : null;
}

/** The address of the video in the text a moment is of; null for anything else (decision 1054). */
export const videoInText = (h: Highlight | undefined): string | null =>
  h?.kind === "video_moment" ? (h.capture?.source ?? null) : null;

/**
 * Where a highlight stands in the text or on its page: its mark, out of what it may be folded away
 * in when `reveal` is asked for, its box on a page of a PDF, or the picture that was captured. Null
 * where it has no place.
 */
export function standsAt(
  view: View | null,
  h: Highlight | undefined,
  reveal = false,
): HTMLElement | null {
  if (!view || !h) return null;
  if (view instanceof PdfView) return view.markOf(h.id);
  const source = h.kind === "image" ? h.capture?.source : null;
  if (!source) return reveal ? view.reveal(h.id) : view.markOf(h.id);
  return (
    [...view.root.querySelectorAll<HTMLImageElement>(".reader-image img")].find((img) =>
      showsSource(img, source),
    ) ?? null
  );
}

export function useLinkedPassage({
  passage,
  ready,
  viewRef,
  text,
  highlights,
  notes,
  openAt,
  restore,
  play,
  open,
  openDetails,
}: {
  passage: Passage | null;
  /** Changes when the text is drawn with its highlights; 0 before. */
  ready: number;
  viewRef: React.RefObject<View | null>;
  /** The words of the text as it is drawn. */
  text: () => string;
  highlights: Highlight[];
  notes: Note[];
  /** Goes to a place in the text, and keeps the page there while its pictures load. */
  openAt: (go: () => void) => void;
  /** Goes where the text was left: what the link names is not in it. */
  restore: () => void;
  /** Plays a moment of a video in the text. */
  play: (id: string, seconds: number) => void;
  /** Opens a highlight's panel. */
  open: (id: string) => void;
  /** Opens the details at a row, by its id. */
  openDetails: (row: string) => void;
}): void {
  // Once for each address: a text that is drawn again is not gone to again.
  const done = useRef<string | null>(null);
  const name = passage && `${passage.type}-${passage.id}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once, when the text is there
  useEffect(() => {
    if (!passage || !ready || done.current === name) return;
    done.current = name;
    if (passage.type === "words") {
      const view = viewRef.current;
      const at = anchorIgnoringWhitespace(text(), {
        quote: passage.id,
        prefix: "",
        suffix: "",
        position: null,
      });
      if (!view || !at) {
        notify({ name: "reader-link", text: "That passage is no longer in the text." });
        return restore();
      }
      if (view instanceof PdfView) return openAt(() => view.scrollToOffset(at.start));
      unpaint(view.root, LINKED);
      const [mark] = paint(view.root, LINKED, at, [LINKED]);
      return openAt(() => {
        // Out of the transcript it may be folded away in, then to the middle of the window.
        view.scrollToOffset(at.start);
        mark?.scrollIntoView({ block: "center" });
      });
    }
    const note = passage.type === "note" ? notes.find((n) => n.id === passage.id) : undefined;
    const inDetails = (row: string) => {
      restore();
      openDetails(row);
    };
    if (note?.targetType === "item") return inDetails(`note-${note.id}`);
    const id = note?.targetId ?? passage.id;
    const highlight = highlights.find((h) => h.id === id);
    if (!highlight) {
      notify({ name: "reader-link", text: `That ${passage.type} is no longer here.` });
      return restore();
    }
    if (highlight.kind === "video_moment") {
      // A moment of the item's own player is the address's `?t=`, which the player opens at.
      const at = highlight.capture?.at ?? null;
      if (videoInText(highlight) && at !== null) play(id, at);
      return;
    }
    if (!standsAt(viewRef.current, highlight)) return inDetails(`highlight-${id}`);
    openAt(() => standsAt(viewRef.current, highlight, true)?.scrollIntoView({ block: "center" }));
    open(id);
  }, [name, ready]);
}
