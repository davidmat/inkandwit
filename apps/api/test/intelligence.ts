/** Helpers for the milestone 5 tests: saved, enriched items and highlights through the API. */
import { contentText, describe as describeSpan } from "@library/reader/text";
import { type Highlight, ItemContent, type Note, SaveResponse } from "@library/schema";
import type { StageDeps } from "../src/pipeline";
import { call, drainQueue, noFetch, queued } from "./helpers";

export function article(title: string, paragraphs: string[]): string {
  return `<!doctype html><html lang="en"><head><title>${title}</title></head><body>
<article><h1>${title}</h1>
${paragraphs.map((p) => `<p>${p}</p>`).join("\n")}
</article></body></html>`;
}

/** For a page with figures whose pictures its site no longer gives. */
export const withoutPictures: StageDeps = {
  ...noFetch,
  fetchFile: async () => new Response("gone", { status: 404 }),
};

/** Saves a page with client content and runs the pipeline to the end. */
export async function saveAndProcess(
  cookie: string,
  url: string,
  html: string,
  deps: StageDeps = noFetch,
): Promise<string> {
  const response = await call("/items", {
    method: "POST",
    cookie,
    body: JSON.stringify({ url, html }),
  });
  const { id } = SaveResponse.parse(await response.json());
  await drainQueue(deps);
  return id;
}

/** Highlights a passage of an item's content through the API, then runs the connect stage. */
export async function highlightPassage(
  cookie: string,
  itemId: string,
  quote: string,
  note?: string,
): Promise<{ highlight: Highlight; note: Note | null }> {
  const content = ItemContent.parse(
    await (await call(`/items/${itemId}/content`, { cookie })).json(),
  );
  const text = contentText(content.blocks);
  const start = text.indexOf(quote);
  if (start < 0) throw new Error(`"${quote}" is not in the item`);
  const selector = describeSpan(text, { start, end: start + quote.length });
  const response = await call(`/items/${itemId}/highlights`, {
    method: "POST",
    cookie,
    body: JSON.stringify({ ...selector, ...(note ? { note } : {}) }),
  });
  if (response.status !== 201) throw new Error(`highlight failed: ${await response.text()}`);
  const created = (await response.json()) as { highlight: Highlight; note: Note | null };
  await drainQueue();
  return created;
}

export function clearQueue() {
  queued.length = 0;
}
