/**
 * The address each list of the app is first read from. It is asked for ahead, at the app's start
 * (#857) and for reading offline (#955), by code that must name the very address the page will: an
 * answer to another one is of no use to it.
 */
import type { Shelf } from "@library/schema";
import type { Api } from "./api";
import { inOrderOf, orderOf } from "./list-order";
import { FIRST_PAGE } from "./offline-rules";

export { FIRST_PAGE };

/** The query of a shelf's first page, as the Library sends it. */
export const shelfPage = (shelf: Shelf) => ({ limit: FIRST_PAGE, shelf });

/** The shelf the Library shows at an address, or null where it shows none or is asked for more. */
export function shelfAt(path: string, search: string): Shelf | null {
  if (path === "/reference") return "reference";
  if (path !== "/") return null;
  const asked = new URLSearchParams(search).get("shelf");
  // Any other word opens Unread, as `viewFrom` in `Library.tsx` has it; All may be filtered.
  return asked === "stacks" || asked === "done" ? asked : asked === "all" ? null : "reading";
}

/** The same page in the order this tab last showed the shelf in, which is how it opens on it. */
export const openingPage = (shelf: Shelf) => ({
  ...shelfPage(shelf),
  ...inOrderOf(orderOf(shelf)),
});

/** How each list a tab or a place opens on is read: its first page, at the page's own address. */
export const firstPages = (api: Api): (() => Promise<unknown>)[] => [
  () => api.listItems(shelfPage("reading")),
  () => api.listItems(shelfPage("reference")),
  () => api.listItems(shelfPage("stacks")),
  () => api.listItems(shelfPage("done")),
  // All, without a filter.
  () => api.listItems({ limit: FIRST_PAGE }),
  () => api.upNext(),
  () => api.entries({ view: "unread" }),
  () => api.connectors(),
  () => api.encyclopedia(),
  () => api.pitches(),
  () => api.drafts(),
];
