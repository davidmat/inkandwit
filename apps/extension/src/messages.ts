/** Messages between the content script, the Connect page and the service worker. */
import type { Collection, Highlight, ItemType, Note, Shelf } from "@library/schema";

export interface PageHighlights {
  itemId: string;
  highlights: Highlight[];
  notes: Note[];
}

/** From the content script, which runs in a web page's process and is trusted with no more. */
export type PageRequest =
  | { type: "page-highlights"; url: string }
  | { type: "create-highlight"; itemId: string; quote: string; prefix: string; suffix: string }
  | { type: "create-collection"; name: string }
  | { type: "set-collections"; itemId: string; collectionIds: string[] }
  | { type: "move"; itemId: string; shelf: Shelf }
  | { type: "add-note"; target: "item" | "highlight"; targetId: string; body: string }
  /** Edits the note a card added, rather than adding a second one. */
  | { type: "edit-note"; noteId: string; body: string }
  /** Opens the extension's connect page (decision 507). */
  | { type: "connect" };

/** What the connect page shows of the connection. */
export interface Connection {
  connected: boolean;
  /** The account's name; null when it could not be asked. */
  name: string | null;
  /** The title of the page whose save failed for want of a connection, to save it now. */
  waiting: string | null;
}

/** From the extension's own Connect page only: these touch the connection (decision 1472). */
export type ConnectRequest =
  /** The hand-off's one-time code, to exchange for the session. */
  | { type: "redeem"; code: string }
  /** Whether the extension holds a session, and whose (#240, #780). */
  | { type: "connection" }
  /** Ends the extension's session, here and on the API (#240). */
  | { type: "disconnect" }
  /** Saves the page whose save failed before the extension was connected. */
  | { type: "save-waiting" };

/** The types of the messages the service worker takes from the Connect page alone. */
export const CONNECT_ONLY: readonly string[] = [
  "redeem",
  "connection",
  "disconnect",
  "save-waiting",
] satisfies ConnectRequest["type"][];

export type Request = PageRequest | ConnectRequest;

/** The Collections of the save card: they follow once the API has answered. */
export interface CardCollections {
  collections: Collection[];
  /** Up to three Collections that fit the item, best first (decision 200). */
  suggested: string[];
  collectionIds: string[];
}

/** A page's content as captured; `html` is null when it is too large to send. */
export interface Captured {
  html: string | null;
}

/** Service worker to content script. */
export type Command =
  /** The card, at once: "Saving…" (#778). */
  | { type: "saving" }
  | { type: "capture" }
  | {
      type: "saved";
      itemId: string;
      itemType: ItemType;
      /** The shelf the item is on. */
      shelf: Shelf | null;
      /** The page was in the library before this save (#779). */
      kept: boolean;
      /** Why the page went by its address and not as it is seen, if it did. */
      byAddress: "too-large" | "unread" | null;
    }
  | ({ type: "collections"; itemId: string } & CardCollections)
  /** `connect`: the extension is not connected, so the message offers to connect it. */
  | { type: "failed"; message: string; connect?: boolean }
  /** Something was done, or there is nothing to do: a message that leaves by itself. */
  | { type: "told"; message: string }
  /** The button or its shortcut again: the keyboard goes into the card that is there (#774). */
  | { type: "focus-card"; connected: boolean }
  /** Keeps the page's selection, for the highlight that follows. Answers whether there is one. */
  | { type: "hold-selection" }
  /** Highlights the selection that was kept, on the page's item. */
  | { type: "highlight-held"; itemId: string }
  /** The alternative text of the image at `src` on the page, for a capture. */
  | { type: "image-alt"; src: string }
  /** An image of the page was captured. */
  | { type: "captured"; message: string }
  | { type: "refresh-highlights" };

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };
