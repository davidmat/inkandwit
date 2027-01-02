/**
 * The page the app's reader draws an item's text with: `@library/reader`, as the web app has it,
 * and the few calls between it and Swift (`ReaderWebView.swift`). The page asks the network for
 * nothing but the pictures and players of the text: Swift reads the content and hands it over.
 */
import {
  contentText,
  enclosureKind,
  fileName,
  hideVideoPoster,
  isLong,
  languageTag,
  leafAt,
  type MediaTime,
  markCaptured,
  type PageRenderer,
  PdfView,
  playable,
  ReaderView,
  rectsFor,
  shownEnclosures,
  showsSource,
  sourceOf,
  timeLeft,
  WORDS_A_MINUTE,
  withoutShown,
  wordsToRead,
  youtubeId,
} from "@library/reader";
import "@library/reader/painted";
import type { Block, Enclosure, Item, MediaPlace, PageRect, PdfLayout } from "@library/schema";
import { drawPage, type PageBody, selectedPassage } from "./page";
import { type Passage, passages } from "./spoken";

/** How long the page keeps still before its place is told, so it is saved once for a scroll. */
const SETTLE_MS = 800;
/** How often the place in what plays is told. */
const HEARD_MS = 10_000;

/** What the member marked, where it is: words, a region of a page, or both on a PDF. */
export interface Mark {
  id: string;
  position?: { start: number; end: number } | null;
  rects?: PageRect[] | null;
  hasNote?: boolean;
  /** Of a capture: the address of its image. */
  source?: string | null;
}

export interface Drawn {
  title: string | null;
  /** The line under the title: where it is from, its author, its day. */
  byline: string;
  blocks?: Block[];
  highlights: Mark[];
  /** Where the member was, in the text model. */
  offset: number | null;
  /** Of an entry of Feeds: its address, and the files its feed attaches to it. */
  entry?: string;
  /** Of an item: what it is, and where the member stopped in the players of its text. */
  item?: Pick<Item, "type" | "url"> & { language?: string | null; places: MediaPlace[] };
  /** Of a PDF whose pages are drawn: where its text is on them. */
  layout?: PdfLayout | null;
  enclosures?: Enclosure[];
  /** A line between the head and the text: why a page could not be read, or that it is being read. */
  note?: string | null;
  /** The address of a page that could not be read, offered under that line. */
  noteUrl?: string | null;
  /** Of an Encyclopedia page: what it is about in a sentence, and its body in place of blocks. */
  lede?: string | null;
  page?: PageBody;
}

export type Said =
  | { type: "ready" }
  | { type: "place"; offset: number; fraction: number; settled: boolean; page?: number }
  /** How far the text of an item is read, and how long the rest takes. */
  | { type: "along"; fraction: number; left: string | null }
  /** The title went out of sight under the bar, or came back. */
  | { type: "title"; isAway: boolean }
  | { type: "highlight"; id: string }
  | { type: "link"; url: string }
  | { type: "cite"; source: string }
  /** A link led to another place in the text: whether the way back is offered now. */
  | { type: "moved"; canGoBack: boolean }
  /** A line of the item's own transcript was pressed. */
  | { type: "time"; seconds: number }
  /** A video of YouTube in the text is to be played. */
  | { type: "video"; src: string; id: string; at: number }
  /** Something in the text began to play. */
  | { type: "playing" }
  | { type: "heard"; src: string; at: number; duration: number }
  | { type: "moment"; src: string; at: number }
  | { type: "image"; src: string; alt: string }
  /** The name of the text that comes, at the end of this one, was pressed. */
  | { type: "next" }
  /** What was handed over is on the page. */
  | { type: "drawn" }
  /** The code of a listing is to be on the clipboard, which a page of an app's own scheme cannot reach. */
  | { type: "copy"; text: string }
  /** A region of a page; without its picture when the page was not drawn. */
  | { type: "region"; rect: PageRect; image: string | null };

declare global {
  interface Window {
    webkit?: { messageHandlers?: { reader?: { postMessage(said: Said): void } } };
    inkAndWit: typeof bridge;
  }
}

const say = (said: Said) => window.webkit?.messageHandlers?.reader?.postMessage(said);
const head = document.getElementById("head") as HTMLElement;
const text = document.getElementById("text") as HTMLElement;
const foot = document.getElementById("foot") as HTMLElement;
let view: ReaderView | PdfView | null = null;
/** What is drawn now, to draw a PDF again at another width. */
let shown: Drawn | null = null;
let page: PageBody | null = null;
/** Goes back to the link that was followed inside the text. */
let wayBack: (() => void) | null = null;

/**
 * Brings the place the text was opened at back into sight. Pictures above it that load later push it
 * down, so it is done again after each, until the member takes the text in hand.
 */
let hold: (() => void) | null = null;
const letGo = () => {
  hold = null;
};
for (const hand of ["touchstart", "wheel", "keydown"])
  window.addEventListener(hand, letGo, { passive: true });
text.addEventListener("load", () => hold?.(), true);

function openAt(go: () => void): void {
  hold = go;
  go();
  // What stands above is loaded now, and not one by one as the member scrolls back to it.
  for (const image of text.querySelectorAll("img"))
    if (image.getBoundingClientRect().top < 0) image.loading = "eager";
}

/** Share of the text that was scrolled past, as the web app counts it. */
function fraction(): number {
  const rect = text.getBoundingClientRect();
  if (rect.height <= 0) return 0;
  return Math.min(1, Math.max(0, (window.innerHeight - rect.top) / rect.height));
}

const plain = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();

/** From how many minutes on the length of a text is worth saying. */
const SAID_FROM = 2;
/** How many words the text has that is read now: nothing of what is played or not an item. */
let length = 0;

/** "8 min", of a text that is read; nothing of what is played, of a post or of a short text. */
function readingTime(drawn: Drawn, words: number): string | null {
  if (drawn.layout) return null;
  if (drawn.item && /^(video|audio|tweet)$/.test(drawn.item.type)) return null;
  const minutes = Math.ceil(words / WORDS_A_MINUTE);
  return minutes >= SAID_FROM ? `${minutes} min` : null;
}

/** Whose post it is, when the title only says that and repeats the post's first line. */
function poster({ title, item }: Drawn): string | null {
  return item?.type === "tweet" ? (title?.match(/^(.+?) on X(: ".*")?$/s)?.[1] ?? null) : null;
}

const isPicture = ({ url, type }: Enclosure) =>
  type ? type.startsWith("image/") : /\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(url);

/**
 * An entry's text, with the players of what its feed attaches above it and the other files under it.
 * A picture that is attached leads a text that shows none, and is no file to open.
 */
function entryBlocks(url: string, blocks: Block[], attached: Enclosure[]): Block[] {
  const enclosures = shownEnclosures(attached, url);
  const files = enclosures.filter((file) => enclosureKind(file) === "file" && !isPicture(file));
  const video = youtubeId(url);
  const shows = video || playable(enclosures).length || blocks.some(({ type }) => type === "image");
  const lead = shows ? undefined : enclosures.find(isPicture);
  return [
    ...(lead ? [{ type: "image" as const, src: lead.url, alt: "" }] : []),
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

/** A page of the PDF as the system draws it, sharp enough for this screen. */
const drawPdfPage: PageRenderer = async (index, canvas, width) => {
  const picture = new Image();
  picture.src = `/pdf/${index}?w=${Math.round(width * Math.min(3, window.devicePixelRatio || 1))}`;
  await picture.decode();
  canvas.width = picture.naturalWidth;
  canvas.height = picture.naturalHeight;
  canvas.getContext("2d")?.drawImage(picture, 0, 0);
};

/** What is in sight of a page that is enlarged, sharp at that size. */
drawPdfPage.part = async (index, canvas, width, { x, y, w, h }) => {
  const picture = new Image();
  const whole = Math.round(width * Math.min(3, window.devicePixelRatio || 1));
  picture.src = `/pdf/${index}?${new URLSearchParams(
    Object.entries({ w: whole, x, y, pw: w, ph: h }).map(([name, value]) => [name, `${value}`]),
  )}`;
  await picture.decode();
  canvas.width = picture.naturalWidth;
  canvas.height = picture.naturalHeight;
  canvas.getContext("2d")?.drawImage(picture, 0, 0);
};

/** When the place in each player was last told. */
const heard = new Map<string, number>();
/** A place is kept of what is ten minutes or longer, as the web app has it (decision 1055). */
function onMediaTime({ src, at, duration, state }: MediaTime): void {
  if (state === "moved" || duration === null || !isLong(duration)) return;
  // Played to its end it starts over; in its first second there is nothing to keep yet.
  const place = at >= duration - 1 ? 0 : at;
  if (place !== 0 && place < 1) return;
  const now = Date.now();
  if (state === "playing" && now - (heard.get(src) ?? 0) < HEARD_MS) return;
  heard.set(src, now);
  say({ type: "heard", src, at: place, duration });
}

function drawText(drawn: Drawn, blocks: Block[]): ReaderView | PdfView {
  const onHighlightClick = (id: string) => say({ type: "highlight", id });
  if (drawn.layout)
    return new PdfView(text, drawn.layout, contentText(blocks), drawPdfPage, {
      onHighlightClick,
      letsGo: true,
    });
  const places = drawn.item?.places ?? [];
  return new ReaderView(text, blocks, {
    // Swift keeps the pictures of a text, to have them without a connection.
    pictureFrom: (src) => `/picture?src=${encodeURIComponent(src)}`,
    copy: async (code) => say({ type: "copy", text: code }),
    onHighlightClick,
    onMoved: (back) => {
      // The member went there: the place the text was opened at is not gone to again.
      letGo();
      if (!back && !wayBack) return;
      wayBack = back;
      say({ type: "moved", canGoBack: back !== null });
    },
    onTimeClick: (seconds) => say({ type: "time", seconds }),
    // YouTube plays only for a page that says who it is, which one of an app's own scheme cannot:
    // Swift plays it in a page of its own. Vimeo asks for nothing and plays here.
    onPlayVideo: (src, at) => {
      const id = youtubeId(src);
      if (!id) return false;
      say({ type: "video", src, id, at });
      return true;
    },
    // An entry is not in the library yet, so nothing of it is kept.
    ...(drawn.item
      ? {
          onCaptureMoment: (src: string, at: number) => say({ type: "moment", src, at }),
          placeOf: (src: string) => places.find((place) => place.src === src)?.at,
          onMediaTime,
        }
      : {}),
  });
}

const bridge = {
  /**
   * Draws what Swift hands over as it came: the API's answer for an item or an entry, whose `page`
   * says whether its full page was read, or an Encyclopedia page as `{ written }`.
   */
  open(content: string, head: string, layout: string): void {
    const { blocks, enclosures, written } = JSON.parse(content);
    const about = JSON.parse(head);
    bridge.draw({ ...about, blocks, enclosures, page: written, layout: JSON.parse(layout) });
  },

  draw(drawn: Drawn): void {
    const { title, byline, highlights, offset, entry, enclosures = [], note, lede } = drawn;
    const given = drawn.blocks ?? [];
    const blocks = entry === undefined ? given : entryBlocks(entry, given, enclosures);
    view?.destroy();
    view = null;
    hold = null;
    spoken = null;
    shown = drawn;
    text.classList.remove("reader", "pdf-document");
    page = drawn.page ?? null;
    // A post is headed by who wrote it: its first line stands in the post itself.
    const author = poster(drawn);
    document.body.classList.toggle("post", author !== null);
    // The title is the text's own words; the line under it is the app's.
    const language = (!page && languageTag(drawn.item?.language)) || "";
    text.lang = language;
    if (!language) text.removeAttribute("lang");
    const heading = document.createElement("h1");
    if (language && title) heading.lang = language;
    heading.textContent = author ?? title ?? "";
    const line = document.createElement("p");
    const words = page ? 0 : wordsToRead(blocks);
    const isPlayed = /^(video|audio)$/.test(drawn.item?.type ?? "");
    length = drawn.item && !isPlayed ? words : 0;
    line.textContent = [
      author ? byline.replace(`${author} (`, "").replace(")", "") : byline,
      page ? null : readingTime(drawn, words),
    ]
      .filter(Boolean)
      .join(" · ");
    const about = document.createElement("p");
    about.className = "lede";
    about.textContent = lede ?? "";
    head.replaceChildren(...(title ? [heading] : []), ...(lede ? [about] : []), line);
    bridge.note(note ?? null, drawn.noteUrl ?? null);
    tellTitle();
    if (page) {
      // Drawn again after the Librarian revised it, the page stays where it was scrolled to.
      const at = window.scrollY;
      text.className = "page";
      text.replaceChildren(...drawPage(page, (source) => say({ type: "cite", source })));
      window.scrollTo(0, at);
      tellDrawn();
      return;
    }
    view = drawText(drawn, blocks);
    // The title stands above the text, so a first heading that repeats it is not drawn twice.
    const first = [...text.children].find((it) => !it.matches(".reader-video, .reader-audio")) as
      | HTMLElement
      | undefined;
    if (
      first &&
      /^H[12]$/.test(first.tagName) &&
      plain(first.textContent ?? "") === plain(title ?? "")
    )
      first.hidden = true;
    if (drawn.item) hideVideoPoster(text, drawn.item);
    bridge.show(highlights);
    if (offset) openAt(() => view?.scrollToOffset(offset));
    tellAlong();
    tellDrawn();
  },

  /** Names the text that comes next, under this one; null when this is the last. */
  foot(name: string | null): void {
    foot.replaceChildren();
    if (!name) return;
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", `Next: ${name}`);
    const label = document.createElement("small");
    label.textContent = "Next";
    const words = document.createElement("span");
    words.textContent = name;
    button.append(label, words);
    button.addEventListener("click", () => say({ type: "next" }));
    foot.append(button);
  },

  /**
   * Marks the line of the item's own transcript that is being said, and keeps it in sight when the
   * one before it was. Null when nothing was played.
   */
  said(second: number | null): void {
    if (!(view instanceof ReaderView)) return;
    const lines = [...text.querySelectorAll<HTMLElement>("p[data-start]")].filter(
      (line) => !line.closest("figure"),
    );
    const line =
      second === null ? null : lines.findLast(({ dataset }) => Number(dataset.start) <= second);
    follow(line ?? null);
  },

  /** What a voice says of the text, and the place on the screen, where it begins. */
  passages(): { passages: Passage[]; at: number } {
    // Not touched since it was opened at a place, it is still at that one.
    const at = hold && shown?.offset ? shown.offset : window.scrollY > 0 ? view?.offsetAtTop() : 0;
    return { passages: passages(shown?.blocks ?? []), at: at ?? 0 };
  },

  /** Marks the paragraph a voice reads, as a line of a transcript is; null when none is read. */
  reading(passage: { start: number; end: number } | null): void {
    // On the pages of a PDF nothing is marked: the words lie over a picture there.
    if (!(view instanceof ReaderView)) return;
    const leaf = passage && passage.end > passage.start ? leafAt(text, passage.start) : null;
    follow(leaf?.closest<HTMLElement>("p, h1, h2, h3, h4, h5, h6, figure, .reader-table") ?? leaf);
  },

  note(words: string | null, url: string | null = null): void {
    head.querySelector(".note")?.remove();
    if (!words) return;
    const note = document.createElement("div");
    note.className = "note";
    note.setAttribute("role", "status");
    const line = document.createElement("p");
    line.textContent = words;
    note.append(line);
    if (url) {
      const link = document.createElement("a");
      link.href = url;
      link.textContent = "Open the page";
      note.append(link);
    }
    head.append(note);
  },

  show(highlights: Mark[]): void {
    if (shown) shown.highlights = highlights;
    if (view instanceof PdfView) {
      const layout = shown?.layout;
      // One the API did not answer yet has its words, and the pages say where they are.
      view.setHighlights(
        highlights.flatMap(({ id, rects, position, hasNote = false }) => {
          const at = rects ?? (position && layout ? rectsFor(layout, position) : null);
          return at ? [{ id, rects: at, hasNote }] : [];
        }),
      );
      return;
    }
    view?.setHighlights(
      highlights.flatMap(({ id, position, hasNote = false }) =>
        position ? [{ id, position, hasNote }] : [],
      ),
    );
    markCaptured(
      text,
      highlights.flatMap(({ source }) => (source ? [source] : [])),
    );
  },

  /** What is selected, as a highlight is made of it; null when it is no text of the item. */
  selected() {
    const selection = page ? selectedPassage(text, page.body) : (view?.currentSelection() ?? null);
    document.getSelection()?.removeAllRanges();
    return selection;
  },

  /** Brings a highlight into sight, or the picture it was captured from. */
  reveal(id: string): boolean {
    const source = shown?.highlights.find((mark) => mark.id === id)?.source;
    const mark =
      (view instanceof PdfView ? view.markOf(id) : view?.reveal(id)) ??
      (source
        ? [...text.querySelectorAll<HTMLImageElement>(".reader-image img")].find((image) =>
            showsSource(image, source),
          )
        : null);
    if (mark) openAt(() => mark.scrollIntoView({ block: "center" }));
    return Boolean(mark);
  },

  /** Back to the link inside the text that was followed last. */
  goBack(): void {
    const back = wayBack;
    wayBack = null;
    back?.();
  },

  /** Brings a heading of an Encyclopedia page to the top, by its place among them. */
  heading(index: number): void {
    const heading = text.querySelectorAll<HTMLElement>("h2")[index];
    if (!page || !heading) return;
    // Who listens to the page goes on from there too.
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start", behavior: isStill() ? "auto" : "smooth" });
  },

  /** Pauses what plays in the text: something else in the app began. */
  pause(): void {
    for (const media of text.querySelectorAll<HTMLMediaElement>("audio, video")) media.pause();
  },

  /** Plays what a highlight was said in, or the video at this address. False when not in the text. */
  play(id: string, at: number, src: string | null): boolean {
    if (!(view instanceof ReaderView)) return false;
    return src ? view.playAt(src, at) : view.playFrom(id, at);
  },

  /** The next drag over a page captures that region of it; `false` lets it be. */
  region(on: boolean): void {
    if (!(view instanceof PdfView)) return;
    if (on)
      view.captureRegion((rect, image) =>
        say({ type: "region", rect, image: image?.data ?? null }),
      );
    else view.cancelRegion();
  },

  /**
   * The column of a PDF's page at a point of the document, in its points; null when there is none,
   * or when it is as wide as the screen already.
   */
  blockAt(x: number, y: number): { x: number; y: number; w: number; h: number } | null {
    // Pressing twice selects a word too, which was not meant.
    document.getSelection()?.removeAllRanges();
    const { scrollX, scrollY } = window;
    const at = view instanceof PdfView ? view.blockAt(x - scrollX, y - scrollY) : null;
    if (!at || at.width > document.documentElement.clientWidth * 0.9) return null;
    return { x: at.x + scrollX, y: at.y + scrollY, w: at.width, h: at.height };
  },

  /** The size of the text, beside the one set on the phone, its typeface, and the room between lines. */
  look(step: number, face: string, lines: number): void {
    const { style, dataset } = document.documentElement;
    // The words at the top stay there, whatever room they take now.
    const at = window.scrollY > 0 ? view?.offsetAtTop() : 0;
    style.setProperty("--step", String(step));
    style.setProperty("--lines", String(lines));
    dataset.face = face;
    if (at) view?.scrollToOffset(at);
  },
};
window.inkAndWit = bridge;

/** The line of the transcript, or the paragraph, that is being said. */
let spoken: HTMLElement | null = null;
const isStill = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Marks what is said now, and keeps it in sight when what was said before it was. */
function follow(line: HTMLElement | null): void {
  if (line === spoken) return;
  const before = spoken;
  before?.classList.remove("said");
  spoken = line;
  if (!line) return;
  line.classList.add("said");
  const isSeen = (it: HTMLElement) => {
    const { top, bottom } = it.getBoundingClientRect();
    return bottom > 0 && top < window.innerHeight;
  };
  if (!before || !isSeen(before) || !document.getSelection()?.isCollapsed) return;
  const { top, bottom } = line.getBoundingClientRect();
  if (top >= 0 && bottom <= window.innerHeight * 0.7) return;
  window.scrollBy({
    top: top - window.innerHeight * 0.25,
    behavior: isStill() ? "auto" : "smooth",
  });
}

/** Once the browser had its turn to paint it. Should that never be told, the sign still goes. */
function tellDrawn(): void {
  let isTold = false;
  const tell = () => {
    if (isTold) return;
    isTold = true;
    say({ type: "drawn" });
  };
  requestAnimationFrame(() => requestAnimationFrame(tell));
  setTimeout(tell, 10_000);
}

let isAway = false;
/** Tells when the title is out of sight, so the bar can say it. */
function tellTitle(): void {
  const title = head.querySelector("h1");
  const now = title !== null && title.getBoundingClientRect().bottom <= 0;
  if (now === isAway) return;
  isAway = now;
  say({ type: "title", isAway });
}

let along = "";
/** Tells how far the text is read, when that is another than was told. */
function tellAlong(): void {
  const far = Math.round(fraction() * 1000) / 1000;
  const left = length ? timeLeft(length, far) : null;
  const now = `${far} ${left}`;
  if (now === along) return;
  along = now;
  say({ type: "along", fraction: length ? far : 0, left });
}
// Pictures that come make the text longer.
new ResizeObserver(() => tellAlong()).observe(text);

let settle: ReturnType<typeof setTimeout> | undefined;
let frame = 0;
const place = (settled: boolean) => {
  if (!view) return;
  const at = { offset: view.offsetAtTop(), fraction: fraction(), settled };
  say({ type: "place", ...at, ...(view instanceof PdfView ? { page: view.pageAtTop() } : {}) });
};
window.addEventListener(
  "scroll",
  () => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        tellTitle();
        tellAlong();
        place(false);
      });
    clearTimeout(settle);
    settle = setTimeout(() => place(true), SETTLE_MS);
  },
  { passive: true },
);

// The words over a page are laid out for one width: turned, the phone shows it at another.
// `innerWidth` is also another while a page is enlarged, which draws nothing again.
const wide = () => document.documentElement.clientWidth;
let width = wide();
window.addEventListener("resize", () => {
  if (width === wide()) return;
  width = wide();
  if (shown && view instanceof PdfView) bridge.draw({ ...shown, offset: view.offsetAtTop() });
});

// `play` does not bubble, so it is caught on its way down. A short clip without sound, which
// plays over and over, takes the sound from nobody.
document.addEventListener(
  "play",
  (event) => {
    if (!(event.target as HTMLMediaElement).muted) say({ type: "playing" });
  },
  true,
);

// A picture is opened over the whole screen, and an item's can be captured there. A drawing is in the
// text itself, as large as its words, and has no address to name it by.
document.addEventListener("click", (event) => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement) || image.closest("a[href], .reader-drawing")) return;
  if (!image.closest(".reader-image, #text.page figure")) return;
  say({ type: "image", src: sourceOf(image), alt: image.alt });
});

// A link is the app's to open: the page itself never leaves the text.
document.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
  if (!link) return;
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (/^https?:$/.test(link.protocol)) say({ type: "link", url: link.href });
});

say({ type: "ready" });
