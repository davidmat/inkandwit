/**
 * Videos, recordings and embeds in the text (docs/mixed-media.md, "Playing").
 *
 * Nothing of a player loads before it is pressed (decision 1043): a file is drawn with its poster
 * and `preload="none"`, and a video on YouTube or Vimeo as its poster with a button that puts the
 * platform's player there. One thing plays at a time, whatever on the page it belongs to.
 */
import type { AudioBlock, EmbedBlock, VideoBlock } from "@library/schema";
import { type PlatformVideo, platformVideo } from "@library/schema/urls";

const PLATFORMS = { youtube: "YouTube", vimeo: "Vimeo" } as const;

/** An address a player, a card or a link to a source may use: http or https, and nothing else. */
export function safeMediaSrc(src: string | undefined | null): string | undefined {
  if (!src) return undefined;
  try {
    const { protocol } = new URL(src);
    return protocol === "http:" || protocol === "https:" ? src : undefined;
  } catch {
    return undefined;
  }
}

function host(address: string): string {
  return new URL(address).hostname.replace(/^www\./, "");
}

function element<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  name: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const made = doc.createElement(name);
  if (className) made.className = className;
  return made;
}

/** A link out of the text, to where a player's file or an embed lives. */
function linkOut(doc: Document, href: string, text: string): HTMLAnchorElement {
  const link = element(doc, "a");
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = text;
  return link;
}

function posterImage(doc: Document, src: string): HTMLImageElement {
  const image = element(doc, "img");
  image.src = src;
  // The button or the sentence beside it says what it is.
  image.alt = "";
  image.loading = "lazy";
  return image;
}

/** What stands where a file did not play: its poster, and a sentence with the way to it. */
function notPlayed(
  doc: Document,
  what: "video" | "recording",
  src: string | undefined,
  poster: string | undefined,
): HTMLElement {
  const box = element(doc, "div", "reader-not-played");
  if (poster) box.append(posterImage(doc, poster));
  const line = element(doc, "p");
  line.append(`This ${what} cannot be played here.`);
  if (src) line.append(" ", linkOut(doc, src, `Open it at ${host(src)}`), ".");
  box.append(line);
  return box;
}

/** Puts the sentence in a file's place once it fails, and the keyboard's focus with it. */
function replaceOnError(media: HTMLMediaElement, instead: () => HTMLElement): void {
  media.addEventListener(
    "error",
    () => {
      const focused = media.ownerDocument.activeElement === media;
      const box = instead();
      media.replaceWith(box);
      if (focused) box.querySelector("a")?.focus();
    },
    { once: true },
  );
}

/**
 * The second a figure's player starts at: the place kept for it (decision 1055), else the one its
 * page starts it at, or 0.
 */
const placeOf = (player: Element) => {
  const { place, from } = player.closest<HTMLElement>("figure")?.dataset ?? {};
  return Number(place) || Number(from) || 0;
};

/** Starts a file at its place, once there is something of it to move in. */
function startAtPlace(media: HTMLMediaElement): void {
  media.addEventListener(
    "loadedmetadata",
    () => {
      const place = placeOf(media);
      // `!(>=)`: the length of some files is not known yet.
      if (place && !(place >= media.duration)) media.currentTime = place;
    },
    { once: true },
  );
}

/**
 * What a platform's frame is told of the page around it: its site and nothing more. YouTube
 * refuses to play for a page that does not say which site it is, and the app's own pages name
 * themselves to nobody (decision 1180), so every frame of a player carries this.
 */
export const FRAME_REFERRER = "strict-origin-when-cross-origin";

/** The address of Vimeo's player for a video, from a second in it. */
export function vimeoFrame(video: PlatformVideo, from: number, autoplay = false): string {
  const asked = [autoplay ? "autoplay=1" : "", video.key ? `h=${video.key}` : ""].filter(Boolean);
  const query = asked.length ? `?${asked.join("&")}` : "";
  return `https://player.vimeo.com/video/${video.id}${query}${from >= 1 ? `#t=${Math.floor(from)}s` : ""}`;
}

/**
 * The platform's player, from its start or from a second in it. `enablejsapi` lets the
 * page pause it when something else starts.
 */
function platformFrame(doc: Document, video: PlatformVideo, from = 0): HTMLIFrameElement {
  const frame = element(doc, "iframe");
  frame.title = `${PLATFORMS[video.platform]} video player`;
  frame.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
  frame.allowFullscreen = true;
  // As an attribute: it is what a browser reads, and jsdom keeps no property of that name.
  frame.setAttribute("referrerpolicy", FRAME_REFERRER);
  frame.src =
    video.platform === "youtube"
      ? `https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&enablejsapi=1${from >= 1 ? `&start=${Math.floor(from)}` : ""}`
      : vimeoFrame(video, from, true);
  return frame;
}

/** Puts the platform's player in its box and hears when it plays. */
function startPlatform(box: HTMLElement, video: PlatformVideo, from = 0): HTMLIFrameElement {
  const frame = platformFrame(box.ownerDocument, video, from);
  box.replaceChildren(frame);
  pauseOthers(frame);
  hearPlayer(frame);
  return frame;
}

/** A platform's video before it is pressed: its poster under one button as large as the video. */
function platformPlayer(
  doc: Document,
  video: PlatformVideo,
  poster: string | undefined,
  name: string,
): HTMLElement {
  const box = element(doc, "div", "reader-platform");
  const image =
    poster ??
    (video.platform === "youtube" ? `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg` : undefined);
  if (image) box.append(posterImage(doc, image));
  const button = element(doc, "button", "reader-play");
  button.type = "button";
  const label = element(doc, "span");
  label.textContent = `Play on ${PLATFORMS[video.platform]}`;
  button.append(label);
  if (name) button.setAttribute("aria-label", `${label.textContent}: ${name}`);
  button.addEventListener("click", () => startPlatform(box, video, placeOf(box)).focus());
  box.append(button);
  return box;
}

/** A video's player. `poster` has been checked; `name` is its caption, for a screen reader. */
export function videoPlayer(
  doc: Document,
  block: VideoBlock,
  poster: string | undefined,
  name: string,
): HTMLElement {
  const src = safeMediaSrc(block.src);
  const video = src ? platformVideo(src) : null;
  if (video) return platformPlayer(doc, video, poster, name);
  if (!src) return notPlayed(doc, "video", undefined, poster);
  const player = element(doc, "video");
  player.controls = true;
  player.preload = "none";
  player.setAttribute("playsinline", "");
  if (poster) player.poster = poster;
  // Its own ratio once it is known takes this one's place.
  if (block.width && block.height)
    player.style.aspectRatio = `auto ${block.width} / ${block.height}`;
  if (block.loop) {
    player.loop = true;
    player.muted = true;
    // The property alone leaves no attribute, and the attribute is what a new load reads.
    player.setAttribute("muted", "");
  }
  player.setAttribute("aria-label", name || "Video");
  player.src = src;
  startAtPlace(player);
  replaceOnError(player, () => notPlayed(doc, "video", src, poster));
  return player;
}

/** A recording's title and player. */
export function audioPlayer(doc: Document, block: AudioBlock, name: string): HTMLElement[] {
  const src = safeMediaSrc(block.src);
  const title = block.title?.trim() ?? "";
  const parts: HTMLElement[] = [];
  if (title) {
    const line = element(doc, "p", "reader-media-title");
    line.textContent = title;
    parts.push(line);
  }
  if (!src) return [...parts, notPlayed(doc, "recording", undefined, undefined)];
  const player = element(doc, "audio");
  player.controls = true;
  player.preload = "none";
  player.setAttribute("aria-label", title || name || "Recording");
  player.src = src;
  startAtPlace(player);
  replaceOnError(player, () => notPlayed(doc, "recording", src, undefined));
  return [...parts, player];
}

/**
 * Plays the player of one figure from a second in it: a passage of its transcript, or a highlight
 * there, was pressed. False when the figure has nothing to play (a file that did not load).
 */
export function playFrom(figure: HTMLElement, seconds: number): boolean {
  const media = figure.querySelector<HTMLMediaElement>("video, audio");
  if (media) {
    media.currentTime = seconds;
    // Nothing of the file is loaded before it is pressed, and Safari forgets a place set then.
    if (media.readyState === 0)
      media.addEventListener(
        "loadedmetadata",
        () => {
          media.currentTime = seconds;
        },
        { once: true },
      );
    void media.play()?.catch(() => {});
    return true;
  }
  const box = figure.querySelector<HTMLElement>(".reader-platform");
  const video = platformVideo(figure.dataset.media ?? "");
  if (!box || !video) return false;
  const frame = box.querySelector("iframe");
  // A player that has not answered yet would lose the command, so it is loaded at the time.
  if (frame?.dataset.heard === undefined) startPlatform(box, video, seconds);
  else playFrameFrom(frame, seconds);
  return true;
}

/** Plays a platform's player that has answered (`hearPlayer`) from a second in its video. */
export function playFrameFrom(frame: HTMLIFrameElement, seconds: number): void {
  for (const [func, args, vimeo] of [
    ["seekTo", [seconds, true], { method: "setCurrentTime", value: seconds }],
    ["playVideo", [], { method: "play" }],
  ] as const)
    tell(frame, { youtube: { event: "command", func, args }, vimeo });
}

/** The card of an embed: its name, where it lives, and the way there. */
export function embedCard(doc: Document, block: EmbedBlock): HTMLElement {
  const card = element(doc, "div", "reader-embed");
  const url = safeMediaSrc(block.url);
  const site = url ? host(url) : "";
  const title = block.title?.trim() || site || "Something this page embedded";
  card.append(url ? linkOut(doc, url, title) : title);
  if (site && site !== title) {
    const where = element(doc, "span");
    where.textContent = site;
    card.append(where);
  }
  return card;
}

/** Which platform a frame's player is from, if it is one the page can talk to. */
function platformOf(frame: HTMLIFrameElement): { platform: string; origin: string } | null {
  try {
    const { hostname, origin } = new URL(frame.src);
    if (/(?:^|\.)youtube(?:-nocookie)?\.com$/.test(hostname))
      return { platform: "youtube", origin };
    return hostname === "player.vimeo.com" ? { platform: "vimeo", origin } : null;
  } catch {
    return null;
  }
}

/** Whether a frame is a platform's player, whose messages the page may take. */
export const playersFrame = (frame: HTMLIFrameElement): boolean => platformOf(frame) !== null;

function tell(frame: HTMLIFrameElement, message: { youtube: object; vimeo: object }): void {
  const player = platformOf(frame);
  if (!player) return;
  const said = player.platform === "youtube" ? message.youtube : message.vimeo;
  frame.contentWindow?.postMessage(JSON.stringify(said), player.origin);
}

/** Pauses everything on the page that plays, but for `started`. */
function pauseOthers(started: Element): void {
  const doc = started.ownerDocument;
  for (const media of Array.from(doc.querySelectorAll<HTMLMediaElement>("audio, video")))
    if (media !== started && !media.paused) media.pause();
  for (const frame of Array.from(doc.querySelectorAll("iframe")))
    if (frame !== started)
      tell(frame, {
        youtube: { event: "command", func: "pauseVideo", args: [] },
        vimeo: { method: "pause" },
      });
}

/** The players that are still being asked, each with what ends the asking. */
const hearing = new Map<HTMLIFrameElement, () => void>();

const HEAR_MS = 250;
/** For ten seconds: a player that never answers is not called for ever. */
const HEAR_TRIES = 40;

/**
 * Asks a platform's player to say when it plays, until it answers: it takes a moment to start.
 * `onePlaysAtATime` hears what it says.
 */
export function hearPlayer(frame: HTMLIFrameElement): () => void {
  const view = frame.ownerDocument.defaultView;
  if (!view) return () => {};
  let tries = 0;
  const stop = () => {
    hearing.delete(frame);
    view.clearInterval(asking);
    view.removeEventListener("message", onMessage);
  };
  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    frame.dataset.heard = "";
    // Vimeo takes the request once its player says it is ready; YouTube's answer is enough.
    listen(frame);
    stop();
  };
  const asking = view.setInterval(() => {
    if (!frame.isConnected || ++tries > HEAR_TRIES) return stop();
    listen(frame);
  }, HEAR_MS);
  view.addEventListener("message", onMessage);
  hearing.set(frame, stop);
  return stop;
}

/**
 * Stops asking the players inside `root`, which is about to be emptied. Without it the asking
 * goes on for a moment after its page is gone, and its window may be gone by then too.
 */
export function stopHearing(root: Element): void {
  for (const [frame, stop] of Array.from(hearing)) if (root.contains(frame)) stop();
}

/** Asks a platform's player to say that it plays, stops and moves, and where it is. */
function listen(frame: HTMLIFrameElement): void {
  const vimeo = platformOf(frame)?.platform === "vimeo";
  if (!vimeo) tell(frame, { youtube: { event: "listening" }, vimeo: {} });
  for (const value of vimeo ? ["play", "pause", "timeupdate", "seeked"] : [])
    tell(frame, { youtube: {}, vimeo: { method: "addEventListener", value } });
}

/** What one message of a platform's player says; null where it says nothing of these. */
interface FrameSays {
  /** Whether it plays. */
  playing: boolean | null;
  /** It was paused, or came to its end: not a wait for more of the video. */
  stopped: boolean;
  /** Seconds. */
  at: number | null;
  duration: number | null;
}

export function frameSays(data: unknown): FrameSays | null {
  type Message = {
    event?: string;
    info?: { playerState?: number; currentTime?: number; duration?: number } | null;
    data?: { seconds?: number; duration?: number } | null;
  };
  let message: Message | null;
  try {
    message = typeof data === "string" ? JSON.parse(data) : (data as Message);
  } catch {
    return null;
  }
  const { event, info, data: vimeo } = message ?? {};
  const state = info?.playerState;
  const seconds = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const says: FrameSays = {
    playing:
      event === "play"
        ? true
        : event === "pause"
          ? false
          : typeof state === "number"
            ? state === 1
            : null,
    stopped: event === "pause" || state === 0 || state === 2,
    at: seconds(info?.currentTime ?? vimeo?.seconds),
    duration: seconds(info?.duration ?? vimeo?.duration),
  };
  return says.playing === null && says.at === null && says.duration === null ? null : says;
}

/**
 * Starting one player pauses every other on the page: the ones in the text, the item's own above
 * it and an entry's enclosures. Returns how to stop watching.
 */
export function onePlaysAtATime(doc: Document): () => void {
  // `play` does not bubble, so it is caught on its way down.
  const onPlay = (event: Event) => {
    if (event.target instanceof (doc.defaultView ?? globalThis).HTMLMediaElement)
      pauseOthers(event.target);
  };
  /** The frames known to play: only a start pauses the rest, not each word of one that plays. */
  const playing = new WeakSet<Element>();
  const onMessage = (event: MessageEvent) => {
    const says = frameSays(event.data)?.playing ?? null;
    if (says === null) return;
    const frame = Array.from(doc.querySelectorAll("iframe")).find(
      (candidate) => candidate.contentWindow === event.source,
    );
    if (!frame || !platformOf(frame)) return;
    if (!says) playing.delete(frame);
    else if (platformOf(frame)?.platform === "vimeo" || !playing.has(frame)) {
      playing.add(frame);
      pauseOthers(frame);
    }
  };
  doc.addEventListener("play", onPlay, true);
  doc.defaultView?.addEventListener("message", onMessage);
  return () => {
    doc.removeEventListener("play", onPlay, true);
    doc.defaultView?.removeEventListener("message", onMessage);
  };
}
