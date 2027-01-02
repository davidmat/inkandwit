/**
 * EPUB extraction (docs/architecture.md, "Media": convert to canonical content blocks). The book's
 * chapters are read in spine order and converted with the same HTML-to-blocks conversion as web
 * pages, so the book reflows in the normal reading view. Images are kept (decision 217): each is
 * returned with its bytes, and its block points to it as `epub-image:<name>` until the API stores
 * it. Links inside the book are kept as text.
 */
import type { Block, Inline } from "@library/schema";
import { inflateSync, strFromU8 } from "fflate";
import { DOMParser } from "linkedom";
import { htmlToBlocks } from "./blocks";
import { parseDocument } from "./dom";
import { isDrawingBlock, withRoomForDrawings } from "./drawing";
import { headChapter, readContents, removeHidden } from "./epub-contents";
import { UnreadableFile } from "./file-faults";

export const EPUB_EXTRACTOR = { name: "epub", version: "3" } as const;

/** How an image block of a book names one of its images until the API stores them. */
export const EPUB_IMAGE_PREFIX = "epub-image:";

/** An image of the book that its content shows. */
export interface EpubImage {
  /** A file name, unique in the book: what `epub-image:<name>` names. */
  name: string;
  mediaType: string;
  data: Uint8Array;
}

const IMAGE_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

export interface EpubExtraction {
  blocks: Block[];
  images: EpubImage[];
  /** Chapters over the chapter limit, or that could not be read, left out of the text (#251, #1108). */
  chaptersLeftOut: number;
  /** Images the book shows that were left out at the limits (their captions stay) (#251). */
  imagesLeftOut: number;
  title: string | null;
  author: string | null;
  language: string | null;
}

function parseXml(text: string): Document {
  return new DOMParser().parseFromString(text, "text/xml") as unknown as Document;
}

/** Elements by local name, whatever namespace prefix the book uses (`dc:title`, `opf:item`). */
function byLocalName(root: Document | Element, name: string): Element[] {
  return Array.from(root.querySelectorAll("*")).filter(
    (el) => (el.localName ?? el.tagName).replace(/^.*:/, "").toLowerCase() === name,
  );
}

/** A text file of the book, in the encoding its first bytes or its XML declaration give it. */
function decoded(bytes: Uint8Array): string {
  const [a, b] = bytes;
  let encoding = "utf-8";
  if ((a === 0xff && b === 0xfe) || (a === 0x3c && b === 0)) encoding = "utf-16le";
  else if ((a === 0xfe && b === 0xff) || (a === 0 && b === 0x3c)) encoding = "utf-16be";
  else
    encoding =
      /^(?:\u00ef\u00bb\u00bf)?\s*<\?xml[^>]*?\sencoding\s*=\s*["']([\w.:-]+)/.exec(
        strFromU8(bytes.subarray(0, 200), true),
      )?.[1] ?? encoding;
  // A declaration read as plain letters cannot be one of UTF-16.
  if (/^utf-?16$/i.test(encoding)) encoding = "utf-8";
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/**
 * Whether the chapters themselves are encrypted, as a shop's copy protection (DRM) does. Fonts
 * alone may be scrambled in a book anybody can read.
 */
function isProtected(encryption: string, chapters: Set<string>): boolean {
  return byLocalName(parseXml(encryption), "cipherreference").some((reference) =>
    chapters.has(resolvePath("", reference.getAttribute("URI") ?? "")),
  );
}

/**
 * The book's files as addresses, so the HTML converter resolves relative image sources and links;
 * an address under it is a file inside the book.
 */
const BOOK = "https://book.epub.invalid/";

function resolvePath(base: string, href: string): string {
  const parts = base.split("/").slice(0, -1);
  const path = href.split("#")[0] ?? "";
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // A bare "%" in a name: the name as written.
  }
  for (const part of decoded.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** Joins neighbouring runs of text with the same marks and link (left apart by a dropped link). */
function merge(content: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const inline of content) {
    const last = out.at(-1);
    if (
      last &&
      "text" in last &&
      "text" in inline &&
      last.href === inline.href &&
      last.to === inline.to &&
      !inline.id &&
      (last.marks ?? []).join() === (inline.marks ?? []).join()
    )
      out[out.length - 1] = { ...last, text: last.text + inline.text };
    else out.push(inline);
  }
  return out;
}

/**
 * Points image blocks at the book's images (`image` gives the new address of an image file, or
 * null for one that is not in the book) and drops links that point inside the book.
 */
function clean(blocks: Block[], image: (src: string) => string | null): Block[] {
  const inlines = (content: Inline[]): Inline[] =>
    merge(
      content.map((inline) => {
        if (
          !("text" in inline) ||
          !inline.href ||
          (/^https?:/i.test(inline.href) && !inline.href.startsWith(BOOK))
        )
          return inline;
        const { href: _href, ...rest } = inline;
        return rest;
      }),
    );
  return blocks.flatMap((block): Block[] => {
    switch (block.type) {
      case "image": {
        if (isDrawingBlock(block))
          return [{ ...block, ...(block.caption ? { caption: inlines(block.caption) } : {}) }];
        const src = block.src.startsWith(BOOK)
          ? image(bookPath(block.src))
          : /^https?:/i.test(block.src)
            ? block.src
            : null;
        if (src) return [{ ...block, src }];
        return block.caption?.length
          ? [{ type: "paragraph", content: inlines(block.caption) }]
          : [];
      }
      // A book's own video and sound files are not kept, so only one on the web can play; the
      // caption of one that cannot stays, as a picture's does.
      case "video":
      case "audio": {
        const { caption, captions, ...media } = block;
        const web = captions?.filter((track) => !track.src.startsWith(BOOK)) ?? [];
        if (block.src.startsWith(BOOK))
          return caption?.length ? [{ type: "paragraph", content: inlines(caption) }] : [];
        if (media.type === "video" && media.poster?.startsWith(BOOK)) delete media.poster;
        return [
          {
            ...media,
            ...(web.length ? { captions: web } : {}),
            ...(caption ? { caption: inlines(caption) } : {}),
          },
        ];
      }
      case "paragraph":
      case "heading":
        return [{ ...block, content: inlines(block.content) }];
      case "list":
        return [{ ...block, items: block.items.map((item) => clean(item, image)) }];
      case "quote":
        return [{ ...block, blocks: clean(block.blocks, image) }];
      case "table":
        return [
          {
            ...block,
            rows: block.rows.map((row) => ({
              cells: row.cells.map((cell) => ({ ...cell, content: inlines(cell.content) })),
            })),
          },
        ];
      default:
        return [block];
    }
  });
}

/**
 * Limits on what one book may make the Worker hold (#251, decision 710). A file's size is the one
 * its zip entry declares, and the unzipper never writes more than that.
 */
export const EPUB_LIMITS = {
  /** Files in the archive. */
  entries: 10_000,
  /** One file, uncompressed. */
  fileBytes: 32 * 1024 * 1024,
  /**
   * One chapter (or the package and navigation files), uncompressed. A chapter is decoded and
   * parsed, which holds about `PARSED_COST` times its bytes at once, so it is kept well under a file.
   */
  chapterBytes: 8 * 1024 * 1024,
  /**
   * The book itself and every file read from it, uncompressed, together: what the isolate holds
   * at once in the worst case, under its 128 MB.
   */
  totalBytes: 110 * 1024 * 1024,
  /**
   * Every file inflated, added up, kept or not: the work one book may take, so entries that share
   * one compressed stream cannot make it inflate and parse gigabytes (#251).
   */
  inflatedBytes: 256 * 1024 * 1024,
  /** Chapters read from the spine (each once). */
  chapters: 2_000,
  /** Images kept. */
  images: 1_000,
} as const;

/** What reading a chapter holds at once, as a multiple of its bytes: them, the string, the DOM. */
const PARSED_COST = 5;

/** One file of the archive, as its central directory describes it. */
type ZipEntry = { method: number; offset: number; compressed: number; size: number };

/**
 * The archive's central directory, read once (#251): each file's place and sizes, so a file is
 * read by its offset rather than by walking every entry again. ZIP64 is refused: a book never
 * needs it, and its sizes would be past the limits anyway.
 */
function directory(data: Uint8Array, limits: EpubLimits): Map<string, ZipEntry> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = -1;
  // The end record is in the last 22 bytes, or before a comment of at most 65,535.
  for (let at = data.length - 22; at >= Math.max(0, data.length - 22 - 65_535); at--)
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  if (end < 0) throw new UnreadableFile("not-a-book", "the EPUB is not a zip archive");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff)
    throw new UnreadableFile("too-large", "the EPUB uses ZIP64");
  if (count > limits.entries) throw new UnreadableFile("too-large", "the EPUB has too many files");
  const entries = new Map<string, ZipEntry>();
  for (let i = 0; i < count; i++) {
    if (at + 46 > data.length || view.getUint32(at, true) !== 0x02014b50)
      throw new UnreadableFile("damaged", "the EPUB's file list is damaged");
    const nameLength = view.getUint16(at + 28, true);
    // A name is UTF-8 only when the entry says so (flag bit 11); otherwise it is read as Latin-1,
    // as unzip tools and fflate's own unzipSync read it.
    const utf8 = (view.getUint16(at + 8, true) & 0x800) !== 0;
    const name = strFromU8(data.subarray(at + 46, at + 46 + nameLength), !utf8);
    const entry = {
      method: view.getUint16(at + 10, true),
      compressed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    };
    if (entry.compressed === 0xffffffff || entry.size === 0xffffffff || entry.offset === 0xffffffff)
      throw new UnreadableFile("too-large", "the EPUB uses ZIP64");
    entries.set(name, entry);
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

/** A file's bytes, never more than the size its entry declares. */
function unpack(data: Uint8Array, entry: ZipEntry): Uint8Array {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const header = entry.offset;
  if (header + 30 > data.length || view.getUint32(header, true) !== 0x04034b50)
    throw new UnreadableFile("damaged", "the EPUB's file list is damaged");
  const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
  const packed = data.subarray(start, start + entry.compressed);
  if (entry.method === 0) return packed.slice(0, entry.size);
  if (entry.method !== 8)
    throw new UnreadableFile("damaged", "the EPUB uses a compression it cannot read");
  // Inflating into a buffer of the declared size stops there, whatever the data says.
  try {
    return inflateSync(packed, { out: new Uint8Array(entry.size) });
  } catch (error) {
    throw new UnreadableFile("damaged", (error as Error).message);
  }
}

/**
 * The archive's files, unzipped one at a time as they are asked for, each within the limits.
 * Returns null for a file the archive does not have.
 */
function archive(
  data: Uint8Array,
  limits: EpubLimits,
): {
  /** A chapter, the package or another markup file, which is decoded and parsed. */
  file: (path: string) => Uint8Array | null;
  /** Whether the archive has a file at this path. */
  has: (path: string) => boolean;
  image: (path: string) => Uint8Array | null;
  fits: (path: string) => boolean;
  /**
   * Whether a markup file is over the chapter limit, or would not fit in what is left of the
   * total, so it is left out rather than read (and the rest of the book kept).
   */
  tooLarge: (path: string) => boolean;
} {
  const entries = directory(data, limits);
  // What stays held: the book itself and the images kept. A chapter is read once and dropped, so
  // what parsing it costs is checked against the total but not added to it; an image is kept only
  // while room to parse the largest chapter remains, so the text is never lost to the pictures.
  let held = data.byteLength;
  // What was inflated in all, kept or dropped: the work, against `inflatedBytes`.
  let inflated = 0;
  const chapterRoom = PARSED_COST * limits.chapterBytes;
  const fits = (path: string) => {
    const size = entries.get(path)?.size ?? 0;
    return (
      size <= limits.fileBytes &&
      held + size + chapterRoom <= limits.totalBytes &&
      inflated + size <= limits.inflatedBytes
    );
  };
  const tooLarge = (path: string) => {
    const size = entries.get(path)?.size ?? 0;
    return (
      size > limits.chapterBytes ||
      held + PARSED_COST * size > limits.totalBytes ||
      inflated + size > limits.inflatedBytes
    );
  };
  const read = (path: string, keep: boolean) => {
    const entry = entries.get(path);
    if (!entry) return null;
    const { size } = entry;
    const cost = keep ? size : PARSED_COST * size;
    if (size > (keep ? limits.fileBytes : limits.chapterBytes))
      throw new UnreadableFile("too-large", `the EPUB's ${path} is too large`);
    if (held + cost > limits.totalBytes)
      throw new UnreadableFile("too-large", "the EPUB is too large unpacked");
    if (inflated + size > limits.inflatedBytes)
      throw new UnreadableFile("too-large", "the EPUB is too large unpacked");
    inflated += size;
    if (keep) held += size;
    return unpack(data, entry);
  };
  const file = (path: string) => read(path, false);
  const image = (path: string) => read(path, true);
  return { file, image, fits, tooLarge, has: (path) => entries.has(path) };
}

export type EpubLimits = { [K in keyof typeof EPUB_LIMITS]: number };

const IMAGE_MEDIA_TYPES = new Set(Object.values(IMAGE_TYPES));

export function extractEpub(data: Uint8Array, limits: EpubLimits = EPUB_LIMITS): EpubExtraction {
  const { file, image: imageFile, fits, tooLarge, has } = archive(data, limits);
  const read = (path: string): string => {
    const bytes = file(path);
    if (!bytes) throw new UnreadableFile("not-a-book", `the EPUB has no ${path}`);
    return decoded(bytes);
  };
  const container = parseXml(read("META-INF/container.xml"));
  const opfPath = byLocalName(container, "rootfile")[0]?.getAttribute("full-path");
  if (!opfPath) throw new UnreadableFile("not-a-book", "the EPUB names no package document");
  const opf = parseXml(read(opfPath));
  const text = (name: string) => byLocalName(opf, name)[0]?.textContent?.trim() || null;

  const manifest = new Map<string, { href: string; type: string; properties: string }>();
  for (const item of byLocalName(opf, "item")) {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    if (id && href)
      manifest.set(id, {
        href: resolvePath(opfPath, href),
        type: item.getAttribute("media-type") ?? "",
        properties: item.getAttribute("properties") ?? "",
      });
  }
  const spine = byLocalName(opf, "itemref").flatMap((ref) => {
    const entry = manifest.get(ref.getAttribute("idref") ?? "");
    return entry && /html/.test(entry.type)
      ? [{ href: entry.href, aside: ref.getAttribute("linear") === "no" }]
      : [];
  });
  const readable = (path: string) => has(path) && !tooLarge(path);
  const encryption = "META-INF/encryption.xml";
  if (readable(encryption) && isProtected(read(encryption), new Set(spine.map((it) => it.href))))
    throw new UnreadableFile("protected", "the EPUB's chapters are encrypted");
  const nav = [...manifest.values()].find((it) => /(?:^|\s)nav(?:\s|$)/.test(it.properties))?.href;
  const ncx = [...manifest.values()].find((it) => /dtbncx/.test(it.type))?.href;
  const contents = readContents(
    [nav, ncx].flatMap((path) =>
      path && readable(path) ? [{ path, text: read(path), isNav: path === nav }] : [],
    ),
    resolvePath,
  );
  const blocks: Block[] = [];
  const images = new Map<string, EpubImage>();
  // Images left out at the limits, by path: counted once each.
  const imagesPast = new Set<string>();
  /** An image file of the book by its path: kept once, under a name unique in the book. */
  const imageAt = (path: string): string | null => {
    const known = images.get(path);
    if (known) return `${EPUB_IMAGE_PREFIX}${known.name}`;
    // Past the limits an image is left out (its caption stays); the text matters more.
    if (images.size >= limits.images || !fits(path)) {
      imagesPast.add(path);
      return null;
    }
    const declared = [...manifest.values()].find((m) => m.href === path)?.type.toLowerCase();
    const extension = path.split(".").pop()?.toLowerCase() ?? "";
    // Only a type the library serves: the manifest's own string goes into a header later.
    const mediaType =
      declared && IMAGE_MEDIA_TYPES.has(declared) ? declared : IMAGE_TYPES[extension];
    if (!mediaType) return null;
    const data = imageFile(path);
    if (!data) return null;
    let image = images.get(path);
    if (!image) {
      const base = (path.split("/").pop() ?? "image").replace(/[^A-Za-z0-9._-]+/g, "-");
      image = { name: `${images.size + 1}-${base}`, mediaType, data };
      images.set(path, image);
    }
    return `${EPUB_IMAGE_PREFIX}${image.name}`;
  };
  const chapters = new Set<string>();
  // Chapters past the number limit, by path: counted once each as left out.
  const pastLimit = new Set<string>();
  let chaptersLeftOut = 0;
  /** Files of the book that its chapters link to. */
  const linked = new Set<string>();
  const addChapter = (href: string, title?: string) => {
    // A chapter is read once, however often the spine names it.
    // A spine item whose file is missing is skipped before it counts against the chapter limit.
    if (chapters.has(href) || !has(href)) return;
    if (chapters.size >= limits.chapters) {
      if (!pastLimit.has(href)) chaptersLeftOut++;
      pastLimit.add(href);
      return;
    }
    chapters.add(href);
    // A chapter past the limit, or one that is no page, is left out, and the rest of the book kept
    // (decisions 710 and 1880).
    const document = tooLarge(href) ? null : chapterDocument(file, href);
    if (!document) {
      chaptersLeftOut++;
      return;
    }
    removeHidden(document);
    headChapter(document, contents.get(href) ?? []);
    for (const link of Array.from(document.querySelectorAll("a[href]")))
      linked.add(resolvePath(href, link.getAttribute("href") ?? ""));
    // Each chapter counts its notes from one, and all stand in one text.
    const places = `${href}#`.replace(/\s/g, "_");
    const read = clean(htmlToBlocks(document.body, { baseUrl: BOOK + href, places }), imageAt);
    if (title && read.length && read[0]?.type !== "heading")
      blocks.push({ type: "heading", level: 1, content: [{ text: title }] });
    blocks.push(...read);
  };
  for (const { href, aside } of spine) if (!aside) addChapter(href);
  // Notes kept in a file of their own, out of the way of reading: at the end, when a chapter leads
  // to them.
  let title: string | undefined = "Notes";
  for (const { href, aside } of spine)
    if (aside && href !== nav && linked.has(href)) {
      addChapter(href, title);
      title = undefined;
    }
  const authors = byLocalName(opf, "creator")
    .filter((el) => /^(?:aut)?$/.test(el.getAttribute("opf:role") ?? ""))
    .flatMap((el) => el.textContent?.replace(/\s+/g, " ").trim() || []);
  return {
    blocks: withRoomForDrawings(blocks),
    images: [...images.values()],
    chaptersLeftOut,
    imagesLeftOut: imagesPast.size,
    title: text("title"),
    author: [...new Set(authors)].join(", ") || null,
    language: text("language"),
  };
}

/** A chapter as a page, or null for a file that is none: an empty one, or one that is damaged. */
function chapterDocument(file: (path: string) => Uint8Array | null, href: string): Document | null {
  try {
    const bytes = file(href);
    const document = bytes ? parseDocument(decoded(bytes)) : null;
    // Without a root element there is not even a body to ask for.
    return document?.documentElement && document.body ? document : null;
  } catch {
    return null;
  }
}

/** The archive path of an address inside the book; a bad escape is kept as written (then not found). */
function bookPath(src: string): string {
  const path = new URL(src).pathname.slice(1);
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
