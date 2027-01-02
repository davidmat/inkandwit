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

/** Sent after cards were seen, acted on or dismissed, so the sidebar's count of new cards follows. */
export const CARDS_CHANGED = "library:cards-changed";

/** Tells the sidebar that fewer cards may be new (the board showed them, or one left the board). */
export function cardsChanged() {
  window.dispatchEvent(new Event(CARDS_CHANGED));
}

/** Sent after the browser's agent marked or commented on something, so the open page follows. */
export const MARKED = "library:marked";

/** Tells the page that shows this item or Encyclopedia page to read its marks again. */
export function marked(id: string) {
  window.dispatchEvent(new CustomEvent(MARKED, { detail: id }));
}

/** Runs `then` whenever this item or page was marked from outside it; returns how to stop. */
export function onMarked(id: string, then: () => void): () => void {
  const hear = (event: Event) => {
    if ((event as CustomEvent<string>).detail === id) then();
  };
  window.addEventListener(MARKED, hear);
  return () => window.removeEventListener(MARKED, hear);
}

/** Sent by a page that offers Add itself (an empty shelf), so the shell opens its Add dialog. */
export const ADD = "library:add";

/** Asks the shell for the Add dialog, as its own Add button and the `n` key do. */
export function askToAdd() {
  window.dispatchEvent(new Event(ADD));
}

/** Sent by Feeds with how many entries are unread, so the sidebar's count follows unasked. */
export const UNREAD = "library:unread";

/** Tells the sidebar how many entries of Feeds are unread, which the page has just worked out. */
export function unreadChanged(total: number) {
  window.dispatchEvent(new CustomEvent<number>(UNREAD, { detail: total }));
}

/**
 * Sent by the shell when the window is looked at again after a few seconds away (`visible.ts`):
 * something may have been saved, read or moved elsewhere, so a page with a list reads it again.
 */
export const SEEN_AGAIN = "library:seen-again";

/** Sent after a Collection was made, changed, removed or used, so the sidebar's list follows. */
export const COLLECTIONS_CHANGED = "library:collections-changed";

/** Sent once somebody signed in, here or again after their session had ended. */
export const SIGNED_IN = "library:signed-in";
