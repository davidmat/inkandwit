/**
 * The reader's own keys (#889), the Library's and Feeds' letters where they do the same: `e` marks
 * as read, `a` archives, `j` and `k` go to the next and the previous text. `d` opens and closes
 * Details, `h` highlights what is selected and `Shift+H` adds a note to it, `u` goes back to the
 * list. `/`, `n` and `z` stay the shell's.
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { forPage } from "./keys";

/** What the keys do; one that answers false did nothing, and the press is the browser's. */
export type ReaderKeys = Record<
  "e" | "a" | "d" | "h" | "H" | "j" | "k" | "u",
  () => boolean | undefined
>;

/** The keys as Membership lists them. */
export const READER_SHORTCUTS: [string, string][] = [
  ["j / k", "Open the next and the previous text of the list"],
  ["h", "Highlight the selected text"],
  ["Shift+H", "Highlight it and add a note"],
  ["d", "Open or close Details"],
  ["e", "Mark as read"],
  ["a", "Archive"],
  ["u", "Back to the list"],
];

/** A panel over the page has the keyboard: its own buttons are what is asked for. */
const PANEL =
  "[role='dialog'], .popover[aria-label='Image'], .popover[aria-label='Link'], .menu-items";

export function useReaderKeys(keys: ReaderKeys): void {
  const latest = useRef(keys);
  useLayoutEffect(() => {
    latest.current = keys;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!forPage(event) || event.repeat || document.querySelector(PANEL)) return;
      if (!Object.hasOwn(latest.current, event.key)) return;
      if (latest.current[event.key as keyof ReaderKeys]() !== false) event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
