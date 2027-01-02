/**
 * Media captures (milestone 14, decision 217): an image in the content or on a live page, a region
 * of a PDF page, or a moment in a video. A capture is a highlight whose media is stored in R2; the
 * connect stage writes its description (the `describe` workload, or the `watch` workload for a
 * YouTube moment, which has no picture: decision 421) before it embeds and links it, so it is found
 * by search. A moment of a video in an item's body names that video and never has a picture
 * (decision 1054). An item marked "do not process" sends nothing to a model provider: its captures keep
 * no description (decision 33).
 */
import { BudgetRefused, DESCRIBE_INSTRUCTIONS, type Models } from "@library/ai";
import { blockText, contentText } from "@library/reader/text";
import {
  type Block,
  CAPTURE_MEDIA_TYPES,
  type Capture,
  type CreateCapture,
  type Highlight,
  MAX_CAPTURE_BYTES,
  type Note,
  type PageRect,
  type PdfLayout,
  type TimeRange,
} from "@library/schema";
import { FetchError, publicFetch, readCapped } from "@library/schema/fetch";
import { USER_AGENT } from "@library/schema/robot";
import { platformVideo } from "@library/schema/urls";
import { mediaOf } from "./body-media";
import { pageLayout } from "./documents";
import { Highlights } from "./highlights";
import type { Library } from "./library";
import { youtubeUrl } from "./media";
import { addStored, deleteStored, holdRoom, NO_ROOM } from "./storage";
import { newId, now } from "./util";

/** Seconds of transcript kept on each side of a video moment. */
export const MOMENT_CONTEXT_SECONDS = 20;
/** Seconds of video the video model watches on each side of a YouTube moment. */
const MOMENT_CLIP_SECONDS = 5;

/** Where a capture's media is stored: under its item, so deleting the item for good removes it. */
export function captureKey(userId: string, itemId: string, highlightId: string): string {
  return `captures/${userId}/${itemId}/${highlightId}`;
}

/** Where a picture of an EPUB, or one written into a page, is stored, and the address its content block points to. */
export function assetKey(userId: string, itemId: string, name: string): string {
  return `renditions/${userId}/${itemId}/assets/${name}`;
}

/** An address in content that names one of the item's stored images: `/items/<id>/assets/<name>`. */
export const ASSET_PATH = /^\/items\/([A-Za-z0-9-]+)\/assets\/([A-Za-z0-9._-]+)$/;

/**
 * The stored image an address names, as content stores it (`/items/<id>/assets/<name>`), whether
 * the client sent it as stored or made absolute by `GET /items/:id/content`; null for any other.
 */
export function assetPath(source: string): string | null {
  if (ASSET_PATH.test(source)) return source;
  try {
    const url = new URL(source);
    return ASSET_PATH.test(url.pathname) && !url.search ? url.pathname : null;
  } catch {
    return null;
  }
}

export function base64Bytes(data: string): Uint8Array {
  let binary: string;
  try {
    binary = atob(data);
  } catch {
    throw new CaptureError("the image is not valid base64", 422);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

type StoredImage = { bytes: Uint8Array; mediaType: string };

/** Whether the bytes start the way an image of that type does, so a stored type is never a lie. */
export function looksLike(bytes: Uint8Array, mediaType: string): boolean {
  const starts = (...signature: number[]) => signature.every((b, i) => bytes[i] === b);
  const ascii = (from: number, text: string) =>
    [...text].every((c, i) => bytes[from + i] === c.charCodeAt(0));
  switch (mediaType) {
    case "image/png":
      return starts(0x89, 0x50, 0x4e, 0x47);
    case "image/jpeg":
      return starts(0xff, 0xd8, 0xff);
    case "image/gif":
      return ascii(0, "GIF8");
    case "image/webp":
      return ascii(0, "RIFF") && ascii(8, "WEBP");
    case "image/avif":
      return ascii(4, "ftyp");
    case "image/svg+xml": {
      const head = new TextDecoder().decode(bytes.subarray(0, 1024)).trimStart();
      return head.startsWith("<") && /<svg[\s>]/i.test(new TextDecoder().decode(bytes));
    }
    default:
      return false;
  }
}

function imageType(contentType: string | null | undefined): string | null {
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  return (CAPTURE_MEDIA_TYPES as readonly string[]).includes(type) ? type : null;
}

/**
 * The bytes of an image by its address: one of the item's own stored images (an EPUB's), or an
 * image on the web. A web address must name a public host, checked again on every redirect, and the
 * body is read only up to the capture limit. Refuses what is not an image or is larger than a
 * capture may be.
 */
export async function fetchImage(
  env: Pick<Env, "SNAPSHOTS">,
  userId: string,
  itemId: string,
  source: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StoredImage> {
  const asset = ASSET_PATH.exec(assetPath(source) ?? "");
  if (asset) {
    if (asset[1] !== itemId) throw new CaptureError("the image belongs to another item", 422);
    const object = await env.SNAPSHOTS.get(assetKey(userId, itemId, asset[2] as string));
    const mediaType = imageType(object?.httpMetadata?.contentType);
    if (!object || !mediaType) throw new CaptureError("the image is not in the item", 422);
    return { bytes: new Uint8Array(await object.arrayBuffer()), mediaType };
  }
  let fetched: Awaited<ReturnType<typeof publicFetch>>;
  try {
    const url = new URL(source);
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new CaptureError("only images on the web can be fetched; send the image itself", 422);
    fetched = await publicFetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "image/*" },
      timeoutMs: IMAGE_TIMEOUT_MS,
      fetch: fetchImpl,
    });
  } catch (error) {
    if (error instanceof CaptureError) throw error;
    if (error instanceof TypeError) throw new CaptureError("the image's address is not valid", 422);
    if (error instanceof FetchError && error.failure === "host")
      throw new CaptureError("only images on public hosts can be fetched", 422);
    if (error instanceof FetchError && error.failure === "address")
      throw new CaptureError("only images on the web can be fetched; send the image itself", 422);
    throw new CaptureError("the image could not be fetched", 422);
  }
  const { response } = fetched;
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new CaptureError("the image could not be fetched", 422);
  }
  try {
    return await imageIn(response);
  } catch (error) {
    if (error instanceof CaptureError) throw error;
    throw new CaptureError("the image could not be fetched", 422);
  }
}

/**
 * The image an answer holds, read only up to the capture limit. Throws `CaptureError` for what is
 * no image or is too large, and the failure as it is when the body breaks off.
 */
export async function imageIn(response: Response): Promise<StoredImage> {
  const mediaType = imageType(response.headers.get("content-type"));
  if (!mediaType) {
    await response.body?.cancel().catch(() => {});
    throw new CaptureError("the address is not an image", 422);
  }
  let bytes: Uint8Array;
  try {
    bytes = await readCapped(response, MAX_CAPTURE_BYTES);
  } catch (error) {
    if (error instanceof FetchError && error.failure === "size")
      throw new CaptureError("the image is too large", 413);
    throw error;
  }
  if (!looksLike(bytes, mediaType)) throw new CaptureError("the address is not an image", 422);
  return { bytes, mediaType };
}

/** An image is fetched within this long, body included. */
const IMAGE_TIMEOUT_MS = 20_000;

export class CaptureError extends Error {
  constructor(
    message: string,
    readonly status: 403 | 404 | 409 | 413 | 422,
  ) {
    super(message);
  }
}

/** An image block's caption, or else its alternative text: the text that goes with the image. */
function imageText(blocks: Block[], source: string, alt: string): string {
  const visit = (list: Block[]): string | null => {
    for (const block of list) {
      if (block.type === "image" && block.src === source)
        return (block.caption ? blockText(block) : "") || block.alt;
      const inner =
        block.type === "list" ? block.items.flat() : block.type === "quote" ? block.blocks : null;
      const found = inner ? visit(inner) : null;
      if (found !== null) return found;
    }
    return null;
  };
  return (visit(blocks) || alt).trim();
}

/** The text a PDF region covers: every run of the text model drawn mostly inside it. */
export function regionText(text: string, layout: PdfLayout, rect: PageRect): string {
  const page = layout.pages[rect.page];
  if (!page) return "";
  const parts: string[] = [];
  for (const span of page.spans) {
    const cx = span.x + span.w / 2;
    const cy = span.y + span.h / 2;
    if (cx >= rect.x && cx <= rect.x + rect.w && cy >= rect.y && cy <= rect.y + rect.h)
      parts.push(text.slice(span.o, span.o + span.l));
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** The transcript around a moment, and the stretch of media it covers. */
export function transcriptAround(
  blocks: Block[],
  at: number,
  seconds = MOMENT_CONTEXT_SECONDS,
): { text: string; time: TimeRange | null } {
  const parts: string[] = [];
  let start: number | null = null;
  let end: number | null = null;
  for (const block of blocks) {
    if (block.type !== "paragraph" || !block.time) continue;
    if (block.time.end < at - seconds || block.time.start > at + seconds) continue;
    parts.push(blockText(block));
    start = start === null ? block.time.start : Math.min(start, block.time.start);
    end = end === null ? block.time.end : Math.max(end, block.time.end);
  }
  return {
    text: parts.join("\n").trim(),
    time: start === null || end === null ? null : { start, end },
  };
}

/**
 * Creates a capture on an item. The client's image is stored as it is; an image named only by its
 * address is fetched. A video moment keeps the frame the client drew (a video file); a YouTube
 * moment has none, and neither has a moment of a video in the body, whatever the client sent.
 */
export async function createCapture(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "INGEST">,
  library: Library,
  itemId: string,
  request: CreateCapture & { alt?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ highlight: Highlight; note: Note | null }> {
  const item = await library.getItem(itemId);
  if (!item) throw new CaptureError("not found", 404);
  const content = await library.getContent(itemId);
  if (!content) throw new CaptureError("the item is still being processed", 409);
  const id = newId();
  const inBody = request.kind === "video_moment" ? request.src : undefined;
  let image: StoredImage | null =
    request.image && inBody === undefined
      ? { bytes: base64Bytes(request.image.data), mediaType: request.image.mediaType }
      : null;
  if (image && image.bytes.byteLength > MAX_CAPTURE_BYTES)
    throw new CaptureError("the image is too large", 413);
  if (image && !looksLike(image.bytes, image.mediaType))
    throw new CaptureError("the image is not the type it says", 422);

  let quote = "";
  let time: TimeRange | null = null;
  let rects: PageRect[] | null = null;
  let source: string | null = null;
  let at: number | null = null;
  if (request.kind === "image") {
    source = assetPath(request.source) ?? request.source;
    image ??= await fetchImage(env, library.userId, itemId, source, fetchImpl);
    quote = imageText(content.blocks, source, request.alt ?? "");
  } else if (request.kind === "pdf_region") {
    if (item.type !== "pdf") throw new CaptureError("only a PDF has page regions", 409);
    const layout = await pageLayout(env.SNAPSHOTS, library.userId, itemId);
    if (!layout?.pages[request.rect.page]) throw new CaptureError("the PDF has no such page", 422);
    quote = regionText(contentText(content.blocks), layout, request.rect);
    rects = [request.rect];
  } else {
    let said = content.blocks;
    if (inBody !== undefined) {
      const video = mediaOf(content.blocks).find(
        (block) => block.type === "video" && block.src === inBody,
      );
      if (!video) throw new CaptureError("not found", 404);
      source = inBody;
      said = video.transcript ?? [];
    } else if (item.type !== "video") throw new CaptureError("only a video has moments", 409);
    at = Math.round(request.at * 10) / 10;
    const around = transcriptAround(said, at);
    quote = around.text;
    time = around.time;
  }

  const mediaKey = image ? captureKey(library.userId, itemId, id) : null;
  if (image && mediaKey) {
    // A capture's picture is a file the library keeps, so it needs room (decision 870). A moment
    // of a video without a picture needs none.
    if (!(await holdRoom(env.DB, library.userId, image.bytes.byteLength)))
      throw new CaptureError(NO_ROOM, 403);
    try {
      await env.SNAPSHOTS.put(mediaKey, image.bytes, {
        httpMetadata: { contentType: image.mediaType },
      });
    } catch (error) {
      await addStored(env.DB, library.userId, -image.bytes.byteLength).catch(() => {});
      throw error;
    }
  }
  const capture: Capture = {
    source,
    mediaType: image?.mediaType ?? null,
    at,
    description: null,
    // An item marked "do not process" sends nothing to a model provider (decision 33).
    descriptionStatus: item.doNotProcess ? "skipped" : "pending",
  };
  const highlights = new Highlights(env.DB, library.userId);
  const created = await highlights
    .createCapture(
      id,
      itemId,
      { kind: request.kind, quote, time, rects, capture, mediaKey },
      request.note,
    )
    .catch(async (error) => {
      // A capture that was not kept leaves no picture and holds no room (#828). One whose answer
      // was lost was kept after all, and where nobody can say, its picture stays.
      const kept = await highlights.get(id).catch(() => undefined);
      if (mediaKey && kept === null)
        await deleteStored(env, library.userId, mediaKey).catch(() => {});
      throw error;
    });
  if (capture.descriptionStatus === "pending")
    await env.INGEST.send({
      stage: "connect",
      userId: library.userId,
      itemId,
      highlightId: id,
    }).catch(() => {});
  return created;
}

/**
 * Asks again for the description of a capture that has none because it could not be made. False
 * for one that has nothing to ask: it is described, or never will be (decision 1054).
 */
export async function describeAgain(
  env: Pick<Env, "DB" | "INGEST">,
  library: Library,
  highlight: Highlight,
): Promise<boolean> {
  const status = highlight.capture?.descriptionStatus;
  if (status === "pending") return true;
  if (status !== "failed") return false;
  const { id: highlightId, itemId } = highlight;
  // The job first: a capture that says "pending" always has one, which the sweep looks after.
  await library.jobRow(itemId, "connect", "queued", now(), highlightId).run();
  await new Highlights(env.DB, library.userId).updateCapture(highlight, {
    descriptionStatus: "pending",
  });
  await env.INGEST.send({ stage: "connect", userId: library.userId, itemId, highlightId }).catch(
    () => {},
  );
  return true;
}

/** What follows when a capture's runs all died: it says so, and can be asked again. */
export async function giveUpDescription(
  db: D1Database,
  userId: string,
  highlightId: string,
): Promise<void> {
  const highlights = new Highlights(db, userId);
  const highlight = await highlights.get(highlightId);
  if (highlight?.capture?.descriptionStatus === "pending")
    await highlights.updateCapture(highlight, { descriptionStatus: "failed" });
}

const WATCH_PROMPT =
  "Describe in two to four plain English sentences what is on screen in this part of the video: the scene, any slide, code, diagram or text and what it says. Do not describe the speech.";

/** The image types vision models take as images. */
const VISION_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const SVG_MARKUP_CHARS = 12_000;

/** Whether vision models take an image of this type as an image. */
export const isVisionType = (mediaType: string) => VISION_TYPES.includes(mediaType);

/** What the `describe` workload is told of a drawing, which goes to it as markup. */
export const drawingContext = (markup: string) =>
  `The image is an SVG drawing. Its markup:\n${markup.slice(0, SVG_MARKUP_CHARS)}`;

/** The YouTube video a capture is a moment of, which the video model can watch. */
function watchedVideo(highlight: Highlight, item: { url: string }): string | null {
  const { kind, capture } = highlight;
  if (kind !== "video_moment" || !capture || capture.at === null) return null;
  if (!capture.source) return youtubeUrl(item);
  return platformVideo(capture.source)?.platform === "youtube" ? capture.source : null;
}

/** Whether a highlight is a moment that still waits for the video model to describe it. */
export async function waitsToBeWatched(library: Library, highlight: Highlight | null) {
  if (highlight?.capture?.descriptionStatus !== "pending" || highlight.capture.mediaType)
    return false;
  const item = await library.getItem(highlight.itemId);
  return item !== null && watchedVideo(highlight, item) !== null;
}

/**
 * The connect stage's first step for a capture: its description. A YouTube moment has no picture,
 * so the video model watches the seconds around it and says what is on screen (decision 421).
 * Returns the capture as it is afterwards, whose text the stage then embeds.
 *
 * While the account rests the stage waits, and a failed call is tried again with the stage
 * (decision 1899): only on its `last` try does the capture say that no description could be made.
 */
export async function describeCapture(
  env: Pick<Env, "DB" | "SNAPSHOTS">,
  library: Library,
  models: Models,
  highlight: Highlight,
  last: boolean,
): Promise<Highlight> {
  const capture = highlight.capture;
  if (capture?.descriptionStatus !== "pending") return highlight;
  const highlights = new Highlights(env.DB, library.userId);
  const item = await library.getItem(highlight.itemId);
  if (!item) return highlight;
  if (item.doNotProcess) {
    await highlights.updateCapture(highlight, { descriptionStatus: "skipped" });
    return (await highlights.get(highlight.id)) ?? highlight;
  }

  const media = await highlights.mediaOf(highlight.id);
  let image: StoredImage | null = null;
  if (media) {
    const object = await env.SNAPSHOTS.get(media.key);
    if (object)
      image = { bytes: new Uint8Array(await object.arrayBuffer()), mediaType: media.mediaType };
  }

  // Vision models read only raster PNG, JPEG, GIF and WebP. An SVG is described from its markup,
  // and any other image (AVIF) from the text that goes with it.
  let markup: string | null = null;
  if (image && !isVisionType(image.mediaType)) {
    if (image.mediaType === "image/svg+xml") markup = new TextDecoder().decode(image.bytes);
    image = null;
  }

  const context = [
    `Captured from: ${item.title ?? item.url}`,
    markup ? drawingContext(markup) : null,
    highlight.kind === "pdf_region" && highlight.rects?.[0]
      ? `A region of page ${highlight.rects[0].page + 1} of the PDF.`
      : null,
    highlight.kind === "video_moment" && capture.at !== null
      ? `A frame of the video at ${Math.floor(capture.at)} seconds.`
      : null,
    highlight.quote ? `Text that goes with it:\n${highlight.quote.slice(0, 2000)}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  // The video a moment is of: one in the body by its address, otherwise the item's own.
  const moment = highlight.kind === "video_moment" && capture.at !== null ? capture.at : null;
  const inBody = moment !== null ? capture.source : null;
  const watched = watchedVideo(highlight, item);

  let description: string | null = null;
  let status: Capture["descriptionStatus"] = "done";
  try {
    if (image) {
      description = await models.describe(
        { mediaType: image.mediaType, data: image.bytes },
        DESCRIBE_INSTRUCTIONS,
        context,
        "standard",
      );
    } else if (moment !== null && watched) {
      description = (
        await models.watch(watched, WATCH_PROMPT, "standard", {
          maxTokens: 400,
          low: true,
          clip: {
            start: Math.max(0, moment - MOMENT_CLIP_SECONDS),
            end: moment + MOMENT_CLIP_SECONDS,
          },
        })
      ).trim();
    } else if (inBody || (moment !== null && !highlight.quote)) {
      // Nothing here can see it: the moment is known by what is said around it (decision 1054).
      status = "skipped";
    } else if (highlight.quote || markup) {
      description = await models.describe(null, DESCRIBE_INSTRUCTIONS, context, "standard");
    } else status = "failed";
  } catch (error) {
    if (error instanceof BudgetRefused || !last) throw error;
    // The capture is kept, without a description, and its page offers to try again.
    status = "failed";
    console.error("describe failed", (error as Error).message);
  }
  const current = await highlights.get(highlight.id);
  if (!current) return highlight;
  await highlights.updateCapture(current, { description, descriptionStatus: status });
  return (await highlights.get(highlight.id)) ?? highlight;
}
