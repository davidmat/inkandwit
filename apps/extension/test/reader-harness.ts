/**
 * The reader in a page, for the browser tests: renders an item from the fake API with
 * packages/reader, shows its highlights, and makes highlights from selections as the web app does.
 */
import { ReaderView } from "@library/reader";
import "@library/reader/painted";
import type { Highlight, ItemContent } from "@library/schema";

const root = document.getElementById("reader") as HTMLElement;
const itemId = new URLSearchParams(location.search).get("item") ?? "";
const content = (await (await fetch(`/items/${itemId}/content`)).json()) as ItemContent;
const view = new ReaderView(root, content.blocks);
const { highlights } = (await (await fetch(`/items/${itemId}/highlights`)).json()) as {
  highlights: Highlight[];
};
for (const highlight of highlights)
  if (highlight.position) view.show({ id: highlight.id, position: highlight.position });

/** Selects the first occurrence of `text` inside one rendered element, as a reader would. */
function select(text: string): Range {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = (node as Text).data.indexOf(text);
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + text.length);
    return range;
  }
  throw new Error(`"${text}" is not in the reader`);
}

Object.assign(window, {
  harness: {
    /** Highlights `text` in the reader: the selector carries a position in the text model. */
    async highlight(text: string): Promise<Highlight> {
      const selector = view.selectorFor(select(text));
      if (!selector) throw new Error("no selector");
      const response = await fetch(`/items/${itemId}/highlights`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selector),
      });
      return ((await response.json()) as { highlight: Highlight }).highlight;
    },
    /** The text of each highlight shown in the reader, by highlight ID. */
    shown(): Record<string, string> {
      const shown: Record<string, string> = {};
      for (const mark of Array.from(root.querySelectorAll<HTMLElement>("mark[data-highlight]"))) {
        const id = mark.dataset.highlight as string;
        shown[id] = (shown[id] ?? "") + mark.textContent;
      }
      return shown;
    },
  },
});
document.body.dataset.ready = "true";
