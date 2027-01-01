/**
 * Diagram source, drawn (docs/mixed-media.md, step 4; decision 1060). A `code` block in the
 * language `mermaid` shows its diagram, with "Source" one press away; what cannot be drawn stays
 * the code it is. The text model is the source either way, and the source stays in the page.
 *
 * Mermaid is loaded only when a page holds such a block, and only once one comes near the screen.
 * It runs in its strict mode, and what it draws is shown as a picture: a diagram may name pictures
 * and styles on other sites, which a picture never fetches, so drawing one tells nobody.
 *
 * A diagram has no colours of its own, so it takes the page's (#901), and is drawn again when they
 * change: by night it is no white sheet. A drawing kept from the page has its author's colours, and
 * stays on paper.
 */
import { showSource } from "./dom";

/** The part of Mermaid the reader uses. */
interface Mermaid {
  initialize(config: {
    startOnLoad: false;
    securityLevel: "strict";
    theme: "base";
    themeVariables: Record<string, string | boolean>;
  }): void;
  render(
    id: string,
    text: string,
    options: { availableWidth?: number },
  ): Promise<{ svg: string; width: number; height: number; diagramType: string }>;
}

let library: Promise<Mermaid> | undefined;

function mermaid(): Promise<Mermaid> {
  library ??= import("mermaid").then(({ default: loaded }) => loaded);
  // One that did not load (the device is offline) is asked for again with the next page.
  library.catch(() => {
    library = undefined;
  });
  return library;
}

/** The page's colours a diagram is drawn in, by the custom properties that hold them. */
const COLOURS = {
  ground: ["--reader-ground", "rgb(255, 255, 255)"],
  fill: ["--reader-code-bg", "rgb(246, 248, 250)"],
  line: ["--reader-muted", "rgb(89, 99, 110)"],
  text: ["--reader-text", "rgb(31, 35, 40)"],
  accent: ["--reader-accent", "rgb(36, 73, 201)"],
} as const;
type Colours = Record<keyof typeof COLOURS, string>;

/** The colours as they are on the page now: each a plain `rgb()`, which is what Mermaid reads. */
function coloursOf(root: HTMLElement): Colours {
  const probe = root.ownerDocument.createElement("span");
  probe.hidden = true;
  root.append(probe);
  const found = Object.entries(COLOURS).map(([name, [property, otherwise]]) => {
    probe.style.color = `var(${property})`;
    const colour = root.ownerDocument.defaultView?.getComputedStyle(probe).color ?? "";
    return [name, /^rgb\(/.test(colour) ? colour : otherwise];
  });
  probe.remove();
  return Object.fromEntries(found) as Colours;
}

const channels = (colour: string) => (colour.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
/** One colour over another, by a share of it. */
const mix = (over: string, under: string, share: number) => {
  const below = channels(under);
  return `rgb(${channels(over)
    .map((n, i) => Math.round(n * share + (below[i] ?? 0) * (1 - share)))
    .join(", ")})`;
};

/** Mermaid's own names for the colours. What they do not name it derives from these. */
function themeOf({ ground, fill, line, text, accent }: Colours) {
  const [r = 255, g = 255, b = 255] = channels(ground);
  const soft = mix(accent, ground, 0.16);
  // The parts of a pie, a mind map or a time line, told apart by how much accent each holds.
  const parts = [0.16, 0.34, 0.08, 0.26, 0.42, 0.12, 0.3, 0.2].map((share) =>
    mix(accent, ground, share),
  );
  return {
    darkMode: 0.3 * r + 0.59 * g + 0.11 * b < 128,
    background: ground,
    fontFamily: "system-ui, sans-serif",
    textColor: text,
    titleColor: text,
    lineColor: line,
    primaryColor: fill,
    primaryTextColor: text,
    primaryBorderColor: line,
    secondaryColor: soft,
    secondaryTextColor: text,
    secondaryBorderColor: line,
    tertiaryColor: ground,
    tertiaryTextColor: text,
    tertiaryBorderColor: line,
    mainBkg: fill,
    nodeBorder: line,
    nodeTextColor: text,
    clusterBkg: ground,
    clusterBorder: line,
    edgeLabelBackground: ground,
    noteBkgColor: soft,
    noteTextColor: text,
    noteBorderColor: line,
    errorBkgColor: fill,
    errorTextColor: text,
    pieTitleTextColor: text,
    pieSectionTextColor: text,
    pieLegendTextColor: text,
    pieStrokeColor: line,
    pieOuterStrokeColor: line,
    pieOpacity: "1",
    ...Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`pie${i + 1}`, parts[i % parts.length] as string]),
    ),
    ...Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        [`cScale${i}`, parts[i % parts.length] as string],
        [`cScaleLabel${i}`, text],
      ]).flat(),
    ),
    rowOdd: ground,
    rowEven: fill,
    // The branches of a git graph, whose first colour is the middle of a mind map too: strong
    // enough for a line, and light enough for the words on them.
    ...Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [
        [`git${i}`, mix(accent, ground, i % 2 ? 0.3 : 0.42)],
        [`gitBranchLabel${i}`, text],
      ]).flat(),
    ),
  };
}

/** The colours Mermaid was last told. */
let told = "";

/** How far from the screen a diagram is drawn, so it is there when it is scrolled to. */
const NEAR = "800px 0px";

let drawn = 0;

/** The name the source gives its diagram (`accTitle`, or a `title`), else what kind it is. */
function nameOf(source: string, type: string): string {
  const named = /^\s*(?:accTitle\s*:|title\s*:?\s)\s*(.+)$/m.exec(source)?.[1]?.trim();
  const kind = type.replace(/-v\d+$/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
  return named ? `Diagram: ${named}` : `Diagram (${kind.toLowerCase()})`;
}

/** The drawing of a diagram's source, in these colours, as a picture's address with its size. */
async function pictureOf(figure: HTMLElement, source: string, colours: Colours) {
  const { initialize, render } = await mermaid();
  const key = JSON.stringify(colours);
  if (told !== key) {
    told = key;
    initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      themeVariables: themeOf(colours),
    });
  }
  const width = Math.floor(figure.clientWidth);
  const diagram = await render(
    `diagram-${++drawn}`,
    source,
    // Narrower than this no diagram has room, and what is not laid out has no width at all.
    width > 200 ? { availableWidth: width - 24 } : {},
  );
  return {
    name: nameOf(source, diagram.diagramType),
    width: Math.ceil(diagram.width),
    height: Math.ceil(diagram.height),
    src: `data:image/svg+xml,${encodeURIComponent(diagram.svg)}`,
  };
}

async function draw(figure: HTMLElement, colours: Colours): Promise<void> {
  const doc = figure.ownerDocument;
  const pre = figure.querySelector("pre");
  const bar = figure.querySelector(".reader-code-bar");
  const source = pre?.textContent ?? "";
  if (!pre || !bar || !source.trim()) return;
  const held = figure.querySelector<HTMLImageElement>(".reader-diagram img");
  const { name, width, height, src } = await pictureOf(figure, source, colours);
  if (held) {
    // The colours changed: the same picture in the new ones, in its place.
    Object.assign(held, { width, height, src });
    return;
  }
  const picture = doc.createElement("img");
  Object.assign(picture, { alt: name, width, height, src });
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

/** Calls back when the page's theme may have changed: the member's choice, or the system's. */
function onTheme(doc: Document, changed: () => void): () => void {
  const window = doc.defaultView;
  const observer = window ? new window.MutationObserver(changed) : null;
  observer?.observe(doc.documentElement, { attributeFilter: ["data-theme", "class"] });
  const night = window?.matchMedia?.("(prefers-color-scheme: dark)");
  night?.addEventListener?.("change", changed);
  return () => {
    observer?.disconnect();
    night?.removeEventListener?.("change", changed);
  };
}

/** Draws the diagrams in the text as they come near the screen. Returns what stops it. */
export function drawDiagrams(root: HTMLElement): () => void {
  const figures = Array.from(root.querySelectorAll<HTMLElement>("figure[data-diagram]"));
  if (!figures.length) return () => {};
  let stopped = false;
  let last = Promise.resolve();
  // One after another: a page of a hundred diagrams stays usable while they are drawn.
  const queue = (figure: HTMLElement) => {
    last = last.then(() => (stopped ? undefined : draw(figure, coloursOf(root)))).catch(() => {});
  };
  let inColours = JSON.stringify(coloursOf(root));
  const stopTheme = onTheme(root.ownerDocument, () => {
    const now = JSON.stringify(coloursOf(root));
    if (now === inColours) return;
    inColours = now;
    for (const figure of figures) if (figure.querySelector(".reader-diagram")) queue(figure);
  });
  const Observer = root.ownerDocument.defaultView?.IntersectionObserver;
  if (!Observer) {
    for (const figure of figures) queue(figure);
    return () => {
      stopped = true;
      stopTheme();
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
    stopTheme();
    observer.disconnect();
  };
}
