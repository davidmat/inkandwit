/**
 * The page the app's reader draws an item's text with: `@library/reader`, as the web app has it,
 * and the few calls between it and Swift (`ReaderWebView.swift`). The page asks the network for
 * nothing but the pictures and players of the text: Swift reads the content and hands it over.
 */
import {
  enclosureKind,
  fileName,
  playable,
  ReaderView,
  type ShownHighlight,
  shownEnclosures,
  withoutShown,
  youtubeId,
} from "@library/reader";
import type { Block, Enclosure } from "@library/schema";
import { drawPage, type PageBody, selectedPassage } from "./page";

/** How long the page keeps still before its place is told, so it is saved once for a scroll. */
const SETTLE_MS = 800;

export interface Drawn {
  title: string | null;
  /** The line under the title: where it is from, its author, its day. */
  byline: string;
  blocks?: Block[];
  highlights: ShownHighlight[];
  /** Where the member was, in the text model. */
  offset: number | null;
  size: "small" | "medium" | "large";
  /** Of an entry of Periodicals: its address, and the files its feed attaches to it. */
  entry?: string;
  enclosures?: Enclosure[];
  /** A line between the head and the text: why a page could not be read, or that it is being read. */
  note?: string | null;
  /** Of an Encyclopedia page: what it is about in a sentence, and its body in place of blocks. */
  lede?: string | null;
  page?: PageBody;
}

export type Said =
  | { type: "ready" }
  | { type: "place"; offset: number; fraction: number; settled: boolean }
  | { type: "highlight"; id: string }
  | { type: "link"; url: string }
  | { type: "cite"; source: string };

declare global {
  interface Window {
    webkit?: { messageHandlers?: { reader?: { postMessage(said: Said): void } } };
    inkAndWit: typeof bridge;
  }
}

const say = (said: Said) => window.webkit?.messageHandlers?.reader?.postMessage(said);
const head = document.getElementById("head") as HTMLElement;
const text = document.getElementById("text") as HTMLElement;
let view: ReaderView | null = null;
let page: PageBody | null = null;

/** Share of the text that was scrolled past, as the web app counts it. */
function fraction(): number {
  const rect = text.getBoundingClientRect();
  if (rect.height <= 0) return 0;
  return Math.min(1, Math.max(0, (window.innerHeight - rect.top) / rect.height));
}

const words = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();

/** An entry's text, with the players of what its feed attaches above it and the other files under it. */
function entryBlocks(url: string, blocks: Block[], attached: Enclosure[]): Block[] {
  const enclosures = shownEnclosures(attached, url);
  const files = enclosures.filter((file) => enclosureKind(file) === "file");
  const video = youtubeId(url);
  return [
    ...(video ? [{ type: "video" as const, src: `https://www.youtube.com/watch?v=${video}` }] : []),
    ...playable(enclosures).map((file) =>
      enclosureKind(file) === "audio"
        ? { type: "audio" as const, src: file.url }
        : { type: "video" as const, src: file.url },
    ),
    ...withoutShown(blocks, enclosures, url),
    ...files.map((file) => ({
      type: "paragraph" as const,
      content: [{ text: fileName(file.url), href: file.url }],
    })),
  ];
}

const bridge = {
  draw(drawn: Drawn): void {
    const { title, byline, highlights, offset, size, entry, enclosures = [], note, lede } = drawn;
    const given = drawn.blocks ?? [];
    const blocks = entry === undefined ? given : entryBlocks(entry, given, enclosures);
    view?.destroy();
    view = null;
    page = drawn.page ?? null;
    document.documentElement.dataset.size = size;
    const heading = document.createElement("h1");
    heading.textContent = title ?? "";
    const line = document.createElement("p");
    line.textContent = byline;
    const about = document.createElement("p");
    about.className = "lede";
    about.textContent = lede ?? "";
    head.replaceChildren(...(title ? [heading] : []), ...(lede ? [about] : []), line);
    bridge.note(note ?? null);
    if (page) {
      // Drawn again after the Librarian revised it, the page stays where it was scrolled to.
      const at = window.scrollY;
      text.className = "page";
      text.replaceChildren(...drawPage(page, (source) => say({ type: "cite", source })));
      window.scrollTo(0, at);
      return;
    }
    view = new ReaderView(text, blocks, {
      onHighlightClick: (id) => say({ type: "highlight", id }),
    });
    // The title stands above the text, so a first heading that repeats it is not drawn twice.
    const first = [...text.children].find((it) => !it.matches(".reader-video, .reader-audio")) as
      | HTMLElement
      | undefined;
    if (
      first &&
      /^H[12]$/.test(first.tagName) &&
      words(first.textContent ?? "") === words(title ?? "")
    )
      first.hidden = true;
    view.setHighlights(highlights);
    if (offset) view.scrollToOffset(offset);
  },

  note(words: string | null): void {
    head.querySelector(".note")?.remove();
    if (!words) return;
    const note = document.createElement("p");
    note.className = "note";
    note.setAttribute("role", "status");
    note.textContent = words;
    head.append(note);
  },

  show(highlights: ShownHighlight[]): void {
    view?.setHighlights(highlights);
  },

  /** What is selected, as a highlight is made of it; null when it is no text of the item. */
  selected() {
    const selection = page ? selectedPassage(text, page.body) : (view?.currentSelection() ?? null);
    document.getSelection()?.removeAllRanges();
    return selection;
  },

  /** Brings a highlight into sight. */
  reveal(id: string): boolean {
    const mark = view?.reveal(id);
    mark?.scrollIntoView({ block: "center" });
    return Boolean(mark);
  },

  size(size: Drawn["size"]): void {
    // The words at the top stay there, whatever room they take now.
    const at = view?.offsetAtTop();
    document.documentElement.dataset.size = size;
    if (at) view?.scrollToOffset(at);
  },
};
window.inkAndWit = bridge;

let settle: ReturnType<typeof setTimeout> | undefined;
let frame = 0;
const place = (settled: boolean) => {
  if (view) say({ type: "place", offset: view.offsetAtTop(), fraction: fraction(), settled });
};
window.addEventListener(
  "scroll",
  () => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        place(false);
      });
    clearTimeout(settle);
    settle = setTimeout(() => place(true), SETTLE_MS);
  },
  { passive: true },
);

// A link is the app's to open: the page itself never leaves the text.
document.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
  if (!link) return;
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (/^https?:$/.test(link.protocol)) say({ type: "link", url: link.href });
});

say({ type: "ready" });
