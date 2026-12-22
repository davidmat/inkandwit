import type { Block } from "@library/schema";
import { htmlToBlocks } from "./blocks";
import { normaliseCodeBlocks, normaliseWidgets, parseDocument } from "./dom";
import { withRoomForDrawings } from "./drawing";
import { normaliseEmbeds } from "./embeds";

/**
 * An entry's content, as a feed carries it, in canonical blocks (docs/periodicals-reader.md,
 * decision 431). Feed HTML is never stored or shown as it is: scripts, styles, forms, frames and
 * event handlers have no block, so they cannot reach a reader. Images whose declared width or
 * height is 0 or 1 are tracking pixels and are dropped. A button's content stays (a player's
 * picture), and an embedded post with no text becomes a link to it. `baseUrl` resolves what
 * the feed left relative: the entry's address.
 */
export function feedBlocks(html: string, baseUrl: string): Block[] {
  const document = parseDocument(
    `<!DOCTYPE html><html><body><div id="__feed">${html}</div></body></html>`,
  );
  const root = document.getElementById("__feed");
  if (!root) return [];
  for (const image of Array.from(root.querySelectorAll("img"))) {
    const width = image.getAttribute("width")?.trim();
    const height = image.getAttribute("height")?.trim();
    if (width === "0" || width === "1" || height === "0" || height === "1") image.remove();
  }
  // A click-to-load player keeps its picture: the button around it has no block.
  for (const button of Array.from(root.querySelectorAll("button")))
    button.replaceWith(...Array.from(button.childNodes));
  normaliseEmbeds(document);
  // A quotation of nothing but links without words shows where they lead.
  for (const link of Array.from(root.querySelectorAll("blockquote a[href]")))
    if (!link.textContent?.trim() && !link.querySelector("img"))
      link.textContent = link.getAttribute("href") ?? "";
  normaliseWidgets(document);
  normaliseCodeBlocks(document);
  return withRoomForDrawings(htmlToBlocks(root, { baseUrl }));
}
