/** Whether a media query holds, kept current as the window or the pointer changes. */
import { useEffect, useState } from "react";

export function useMedia(media: string): boolean {
  const query = () => (typeof window.matchMedia === "function" ? window.matchMedia(media) : null);
  const [matches, setMatches] = useState(() => query()?.matches ?? false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the query is fixed.
  useEffect(() => {
    const list = query();
    if (!list) return;
    const change = () => setMatches(list.matches);
    // A browser of some years ago has no events on a query's answer: it then keeps the first one.
    list.addEventListener?.("change", change);
    return () => list.removeEventListener?.("change", change);
  }, []);
  return matches;
}

/**
 * A device with nothing that hovers: a phone or a tablet without a mouse. It is taken to have no
 * keyboard, no window beside the app to drag a file from, and no Chrome extension.
 */
export const NO_HOVER = "(any-hover: none)";

/** One `rem` at the usual size of text. */
const REM = 15;

/**
 * How much larger than usual the member set text in their browser: 1 at the usual 16 px, where a
 * `rem` is 15 (`base.css`, decision 1653). Script that knows how wide a row of words is multiplies
 * by this.
 */
export function textScale(): number {
  return (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || REM) / REM;
}
