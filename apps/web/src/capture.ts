/**
 * Saving from the Add dialog and from drag and drop (decision 209): one or more links, and PDF,
 * EPUB files. Dropping on a Collection also adds what was saved to it. Every save goes through
 * the API, which decides the shelf, unless the owner chose one in Add; Add can also subscribe to a
 * feed instead of saving the link (decision 851).
 */
import {
  type LinkCheck,
  MAX_PDF_BYTES,
  MAX_TEXT_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  type SaveResponse,
  type Shelf,
  UPLOAD_TEXT_TYPES,
  UPLOAD_TYPES,
} from "@library/schema";
import { itemTypeForUrl } from "@library/schema/urls";
import type { Api } from "./api";
import { isWaiting } from "./outbox";

/** A source a link is, or names, as the API's check found it. */
export type FoundSource = NonNullable<LinkCheck["source"]>;

/** What Add does with one link (decision 851). */
export type LinkChoice =
  /** `own` when the owner picked the shelf: only their pick moves an item, never Add's offer. */
  | { what: "reading"; own?: true }
  | { what: "reference"; own?: true }
  | { what: "subscribe"; source: FoundSource }
  /** The member has it already: Save leaves it as it is (#881). */
  | { what: "kept"; item: KeptItem };

/** The member's own item for a link, as the API's check found it. */
export type KeptItem = NonNullable<LinkCheck["kept"]>;

/** What the check says of a link: the source it is or names, and the item it is already. */
export interface LinkFacts {
  source: FoundSource | null;
  kept?: KeptItem | undefined;
}

/** Where the API files a save by itself: repos and tools in Reference, the rest in Reading. */
export function shelfOfLink(link: string): "reading" | "reference" {
  try {
    const type = itemTypeForUrl(link);
    return type === "repo" || type === "tool" ? "reference" : "reading";
  } catch {
    return "reading";
  }
}

/** A site's front page: its address has no path. */
export function isFrontPage(link: string): boolean {
  try {
    const url = new URL(link);
    return (url.pathname === "/" || url.pathname === "") && !url.search;
  } catch {
    return false;
  }
}

/**
 * What Add offers first for a link: a feed's own address and a site's front page that names a
 * feed are subscribed to; a page that is in the library already is left as it is; anything else
 * is saved, to the shelf the API would choose.
 */
export function firstChoice(link: string, facts: LinkFacts | undefined): LinkChoice {
  const source = facts?.source;
  if (source && (source.self || isFrontPage(link))) return { what: "subscribe", source };
  if (facts?.kept) return { what: "kept", item: facts.kept };
  return { what: shelfOfLink(link) };
}

/**
 * An address without what a sentence puts after it: its full stop, and a bracket that closes one
 * opened before the address. A bracket of the address's own (`/wiki/Mercury_(planet)`) stays.
 */
function trimmed(link: string): string {
  let end = link;
  const closes = (close: string, open: string) =>
    end.endsWith(close) && end.split(close).length > end.split(open).length;
  for (;;) {
    if (/[,.;:!?]$/.test(end) || closes(")", "(") || closes("]", "[")) end = end.slice(0, -1);
    else return end;
  }
}

/** Every http(s) link in a pasted or dropped text, each once, in order. */
export function linksIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? [];
  return [...new Set(found.map(trimmed))];
}

/** A host with dots in it, and perhaps a port and a path. */
const ADDRESS = /^(?:[\p{L}\d](?:[\p{L}\d-]*[\p{L}\d])?\.)+(\p{L}{2,24})(?::\d{1,5})?([/?#]\S*)?$/u;
/** Endings that are a site's in the middle of a text. Short words (`it`, `in`, `me`) are left out. */
const COMMON = new Set(
  "com org net edu gov io dev app co ai eu uk de fr nl info blog news tech xyz page site wiki".split(
    " ",
  ),
);
/** Endings that are a file's or a library's, when the word stands alone: `README.md`, `Node.js`. */
const FILES = new Set(
  (
    "md txt js jsx ts tsx mjs css html htm json xml yml yaml toml py rb rs go sh zip gz tar pdf epub " +
    "doc docx xls xlsx ppt pptx csv png jpg jpeg gif svg webp mp3 mp4 mov wav swift java php sql log"
  ).split(" "),
);

/** Whether a word is an address typed without its `https://` (#882). */
function isAddress(word: string, alone: boolean): boolean {
  const [, ending = "", path] = ADDRESS.exec(word) ?? [];
  // "end.Next" is two sentences that lost their space.
  if (!ending || (ending !== ending.toLowerCase() && ending !== ending.toUpperCase())) return false;
  const last = ending.toLowerCase();
  if (/^www\./i.test(word) || path) return true;
  return COMMON.has(last) || (alone && !FILES.has(last));
}

/**
 * The links in what was typed or pasted into Add: those in full, and addresses without their
 * `https://`, as they are typed by hand or read off a slide. A word alone on its line is taken
 * for one more readily than a word in a sentence; an e-mail address never is.
 */
export function typedLinks(text: string): string[] {
  const links: string[] = [];
  for (const line of text.split("\n")) {
    const words = line.split(/[\s<>"'`]+/).filter(Boolean);
    for (const word of words) {
      const full = linksIn(word);
      if (full.length) links.push(...full);
      else {
        const bare = trimmed(word.replace(/^[([]+/, ""));
        if (!bare.includes("@") && isAddress(bare, words.length === 1))
          links.push(`https://${bare}`);
      }
    }
  }
  return [...new Set(links)];
}

/**
 * What a share to `/share` fills the Add dialog with (decision 487): the links in its address,
 * else in its text (Android apps often put the link there), else its title and text.
 */
export function sharedText(search: URLSearchParams): string {
  const url = search.get("url") ?? "";
  const text = search.get("text") ?? "";
  const links = linksIn(`${url}\n${text}`);
  if (links.length) return links.join("\n");
  return [search.get("title") ?? "", text].filter((part) => part.trim()).join("\n");
}

const TYPE_OF: Record<string, string> = {
  pdf: "application/pdf",
  epub: "application/epub+zip",
  ...UPLOAD_TEXT_TYPES,
};

/** What a file picker offers: the endings, and the types of what has a type of its own. */
export const ACCEPTED_FILES = [
  ...Object.keys(TYPE_OF).map((ending) => `.${ending}`),
  ...Object.keys(UPLOAD_TYPES),
].join(",");

/**
 * The type a file is sent as, or null when the API does not take it: a PDF, an EPUB, or a Markdown
 * or plain text file (decision 1885). Browsers give Markdown no type or several, so the name says it.
 */
export function uploadTypeOf(file: Pick<File, "name" | "type">): string | null {
  if (Object.hasOwn(UPLOAD_TYPES, file.type)) return file.type;
  const ending = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? "";
  return Object.hasOwn(TYPE_OF, ending) ? (TYPE_OF[ending] ?? null) : null;
}

/** Why a file is not sent, or null when it can be: known before anything of it is (#885). */
export function refusedFile(file: File): "kind" | "size" | null {
  const type = uploadTypeOf(file);
  if (!type) return "kind";
  const most =
    type === TYPE_OF.pdf
      ? MAX_PDF_BYTES
      : type === TYPE_OF.epub
        ? MAX_UPLOAD_BYTES
        : MAX_TEXT_UPLOAD_BYTES;
  return file.size > most ? "size" : null;
}

/** The number alone: the unit is a word of the sentence, which a language writes its own way. */
const mb = (bytes: number) => bytes / (1024 * 1024);
const MOST = `a PDF can be at most ${mb(MAX_PDF_BYTES)} MB, an EPUB ${mb(MAX_UPLOAD_BYTES)} MB and a text ${mb(MAX_TEXT_UPLOAD_BYTES)} MB`;

/** What is said of files that are not sent, each by its name; "" when there are none. */
export function refusedLine(wrong: string[], large: string[]): string {
  const parts: string[] = [];
  if (wrong.length)
    parts.push(
      `Only PDF, EPUB, Markdown and text files can be saved; skipped ${wrong.join(", ")}.`,
    );
  if (large.length) parts.push(`Too large: ${MOST}. Skipped ${large.join(", ")}.`);
  return parts.join(" ");
}

/** Where an item that was kept before is, as the end of a sentence. */
const KEPT_WHERE: Record<Shelf, string> = {
  reading: "in Reading",
  reference: "in Reference",
  done: "marked as read",
  stacks: "in the Archive",
};

export const keptLine = (shelf: Shelf | undefined) =>
  shelf ? `Already in your library, ${KEPT_WHERE[shelf]}.` : "Already in your library.";

export interface SaveOutcome {
  saved: string[];
  /** In the library before, so nothing was saved (#881); `again` when its page is read again. */
  kept: { id: string; shelf: Shelf | undefined; again: boolean }[];
  /** How many of them went to Reference (repos and tools) rather than Reading. */
  reference: number;
  failed: { what: string; error: string }[];
  /** Files of another kind than the API takes, which were not sent. */
  skipped: string[];
  /** Files larger than the API takes, which were not sent either. */
  tooLarge: string[];
  /** The names of the sources subscribed to instead of saving their links. */
  subscribed: string[];
  /** Saved, but not moved to the shelf the owner chose: they stay where the API filed them. */
  unmoved: { what: string; error: string }[];
  /** Saved, but not added to the Collection it was saved into. */
  uncollected: { what: string; error: string }[];
}

/** Saves links and files one by one, and adds each saved item to a Collection when given one. */
export async function saveAll(
  api: Api,
  links: string[],
  files: File[],
  collectionId?: string,
  choices: ReadonlyMap<string, LinkChoice> = new Map(),
  /** Called before each one that is sent: its place, how many there are, and its name. */
  onStep: (at: number, of: number, what: string) => void = () => {},
): Promise<SaveOutcome> {
  const outcome: SaveOutcome = {
    saved: [],
    kept: [],
    reference: 0,
    failed: [],
    skipped: files.filter((file) => refusedFile(file) === "kind").map((file) => file.name),
    tooLarge: files.filter((file) => refusedFile(file) === "size").map((file) => file.name),
    subscribed: [],
    unmoved: [],
    uncollected: [],
  };
  const keep = async (
    what: string,
    save: () => Promise<Partial<SaveResponse> & { id: string }>,
    shelf?: "reading" | "reference",
  ) => {
    try {
      const { id, type, shelf: on, status, keptBefore } = await save();
      // The API files repos and tools in Reference (decision 205) and the rest in Reading, and
      // answers a link already kept with its item where it is. A link the owner sent to the other
      // of the two shelves (`shelf`, given only for their own pick) is moved, as their own move;
      // an item in the Archive or finished stays where it is (one waiting offline has no item to
      // move yet).
      const filed = on ?? (type === "repo" || type === "tool" ? "reference" : "reading");
      const waiting = isWaiting(id);
      let inReference = filed === "reference";
      if (keptBefore)
        outcome.kept.push({ id, shelf: on, again: status === "queued" || status === "extracting" });
      else outcome.saved.push(id);
      // The item is saved by now: a move or a Collection that fails is reported as such, and the
      // link is not offered to be saved again.
      if (waiting && shelf !== undefined && shelf !== shelfOfLink(what))
        // Kept offline: the outbox saves the link, and the API files it where it files a save.
        outcome.unmoved.push({ what, error: "it waits to be saved; move it once it is in" });
      else if (
        !waiting &&
        shelf !== undefined &&
        shelf !== filed &&
        (filed === "reading" || filed === "reference")
      ) {
        try {
          await api.moveToShelf(id, shelf);
          inReference = shelf === "reference";
          const before = outcome.kept.find((item) => item.id === id);
          if (before) before.shelf = shelf;
        } catch (e) {
          outcome.unmoved.push({ what, error: (e as Error).message });
        }
      }
      if (inReference && !keptBefore) outcome.reference++;
      if (collectionId)
        await api.addToCollection(collectionId, id).catch((e: Error) => {
          outcome.uncollected.push({ what, error: e.message });
        });
    } catch (e) {
      outcome.failed.push({ what, error: (e as Error).message });
    }
  };
  const sent = files.filter((file) => refusedFile(file) === null);
  const todo = links.filter((link) => choices.get(link)?.what !== "kept");
  const of = todo.length + sent.length;
  let at = 0;
  for (const link of todo) {
    onStep(++at, of, link);
    const choice = choices.get(link);
    if (choice?.what === "subscribe") {
      try {
        const source = await api.subscribe(choice.source.kind, choice.source.settings);
        outcome.subscribed.push(source.title ?? choice.source.title ?? source.address);
      } catch (e) {
        outcome.failed.push({ what: link, error: (e as Error).message });
      }
    } else
      await keep(link, () => api.save(link), choice && "own" in choice ? choice.what : undefined);
  }
  for (const file of sent) {
    onStep(++at, of, file.name);
    await keep(file.name, () => api.upload(file));
  }
  if (outcome.saved.length || outcome.subscribed.length || outcome.kept.some((item) => item.again))
    window.dispatchEvent(new Event("library:saved"));
  return outcome;
}

/** What a drag carries that can be saved: files, or links in its text. */
export function dropped(data: DataTransfer): { links: string[]; files: File[] } {
  const files = Array.from(data.files ?? []);
  const text = data.getData("text/uri-list") || data.getData("text/plain") || "";
  return { links: files.length ? [] : linksIn(text), files };
}

/** Whether a drag can be saved: it carries files, links or text. */
export function canSave(data: DataTransfer | null): boolean {
  if (!data) return false;
  const types = Array.from(data.types ?? []);
  return types.includes("Files") || types.includes("text/uri-list") || types.includes("text/plain");
}

/** What is said while it goes on: which one is on its way, when there is more than one. */
export const stepLine = (at: number, of: number, what: string) =>
  of > 1 ? `Saving ${at} of ${of}: ${what}` : "Saving…";

/** The one item a save came to, new or kept before, for "Open it"; null for none or several. */
export function onlyItem(outcome: SaveOutcome): string | null {
  const ids = [...outcome.saved, ...outcome.kept.map((item) => item.id)];
  const [id] = ids;
  return ids.length === 1 && id && !isWaiting(id) ? `/items/${encodeURIComponent(id)}` : null;
}

/** A short line on what a save did, for the dialog and the drop overlay. */
export function describe(outcome: SaveOutcome): string {
  const parts: string[] = [];
  const n = outcome.saved.length;
  // Saved offline: kept in the outbox until the network returns (decision 484).
  const waiting = outcome.saved.filter(isWaiting).length;
  if (n && waiting === n)
    parts.push(
      `${n === 1 ? "The link is" : `${n} links are`} kept on this device and will be saved when you are online.`,
    );
  else if (n)
    parts.push(
      outcome.reference === 0
        ? `Saved ${n} item${n === 1 ? "" : "s"}.`
        : outcome.reference === n
          ? `Saved ${n === 1 ? "it" : `${n} items`} to Reference.`
          : `Saved ${n} items, ${outcome.reference} of them to Reference.`,
    );
  const [before] = outcome.kept;
  if (before && outcome.kept.length === 1)
    parts.push(
      outcome.saved.length
        ? "1 was already in your library."
        : before.again
          ? "Already in your library. Its page is read again."
          : keptLine(before.shelf),
    );
  else if (before) parts.push(`${outcome.kept.length} were already in your library.`);
  if (outcome.subscribed.length)
    parts.push(`Subscribed to ${outcome.subscribed.map((name) => `“${name}”`).join(", ")}.`);
  if (outcome.failed.length)
    parts.push(
      `${outcome.failed.length} could not be saved: ${outcome.failed.map((f) => `${f.what} (${f.error})`).join(", ")}.`,
    );
  if (outcome.unmoved.length)
    parts.push(
      `Not filed as you chose: ${outcome.unmoved.map((f) => `${f.what} (${f.error})`).join(", ")}.`,
    );
  if (outcome.uncollected.length)
    parts.push(
      `Saved, but not added to the Collection: ${outcome.uncollected.map((f) => `${f.what} (${f.error})`).join(", ")}.`,
    );
  const refused = refusedLine(outcome.skipped, outcome.tooLarge);
  if (refused) parts.push(refused);
  return parts.join(" ") || "Nothing to save: paste links, or choose PDF, EPUB or text files.";
}
