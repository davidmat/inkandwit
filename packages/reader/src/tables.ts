/**
 * A table wider than its column scrolls inside its own frame. While it does, the frame can be
 * reached and scrolled with the keyboard, and it has a name; a table that fits asks for no stop.
 */

/** How much of a table's first row names it. */
const NAME_LENGTH = 60;

function nameOf(frame: HTMLElement): string {
  const first = Array.from(frame.querySelector("tr")?.children ?? [], (cell) =>
    (cell.textContent ?? "").trim(),
  )
    .filter(Boolean)
    .join(", ");
  if (!first) return "Table";
  return `Table: ${first.length > NAME_LENGTH ? `${first.slice(0, NAME_LENGTH).trimEnd()}…` : first}`;
}

function look(frame: HTMLElement): void {
  if (frame.scrollWidth > frame.clientWidth + 1) {
    frame.tabIndex = 0;
    frame.setAttribute("role", "region");
    frame.setAttribute("aria-label", nameOf(frame));
  } else for (const name of ["tabindex", "role", "aria-label"]) frame.removeAttribute(name);
}

/** Keeps the frames of wide tables reachable. Returns what stops it. */
export function reachWideTables(root: HTMLElement): () => void {
  const frames = Array.from(root.querySelectorAll<HTMLElement>(".reader-table"));
  const Observer = root.ownerDocument.defaultView?.ResizeObserver;
  if (!frames.length || !Observer) {
    for (const frame of frames) look(frame);
    return () => {};
  }
  // The table as well as its frame: a picture in a cell makes it wider once it is there.
  const observer = new Observer((entries) => {
    for (const { target } of entries) {
      const frame = target.closest<HTMLElement>(".reader-table");
      if (frame) look(frame);
    }
  });
  for (const frame of frames) {
    observer.observe(frame);
    if (frame.firstElementChild) observer.observe(frame.firstElementChild);
  }
  return () => observer.disconnect();
}
