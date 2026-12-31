/**
 * Saving from the Add dialog and from drag and drop (decision 209): one or more links, and PDF or
 * EPUB files. Dropping on a Collection also adds what was saved to it. Every save goes through
 * the API, which decides the shelf, unless the owner chose one in Add; Add can also subscribe to a
 * feed instead of saving the link (decision 851).
 */
import type { LinkCheck } from "@library/schema";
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
  | { what: "subscribe"; source: FoundSource };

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
 * feed are subscribed to; anything else is saved, to the shelf the API would choose.
 */
export function firstChoice(link: string, source: FoundSource | null | undefined): LinkChoice {
  if (source && (source.self || isFrontPage(link))) return { what: "subscribe", source };
  return { what: shelfOfLink(link) };
}

/** Every http(s) link in a pasted or dropped text, each once, in order. */
export function linksIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"'`]+/g) ?? [];
  return [...new Set(found.map((link) => link.replace(/[),.;:!?\]]+$/, "")))];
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

/** Files the API takes: PDF and EPUB. */
export function isDocument(file: File): boolean {
  return (
    file.type === "application/pdf" ||
    file.type === "application/epub+zip" ||
    /\.(pdf|epub)$/i.test(file.name)
  );
}

export interface SaveOutcome {
  saved: string[];
  /** How many of them went to Reference (repos and tools) rather than Reading. */
  reference: number;
  failed: { what: string; error: string }[];
  /** Files that are not PDF or EPUB, and so were not sent. */
  skipped: string[];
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
): Promise<SaveOutcome> {
  const outcome: SaveOutcome = {
    saved: [],
    reference: 0,
    failed: [],
    skipped: [],
    subscribed: [],
    unmoved: [],
    uncollected: [],
  };
  const keep = async (
    what: string,
    save: () => Promise<{ id: string; type?: string; shelf?: string | undefined }>,
    shelf?: "reading" | "reference",
  ) => {
    try {
      const { id, type, shelf: on } = await save();
      // The API files repos and tools in Reference (decision 205) and the rest in Reading, and
      // answers a link already kept with its item where it is. A link the owner sent to the other
      // of the two shelves (`shelf`, given only for their own pick) is moved, as their own move;
      // an item in the Archive or finished stays where it is (one waiting offline has no item to
      // move yet).
      const filed = on ?? (type === "repo" || type === "tool" ? "reference" : "reading");
      const waiting = isWaiting(id);
      let inReference = filed === "reference";
      outcome.saved.push(id);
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
        } catch (e) {
          outcome.unmoved.push({ what, error: (e as Error).message });
        }
      }
      if (inReference) outcome.reference++;
      if (collectionId)
        await api.addToCollection(collectionId, id).catch((e: Error) => {
          outcome.uncollected.push({ what, error: e.message });
        });
    } catch (e) {
      outcome.failed.push({ what, error: (e as Error).message });
    }
  };
  for (const link of links) {
    const choice = choices.get(link);
    if (choice?.what === "subscribe") {
      try {
        const source = await api.subscribe(choice.source.kind, choice.source.settings);
        outcome.subscribed.push(source.title ?? choice.source.title ?? source.address);
      } catch (e) {
        outcome.failed.push({ what: link, error: (e as Error).message });
      }
    } else await keep(link, () => api.save(link), choice?.own ? choice.what : undefined);
  }
  for (const file of files)
    if (isDocument(file)) await keep(file.name, () => api.upload(file));
    else outcome.skipped.push(file.name);
  if (outcome.saved.length || outcome.subscribed.length)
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
  if (outcome.skipped.length)
    parts.push(`Only PDF and EPUB files can be saved; skipped ${outcome.skipped.join(", ")}.`);
  return parts.join(" ") || "Nothing to save: paste links, or choose PDF or EPUB files.";
}
