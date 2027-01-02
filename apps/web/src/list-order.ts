/**
 * Which way round a view of the Library is listed (#877). Each view keeps its own choice until the
 * tab is closed, as the iPhone app's do until the app is (decision 1442), and only in this tab:
 * the address stays the view's, so that a link to it, or Back, opens what the member last chose.
 */
import type { ItemOrder } from "@library/schema";
import type { LibraryView } from "./Library";

const KEY = "library:oldest-first";

function oldestFirst(): string[] {
  try {
    return (window.sessionStorage.getItem(KEY) ?? "").split(" ").filter(Boolean);
  } catch {
    return [];
  }
}

export const orderOf = (view: LibraryView): ItemOrder =>
  oldestFirst().includes(view) ? "oldest" : "newest";

export function keepOrder(view: LibraryView, order: ItemOrder) {
  const others = oldestFirst().filter((v) => v !== view);
  try {
    window.sessionStorage.setItem(
      KEY,
      [...others, ...(order === "oldest" ? [view] : [])].join(" "),
    );
  } catch {}
}

/** The order as the API is asked for it: newest first is what it answers unasked. */
export const inOrderOf = (order: ItemOrder): { order?: "oldest" } =>
  order === "oldest" ? { order } : {};
