/**
 * The place in an item: where the reader is in its text, and where its own player is. Each hook
 * restores nothing it was not told to, and saves what moved: after a rest, when the page is hidden,
 * and when the item is left.
 *
 * The last of these is why the hook that saves also holds the view (#886, #893). React runs the
 * cleanup of a layout effect while the page is still in the document, before any other effect has
 * put the view away, so the place can still be measured then.
 */
import { PAINTED, PdfView, type ReaderView } from "@library/reader";
import type { Item } from "@library/schema";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { Api } from "./api";
import { libraryChanged } from "./events";
import { fractionRead } from "./ReadingPosition";

export type View = ReaderView | PdfView;

/** Quiet time after scrolling before the reading position is saved. */
export const PROGRESS_SAVE_MS = 1000;
/** How often the playback position of video and audio is saved while it plays. */
export const POSITION_SAVE_MS = 5000;
/** Less than this, in seconds, is no move: a player that starts where it was left says so. */
const MOVED_SECONDS = 0.5;

/** The share of a video or a recording from which it counts as played to its end, as the API has it. */
const PLAYED_OUT = 0.97;

/**
 * Where the player of an item that is a video or a recording starts: where it was left, or its
 * beginning when it was never played or was played to its end.
 */
export function leftAt(item: Pick<Item, "mediaPosition" | "readingFraction">): number | null {
  const at = item.mediaPosition ?? 0;
  return at > 0 && item.readingFraction < PLAYED_OUT ? at : null;
}

/** What the member does to take the page in hand: from then on nothing scrolls it for them. */
const HANDS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** Calls `save` when the page is hidden, closed or left for another site. */
function onAway(save: () => void): () => void {
  const onHide = () => {
    if (document.visibilityState === "hidden") save();
  };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", save);
  return () => {
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", save);
  };
}

export function useReadingPlace({
  api,
  itemId,
  article,
  on,
  onSaved,
}: {
  api: Api;
  itemId: string;
  article: RefObject<HTMLElement | null>;
  /** The item is read, and is here: one that is played keeps its player's place instead. */
  on: boolean;
  onSaved: (item: Item) => void;
}) {
  const viewRef = useRef<View | null>(null);
  const moved = useRef(false);
  /** Where a text that is being drawn again was, which is later than what was last saved. */
  const was = useRef<number | null>(null);
  /** What the page was opened at, until the member moves it, and where it stood then. */
  const held = useRef<{ go: () => void; y: number } | null>(null);
  const isOn = useRef(on);
  isOn.current = on;

  const save = useCallback(
    (left = false, keepalive = left) => {
      const view = viewRef.current;
      const root = article.current;
      if (!isOn.current || !view || !root || !moved.current) return;
      moved.current = false;
      api
        .saveProgress(
          itemId,
          {
            offset: view.offsetAtTop(),
            ...(view instanceof PdfView ? { page: view.pageAtTop() } : {}),
            fraction: fractionRead(root),
          },
          keepalive,
        )
        // The list that was gone back to was read before this was saved: its row changes.
        .then((saved) => (left ? libraryChanged({ items: [saved] }) : onSaved(saved)))
        .catch(() => {});
    },
    [api, itemId, article, onSaved],
  );

  useLayoutEffect(() => () => save(true), [save]);

  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      // The page's own move to where it was opened is no move of the member's.
      if (held.current && Math.abs(window.scrollY - held.current.y) < 2) return;
      held.current = null;
      moved.current = true;
      clearTimeout(timer);
      timer = setTimeout(() => save(), PROGRESS_SAVE_MS);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    const stop = onAway(() => save(false, true));
    return () => {
      clearTimeout(timer);
      window.removeEventListener("scroll", onScroll);
      stop();
    };
  }, [on, save]);

  // Pictures above the place push it down as they load, so it is gone to again after each, until
  // the member takes the page in hand.
  useEffect(() => {
    const letGo = () => {
      held.current = null;
    };
    const onLoad = (event: Event) => {
      if (!held.current || !article.current?.contains(event.target as Node)) return;
      held.current.go();
      held.current.y = window.scrollY;
    };
    for (const hand of HANDS) window.addEventListener(hand, letGo, { passive: true });
    document.addEventListener("load", onLoad, true);
    // Code and formulas that were painted after the text was drawn may be taller than before.
    document.addEventListener(PAINTED, onLoad);
    return () => {
      for (const hand of HANDS) window.removeEventListener(hand, letGo);
      document.removeEventListener("load", onLoad, true);
      document.removeEventListener(PAINTED, onLoad);
    };
  }, [article]);

  /** Opens the page at a place, and keeps it there while the pictures above it load. */
  const openAt = useCallback(
    (go: () => void) => {
      go();
      held.current = { go, y: window.scrollY };
      for (const image of article.current?.querySelectorAll("img") ?? [])
        if (image.getBoundingClientRect().top < 0) image.loading = "eager";
    },
    [article],
  );

  /** Takes the view of a text that was drawn, and goes to an offset in it. */
  const take = useCallback(
    (view: View, offset: number | null) => {
      viewRef.current = view;
      const to = was.current ?? offset;
      was.current = null;
      if (to) openAt(() => view.scrollToOffset(to));
    },
    [openAt],
  );

  /** Gives the view back before its text is drawn again or put away. */
  const giveBack = useCallback(() => {
    const view = viewRef.current;
    viewRef.current = null;
    if (view && moved.current) was.current = view.offsetAtTop();
  }, []);

  return { viewRef, take, giveBack, openAt };
}

/** The place in the item's own player: kept while it plays, where it stops, and on leaving. */
export function usePlayedPlace({
  api,
  itemId,
  from,
  onSaved,
}: {
  api: Api;
  itemId: string;
  /** Where the item says it was left, from the moment that is known. */
  from: number | null;
  onSaved: (item: Item) => void;
}) {
  const savedAt = useRef(0);
  const known = useRef<number | null>(null);
  if (known.current === null) known.current = from;
  const waiting = useRef<{ position: number; duration: number } | null>(null);

  const save = useCallback(
    (left = false, keepalive = left) => {
      const place = waiting.current;
      if (!place) return;
      waiting.current = null;
      savedAt.current = Date.now();
      known.current = place.position;
      api
        .saveProgress(
          itemId,
          {
            position: place.position,
            fraction: Math.min(1, place.position / place.duration),
          },
          keepalive,
        )
        .then((saved) => (left ? libraryChanged({ items: [saved] }) : onSaved(saved)))
        .catch(() => {});
    },
    [api, itemId, onSaved],
  );
  useLayoutEffect(() => () => save(true), [save]);
  useEffect(() => onAway(() => save(false, true)), [save]);

  return useCallback(
    (seconds: number, duration: number, stopped = false) => {
      if (!(duration > 0)) return;
      const position = Math.max(0, seconds);
      if (Math.abs(position - (known.current ?? 0)) < MOVED_SECONDS) {
        waiting.current = null;
        return;
      }
      waiting.current = { position, duration };
      if (stopped || Date.now() - savedAt.current >= POSITION_SAVE_MS) save();
    },
    [save],
  );
}
