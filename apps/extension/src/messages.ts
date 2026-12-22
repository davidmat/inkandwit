/** Messages between the content script and the service worker. */
import type { Collection, Highlight, ItemType, Note } from "@library/schema";

export interface PageHighlights {
  itemId: string;
  highlights: Highlight[];
  notes: Note[];
}

/** Content script to service worker. */
export type Request =
  | { type: "page-highlights"; url: string }
  | { type: "create-highlight"; itemId: string; quote: string; prefix: string; suffix: string }
  | { type: "create-collection"; name: string }
  | { type: "set-collections"; itemId: string; collectionIds: string[] }
  | { type: "add-note"; itemId: string; body: string }
  /** Edits the note the confirmation added, rather than adding a second one. */
  | { type: "edit-note"; noteId: string; body: string }
  /** Opens the extension's connect page (decision 507). */
  | { type: "connect" }
  /** From the connect page: the hand-off's one-time code, to exchange for the session. */
  | { type: "redeem"; code: string }
  /** From the connect page: whether the extension holds a session (#240). */
  | { type: "connected" }
  /** From the connect page: ends the extension's session, here and on the API (#240). */
  | { type: "disconnect" };

/** Service worker to content script. */
export type Command =
  | { type: "capture" }
  | {
      type: "saved";
      itemId: string;
      itemType: ItemType;
      collections: Collection[];
      /** Up to three Collections that fit the item, best first (decision 200). */
      suggested: string[];
      collectionIds: string[];
      dismissAfterMs: number;
    }
  /** `connect`: the extension is not connected, so the message offers to connect it. */
  | { type: "save-failed"; reason: string; connect?: boolean }
  /** The alternative text of the image at `src` on the page, for a capture. */
  | { type: "image-alt"; src: string }
  /** Tells the page how capturing an image went. */
  | { type: "captured"; ok: boolean; message: string; connect?: boolean }
  | { type: "refresh-highlights" };

export type Reply<T> = { ok: true; value: T } | { ok: false; error: string; status?: number };
