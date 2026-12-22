/**
 * Diagram source, drawn (docs/mixed-media.md, step 4; decision 1060). A `code` block in the
 * language `mermaid` shows its diagram, with "Source" one press away; what cannot be drawn stays
 * the code it is. The text model is the source either way, and the source stays in the page.
 *
 * Mermaid is loaded only when a page holds such a block, and only once one comes near the screen.
 * It runs in its strict mode, and what it draws is shown as a picture: a diagram may name pictures
 * and styles on other sites, which a picture never fetches, so drawing one tells nobody.
 */
import { showSource } from "./dom";

/** The part of Mermaid the reader uses. */
interface Mermaid {
  initialize(config: { startOnLoad: false; securityLevel: "strict" }): void;
  render(
    id: string,
    text: string,
    options: { availableWidth?: number },
  ): Promise<{ svg: string; width: number; height: number; diagramType: string }>;
}

let library: Promise<Mermaid> | undefined;

function mermaid(): Promise<Mermaid> {
  library ??= import("mermaid").then(({ default: loaded }) => {
    loaded.initialize({ startOnLoad: false, securityLevel: "strict" });
    return loaded;
  });
  // One that did not load (the device is offline) is asked for again with the next page.
  library.catch(() => {
    library = undefined;
  });
  return library;
}

/** How far from the screen a diagram is drawn, so it is there when it is scrolled to. */
const NEAR = "800px 0px";

let drawn = 0;

/** The name the source gives its diagram (`accTitle`, or a `title`), else what kind it is. */
function nameOf(source: string, type: string): string {
  const named = /^\s*(?:accTitle\s*:|title\s*:?\s)\s*(.+)$/m.exec(source)?.[1]?.trim();
  const kind = type.replace(/-v\d+$/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
  return named ? `Diagram: ${named}` : `Diagram (${kind.toLowerCase()})`;
}

async function draw(figure: HTMLElement): Promise<void> {
  const doc = figure.ownerDocument;
  const pre = figure.querySelector("pre");
  const bar = figure.querySelector(".reader-code-bar");
  const source = pre?.textContent ?? "";
  if (!pre || !bar || !source.trim()) return;
  const { render } = await mermaid();
  const width = Math.floor(figure.clientWidth);
  const diagram = await render(
    `diagram-${++drawn}`,
    source,
    // Narrower than this no diagram has room, and what is not laid out has no width at all.
    width > 200 ? { availableWidth: width - 24 } : {},
  );
  const picture = doc.createElement("img");
  picture.alt = nameOf(source, diagram.diagramType);
  picture.width = Math.ceil(diagram.width);
  picture.height = Math.ceil(diagram.height);
  picture.src = `data:image/svg+xml,${encodeURIComponent(diagram.svg)}`;
  const place = doc.createElement("div");
  place.className = "reader-diagram";
  place.append(picture);
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "reader-copy reader-source";
  button.textContent = "Source";
  button.addEventListener("click", () => showSource(figure, pre.hidden));
  // A picture this browser cannot read is no diagram: the source is.
  picture.addEventListener("error", () => {
    showSource(figure, true);
    place.remove();
    button.remove();
  });
  bar.querySelector(".reader-copy")?.before(button);
  pre.before(place);
  // Its source may be in use by now: a highlight in it was opened, or its words are selected.
  const selection = doc.getSelection();
  const inUse =
    figure.dataset.diagram === "asked" ||
    pre.contains(doc.activeElement) ||
    (selection !== null && !selection.isCollapsed && selection.containsNode(pre, true));
  showSource(figure, inUse);
}

/** Draws the diagrams in the text as they come near the screen. Returns what stops it. */
export function drawDiagrams(root: HTMLElement): () => void {
  const figures = Array.from(root.querySelectorAll<HTMLElement>("figure[data-diagram]"));
  if (!figures.length) return () => {};
  let stopped = false;
  let last = Promise.resolve();
  // One after another: a page of a hundred diagrams stays usable while they are drawn.
  const queue = (figure: HTMLElement) => {
    last = last.then(() => (stopped ? undefined : draw(figure))).catch(() => {});
  };
  const Observer = root.ownerDocument.defaultView?.IntersectionObserver;
  if (!Observer) {
    for (const figure of figures) queue(figure);
    return () => {
      stopped = true;
    };
  }
  const observer = new Observer(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        queue(entry.target as HTMLElement);
      }
    },
    { rootMargin: NEAR },
  );
  for (const figure of figures) observer.observe(figure);
  return () => {
    stopped = true;
    observer.disconnect();
  };
}
