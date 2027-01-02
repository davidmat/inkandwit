/**
 * The keyboard's place in a list whose rows come and go (#873). A row that is moved or deleted
 * takes the focus with it, and the next Tab then starts at the top of the page: so the row that
 * took its place gets it, the last one when it was the last, or the page when none is left.
 */
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/** What of a row the keyboard stands on: its box while rows are chosen, else its title. */
export const rowTarget = (row: Element | undefined) =>
  row?.querySelector<HTMLElement>("input[type='checkbox'], a.item-title") ??
  row?.querySelector<HTMLElement>("button") ??
  null;

/** The rows of a list, in order. Each names its item in `data-row`. */
export const rowsOf = (list: HTMLElement | null) =>
  list ? [...list.querySelectorAll<HTMLElement>(":scope > li[data-row]")] : [];

/** Keeps the keyboard in `list`. Call it where the list is drawn, whether it has rows or none. */
export function useRowFocus(list: RefObject<HTMLElement | null>) {
  /** The row that holds the focus, until the member goes elsewhere. */
  const at = useRef<{ row: string; index: number } | null>(null);
  useEffect(() => {
    const follow = (event: FocusEvent) => {
      const rows = rowsOf(list.current);
      const index = rows.findIndex((row) => row.contains(event.target as Node));
      const row = rows[index]?.dataset.row;
      at.current = row === undefined ? null : { row, index };
    };
    // A press beside everything leaves the row too, and moves no focus that could say so.
    const leave = (event: PointerEvent) => {
      if (!list.current?.contains(event.target as Node)) at.current = null;
    };
    document.addEventListener("focusin", follow);
    document.addEventListener("pointerdown", leave);
    return () => {
      document.removeEventListener("focusin", follow);
      document.removeEventListener("pointerdown", leave);
    };
  }, [list]);
  // After every draw: the focus is on the page's body only when what held it is gone.
  useLayoutEffect(() => {
    const was = at.current;
    const active = document.activeElement;
    if (!was || (active && active !== document.body)) return;
    const rows = rowsOf(list.current);
    const row = rows.find((row) => row.dataset.row === was.row) ?? rows[was.index] ?? rows.at(-1);
    const target = rowTarget(row) ?? document.getElementById("content");
    if (!row) at.current = null;
    target?.focus({ preventScroll: true });
  });
}
