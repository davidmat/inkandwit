/**
 * Media captures (milestone 14, decision 217): an image in the content or on a live page, a region
 * of a PDF page, or a moment in a video. A capture is a highlight whose media is stored in R2; the
 * connect stage writes its description (the `describe` workload, or the `watch` workload for a
 * YouTube moment, which has no picture: decision 421) before it embeds and links it, so it is found
 * by search. An item marked "do not process" sends nothing to a model provider: its captures keep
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
import { pageLayout } from "./documents";
import { Highlights } from "./highlights";
import type { Library } from "./library";
import { youtubeUrl } from "./media";
import { newId } from "./util";

/** Seconds of transcript kept on each side of a video moment. */
export const MOMENT_CONTEXT_SECONDS = 20;
/** Seconds of video the video model watches on each side of a YouTube moment. */
const MOMENT_CLIP_SECONDS = 5;

/** Where a capture's media is stored: under its item, so deleting the item for good removes it. */
export function captureKey(userId: string, itemId: string, highlightId: string): string {
  return `captures/${userId}/${itemId}/${highlightId}`;
}

/** Where an EPUB's image is stored, and the address its content block points to. */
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
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    throw new CaptureError("the image's address is not valid", 422);
  }
  let response: Response | null = null;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new CaptureError("only images on the web can be fetched; send the image itself", 422);
    if (!isPublicHost(url.hostname))
      throw new CaptureError("only images on public hosts can be fetched", 422);
    response = await fetchImpl(url.href, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; LibraryBot/1.0)", Accept: "image/*" },
      redirect: "manual",
    }).catch(() => null);
    const location =
      response && response.status >= 300 && response.status < 400
        ? response.headers.get("location")
        : null;
    if (!location) break;
    try {
      url = new URL(location, url);
    } catch {
      throw new CaptureError("the image could not be fetched", 422);
    }
    response = null;
  }
  if (!response?.ok) throw new CaptureError("the image could not be fetched", 422);
  const mediaType = imageType(response.headers.get("content-type"));
  if (!mediaType) throw new CaptureError("the address is not an image", 422);
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > MAX_CAPTURE_BYTES) throw new CaptureError("the image is too large", 413);
  const bytes = await readCapped(response, MAX_CAPTURE_BYTES);
  if (!bytes) throw new CaptureError("the image is too large", 413);
  if (!looksLike(bytes, mediaType)) throw new CaptureError("the address is not an image", 422);
  return { bytes, mediaType };
}

const MAX_REDIRECTS = 5;

/**
 * Whether a host name may be fetched: not a loopback, private, link-local or otherwise internal
 * address, and not a name that only resolves inside a network.
 */
export function isPublicHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!host || host === "localhost" || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host))
    return false;
  if (!host.includes(".") && !host.includes(":")) return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (host.includes(":")) {
    if (host === "::" || host === "::1") return false;
    if (/^(fc|fd|fe[89ab])/.test(host)) return false;
    const mapped = /^::ffff:(.+)$/.exec(host);
    if (mapped) return mapped[1]?.includes(".") ? isPublicHost(mapped[1]) : false;
  }
  return true;
}

/** A response body, read until it ends or passes the limit (null then), without buffering more. */
async function readCapped(response: Response, limit: number): Promise<Uint8Array | null> {
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export class CaptureError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 | 413 | 422,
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
 * moment has none.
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
  let image: StoredImage | null = request.image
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
    if (item.type !== "video") throw new CaptureError("only a video has moments", 409);
    at = Math.round(request.at * 10) / 10;
    const around = transcriptAround(content.blocks, at);
    quote = around.text;
    time = around.time;
  }

  const mediaKey = image ? captureKey(library.userId, itemId, id) : null;
  if (image && mediaKey)
    await env.SNAPSHOTS.put(mediaKey, image.bytes, {
      httpMetadata: { contentType: image.mediaType },
    });
  const capture: Capture = {
    source,
    mediaType: image?.mediaType ?? null,
    at,
    description: null,
    // An item marked "do not process" sends nothing to a model provider (decision 33).
    descriptionStatus: item.doNotProcess ? "skipped" : "pending",
  };
  const created = await new Highlights(env.DB, library.userId).createCapture(
    id,
    itemId,
    { kind: request.kind, quote, time, rects, capture, mediaKey },
    request.note,
  );
  if (capture.descriptionStatus === "pending")
    await env.INGEST.send({
      stage: "connect",
      userId: library.userId,
      itemId,
      highlightId: id,
    }).catch(() => {});
  return created;
}

const WATCH_PROMPT =
  "Describe in two to four plain English sentences what is on screen in this part of the video: the scene, any slide, code, diagram or text and what it says. Do not describe the speech.";

/** The image types vision models take as images. */
const VISION_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
const SVG_MARKUP_CHARS = 12_000;

/**
 * The connect stage's first step for a capture: its description. A YouTube moment has no picture,
 * so the video model watches the seconds around it and says what is on screen (decision 421).
 * Returns the capture as it is afterwards, whose text the stage then embeds.
 */
export async function describeCapture(
  env: Pick<Env, "DB" | "SNAPSHOTS">,
  library: Library,
  models: Models,
  highlight: Highlight,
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
  if (image && !(VISION_TYPES as readonly string[]).includes(image.mediaType)) {
    if (image.mediaType === "image/svg+xml")
      markup = new TextDecoder().decode(image.bytes).slice(0, SVG_MARKUP_CHARS);
    image = null;
  }

  const context = [
    `Captured from: ${item.title ?? item.url}`,
    markup ? `The image is an SVG drawing. Its markup:\n${markup}` : null,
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
    } else if (highlight.kind === "video_moment" && capture.at !== null && youtubeUrl(item)) {
      description = (
        await models.watch(youtubeUrl(item) as string, WATCH_PROMPT, "standard", {
          maxTokens: 400,
          low: true,
          clip: {
            start: Math.max(0, capture.at - MOMENT_CLIP_SECONDS),
            end: capture.at + MOMENT_CLIP_SECONDS,
          },
        })
      ).trim();
    } else if (highlight.quote || markup) {
      description = await models.describe(null, DESCRIBE_INSTRUCTIONS, context, "standard");
    } else status = "failed";
  } catch (error) {
    // Out of budget or a failed call: the capture is kept, without a description.
    status = "failed";
    if (!(error instanceof BudgetRefused))
      console.error("describe failed", (error as Error).message);
  }
  const current = await highlights.get(highlight.id);
  if (!current) return highlight;
  await highlights.updateCapture(current, { description, descriptionStatus: status });
  return (await highlights.get(highlight.id)) ?? highlight;
}
