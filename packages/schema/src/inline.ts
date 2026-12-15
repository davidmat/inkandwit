/** Helpers on content that need no validation library, so browser bundles can leave zod out. */
import type { Inline } from "./content";

/** The most HTML `POST /items` takes with a page (a larger page is fetched by its address). */
export const MAX_PAGE_HTML = 20_000_000;
/** The longest image address `POST /items/:id/captures` takes. */
export const MAX_CAPTURE_SOURCE = 4000;
/** The longest alt text `POST /items/:id/captures` takes. */
export const MAX_CAPTURE_ALT = 2000;

/** Plain text of a run of inlines, as a reader would select it. */
export function inlineText(content: Inline[]): string {
  return content.map((part) => ("math" in part ? part.math : part.text)).join("");
}
