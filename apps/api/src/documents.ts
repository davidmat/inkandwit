/**
 * Uploaded and fetched files (docs/product-spec.md, "Uploads"; decision 17): PDFs keep their
 * original pages, with the text extracted for search, enrichment and highlights and its page
 * layout stored beside it; EPUBs become ordinary content and reflow in the reading view; audio and
 * video files get their transcript in the transcribe stage.
 */
import {
  EPUB_EXTRACTOR,
  EPUB_IMAGE_PREFIX,
  extractEpub,
  extractPdf,
  PDF_EXTRACTOR,
} from "@library/extractor/documents";
import { type Block, type ItemType, PdfLayout, UPLOAD_TYPES } from "@library/schema";
import { changeRow } from "./changes";
import type { Library, SnapshotRecord } from "./library";
import { assetKey } from "./media-captures";
import { Missing, StageSkipped } from "./reasons";
import { now, sha256Hex } from "./util";

/** Where an uploaded or fetched file is stored: the item's snapshot. */
export function fileSnapshotKey(userId: string, itemId: string): string {
  return `snapshots/${userId}/${itemId}/original`;
}

export function layoutKey(userId: string, itemId: string): string {
  return `renditions/${userId}/${itemId}/page_layout.json`;
}

/** The item type a stored file's media type means, if it is a file the library reads. */
export function fileItemType(contentType: string): ItemType | null {
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type in UPLOAD_TYPES) return UPLOAD_TYPES[type as keyof typeof UPLOAD_TYPES];
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  return null;
}

/** The media type of an upload, from what the client said or else from the file's name. */
export function uploadMediaType(declared: string | undefined, name: string): string | null {
  const type = declared?.split(";")[0]?.trim().toLowerCase();
  if (type && type in UPLOAD_TYPES) return type;
  if (/\.pdf$/i.test(name)) return "application/pdf";
  if (/\.epub$/i.test(name)) return "application/epub+zip";
  return null;
}

/** SHA-256 of a stored object, read as a stream so large files never sit in memory. */
export async function hashObject(bucket: R2Bucket, key: string): Promise<string> {
  const object = await bucket.get(key);
  if (!object) throw new Missing(`${key} is missing from R2`);
  const digest = new crypto.DigestStream("SHA-256");
  await object.body.pipeTo(digest);
  return [...new Uint8Array(await digest.digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export { sha256Hex };

/** Percent-decoded text, or the text as it is when it does not decode (`100% done`). */
function decodedOr(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * A file's name from its address or upload name, without the extension, as a first title. An
 * address is percent-decoded; an upload's name, already decoded, is taken as it is (#264).
 */
export function titleFromName(name: string, encoded = true): string {
  const raw = name.split(/[/:]/).pop() ?? name;
  const last = encoded ? decodedOr(raw) : raw;
  return (
    last
      // An ending has a letter in it: the end of `1706.03762` is a part of the name.
      .replace(/\.(?=[a-z0-9]*[a-z])[a-z0-9]{2,5}$/i, "")
      .replace(/[_]+/g, " ")
      .trim() || last
  );
}

/**
 * Opens a file, and says so when it is one nobody could open. A reader throws any kind of error on
 * a damaged file, so none of them is taken for a fault of ours.
 */
async function opened<T>(kind: string, open: () => T | Promise<T>): Promise<T> {
  try {
    return await open();
  } catch (error) {
    console.warn(`the ${kind} could not be opened`, (error as Error)?.stack ?? String(error));
    throw new StageSkipped(
      `This ${kind} could not be opened: it may be damaged or locked. Check that it opens on your own device.`,
    );
  }
}

/**
 * Extracts a stored file. Returns null when the snapshot is a web page (the normal extraction
 * chain handles it).
 */
export async function extractFile(
  env: Pick<Env, "DB" | "SNAPSHOTS">,
  library: Library,
  itemId: string,
  url: string,
  snapshot: SnapshotRecord,
  // Tests stand in a PDF past the limits without building one.
  readPdf: typeof extractPdf = extractPdf,
): Promise<{ enrich: boolean; type: ItemType } | null> {
  const type = fileItemType(snapshot.contentType);
  if (!type) return null;
  const object = await env.SNAPSHOTS.get(snapshot.key);
  if (!object) throw new Missing(`snapshot ${snapshot.key} is missing from R2`);
  // The name its server gave it, or its address.
  const title = object.customMetadata?.name
    ? titleFromName(object.customMetadata.name, false)
    : titleFromName(url.replace(/^upload:/, ""));
  if (type === "audio" || type === "video") {
    // The content starts empty; the transcribe stage adds the transcript.
    return {
      type,
      ...(await library.recordContent(itemId, {
        blocks: [],
        extractor: { name: "media", version: "1" },
        quality: 1,
        trace: { file: snapshot.contentType },
        title,
        author: null,
        language: null,
        type,
      })),
    };
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (type === "epub") {
    const book = await opened("EPUB", () => extractEpub(bytes));
    if (book.chaptersLeftOut || book.imagesLeftOut)
      console.warn("an EPUB's chapters or images were left out at the extraction limits", {
        itemId,
        chaptersLeftOut: book.chaptersLeftOut,
        imagesLeftOut: book.imagesLeftOut,
      });
    // The book's images are stored beside it and shown in the reading view (decision 217).
    for (const image of book.images)
      await env.SNAPSHOTS.put(assetKey(library.userId, itemId, image.name), image.data, {
        httpMetadata: { contentType: image.mediaType },
      });
    const blocks = mapImages(book.blocks, (src) =>
      src.startsWith(EPUB_IMAGE_PREFIX)
        ? `/items/${itemId}/assets/${src.slice(EPUB_IMAGE_PREFIX.length)}`
        : src,
    );
    return {
      type,
      ...(await library.recordContent(itemId, {
        blocks,
        extractor: EPUB_EXTRACTOR,
        quality: blocks.length ? 1 : 0,
        trace: {
          file: snapshot.contentType,
          // Chapters and images over the limits are left out; the trace says how many (#251).
          ...(book.chaptersLeftOut ? { chaptersLeftOut: book.chaptersLeftOut } : {}),
          ...(book.imagesLeftOut ? { imagesLeftOut: book.imagesLeftOut } : {}),
        },
        title: book.title ?? title,
        author: book.author,
        language: book.language,
        type,
      })),
    };
  }
  const pdf = await opened("PDF", () => readPdf(bytes));
  const layout = PdfLayout.parse(pdf.layout);
  // A file past the limits keeps the pages read; the trace and the layout's data say so (#251).
  if (pdf.truncated)
    console.warn("a PDF was cut at the extraction limits", {
      itemId,
      pages: layout.pages.length,
      of: pdf.pageCount,
    });
  await env.SNAPSHOTS.put(layoutKey(library.userId, itemId), JSON.stringify(layout), {
    httpMetadata: { contentType: "application/json" },
  });
  const at = now();
  const id = `${itemId}:page_layout`;
  const data = {
    pages: layout.pages.length,
    ...(pdf.truncated ? { pageCount: pdf.pageCount, truncated: true } : {}),
  };
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO renditions (id, user_id, item_id, kind, generator, status, data, r2_key, created_at, updated_at)
       VALUES (?, ?, ?, 'page_layout', ?, 'ready', ?, ?, ?, ?)
       ON CONFLICT (item_id, kind) DO UPDATE SET generator = excluded.generator, status = 'ready',
         data = excluded.data, r2_key = excluded.r2_key, updated_at = excluded.updated_at, deleted_at = NULL`,
    ).bind(
      id,
      library.userId,
      itemId,
      `${PDF_EXTRACTOR.name}@${PDF_EXTRACTOR.version}`,
      JSON.stringify(data),
      layoutKey(library.userId, itemId),
      at,
      at,
    ),
    changeRow(env.DB, library.userId, "rendition", id, {
      itemId,
      kind: "page_layout",
      generator: `${PDF_EXTRACTOR.name}@${PDF_EXTRACTOR.version}`,
      status: "ready",
      data,
      updatedAt: at,
    }),
  ]);
  return {
    type,
    ...(await library.recordContent(itemId, {
      blocks: pdf.blocks as Block[],
      extractor: PDF_EXTRACTOR,
      quality: pdf.blocks.length ? 1 : 0,
      trace: {
        file: snapshot.contentType,
        pages: layout.pages.length,
        ...(pdf.truncated ? { pageCount: pdf.pageCount, truncated: true } : {}),
      },
      title: pdf.title ?? title,
      author: pdf.author,
      language: pdf.language,
      type,
      layout,
    })),
  };
}

/** The blocks with every image's address changed by `change`. */
export function mapImages(blocks: Block[], change: (src: string) => string): Block[] {
  return blocks.map((block): Block => {
    if (block.type === "image") return { ...block, src: change(block.src) };
    if (block.type === "list")
      return { ...block, items: block.items.map((item) => mapImages(item, change)) };
    if (block.type === "quote") return { ...block, blocks: mapImages(block.blocks, change) };
    return block;
  });
}

/** A PDF item's page layout, if it has one. */
export async function pageLayout(
  bucket: R2Bucket,
  userId: string,
  itemId: string,
): Promise<PdfLayout | null> {
  const object = await bucket.get(layoutKey(userId, itemId));
  return object ? PdfLayout.parse(await object.json()) : null;
}
