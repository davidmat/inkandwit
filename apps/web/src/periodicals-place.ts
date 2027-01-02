/**
 * Where the owner is in Feeds, read from and written to the address (decision 453): the
 * list (everything, a folder or a source), the view (Unread, All, Saved) and the open entry. The
 * open entry keeps the list it came from in the search parameters, so a reload and the back
 * button keep both.
 */
import type { EntryView } from "@library/schema";

export interface Place {
  /** The source whose entries are listed, or null. */
  source: string | null;
  /** The folder whose sources' entries are listed, or null. */
  folder: string | null;
  view: EntryView;
  /** The entry open in the article pane, or null. */
  entry: string | null;
  /** The words the list is narrowed to, when it is searched (decision 1688). */
  q?: string;
}

const VIEWS: readonly EntryView[] = ["unread", "all", "saved"];
/** The device remembers the last view chosen; Unread is the default. */
export const VIEW_KEY = "periodicals.view";

export function rememberedView(): EntryView {
  try {
    const stored = localStorage.getItem(VIEW_KEY);
    return VIEWS.includes(stored as EntryView) ? (stored as EntryView) : "unread";
  } catch {
    return "unread";
  }
}

export function rememberView(view: EntryView) {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Storage may be off; the address still holds the view.
  }
}

/** The place an address names; the view falls back to the remembered one. */
export function readPlace(pathname: string, search: string, fallback: EntryView = "unread"): Place {
  const q = new URLSearchParams(search).get("q")?.trim();
  const place = placeAt(pathname, search, fallback);
  return q ? { ...place, q } : place;
}

function placeAt(pathname: string, search: string, fallback: EntryView): Place {
  const params = new URLSearchParams(search);
  const asked = params.get("view");
  const view = VIEWS.includes(asked as EntryView) ? (asked as EntryView) : fallback;
  const parts = pathname.replace(/\/+$/, "").split("/").slice(2).map(decodeSegment);
  const [section, value] = parts;
  if (section === "sources" && value) return { source: value, folder: null, view, entry: null };
  if (section === "folders" && value) return { source: null, folder: value, view, entry: null };
  if (section === "entries" && value) {
    return {
      source: params.get("source") || null,
      folder: params.get("folder") || null,
      view,
      entry: value,
    };
  }
  return { source: null, folder: null, view, entry: null };
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The address of a place. */
export function placeHref(place: Place): string {
  const params = new URLSearchParams();
  let path = "/periodicals";
  if (place.entry) {
    path += `/entries/${encodeURIComponent(place.entry)}`;
    if (place.source) params.set("source", place.source);
    else if (place.folder) params.set("folder", place.folder);
  } else if (place.source) path += `/sources/${encodeURIComponent(place.source)}`;
  else if (place.folder) path += `/folders/${encodeURIComponent(place.folder)}`;
  params.set("view", place.view);
  if (place.q) params.set("q", place.q);
  return `${path}?${params}`;
}

/** The same list without an open entry. */
export function listOf(place: Place): Place {
  return { ...place, entry: null };
}

/** Whether two places show the same list (the open entry aside). */
export function sameList(a: Place, b: Place): boolean {
  return (
    a.source === b.source &&
    a.folder === b.folder &&
    a.view === b.view &&
    (a.q ?? "") === (b.q ?? "")
  );
}
