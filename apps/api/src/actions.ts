/**
 * Library actions shared by the HTTP API and the MCP server (decision 170): handing a new item to
 * the pipeline, and making a highlight from a quote. Each takes extra statements so that a caller
 * that must log the action (an MCP client) writes the log in the same transaction.
 */
import { rectsFor } from "@library/reader/layout";
import {
  anchor,
  anchorIgnoringWhitespace,
  contentText,
  describe,
  timeAt,
} from "@library/reader/text";
import type { Highlight, Item, Note, Position } from "@library/schema";
import { forgetFetchedFile, pageLayout } from "./documents";
import { Highlights } from "./highlights";
import type { Library } from "./library";
import { incomingKey, type PipelineMessage } from "./pipeline";
import { stageFault } from "./reasons";

/**
 * Hands a new item to the pipeline: stores the client's page (if any) and queues the snapshot.
 * Returns why that failed, after saying so on the item instead of leaving it queued.
 */
export async function startProcessing(
  env: Env,
  library: Library,
  itemId: string,
  html?: string,
): Promise<string | null> {
  try {
    if (html !== undefined)
      await env.SNAPSHOTS.put(incomingKey(library.userId, itemId), html, {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
      });
    await env.INGEST.send({
      stage: "snapshot",
      userId: library.userId,
      itemId,
    } satisfies PipelineMessage);
    return null;
  } catch (error) {
    const reason = `could not start processing: ${(error as Error).message}`;
    stageFault("snapshot");
    await library.recordFailure(itemId, "snapshot", reason);
    await env.SNAPSHOTS.delete(incomingKey(library.userId, itemId)).catch(() => {});
    return reason;
  }
}

/**
 * A save found the page already kept (`Library.savedPage`). A failed item is sent through the
 * pipeline again, for the server to fetch, so what the save attaches to is not left dead; any
 * other item is left as it is (decision 752).
 */
export async function retryIfFailed(
  env: Env,
  library: Library,
  kept: { action: "recapture" | "same"; item: Item },
): Promise<void> {
  if (kept.item.status !== "failed") return;
  if (!(await library.restartCapture(kept.item.id))) return;
  try {
    await forgetFetchedFile(env, library.userId, kept.item);
    await env.INGEST.send({
      stage: "snapshot",
      userId: library.userId,
      itemId: kept.item.id,
    } satisfies PipelineMessage);
  } catch {
    // It stays the failed item it was; the next save tries again.
    await library.abandonRestart(kept.item);
  }
}

export interface QuoteSelection {
  quote: string;
  prefix?: string | undefined;
  suffix?: string | undefined;
  position?: Position | null | undefined;
  note?: string | undefined;
}

export type HighlightOutcome =
  | { highlight: Highlight; note: Note | null }
  | { error: "missing" }
  | { error: "processing"; status: string }
  | { error: "not_found" };

/**
 * Creates a highlight. The quote must be in the item's canonical content: at the given position,
 * or found by quote and context when there is none (a client without the text model).
 */
export async function highlightQuote(
  env: Env,
  library: Library,
  itemId: string,
  selection: QuoteSelection,
  extra?: (highlight: Highlight, note: Note | null) => D1PreparedStatement[],
): Promise<HighlightOutcome> {
  const content = await library.getContent(itemId);
  if (!content) {
    const item = await library.getItem(itemId);
    if (!item) return { error: "missing" };
    return { error: "processing", status: item.status };
  }
  const text = contentText(content.blocks);
  const { quote, prefix, suffix, position, note } = selection;
  const selector = {
    quote,
    prefix: prefix ?? "",
    suffix: suffix ?? "",
    position: position ?? null,
  };
  // A selection on the live page differs from the content in whitespace only, so a quote that
  // is not found as written is looked for again ignoring whitespace (decision 121).
  const found =
    position && text.slice(position.start, position.end) === quote
      ? position
      : (anchor(text, selector) ?? anchorIgnoringWhitespace(text, selector));
  if (!found) return { error: "not_found" };
  // On a transcript the highlight carries the time it is spoken at; on a PDF, its rectangles.
  const layout = await pageLayout(env.SNAPSHOTS, library.userId, itemId);
  const created = await new Highlights(env.DB, library.userId).create(
    itemId,
    { ...describe(text, found), position: found },
    note,
    { time: timeAt(content.blocks, found), rects: layout ? rectsFor(layout, found) : null },
    extra,
  );
  // Linking runs in the pipeline; the highlight is saved whether or not the queue takes it now.
  await env.INGEST.send({
    stage: "connect",
    userId: library.userId,
    itemId,
    highlightId: created.highlight.id,
  } satisfies PipelineMessage).catch(() => {});
  return created;
}
