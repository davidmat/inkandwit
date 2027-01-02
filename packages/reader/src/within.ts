/**
 * Links inside a text (decision 1678): a note's number and its note, a link to a heading. The names
 * of the places are a stranger's words, so they are only ever compared: none becomes an `id`, a
 * selector or part of an address.
 */
import { unfold } from "./dom";

/** The place a press went to. */
const ARRIVED = "reader-arrived";
const LINK = "a[data-leads]";
/** What a place is part of: a note, a paragraph, a heading. */
const PART = "p, h1, h2, h3, h4, h5, h6, td, th, figcaption";

const partOf = (element: Element) =>
  element.closest<HTMLElement>("li") ??
  element.closest<HTMLElement>(PART) ??
  (element as HTMLElement);

function placeOf(root: ParentNode, name: string | undefined): HTMLElement | null {
  return (
    Array.from(root.querySelectorAll<HTMLElement>("[data-here]")).find(
      (place) => place.dataset.here === name,
    ) ?? null
  );
}

/** Makes links of the runs that lead somewhere, and plain text of those whose place is not here. */
export function offerPlaces(root: ParentNode): void {
  const names = new Set(
    Array.from(root.querySelectorAll<HTMLElement>("[data-here]"), (place) => place.dataset.here),
  );
  for (const link of Array.from(root.querySelectorAll<HTMLElement>(LINK))) {
    if (names.has(link.dataset.leads)) {
      link.setAttribute("role", "link");
      link.tabIndex = 0;
      continue;
    }
    const span = link.ownerDocument.createElement("span");
    for (const [name, value] of Object.entries(link.dataset))
      if (name !== "leads") span.dataset[name] = value;
    span.append(...Array.from(link.childNodes));
    link.replaceWith(span);
  }
}

/**
 * Moves the reader to the place a link inside the text leads to. `onMoved` is handed the way back
 * after a move, and null when none is to be offered: the place has its own ("↩"), or it was taken.
 */
export function followPlaces(
  root: HTMLElement,
  onMoved?: (back: (() => void) | null) => void,
): () => void {
  let from: { link: HTMLElement; to: HTMLElement } | null = null;

  const leave = () => {
    for (const part of Array.from(root.querySelectorAll(`.${ARRIVED}`)))
      part.classList.remove(ARRIVED);
  };
  const go = (place: HTMLElement, shown: HTMLElement) => {
    leave();
    unfold(place);
    shown.classList.add(ARRIVED);
    shown.scrollIntoView({ block: "center" });
    // The next Tab, and what a screen reader reads next, goes on from here.
    if (!shown.hasAttribute("tabindex")) shown.tabIndex = -1;
    shown.focus({ preventScroll: true });
  };
  const back = () => {
    if (!from || !root.contains(from.link)) return;
    const { link } = from;
    from = null;
    go(link, link);
  };
  const follow = (link: HTMLElement) => {
    const place = placeOf(root, link.dataset.leads);
    if (!place) return;
    // A note that is named in several places leads back to the one that was pressed.
    if (from?.to.contains(link) && partOf(place) === partOf(from.link)) {
      back();
      onMoved?.(null);
      return;
    }
    const to = partOf(place);
    from = { link, to };
    go(place, place.matches(LINK) && !to.matches("li") ? place : to);
    const itsOwn = Array.from(to.querySelectorAll<HTMLElement>(LINK)).some((other) => {
      const there = other !== link && placeOf(root, other.dataset.leads);
      return there && partOf(there) === partOf(link);
    });
    onMoved?.(itsOwn ? null : back);
  };

  const onClick = (event: MouseEvent) => {
    const pressed = event.target as Element | null;
    const link = pressed?.closest?.<HTMLElement>(LINK);
    if (!link || !root.contains(link)) return;
    // A highlight on it opens the highlight, and the end of a selection is no press.
    if (pressed?.closest("mark") || link.closest("mark")) return;
    const selection = root.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed) return;
    event.preventDefault();
    follow(link);
  };
  const onKey = (event: KeyboardEvent) => {
    const link = event.target as HTMLElement | null;
    if (event.key !== "Enter" || !link?.matches?.(LINK)) return;
    event.preventDefault();
    follow(link);
  };
  root.addEventListener("click", onClick);
  root.addEventListener("keydown", onKey);
  return () => {
    root.removeEventListener("click", onClick);
    root.removeEventListener("keydown", onKey);
    leave();
    if (from) onMoved?.(null);
  };
}
