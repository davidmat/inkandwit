/**
 * Where a member was in a list they left for an item (#870). The router puts a page back where it
 * was scrolled to, once, when the page is first drawn: so the list keeps the room its rows took,
 * under the history entry it was drawn in, and holds that room until its rows are here again.
 * In this page's memory only, and never a row (decision 832).
 */
import type { MouseEvent } from "react";

/** The history entry the page is drawn in: the router gives each one a key. */
export function entryKey(): string | null {
  const state = window.history.state as { __TSR_key?: unknown } | null;
  return typeof state?.__TSR_key === "string" ? state.__TSR_key : null;
}

/** The entries of items that were opened from the Library: the entry before each is that list. */
const opened = new Set<string>();

/** Called as the Library is left: the item that took its place was opened from it. */
export function leftTheLibrary() {
  const key = entryKey();
  if (key && window.location.pathname.startsWith("/items/")) opened.add(key);
}

/**
 * For the reader's Back, a link to the Library's last view: when the entry before this one is
 * that list, it steps back to it, and the list is found as it was left. From anywhere else
 * (Search, Chat, a shared address) it stays the link it is.
 */
export function stepBack(event: MouseEvent<HTMLAnchorElement>) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;
  const key = entryKey();
  if (!key || !opened.has(key)) return;
  event.preventDefault();
  window.history.back();
}
