/** What the page does with the drawn text itself: its repeated title, its pictures and its links. */
import type { ImageTarget, LinkTarget } from "./ReaderPanels";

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
 * Offers what is pressed in the text: a picture to capture (decision 217), a link to add to the
 * Library or to open. Returns what stops it.
 */
export function offerWhatIsPressed(
  root: HTMLElement,
  offer: { image: (target: ImageTarget) => void; link: (target: LinkTarget) => void },
): () => void {
  const onImageClick = (event: Event) => {
    const target = event.target as HTMLElement;
    if (!(target instanceof HTMLImageElement) || !target.closest(".reader-image")) return;
    // A drawing is held in the text itself, and has no address a capture could name.
    if (target.closest(".reader-drawing")) return;
    offer.image({
      src: target.getAttribute("src") ?? target.src,
      alt: target.alt,
      element: target,
    });
  };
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
    offer.link({ url: link.href, element: link });
  };
  root.addEventListener("click", onImageClick);
  root.addEventListener("click", onLinkClick);
  return () => {
    root.removeEventListener("click", onImageClick);
    root.removeEventListener("click", onLinkClick);
  };
}
