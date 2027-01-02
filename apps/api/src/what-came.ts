/**
 * What an address answered with: a page, a file the library keeps, a text, or something it does
 * not read (decision 1612). An address says little of it. Papers are linked as `/pdf/1706.03762`,
 * and a `.pdf` address can answer with a sign-in page. So it is told from the answer: its first
 * bytes, then its `Content-Type`, and how the address ends only where neither says.
 */
import type { ItemType } from "@library/schema";
import type { FetchError } from "@library/schema/fetch";
import { itemTypeForFileName } from "@library/schema/urls";
import { fileItemType } from "./documents";
import { StageSkipped, TryLater } from "./reasons";

/** The media type a file is stored as when its server gave none the library reads. */
export const FILE_MEDIA_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  epub: "application/epub+zip",
  audio: "audio/mpeg",
  video: "video/mp4",
};

/** Item types whose address is a file the library stores as it is, not a page to extract. */
export const FILE_TYPES: ReadonlySet<string> = new Set(Object.keys(FILE_MEDIA_TYPES));

export type Came =
  | { kind: "page" }
  | { kind: "file"; type: ItemType; mediaType: string }
  | { kind: "text"; markdown: boolean }
  /** Nothing the library reads; `says` is the sentence the item fails with. */
  | { kind: "other"; says: string };

/** Enough of an answer to tell what it is: a PDF's mark may stand anywhere in its first kilobyte. */
const HEAD_BYTES = 1024;

/** An answer with its first bytes read, and the whole of it still to be read. */
export async function withHead(
  response: Response,
): Promise<{ head: Uint8Array; response: Response }> {
  if (!response.body) return { head: new Uint8Array(0), response };
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  let ended = false;
  while (size < HEAD_BYTES) {
    const chunk = await reader.read();
    if (chunk.done) {
      ended = true;
      break;
    }
    parts.push(chunk.value);
    size += chunk.value.byteLength;
  }
  const head = new Uint8Array(Math.min(size, HEAD_BYTES));
  let at = 0;
  for (const part of parts) {
    if (at >= head.byteLength) break;
    const piece = part.subarray(0, head.byteLength - at);
    head.set(piece, at);
    at += piece.byteLength;
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      if (ended) controller.close();
    },
    async pull(controller) {
      const chunk = await reader.read();
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  const headers = new Headers(response.headers);
  // What is read here is unpacked already, so the packed size says nothing of it.
  if (headers.has("content-encoding")) {
    headers.delete("content-encoding");
    headers.delete("content-length");
  }
  return { head, response: new Response(body, { status: response.status, headers }) };
}

const mediaTypeOf = (response: Response) =>
  (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

/** Types a server gives a file it knows nothing of, or wants downloaded. */
export const SAYS_NOTHING =
  /^$|octet-stream|^(application|binary)\/(x-)?(force-)?(download|binary|unknown|file)$/;
/** A PDF's mark, with no more in front of it than a byte order mark and white space. */
const PDF = /^(?:\u00ef\u00bb\u00bf)?\s*%PDF-/;
const MARKDOWN = /^text\/(x-)?markdown$/;
/** A whole page, and markup that could be one where nothing else is said. */
const DOCUMENT = /^(?:<\?xml[^>]*>|<!--[^>]*-->|\s)*<(?:!doctype\s+html|html|head|body)\b/i;
const MARKUP = /^(?:<!--[^>]*-->|\s)*<(?:!doctype|title|meta|link|script|style|[a-z]+[\s>])/i;

/** Tells what came. `address` is the one that answered, after any redirect. */
export function whatCame(response: Response, head: Uint8Array, address: string): Came {
  // An Ogg recording's first name, which a player and a speech model may not know.
  const declared = mediaTypeOf(response).replace(/^application\/ogg$/, "audio/ogg");
  const start = new TextDecoder("latin1").decode(head);
  const hint = nameEnding(response, address);
  const file = (type: ItemType): Came => ({
    kind: "file",
    type,
    mediaType: fileItemType(declared) === type ? declared : (FILE_MEDIA_TYPES[type] as string),
  });
  if (PDF.test(start)) return file("pdf");
  // An EPUB is a zip whose first entry says so, uncompressed.
  if (start.startsWith("PK") && start.includes("application/epub+zip")) return file("epub");
  const text = start.replace(/^\u00ef\u00bb\u00bf/, "");
  if (DOCUMENT.test(text)) return { kind: "page" };
  // Some PDFs have other bytes in front of the mark. A text that names it is none.
  if (SAYS_NOTHING.test(declared) && start.includes("%PDF-")) return file("pdf");
  const known = fileItemType(declared);
  if (known) return file(known);
  if (/^(text\/html|application\/xhtml\+xml)$/.test(declared)) return { kind: "page" };
  if (SAYS_NOTHING.test(declared)) {
    if (hint && FILE_TYPES.has(hint)) return file(hint);
    if (!head.byteLength) return { kind: "page" };
    if (isBinary(head)) return unread("a file of a kind");
  } else if (/^image\//.test(declared))
    return { kind: "other", says: `This address is a picture, not a page. ${KEEPS}` };
  else if (/xml$/.test(declared))
    return /<(rss|feed|rdf:RDF)\b/.test(start)
      ? { kind: "other", says: "This address is a feed, not a page. Subscribe to it in Feeds." }
      : unread("an XML file, which");
  else if (/json$/.test(declared)) return unread("a JSON file, which");
  else if (!/^text\/plain$/.test(declared) && !MARKDOWN.test(declared))
    return unread("a file of a kind");
  // Text, as it is said to be or as it looks.
  if (!head.byteLength) return { kind: "page" };
  if (isBinary(head)) return unread("a file of a kind");
  const markdown = MARKDOWN.test(declared) || /\.(md|markdown|mdown)$/i.test(pathOf(address));
  if (!markdown && MARKUP.test(text)) return { kind: "page" };
  return { kind: "text", markdown };
}

const KEEPS = "The Library keeps web pages, text, PDFs, EPUBs, audio and video.";
const unread = (what: string): Came => ({
  kind: "other",
  says: `This address is ${what} the Library does not read. ${KEEPS}`,
});

/** Bytes no text has: a null (but for UTF-16's, which a mark at its start tells), or many controls. */
export function isBinary(head: Uint8Array): boolean {
  if ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff))
    return false;
  let controls = 0;
  for (const byte of head) {
    if (byte === 0) return true;
    if (byte < 9 || (byte > 13 && byte < 32 && byte !== 27)) controls++;
  }
  return controls > head.byteLength / 100;
}

const pathOf = (address: string) => {
  try {
    return new URL(address).pathname;
  } catch {
    return address;
  }
};

function nameEnding(response: Response, address: string): ItemType | null {
  return itemTypeForFileName(fileName(response) ?? "") ?? itemTypeForFileName(pathOf(address));
}

/** The name a server gives the file it sends (`Content-Disposition`), if it gives one. */
export function fileName(response: Response): string | null {
  const said = response.headers.get("content-disposition") ?? "";
  const extended = /filename\*\s*=\s*UTF-8'[^']*'([^;]+)/i.exec(said)?.[1];
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(said);
  let name = plain?.[1] ?? plain?.[2] ?? "";
  if (extended)
    try {
      name = decodeURIComponent(extended.trim());
    } catch {
      // The plain name stands.
    }
  return name.split(/[/\\]/).pop()?.trim().slice(0, 300) || null;
}

/** A page's address answered with something else, which the snapshot stage keeps as what it is. */
export class NotAPage extends Error {
  constructor(
    readonly came: /** `address` is the one that leads to the file, where a page on the way sent us on. */
      | { kind: "file"; type: ItemType; address: string }
      | { kind: "text"; markdown: boolean; text: string; name: string | null; address: string }
      /** A post on X the address led to. */
      | { kind: "post"; address: string },
  ) {
    super(`the address answered with a ${came.kind}, not a page`);
  }
}

export { TryLater };

/** Seconds of a `Retry-After`, which gives a number or a date; 0 when it says neither. */
export function retryAfter(response: Response, at = Date.now()): number {
  const said = response.headers.get("retry-after")?.trim();
  if (!said) return 0;
  const seconds = /^\d+$/.test(said) ? Number(said) : (Date.parse(said) - at) / 1000;
  return Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : 0;
}

function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "The site";
  }
}

/** The ways a member hands over a page our server is not given. */
export const SAVE_IT_YOURSELF =
  "Save it with the Chrome extension, or share it from Safari on your iPhone: both send the page as you see it, signed in.";

/** What an item says when the site refused our server in words no known wall uses. */
export function refusedMessage(url: string): string {
  return `${siteOf(url)} refused to give the Library's server the page. ${SAVE_IT_YOURSELF}`;
}

/** What an item says when the site has no such page (any more). */
export function goneMessage(url: string): string {
  return `${siteOf(url)} says there is no page at this address. Check the address. If you can open it yourself: ${SAVE_IT_YOURSELF.replace(/^S/, "s")}`;
}

const AGAIN = "It is tried again by itself.";
const CHECK = "Check the address, or open it yourself to see if it works.";

/** What an item says when a site answered with a fault of its own, or asked to be left alone. */
export function troubledMessage(url: string): string {
  return `${siteOf(url)} is having trouble, or is too busy to answer the Library. ${AGAIN}`;
}

/** What an item says when a page needs a browser and ours did not open it. */
export function browserMessage(url: string): string {
  return `This page of ${siteOf(url)} needs a browser to be read, and the Library's own did not get it. ${AGAIN} ${SAVE_IT_YOURSELF}`;
}

/** What a fetch that got no answer, or not a whole one, fails with (decision 1872). */
export function unfetched(url: string, error: FetchError): Error {
  const site = siteOf(url);
  switch (error.failure) {
    case "host":
      return new StageSkipped(`${url} leads to an address that is not on a public host`);
    case "address":
      return new StageSkipped(`${url} leads to an address that is not a web page`);
    case "redirects":
      return new StageSkipped(`${url} redirects too many times`);
    case "size":
      return new StageSkipped(`What ${site} sent is larger than the Library keeps`);
    case "slow":
      return new StageSkipped(
        "The file came too slowly to be kept. Download it yourself and add the file.",
      );
    case "timeout":
      return new TryLater(`${site} took too long to answer. ${AGAIN}`);
    default:
      return new TryLater(`${site} could not be reached. ${CHECK} ${AGAIN}`);
  }
}

/** Whether a status says that nothing is there, or nothing any more. */
export const isGone = (status: number) => status === 404 || status === 410;
/** Whether a status is one that passes: asked too much, too early or too slowly, or a fault of the site's. */
export const passes = (status: number) =>
  status === 408 || status === 425 || status === 429 || status >= 500;

/** What a file's address that did not answer with the file fails with. */
export function fileFailure(url: string, response: Response): Error {
  const { status } = response;
  const site = siteOf(url);
  if (passes(status)) return new TryLater(troubledMessage(url), retryAfter(response));
  return new StageSkipped(
    isGone(status)
      ? `${site} says there is no file at this address. Check the address.`
      : `${site} refused to give the Library's server the file. If you can open it, download it and add the file.`,
  );
}
