/**
 * Saving from the Add dialog and from drag and drop (decision 209): one or more links, and PDF or
 * EPUB files. Dropping on a Collection also adds what was saved to it. Every save goes through
 * the API, which decides the shelf.
 */
import type { Api } from "./api";
import { isWaiting } from "./outbox";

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
}

/** Saves links and files one by one, and adds each saved item to a Collection when given one. */
export async function saveAll(
  api: Api,
  links: string[],
  files: File[],
  collectionId?: string,
): Promise<SaveOutcome> {
  const outcome: SaveOutcome = { saved: [], reference: 0, failed: [], skipped: [] };
  const keep = async (what: string, save: () => Promise<{ id: string; type?: string }>) => {
    try {
      const { id, type } = await save();
      if (collectionId) await api.addToCollection(collectionId, id);
      outcome.saved.push(id);
      // The API files repos and tools in Reference (decision 205); say so where they went.
      if (type === "repo" || type === "tool") outcome.reference++;
    } catch (e) {
      outcome.failed.push({ what, error: (e as Error).message });
    }
  };
  for (const link of links) await keep(link, () => api.save(link));
  for (const file of files)
    if (isDocument(file)) await keep(file.name, () => api.upload(file));
    else outcome.skipped.push(file.name);
  if (outcome.saved.length) window.dispatchEvent(new Event("library:saved"));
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
  if (outcome.failed.length)
    parts.push(
      `${outcome.failed.length} could not be saved: ${outcome.failed.map((f) => `${f.what} (${f.error})`).join(", ")}.`,
    );
  if (outcome.skipped.length)
    parts.push(`Only PDF and EPUB files can be saved; skipped ${outcome.skipped.join(", ")}.`);
  return parts.join(" ") || "Nothing to save: paste links, or choose PDF or EPUB files.";
}
