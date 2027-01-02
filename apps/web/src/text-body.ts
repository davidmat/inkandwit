/** What the page does with the drawn text itself: its repeated title and its links. */
import { closeNotice, notify } from "./notify";
import type { LinkTarget } from "./ReaderPanels";

/**
 * Most pages open with their own title, which the reader already shows above the text: the
 * repeat is hidden, not removed, so highlight offsets into the text stay the same.
 */
export function hideRepeatedTitle(root: HTMLElement, title: string | null) {
  const first = root.querySelector(":scope h1, :scope h2");
  const norm = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase();
  if (!first || !title || norm(first.textContent ?? "") !== norm(title)) return;
  // Only when nothing with text comes before it.
  const before = (root.textContent ?? "").indexOf(first.textContent ?? "");
  if ((root.textContent ?? "").slice(0, before).trim()) return;
  first.setAttribute("hidden", "");
}

/**
 * Offers a link that is pressed in the text: to add to the Library, or to open. Returns what stops
 * it.
 */
export function offerLinks(root: HTMLElement, offer: (target: LinkTarget) => void): () => void {
  // Clicking a link offers to add it to the Library or to open it in a new tab, instead of
  // leaving the item. A click with a modifier key, or on a link within the page, is the
  // browser's; a link inside a highlight opens the highlight (the reading view sees to that).
  const onLinkClick = (event: MouseEvent) => {
    const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
    // A highlight's mark is drawn around the text inside the link, or around the link: a click
    // on it opens the highlight (the reading view's own handler), not the link.
    const target = event.target as Element | null;
    if (!link || !root.contains(link) || target?.closest?.("mark") || link.closest("mark")) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
      return;
    const href = link.getAttribute("href") ?? "";
    if (!/^https?:\/\//i.test(href)) return;
    event.preventDefault();
    // A drag across the link's text ends in a click too: that is a selection, not a visit, so
    // the page stays and only the selection's own panel shows.
    const selected = document.getSelection();
    if (
      selected?.rangeCount &&
      !selected.isCollapsed &&
      selected.getRangeAt(0).intersectsNode(link)
    )
      return;
    offer({ url: link.href, element: link });
  };
  root.addEventListener("click", onLinkClick);
  return () => {
    root.removeEventListener("click", onLinkClick);
  };
}

let wayBack = 0;

/** Offers the way back after a link inside the text moved the reader (decision 1678). */
export function offerWayBack(back: (() => void) | null): void {
  closeNotice(wayBack);
  if (back)
    wayBack = notify({
      text: "Moved to another place in this text.",
      action: { label: "Go back", run: async () => back() },
    });
}
