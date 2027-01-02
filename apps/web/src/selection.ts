/**
 * The selection in an item's text, and what follows from it: Highlight is offered beside it, or it
 * is highlighted when the button of a mouse is released (decision 362).
 */
import type { Selector } from "@library/reader";
import type { Highlight } from "@library/schema";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { readAutoHighlight } from "./Reading";
import type { View } from "./reading-place";

/**
 * A selection made with a finger is still being adjusted with its handles: its toolbar waits until
 * the selection has kept still this long, and sits at the bottom of the screen, clear of the
 * system's own menu and handles (#393).
 */
export const TOUCH_SELECTION_SETTLE_MS = 600;

export function useSelectionToHighlight({
  article,
  viewRef,
  highlights,
  make,
}: {
  article: RefObject<HTMLElement | null>;
  viewRef: RefObject<View | null>;
  /** The latest highlights: a selection over one of them is not highlighted by itself. */
  highlights: RefObject<Highlight[]>;
  /** Highlights what was selected, and opens the new highlight's panel. */
  make: (selected: Selector) => Promise<void>;
}) {
  const [selection, setSelection] = useState<Selector | null>(null);
  /** The last press was a finger's, so a selection now is being made with handles. */
  const touch = useRef(false);
  /** A finger's selection has kept still long enough to offer Highlight. */
  const [settled, setSettled] = useState(true);
  /** The selection shown was made with a finger: its panel sits at the bottom. */
  const [byTouch, setByTouch] = useState(false);
  /** A press that began in the content is still down: the selection is not finished yet. */
  const [selecting, setSelecting] = useState(false);
  const makeRef = useRef(make);
  makeRef.current = make;

  // Offer to highlight whatever the reader selects in the content.
  // With a finger, the first word is selected by a long press and the handles then drag it to a
  // sentence: Highlight waits until the selection keeps still (#393).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onDown = (event: PointerEvent) => {
      touch.current = event.pointerType === "touch";
    };
    // A selection made from a keyboard (Shift and the arrows, Cmd+A) is no finger's.
    const onKey = () => {
      touch.current = false;
    };
    const update = () => {
      const current = viewRef.current?.currentSelection() ?? null;
      setSelection(current);
      setByTouch(touch.current);
      clearTimeout(timer);
      if (current && touch.current) {
        setSettled(false);
        timer = setTimeout(() => setSettled(true), TOUCH_SELECTION_SETTLE_MS);
      } else setSettled(true);
    };
    document.addEventListener("pointerdown", onDown, { capture: true });
    document.addEventListener("keydown", onKey, { capture: true });
    document.addEventListener("selectionchange", update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown, { capture: true });
      document.removeEventListener("keydown", onKey, { capture: true });
      document.removeEventListener("selectionchange", update);
    };
  }, [viewRef]);

  // A selection made with a mouse or pen is highlighted when the button is released, unless the
  // owner turned that off in Membership. On a touch screen the selection is adjusted with its
  // handles after the finger lifts, so there the Highlight button next to it is used instead.
  useEffect(() => {
    let began = false;
    // One highlight at a time: a second release before the first is stored is left alone.
    let creating = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A button released outside the window sends no pointerup here: the next move without a
    // button down, or leaving the window, ends the selecting instead (#275).
    const onLost = (event?: PointerEvent) => {
      if (!began || (event && event.buttons !== 0)) return;
      began = false;
      setSelecting(false);
    };
    const onDown = (event: PointerEvent) => {
      // Only the main button selects: a right click on a selection (to copy it) is left alone.
      began = event.button === 0 && !!article.current?.contains(event.target as Node);
      if (began) setSelecting(true);
    };
    const onUp = (event: PointerEvent) => {
      if (!began) return;
      began = false;
      if (event.pointerType === "touch" || !readAutoHighlight()) return setSelecting(false);
      // The selection settles after the release (a double click selects its word then). The
      // Highlight button stays away until the highlight is made, so it does not flash by.
      clearTimeout(timer);
      timer = setTimeout(() => {
        const selected = viewRef.current?.currentSelection() ?? null;
        // A selection over an existing highlight would make a second one by accident: there the
        // Highlight button is offered, as with the setting off. The same goes for a selection
        // without a position in the text (a PDF page), which cannot be checked for that.
        const position = selected?.position;
        const overlaps =
          !position ||
          highlights.current.some(
            (h) => h.position && h.position.start < position.end && h.position.end > position.start,
          );
        if (!selected || overlaps || creating) return setSelecting(false);
        creating = true;
        void makeRef.current(selected).finally(() => {
          creating = false;
          setSelecting(false);
        });
      }, 0);
    };
    const onBlur = () => onLost();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
    document.addEventListener("pointermove", onLost);
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      document.removeEventListener("pointermove", onLost);
      window.removeEventListener("blur", onBlur);
    };
  }, [article, viewRef, highlights]);

  /** Takes the selection away: it became a highlight. */
  const clear = useCallback(() => {
    document.getSelection()?.removeAllRanges();
    setSelection(null);
  }, []);
  /** Reads the selection again, when the text around it changed and its place with it. */
  const again = useCallback(
    () => setSelection(viewRef.current?.currentSelection() ?? null),
    [viewRef],
  );

  return { selection, offered: selection !== null && !selecting && settled, byTouch, clear, again };
}
