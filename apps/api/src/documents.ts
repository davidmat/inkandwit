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
  type FileFault,
  PDF_EXTRACTOR,
  type PdfExtraction,
  UnreadableFile,
} from "@library/extractor/documents";
import { contentText } from "@library/reader/text";
import {
  type Block,
  type ItemType,
  MAX_PDF_BYTES,
  PdfLayout,
  UPLOAD_TEXT_TYPES,
  UPLOAD_TYPES,
} from "@library/schema";
import { changeRow } from "./changes";
import type { Library, SnapshotRecord } from "./library";
import { assetKey } from "./media-captures";
import { Missing, StageSkipped } from "./reasons";
import { deleteStored } from "./storage";
import { fitBlocks } from "./stored-content";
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
  if (Object.hasOwn(UPLOAD_TYPES, type)) return UPLOAD_TYPES[type as keyof typeof UPLOAD_TYPES];
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  return null;
}

/**
 * The media type of an upload, from what the client said or else from the file's name. Null for a
 * file that is not taken: one with another ending is not, though its sender calls it a text, since
 * a browser says that of a program's settings and logs too.
 */
export function uploadMediaType(declared: string | undefined, name: string): string | null {
  const type = declared?.split(";")[0]?.trim().toLowerCase();
  if (type && Object.hasOwn(UPLOAD_TYPES, type)) return type;
  if (/\.pdf$/i.test(name)) return "application/pdf";
  if (/\.epub$/i.test(name)) return "application/epub+zip";
  // Browsers give Markdown no type or several: the name's ending says it. A file with no ending is
  // a text when its sender says so.
  const ending = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (ending)
    return Object.hasOwn(UPLOAD_TEXT_TYPES, ending)
      ? UPLOAD_TEXT_TYPES[ending as keyof typeof UPLOAD_TEXT_TYPES]
      : null;
  return type === "text/plain" || type === "text/markdown" ? type : null;
}

/** What an item says when its file can never be read (decision 1880). */
function unreadable(fault: FileFault, type: "pdf" | "epub"): string {
  const file = type === "pdf" ? "PDF" : "book";
  switch (fault) {
    case "password":
      return "This PDF asks for a password. Save a copy without one and add that.";
    case "protected":
      return "This book is protected against copying (DRM), so the Library cannot read it.";
    case "not-a-book":
      return "This file is not an EPUB, whatever its name says.";
    case "too-large":
      return type === "pdf"
        ? "This PDF is larger than the Library reads, which is 80 MB. Save a smaller copy and add that."
        : "This book is larger than the Library reads once it is unpacked.";
    default:
      return `This ${file} is damaged and cannot be opened. Download it again, or save a new copy, and add that.`;
  }
}

/** Reads a file, whose own faults are the stage's last word: another try reads the same bytes. */
async function readFile<T>(type: "pdf" | "epub", read: () => T | Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof UnreadableFile) throw new StageSkipped(unreadable(error.fault, type));
    throw error;
  }
}

/**
 * Deletes the file that was fetched for an item that failed, so that its address is read again:
 * what was stored may be a sign-in page sent as a PDF. An uploaded file is the only copy and stays.
 */
export async function forgetFetchedFile(
  env: Pick<Env, "DB" | "SNAPSHOTS">,
  userId: string,
  item: { id: string; url: string; status: string },
): Promise<void> {
  if (item.status !== "failed" || item.url.startsWith("upload:")) return;
  await deleteStored(env, userId, fileSnapshotKey(userId, item.id));
}

/** SHA-256 of a stored object, read as a stream so large files never sit in memory. */
export async function hashObject(bucket: R2Bucket, key: string): Promise<string> {
  const object = await bucket.get(key);
  if (!object) throw new Missing(`${key} is missing from R2`);
  return hashStream(object.body);
}

/** The SHA-256 of a file as it comes in, which is kept nowhere. */
export async function hashStream(body: ReadableStream): Promise<string> {
  const digest = new crypto.DigestStream("SHA-256");
  await body.pipeTo(digest);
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
  if (type === "pdf" && object.size > MAX_PDF_BYTES) {
    await object.body.cancel();
    throw new StageSkipped(unreadable("too-large", "pdf"));
  }
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (type === "epub") {
    const book = await readFile(type, () => extractEpub(bytes));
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
  const pdf = withinRow(await readFile("pdf", () => readPdf(bytes)));
  const layout = pdf.layout;
  // A file past the limits keeps the pages read; the trace and the layout's data say so (#251).
  const left = {
    ...(pdf.truncated ? { pageCount: pdf.pageCount, truncated: true } : {}),
    // Pages that are kept without their words (decision 1883).
    ...(pdf.pagesRead < layout.pages.length ? { pagesRead: pdf.pagesRead } : {}),
  };
  if (Object.keys(left).length)
    console.warn("a PDF was cut at the extraction limits", {
      itemId,
      pages: layout.pages.length,
      read: pdf.pagesRead,
      of: pdf.pageCount,
    });
  await env.SNAPSHOTS.put(layoutKey(library.userId, itemId), JSON.stringify(layout), {
    httpMetadata: { contentType: "application/json" },
  });
  const at = now();
  const id = `${itemId}:page_layout`;
  const data = {
    pages: layout.pages.length,
    ...left,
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
        ...left,
      },
      title: pdf.title ?? title,
      author: pdf.author,
      language: pdf.language,
      type,
      layout,
    })),
  };
}

/**
 * A PDF whose text fits in the item's row (decision 1882). Where it does not, the pages after the
 * cut are kept without their words, in the layout too: a selection there would be of no text.
 */
function withinRow(pdf: PdfExtraction): PdfExtraction {
  const { blocks, cut } = fitBlocks(pdf.blocks as Block[]);
  if (!cut) return pdf;
  const end = contentText(blocks).length;
  let pagesRead = pdf.pagesRead;
  const pages = pdf.layout.pages.map((page, i) => {
    const spans = page.spans.filter((span) => span.o + span.l <= end);
    if (spans.length < page.spans.length) pagesRead = Math.min(pagesRead, i);
    return { ...page, spans };
  });
  return { ...pdf, blocks, pagesRead, layout: { ...pdf.layout, pages } };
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
