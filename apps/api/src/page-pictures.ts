/**
 * Pictures written into a page itself (decision 1984). A notebook or a report exported as one page
 * carries its charts as `data:` addresses. An item's content is one row of the database, so they
 * cannot stay in it: each is taken out of the page before its text is read, an address stands in
 * its place on the way through the extractor, and the ones the text holds are kept beside the item,
 * as an EPUB's pictures are.
 */
import type { Block } from "@library/schema";
import { mapImages } from "./documents";
import { assetKey, looksLike } from "./media-captures";
import { sha256Hex } from "./util";

/** Smaller ones are icons, and blurred stand-ins for a picture that loads later. */
const LEAST_BYTES = 4 * 1024;
const MOST_BYTES = 8 * 1024 * 1024;
const MOST_PICTURES = 200;

const TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

/** `.invalid` never resolves, so one that is left in a text by mistake asks nobody for anything. */
const STAND_IN = "https://page-picture.invalid/";

/**
 * An `<img>` whose address is a picture: what stands before the address, and it, in double quotes
 * or in single ones. A drawing written out may hold the other kind of quote.
 */
const WRITTEN_IN =
  /(<img\b[^>]*?\ssrc\s*=\s*)(?:"\s*(data:image\/[^"]*)"|'\s*(data:image\/[^']*)')/gi;

export interface PagePictures {
  html: string;
  /** The pictures by the address that stands for each, still as the page wrote them. */
  taken: Map<string, string>;
}

/** The page with an address in place of each picture written into it. */
export function takePictures(html: string): PagePictures {
  const taken = new Map<string, string>();
  const without = html.replace(
    WRITTEN_IN,
    (whole, before: string, double?: string, single?: string) => {
      const data = double ?? single ?? "";
      const quote = double === undefined ? "'" : '"';
      // Four characters of Base64 are three bytes; an address written out is longer than its picture.
      if (data.length * 0.75 < LEAST_BYTES) return whole;
      const address = `${STAND_IN}${taken.size}`;
      taken.set(address, data);
      return `${before}${quote}${address}${quote}`;
    },
  );
  return { html: without, taken };
}

/** The characters an attribute may hold escaped, which a drawing written out is full of. */
const ESCAPED: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", amp: "&" };
const unescaped = (text: string) =>
  text
    .replace(/&#(?:34|x22);/gi, '"')
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&(quot|apos|lt|gt|amp);/g, (_, name: string) => ESCAPED[name] ?? "");

/** What a `data:` address holds, when that is a picture of a kind and size that is kept. */
function pictureIn(data: string): { bytes: Uint8Array; mediaType: string } | null {
  const comma = data.indexOf(",");
  const [mediaType = "", ...parameters] = data
    .slice("data:".length, comma)
    .toLowerCase()
    .split(";");
  if (comma < 0 || !TYPES[mediaType]) return null;
  const written = data.slice(comma + 1);
  if (written.length * 0.75 > MOST_BYTES) return null;
  let bytes: Uint8Array;
  try {
    bytes = parameters.some((parameter) => parameter.trim() === "base64")
      ? Uint8Array.from(atob(written.replace(/\s+|%0[ad]/gi, "")), (c) => c.charCodeAt(0))
      : // A percent sign that escapes nothing ("width='100%'") is itself, as in a browser.
        new TextEncoder().encode(
          decodeURIComponent(unescaped(written).replace(/%(?![\da-f]{2})/gi, "%25")),
        );
  } catch {
    return null;
  }
  return looksLike(bytes, mediaType) ? { bytes, mediaType } : null;
}

/**
 * Keeps the taken pictures the text holds and gives each its own address. One that is not kept
 * leaves the text, and is counted. Nobody is asked for room (`holdRoom`): a page is 20 MB at most, so
 * all its pictures together are smaller than its saved copy, which is not asked for either.
 */
export async function keepPictures(
  bucket: R2Bucket,
  userId: string,
  itemId: string,
  blocks: Block[],
  taken: PagePictures["taken"],
): Promise<{ blocks: Block[]; leftOut: number }> {
  if (!taken.size) return { blocks, leftOut: 0 };
  const held = new Set<string>();
  mapImages(blocks, (src) => {
    if (taken.has(src)) held.add(src);
    return src;
  });
  const kept = new Map<string, string>();
  // One at a time: together they can be as large as the page.
  for (const address of [...held].slice(0, MOST_PICTURES)) {
    const picture = pictureIn(taken.get(address) ?? "");
    if (!picture) continue;
    // Named by what it holds, so a page that is read again keeps its pictures where they are.
    const name = `${(await sha256Hex(picture.bytes)).slice(0, 32)}.${TYPES[picture.mediaType]}`;
    await bucket.put(assetKey(userId, itemId, name), picture.bytes, {
      httpMetadata: { contentType: picture.mediaType },
    });
    kept.set(address, `/items/${itemId}/assets/${name}`);
  }
  return {
    blocks: withoutPictures(
      mapImages(blocks, (src) => kept.get(src) ?? src),
      held,
    ),
    leftOut: held.size - kept.size,
  };
}

/** The blocks without the pictures at these addresses. */
function withoutPictures(blocks: Block[], gone: Set<string>): Block[] {
  return blocks.flatMap((block): Block[] => {
    if (block.type === "image") return gone.has(block.src) ? [] : [block];
    if (block.type === "quote") return [{ ...block, blocks: withoutPictures(block.blocks, gone) }];
    if (block.type === "list")
      return [{ ...block, items: block.items.map((item) => withoutPictures(item, gone)) }];
    return [block];
  });
}
