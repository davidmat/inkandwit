/**
 * The address each list of the Library is first read from. It is asked for ahead, at the app's
 * start (#857), by code that must name the very address the page will: an answer to another one
 * is of no use to it.
 */
import type { Shelf } from "@library/schema";

/** Items of a list's first page: the Library's `PAGE_SIZE`, which a test compares it with. */
export const FIRST_PAGE = 50;

/** The query of a shelf's first page, as the Library sends it. */
export const shelfPage = (shelf: Shelf) => ({ limit: FIRST_PAGE, shelf });

/** The shelf the Library shows at an address, or null where it shows none or is asked for more. */
export function shelfAt(path: string, search: string): Shelf | null {
  if (path === "/reference") return "reference";
  if (path !== "/") return null;
  const asked = new URLSearchParams(search).get("shelf");
  if (asked === null) return "reading";
  return asked === "done" || asked === "stacks" || asked === "reading" ? asked : null;
}
