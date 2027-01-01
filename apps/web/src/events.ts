import type { Item } from "@library/schema";

/** Sent after the owner moves, deletes or restores an item, so the sidebar's counts follow. */
export const CHANGED = "library:changed";

/** What a change did, when the page that made it knows: the items as they are now, and the ids of
 * those that left the library. A list then changes those rows and reads nothing again (#869). */
export interface Changed {
  items?: Item[];
  gone?: string[];
}

/** Tells the sidebar and the lists that the Library changed (a move, a delete, an undo). */
export function libraryChanged(changed?: Changed) {
  window.dispatchEvent(new CustomEvent<Changed | null>(CHANGED, { detail: changed ?? null }));
}

/** What a `CHANGED` event says was changed; null when a list has to read again to know. */
export function changedBy(event: Event): Changed | null {
  return (event as CustomEvent<Changed | null>).detail ?? null;
}

/** Sent by the shell when the window is looked at again after it was away for a while. */
export const SEEN_AGAIN = "library:seen-again";

/** Sent after a Collection was made, removed or brought back, so lists of them follow (#876). */
export const COLLECTIONS_CHANGED = "library:collections-changed";

export function collectionsChanged() {
  window.dispatchEvent(new Event(COLLECTIONS_CHANGED));
}

/** Sent after cards were seen, acted on or dismissed, so the sidebar's count of new cards follows. */
export const CARDS_CHANGED = "library:cards-changed";

/** Tells the sidebar that fewer cards may be new (the board showed them, or one left the board). */
export function cardsChanged() {
  window.dispatchEvent(new Event(CARDS_CHANGED));
}

/** Sent by a page that offers Add itself (an empty shelf), so the shell opens its Add dialog. */
export const ADD = "library:add";

/** Asks the shell for the Add dialog, as its own Add button and the `n` key do. */
export function askToAdd() {
  window.dispatchEvent(new Event(ADD));
}
