/**
 * The phone's bars step away while a page for reading scrolls down (decision 789): the top bar,
 * the page's own toolbar and the tab bar took a fifth of the screen while reading an item, and a
 * quarter on an entry of Feeds (#360). They come back on the first scroll up, at the page's
 * top, at its end (where Mark as read is the next move), and when focus enters one of them.
 *
 * This module only marks the document (`data-bars="away"`); riso.css moves the bars, and only
 * where the phone's bars exist. A page for reading calls `useBarsAway`.
 */
import { useEffect } from "react";

/** The bars stay while the page is within this of its top. */
export const NEAR_TOP = 96;
/** How far down the reader scrolls before the bars leave. */
export const DOWN = 16;
/** How far back up before they return: more than the nudge that re-reads a line. */
export const UP = 32;
/** The bars are back this close to the page's end. */
export const NEAR_END = 8;

export type Bars = {
  away: boolean;
  /** The furthest the page has scrolled the bars' way since they last moved. */
  turn: number;
};

/**
 * The bars after the page has scrolled to `y`, where `end` is as far as it scrolls. Past either
 * end (the rubber band of a phone) counts as that end.
 */
export function barsAfter(bars: Bars, y: number, end: number): Bars {
  const last = Math.max(end, 0);
  const at = Math.min(Math.max(y, 0), last);
  if (bars.away) {
    const turn = Math.max(bars.turn, at);
    if (at < NEAR_TOP || at >= last - NEAR_END || turn - at > UP) return { away: false, turn: at };
    return { away: true, turn };
  }
  const turn = Math.min(bars.turn, at);
  if (at >= NEAR_TOP && at < last - NEAR_END && at - turn > DOWN) return { away: true, turn: at };
  return { away: false, turn };
}

/** The bars riso.css moves. */
const BARS = ".topbar, .tabbar, .reader-bar";

/**
 * Puts the phone's bars away while this page scrolls down. Only a scroll that follows the
 * reader's own touch, wheel or key counts: a page that opens where the reader left off still
 * shows its bars. `on` false leaves the bars alone (a pane that is mounted but not shown).
 */
export function useBarsAway(on = true): void {
  useEffect(() => {
    if (!on) return;
    const root = document.documentElement;
    let bars: Bars = { away: false, turn: window.scrollY };
    let moved = false;
    const show = () => {
      bars = { away: false, turn: Math.max(window.scrollY, 0) };
      delete root.dataset.bars;
    };
    const onScroll = () => {
      if (!moved) {
        bars = { away: false, turn: Math.max(window.scrollY, 0) };
        return;
      }
      const next = barsAfter(bars, window.scrollY, root.scrollHeight - window.innerHeight);
      // A menu that is open in a bar keeps the bars: it would leave with them.
      if (next.away && !bars.away && document.querySelector(`:is(${BARS}) [aria-expanded="true"]`))
        return;
      bars = next;
      if (bars.away) root.dataset.bars = "away";
      else delete root.dataset.bars;
    };
    const onInput = () => {
      moved = true;
    };
    // Focus in a bar (Tab on a keyboard) brings the bars back, so what has focus is seen.
    const onFocus = (event: FocusEvent) => {
      if (bars.away && event.target instanceof Element && event.target.closest(BARS)) show();
    };
    const inputs = ["touchstart", "wheel", "keydown", "pointerdown"] as const;
    for (const input of inputs) window.addEventListener(input, onInput, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("focusin", onFocus);
    return () => {
      for (const input of inputs) window.removeEventListener(input, onInput);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("focusin", onFocus);
      delete root.dataset.bars;
    };
  }, [on]);
}
