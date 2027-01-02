import { visibleText } from "@library/extractor/server";
import type { Library } from "./library";

/** A kept page larger than this is not read again to compare: it is no stub. */
const MAX_KEPT_BYTES = 5 * 1024 * 1024;
/** How much more a page has to say before it takes the place of the kept one: a share of it... */
const MORE = 1.5;
/** ...and this many characters, which is about three paragraphs. */
const MORE_CHARS = 1_500;

/**
 * Whether a page the member's browser sends says clearly more than the one it sent before (decision
 * 1972): the whole article, where the first showed its opening and a way to sign in. Every load of
 * a page differs a little, and a press of the extension's button is also how highlights are brought
 * back (decision 706), so anything less leaves the item as it is.
 */
export async function saysMore(
  env: Pick<Env, "SNAPSHOTS">,
  library: Library,
  itemId: string,
  html: string,
): Promise<boolean> {
  const kept = await library.getSnapshot(itemId);
  if (kept?.captureMethod !== "client" || !kept.contentType.startsWith("text/html")) return false;
  if (kept.size > MAX_KEPT_BYTES) return false;
  const before = await (await env.SNAPSHOTS.get(kept.key))?.text();
  if (before === undefined) return false;
  const had = length(before);
  const has = length(html);
  return has >= had * MORE && has >= had + MORE_CHARS;
}

const length = (html: string) => visibleText(html).replace(/\s+/g, " ").length;
