/**
 * Videos, recordings, embeds and drawings in a page's body (docs/mixed-media.md, decisions 1041,
 * 1043 and 1059): which elements become a `video`, `audio` or `embed` block, or a picture that
 * holds an `<svg>` of the page (drawing.ts), and how they pass the generic extractors, which drop
 * players, frames and drawings.
 *
 * Plain DOM code, so it runs in the browser and on linkedom.
 */
import type { Block, Captions } from "@library/schema";
import {
  platformVideo,
  platformVideoPage,
  platformVideoStart,
  youtubePlaylistPage,
} from "@library/schema/urls";
import { htmlToBlocks, pictureSize } from "./blocks";
import {
  cleanDrawing,
  drawingBlock,
  drawingName,
  isDrawing,
  markupDrawing,
  parseMarkup,
} from "./drawing";
import { framedPage, framedPost } from "./embeds";

/**
 * Sites whose frames are kept as a card with a name and a link, with their subdomains; one with a
 * path, only what is under it. Every other frame but YouTube's and Vimeo's is dropped, whatever
 * its title says: most are adverts, comment boxes and trackers (decisions 1043 and 1633).
 */
export const EMBED_HOSTS: readonly string[] = [
  "spotify.com",
  "soundcloud.com",
  "podcasts.apple.com",
  "bandcamp.com",
  "simplecast.com",
  "libsyn.com",
  // Charts, maps and slides.
  "dwcdn.net",
  "flo.uri.sh",
  "flourish.studio",
  "google.com/maps",
  "docs.google.com/presentation",
  "speakerdeck.com",
  "slideshare.net",
  // Code to run.
  "codepen.io",
  "codesandbox.io",
  "stackblitz.com",
  // Videos of other platforms, and posts.
  "dailymotion.com",
  "ted.com",
  "twitch.tv",
  "loom.com",
  "wistia.com",
  "wistia.net",
  "instagram.com",
  "tiktok.com",
  "facebook.com/plugins/post",
  "facebook.com/plugins/video",
];

/** Whether an address is on `EMBED_HOSTS`. */
function isEmbedHost({ hostname, pathname }: URL): boolean {
  return EMBED_HOSTS.some((known) => {
    const [host = "", ...path] = known.split("/");
    if (hostname !== host && !hostname.endsWith(`.${host}`)) return false;
    const under = path.length ? `/${path.join("/")}` : "";
    return pathname === under || pathname.startsWith(under + (path.length > 1 ? "" : "/"));
  });
}

/** The elements a block of this kind can come from. */
export const EMBEDDED = "video, audio, iframe, lite-youtube";
const EMBEDDED_TAGS = new Set(["video", "audio", "iframe", "lite-youtube"]);

/** What an element says about its media, before its addresses are resolved. */
interface Embedded {
  /** A `card` links to a page, a `quote` holds a post: both are made by embeds.ts. */
  kind: "video" | "audio" | "frame" | "card" | "quote" | "drawing";
  /** An address; of a drawing or a quote, its markup. */
  src: string;
  poster?: string;
  title?: string;
  duration?: number;
  loop?: boolean;
  captions?: Captions[];
  width?: number;
  height?: number;
}

/**
 * The address a picture has while it stands for an embedded element on its way through a generic
 * extractor. `.invalid` never resolves, and what the address carries is read with the same checks
 * as an element of the page, so a page that writes such a picture itself gains nothing.
 */
const STAND_IN = "https://media.invalid/embedded?is=";

function attribute(el: Element, ...names: string[]): string {
  for (const name of names) {
    const value = el.getAttribute(name)?.trim();
    if (value) return value;
  }
  return "";
}

/** An address a player or a card may use: http or https, resolved against the page. */
function webAddress(value: string | undefined, base: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** An HLS playlist: some browsers play it by themselves, and every one plays a file. */
function isPlaylist({ src, type }: { src: string; type: string }): boolean {
  return /mpegurl/i.test(type) || /\.m3u8(?:[?#]|$)/i.test(src);
}

/** What plays nowhere without a script of the page's (`blob:`, DASH), or not at all (Flash). */
function needsScript({ src, type }: { src: string; type: string }): boolean {
  return (
    /^(?:blob|data|about):/i.test(src) ||
    /dash\+xml|x-flv/i.test(type) ||
    /\.(?:mpd|flv)(?:[?#]|$)/i.test(src)
  );
}

/** The first file of a `<video>` or an `<audio>` a browser can play, else its first playlist. */
function fileAddress(el: Element): string {
  const own = attribute(el, "src", "data-src");
  const found = own ? [{ src: own, type: "" }] : [];
  for (const source of Array.from(el.querySelectorAll("source")))
    found.push({ src: attribute(source, "src", "data-src"), type: attribute(source, "type") });
  const playable = found.filter((file) => file.src && !needsScript(file));
  return (playable.find((file) => !isPlaylist(file)) ?? playable[0])?.src ?? wikiFile(el);
}

/**
 * The captions and subtitles a page gives with a file: they are its transcript, without a model
 * (docs/mixed-media.md, step 2). A `<track>` that names no kind holds subtitles; chapters,
 * descriptions and metadata are something else. The track the page turns on by itself goes first.
 */
function captionFiles(el: Element): Captions[] {
  return Array.from(el.querySelectorAll("track"))
    .filter((track) => /^(?:subtitles|captions)?$/i.test(attribute(track, "kind")))
    .sort((a, b) => Number(b.hasAttribute("default")) - Number(a.hasAttribute("default")))
    .flatMap((track) => {
      const src = attribute(track, "src", "data-src");
      const language = attribute(track, "srclang");
      return src ? [{ src, ...(language ? { language } : {}) }] : [];
    });
}

/**
 * MediaWiki's player takes its files out of the page once it runs, so a page saved from a browser
 * names only the file's own page (`resource=".../File:Horn.ogg"`). The wiki's
 * `Special:FilePath` leads from there to the file.
 */
function wikiFile(el: Element): string {
  const page = /^(.*\/)[^/:]+:([^/]+)$/.exec(attribute(el, "resource"));
  return page && el.hasAttribute("data-mw-tmh") ? `${page[1]}Special:FilePath/${page[2]}` : "";
}

/** Whether an element is there without being shown: a tracker's frame, a preloading player. */
function isUnseen(el: Element): boolean {
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return true;
  if (/display:\s*none|visibility:\s*hidden/i.test(el.getAttribute("style") ?? "")) return true;
  return ["width", "height"].some((side) => /^[01](?:px)?$/.test(attribute(el, side)));
}

function cleaned(svg: Element): string | null {
  try {
    return cleanDrawing(svg);
  } catch {
    // Nested deeper than can be walked.
    return null;
  }
}

function readElement(el: Element): Embedded | null {
  const tag = el.tagName.toLowerCase();
  if (tag === "svg") {
    const src = isDrawing(el) ? cleaned(el) : null;
    return src ? { kind: "drawing", src, title: drawingName(el) } : null;
  }
  if (!EMBEDDED_TAGS.has(tag)) return null;
  // An `<audio>` a page plays from buttons of its own is never shown, so only the others are
  // asked whether they are.
  if (tag !== "audio" && isUnseen(el)) return null;
  if (tag === "lite-youtube") {
    const id = attribute(el, "videoid");
    const start = /(?:^|&)start=(\d+)/.exec(attribute(el, "params"))?.[1];
    return id
      ? {
          kind: "frame",
          src: `https://www.youtube.com/embed/${encodeURIComponent(id)}${start ? `?start=${start}` : ""}`,
        }
      : null;
  }
  if (tag === "iframe") {
    // A lazy frame waits with an empty or `about:blank` address, and its own beside it.
    const src = attribute(el, "src");
    const title = attribute(el, "title");
    return {
      kind: "frame",
      src:
        src && !/^about:/i.test(src)
          ? src
          : attribute(el, "data-src", "data-lazy-src", "data-litespeed-src"),
      ...(title ? { title } : {}),
    };
  }
  const read: Embedded = { kind: tag as "video" | "audio", src: fileAddress(el) };
  const title = attribute(el, "title", "aria-label", "data-mwtitle");
  if (title) read.title = title;
  // MediaWiki writes a file's length on its player.
  const duration = Number(attribute(el, "data-durationhint"));
  if (duration > 0) read.duration = duration;
  const captions = captionFiles(el);
  if (captions.length) read.captions = captions;
  if (tag === "video") {
    const poster = attribute(el, "poster", "data-poster");
    if (poster) read.poster = poster;
    Object.assign(read, pictureSize(el));
    // A browser starts a clip by itself only when it is silent, and a page drawn by a script may
    // set `muted` without leaving the attribute.
    if (el.hasAttribute("loop") && (el.hasAttribute("muted") || el.hasAttribute("autoplay")))
      read.loop = true;
  }
  return read;
}

function toBlock(read: Embedded, base: string | undefined): Block | null {
  // Cleaned again, because the page can write a stand-in too.
  if (read.kind === "drawing") return markupDrawing(read.src, read.title ?? "");
  if (read.kind === "quote") {
    const quote = parseMarkup(read.src, "blockquote");
    const blocks = quote ? htmlToBlocks(quote, { baseUrl: base }) : [];
    return blocks.length ? { type: "quote", blocks } : null;
  }
  const src = webAddress(read.src, base);
  if (read.kind === "card")
    return src ? { type: "embed", url: src, ...(read.title ? { title: read.title } : {}) } : null;
  if (read.kind === "frame") {
    if (!src) return null;
    const post = framedPost(src);
    if (post) return { type: "embed", ...post };
    const title = read.title ? { title: read.title } : {};
    const shown = framedPage(src);
    const video = platformVideo(shown);
    if (video) {
      const start = platformVideoStart(shown);
      return { type: "video", src: platformVideoPage(video), ...(start ? { start } : {}) };
    }
    const playlist = youtubePlaylistPage(shown);
    if (playlist) return { type: "embed", url: playlist, ...title };
    return isEmbedHost(new URL(src)) || isEmbedHost(new URL(shown))
      ? { type: "embed", url: shown, ...title }
      : null;
  }
  const duration = read.duration ? { duration: read.duration } : {};
  const files = (read.captions ?? []).flatMap((track) => {
    const address = webAddress(track.src, base);
    return address ? [{ ...track, src: address }] : [];
  });
  const captions = files.length ? { captions: files } : {};
  if (read.kind === "audio")
    return src
      ? {
          type: "audio",
          src,
          ...(read.title ? { title: read.title } : {}),
          ...duration,
          ...captions,
        }
      : null;
  const poster = webAddress(read.poster, base);
  // A player that feeds itself from script (`blob:`) plays nowhere else: its poster stays.
  const size = read.width && read.height ? { width: read.width, height: read.height } : {};
  if (!src)
    return poster ? { type: "image", src: poster, alt: read.title ?? "Video", ...size } : null;
  return {
    type: "video",
    src,
    ...(poster ? { poster } : {}),
    ...size,
    ...duration,
    ...(read.loop ? { loop: true } : {}),
    ...captions,
  };
}

/** What a picture stands for, when it stands for an embedded element. */
function readStandIn(el: Element): Embedded | null {
  const src = el.getAttribute("src") ?? "";
  if (!src.startsWith(STAND_IN)) return null;
  try {
    const data = JSON.parse(decodeURIComponent(src.slice(STAND_IN.length))) as Embedded;
    const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
    const poster = text(data.poster);
    const title = text(data.title);
    const captions = (Array.isArray(data.captions) ? data.captions : []).flatMap((track) => {
      const src = text(track?.src);
      const language = text(track?.language);
      return src ? [{ src, ...(language ? { language } : {}) }] : [];
    });
    const side = (value: unknown) => (Number.isInteger(value) && Number(value) > 1 ? value : 0);
    return {
      kind:
        (["video", "audio", "card", "quote", "drawing"] as const).find((k) => k === data.kind) ??
        "frame",
      src: text(data.src) ?? "",
      ...(poster ? { poster } : {}),
      ...(title ? { title } : {}),
      ...(typeof data.duration === "number" && data.duration > 0
        ? { duration: data.duration }
        : {}),
      ...(data.loop === true ? { loop: true } : {}),
      ...(side(data.width) && side(data.height)
        ? { width: Number(data.width), height: Number(data.height) }
        : {}),
      ...(captions.length ? { captions } : {}),
    };
  } catch {
    return null;
  }
}

/** Whether an element is, or stands for, a video, a recording, a frame or a drawing. */
export function isEmbedded(el: Element): boolean {
  return (
    isDrawing(el) ||
    EMBEDDED_TAGS.has(el.tagName.toLowerCase()) ||
    (el.getAttribute("src") ?? "").startsWith(STAND_IN)
  );
}

/** The block of an embedded element, or null for one that leaves nothing. */
export function embeddedBlock(el: Element, base: string | undefined): Block | null {
  if (isDrawing(el)) return drawingBlock(el);
  const read = readStandIn(el) ?? readElement(el);
  return read ? toBlock(read, base) : null;
}

/** Boxes named for what generic extractors rightly drop: an advert's video stays inside its box. */
const FURNITURE =
  /(?:^|[\s_-])(?:ads?|advert\w*|promo\w*|sponsor\w*|related|recommend\w*|newsletter|sidebar|popup|modal|footer)(?:$|[\s_-])/i;

/** Whether a wrapper holds nothing but this element: no words, no other picture or control. */
function holdsOnly(parent: Element, el: Element): boolean {
  if (!/^(?:DIV|SPAN)$/.test(parent.tagName) || isUnseen(parent)) return false;
  if (FURNITURE.test(`${parent.getAttribute("class") ?? ""} ${parent.getAttribute("id") ?? ""}`))
    return false;
  return Array.from(parent.childNodes).every(
    // Only words count beside it: a comment, which has text too, is not shown.
    (node) =>
      node === el ||
      (node.nodeType !== 1 && (node.nodeType !== 3 || !(node.textContent ?? "").trim())),
  );
}

/** Puts the picture that stands for `read` in an element's place, with the boxes only it was in. */
function standIn(el: Element, read: Embedded): void {
  const image = el.ownerDocument.createElement("img");
  image.setAttribute("src", STAND_IN + encodeURIComponent(JSON.stringify(read)));
  let place = el;
  while (place.parentElement && holdsOnly(place.parentElement, place)) place = place.parentElement;
  place.replaceWith(image);
}

/** Puts a card that links to a page in an element's place. */
export function replaceWithCard(el: Element, url: string, title: string): void {
  standIn(el, { kind: "card", src: url, title });
}

/** Puts a quotation in an element's place: generic extractors take a short one with links for clutter. */
export function replaceWithQuote(el: Element, quote: Element): void {
  standIn(el, { kind: "quote", src: quote.outerHTML });
}

/**
 * Puts a picture in the place of every embedded element that becomes a block, because generic
 * extractors keep pictures and drop players: Defuddle and Readability each remove some by tag, by
 * the class of the box around them, or for having no words. `htmlToBlocks` turns the picture back.
 */
export function standInForEmbedded(document: Document): void {
  // Addresses are resolved later; here one only says whether the element is worth keeping.
  const base = "https://page.invalid/";
  for (const el of Array.from(document.querySelectorAll(`${EMBEDDED}, svg`))) {
    if (!el.isConnected || el.closest("noscript, template")) continue;
    const read = readElement(el);
    // A drawing that was read is one to keep.
    if (read && (read.kind === "drawing" || toBlock(read, base))) standIn(el, read);
  }
}
