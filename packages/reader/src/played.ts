/**
 * What plays in the text, as it plays (docs/mixed-media.md, step 3): where each player is, which
 * recordings are long enough for the app's moves, and the button that captures a moment. Files
 * say it with their own events, a platform's player with the messages it posts to the page.
 */
import { LONG_MEDIA_SECONDS } from "@library/schema/places";
import { frameSays, playersFrame } from "./players";

/** Where a video or a recording in the text is. */
export interface MediaTime {
  /** The block's address. */
  src: string;
  /** Seconds. */
  at: number;
  /** Seconds: what the player reports, otherwise what the block says; null when neither does. */
  duration: number | null;
  /** It plays, it just stopped, or it was moved while it stands still. */
  state: "playing" | "stopped" | "moved";
}

/** A recording of ten minutes or longer, with the room under its player for the app's moves. */
export interface LongRecording {
  audio: HTMLAudioElement;
  room: HTMLElement;
  title: string;
}

const MOMENT = "reader-moment";
const MOVES = "reader-moves";

/** What the last message of a platform's player left known of it. */
interface FrameTime {
  at: number | null;
  duration: number | null;
  playing: boolean | null;
}
const frames = new WeakMap<HTMLIFrameElement, FrameTime>();

const figureOf = (element: Element) => element.closest<HTMLElement>("figure[data-media]");

/** The title over a recording, or a player's caption. */
export const nameOf = (figure: HTMLElement) =>
  figure.querySelector(".reader-media-title, figcaption")?.textContent?.trim() ?? "";

const known = (seconds: number | undefined) =>
  seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds : null;

/** How long a figure's media is, by its player once that knows, before then by its block. */
function lengthOf(figure: HTMLElement, reported: number | undefined): number | null {
  return known(reported) ?? known(Number(figure.dataset.duration));
}

/** Where a figure's player is now, in seconds. */
function positionOf(figure: HTMLElement): number {
  const media = figure.querySelector<HTMLMediaElement>("video, audio");
  if (media) return media.currentTime;
  const frame = figure.querySelector("iframe");
  return (frame && frames.get(frame)?.at) ?? 0;
}

/**
 * Tells where the players in the text are: while one plays, when it stops and when it is moved.
 * A file that has not loaded is nowhere yet, so nothing is told of it. Returns how to stop.
 */
export function watchTimes(
  root: HTMLElement,
  onTime: (figure: HTMLElement, time: MediaTime) => void,
): () => void {
  const view = root.ownerDocument.defaultView;
  const tell = (
    figure: HTMLElement,
    at: number,
    reported: number | undefined,
    state: MediaTime["state"],
  ) =>
    onTime(figure, {
      src: figure.dataset.media ?? "",
      at,
      duration: lengthOf(figure, reported),
      state,
    });
  // Events of a media element do not bubble, so they are caught on their way down.
  const onMedia = (event: Event) => {
    const media = event.target as HTMLMediaElement;
    const figure = media.matches?.("video, audio") ? figureOf(media) : null;
    if (!figure || media.readyState === 0) return;
    const state = event.type === "pause" ? "stopped" : media.paused ? "moved" : "playing";
    tell(figure, media.currentTime, media.duration, state);
  };
  const onMessage = (event: MessageEvent) => {
    const says = frameSays(event.data);
    if (!says) return;
    const frame = Array.from(root.querySelectorAll("iframe")).find(
      (candidate) => candidate.contentWindow === event.source,
    );
    const figure = frame && playersFrame(frame) ? figureOf(frame) : null;
    if (!frame || !figure) return;
    const before = frames.get(frame) ?? { at: null, duration: null, playing: null };
    const now: FrameTime = {
      at: says.at ?? before.at,
      duration: says.duration ?? before.duration,
      // A wait for more of the video is no stop.
      playing: says.playing || (says.stopped ? false : before.playing),
    };
    frames.set(frame, now);
    if (now.at === null) return;
    const stopped = says.stopped && before.playing === true;
    if (!stopped && says.at === null) return;
    tell(
      figure,
      now.at,
      now.duration ?? undefined,
      stopped ? "stopped" : now.playing ? "playing" : "moved",
    );
  };
  const events = ["timeupdate", "seeking", "pause"];
  for (const name of events) root.addEventListener(name, onMedia, true);
  view?.addEventListener("message", onMessage);
  return () => {
    for (const name of events) root.removeEventListener(name, onMedia, true);
    view?.removeEventListener("message", onMessage);
  };
}

/** Whether a length is one whose place is kept and whose recording has the app's moves. */
export const isLong = (seconds: number | null): boolean =>
  seconds !== null && seconds >= LONG_MEDIA_SECONDS;

/**
 * Finds the long recordings in the text: at once where the block says how long one is, otherwise
 * when its player knows. One that does not play is none any more. Returns how to stop.
 */
export function watchRecordings(
  root: HTMLElement,
  onRecordings: (recordings: LongRecording[]) => void,
): () => void {
  let found: LongRecording[] = [];
  const add = (audio: HTMLAudioElement): boolean => {
    const figure = figureOf(audio);
    if (!figure || found.some((recording) => recording.audio === audio)) return false;
    if (!isLong(lengthOf(figure, audio.duration))) return false;
    const title = nameOf(figure);
    const room = root.ownerDocument.createElement("div");
    room.className = MOVES;
    room.setAttribute("role", "group");
    room.setAttribute("aria-label", title ? `Moves: ${title}` : "Moves");
    audio.after(room);
    found = [...found, { audio, room, title }];
    return true;
  };
  const onLength = (event: Event) => {
    const media = event.target as HTMLElement;
    if (media.matches?.("audio") && add(media as HTMLAudioElement)) onRecordings(found);
  };
  const onError = (event: Event) => {
    const gone = found.find((recording) => recording.audio === event.target);
    if (!gone) return;
    found = found.filter((recording) => recording !== gone);
    onRecordings(found);
    gone.room.remove();
  };
  root.addEventListener("durationchange", onLength, true);
  root.addEventListener("error", onError, true);
  const players = Array.from(root.querySelectorAll<HTMLAudioElement>("figure[data-media] audio"));
  if (players.filter(add).length) onRecordings(found);
  return () => {
    root.removeEventListener("durationchange", onLength, true);
    root.removeEventListener("error", onError, true);
  };
}

/**
 * Offers to capture the moment a video is at, under its player and its caption. Drawn once, when
 * the video has been played or moved; the moment is where the player is when it is pressed.
 */
export function offerMoment(
  figure: HTMLElement,
  capture: (src: string, at: number) => void | Promise<void>,
): void {
  if (figure.querySelector(`.${MOMENT}`)) return;
  const doc = figure.ownerDocument;
  const line = doc.createElement("p");
  line.className = MOMENT;
  const button = doc.createElement("button");
  button.type = "button";
  const say = (words: string) => {
    button.textContent = words;
    const name = nameOf(figure);
    if (name) button.setAttribute("aria-label", `${words}: ${name}`);
  };
  say("Capture moment");
  let capturing = false;
  button.addEventListener("click", () => {
    // One at a time.
    if (capturing) return;
    capturing = true;
    button.setAttribute("aria-disabled", "true");
    say("Capturing…");
    const done = () => {
      capturing = false;
      button.removeAttribute("aria-disabled");
      say("Capture moment");
    };
    Promise.resolve(capture(figure.dataset.media ?? "", positionOf(figure))).then(done, done);
  });
  line.append(button);
  const before = figure.querySelector(".reader-transcript-state, .reader-transcript");
  figure.insertBefore(line, before);
  // A file that fails later has no moment to capture: its sentence stands in the player's place.
  figure.querySelector("video")?.addEventListener("error", () => line.remove(), { once: true });
}
