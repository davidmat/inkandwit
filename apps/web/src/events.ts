/** Sent after the owner moves, deletes or restores an item, so the sidebar's counts follow. */
export const CHANGED = "library:changed";

/** Tells the sidebar that the Library changed (a move, a delete, an undo). */
export function libraryChanged() {
  window.dispatchEvent(new Event(CHANGED));
}

/** Sent after cards were seen, acted on or dismissed, so the sidebar's count of new cards follows. */
export const CARDS_CHANGED = "library:cards-changed";

/** Tells the sidebar that fewer cards may be new (the board showed them, or one left the board). */
export function cardsChanged() {
  window.dispatchEvent(new Event(CARDS_CHANGED));
}
