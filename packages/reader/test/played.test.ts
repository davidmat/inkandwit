/** What plays in the text, as it plays (docs/mixed-media.md, step 3). */
import type { Block } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LongRecording, MediaTime, ReaderOptions } from "../src/index";
import { mount as mountView } from "./helpers";

const FILE = "https://cdn.example/a.mp4";
const AUDIO = "https://cdn.example/a.mp3";
const YOUTUBE = "https://www.youtube.com/watch?v=Pa_e9EeCdy8";
const VIMEO = "https://vimeo.com/123456";
const video = (src: string, more: object = {}): Block => ({ type: "video", src, ...more });
const audio = (more: object = {}): Block => ({ type: "audio", src: AUDIO, ...more });

/** jsdom loads and plays nothing: a file here has loaded, and plays when a test says so. */
let playing: Element | null;
let length: number;
let loaded: number;
beforeEach(() => {
  playing = null;
  length = Number.NaN;
  loaded = 4;
  const media = HTMLMediaElement.prototype;
  vi.spyOn(media, "readyState", "get").mockImplementation(() => loaded);
  vi.spyOn(media, "duration", "get").mockImplementation(() => length);
  vi.spyOn(media, "paused", "get").mockImplementation(function (this: Element) {
    return playing !== this;
  });
  vi.spyOn(media, "play").mockResolvedValue();
  Element.prototype.scrollIntoView = vi.fn();
});
const views: ReturnType<typeof mountView>[] = [];
const mount = (blocks: Block[], options: ReaderOptions = {}) => {
  const view = mountView(blocks, options);
  views.push(view);
  return view.root;
};
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.restoreAllMocks();
});

const get = <T extends Element = HTMLElement>(root: HTMLElement, selector: string) => {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`no ${selector}`);
  return found;
};
const says = (frame: HTMLIFrameElement, message: object) =>
  window.dispatchEvent(
    new MessageEvent("message", { source: frame.contentWindow, data: JSON.stringify(message) }),
  );
/** Presses a platform's poster, and gives the player that takes its place. */
const press = (root: HTMLElement) => {
  get(root, ".reader-play").click();
  return get<HTMLIFrameElement>(root, "iframe");
};

describe("the moment of a video in the text", () => {
  it("is offered once the video was played or moved, and is where the video is when it is pressed", async () => {
    let captured = () => {};
    const capture = vi.fn(() => new Promise<void>((done) => (captured = done)));
    const root = mount([video(FILE, { caption: [{ text: "The drum" }] }), audio()], {
      onCaptureMoment: capture,
    });
    expect(root.querySelector(".reader-moment")).toBeNull();
    const file = get<HTMLVideoElement>(root, "video");
    file.currentTime = 12;
    file.dispatchEvent(new Event("seeking"));
    get(root, "audio").dispatchEvent(new Event("timeupdate"));
    // Under the video alone: a passage of a recording is a highlight in its transcript.
    expect(root.querySelectorAll(".reader-moment")).toHaveLength(1);
    const button = get(root, ".reader-video .reader-moment button");
    expect(button.getAttribute("aria-label")).toBe("Capture moment: The drum");
    file.currentTime = 47.3;
    file.dispatchEvent(new Event("timeupdate"));
    button.click();
    button.click();
    expect(capture.mock.calls).toEqual([[FILE, 47.3]]);
    expect(button.textContent).toBe("Capturing…");
    captured();
    await vi.waitFor(() => expect(button.textContent).toBe("Capture moment"));
    // A file that fails after all has nothing to capture.
    file.dispatchEvent(new Event("error"));
    expect(root.querySelector(".reader-moment")).toBeNull();
  });

  it("of a platform's video is offered when its player says where it is", () => {
    const capture = vi.fn();
    for (const [src, first, then] of [
      [YOUTUBE, { event: "onReady" }, { event: "infoDelivery", info: { currentTime: 83.5 } }],
      [
        VIMEO,
        { event: "ready" },
        { event: "timeupdate", data: { seconds: 83.5, duration: 900, percent: 0.1 } },
      ],
    ] as const) {
      const root = mount([video(src)], { onCaptureMoment: capture });
      const frame = press(root);
      says(frame, first);
      expect(root.querySelector(".reader-moment")).toBeNull();
      says(frame, then);
      get(root, ".reader-moment button").click();
      expect(capture).toHaveBeenLastCalledWith(src, 83.5);
    }
  });

  it("is not offered where nothing captures it, and stands above the transcript", () => {
    const transcript: Block[] = [
      { type: "paragraph", content: [{ text: "Said." }], time: { start: 0, end: 5 } },
    ];
    const plain = mount([video(FILE)]);
    get(plain, "video").dispatchEvent(new Event("timeupdate"));
    expect(plain.querySelector(".reader-moment")).toBeNull();
    const root = mount([video(FILE, { transcript })], { onCaptureMoment: vi.fn() });
    get(root, "video").dispatchEvent(new Event("timeupdate"));
    expect(get(root, ".reader-moment").nextElementSibling?.tagName).toBe("DETAILS");
  });

  it("stops asking a platform's player once its view is gone", () => {
    mount([video(YOUTUBE)]);
    const view = views.at(-1);
    const set = vi.spyOn(window, "setInterval");
    expect(view?.playAt(YOUTUBE, 5)).toBe(true);
    // The asking is the one timer that starts with the player.
    expect(set).toHaveBeenCalledTimes(1);
    const asking = set.mock.results[0]?.value;
    const cleared = vi.spyOn(window, "clearInterval");
    view?.destroy();
    // At once, and not a moment later, when its window may be gone too.
    expect(cleared).toHaveBeenCalledWith(asking);
  });

  it("is played from its second when it is opened, on either platform and in a file", () => {
    const root = mount([video(FILE), video(YOUTUBE), video(VIMEO)]);
    const view = views.at(-1);
    expect(view?.playAt("https://cdn.example/other.mp4", 5)).toBe(false);
    expect(view?.playAt(FILE, 12)).toBe(true);
    expect(get<HTMLVideoElement>(root, "video").currentTime).toBe(12);
    expect(view?.playAt(YOUTUBE, 65)).toBe(true);
    expect(view?.playAt(VIMEO, 65)).toBe(true);
    const [youtube, vimeo] = [...root.querySelectorAll("iframe")] as HTMLIFrameElement[];
    expect(youtube?.src).toContain("&start=65");
    expect(vimeo?.src).toBe("https://player.vimeo.com/video/123456?autoplay=1#t=65s");
    // A player that has answered is moved, not loaded again.
    const told = vi
      .spyOn(vimeo?.contentWindow as Window, "postMessage")
      .mockImplementation(() => {});
    says(vimeo as HTMLIFrameElement, { event: "ready" });
    told.mockClear();
    view?.playAt(VIMEO, 90);
    expect(root.contains(vimeo as Node)).toBe(true);
    expect(told.mock.calls.map(([message]) => JSON.parse(String(message)))).toEqual([
      { method: "setCurrentTime", value: 90 },
      { method: "play" },
    ]);
  });
});

describe("the place of a player in the text", () => {
  it("is told while a file plays, when it stops and when it is moved, and not before it has loaded", () => {
    const times: MediaTime[] = [];
    const root = mount([audio({ duration: 3600 })], { onMediaTime: (time) => times.push(time) });
    const player = get<HTMLAudioElement>(root, "audio");
    loaded = 0;
    player.dispatchEvent(new Event("timeupdate"));
    expect(times).toEqual([]);
    loaded = 4;
    playing = player;
    player.currentTime = 5;
    player.dispatchEvent(new Event("timeupdate"));
    length = 3500;
    playing = null;
    player.dispatchEvent(new Event("pause"));
    player.dispatchEvent(new Event("seeking"));
    const at = { src: AUDIO, at: 5 };
    expect(times).toEqual([
      { ...at, duration: 3600, state: "playing" },
      { ...at, duration: 3500, state: "stopped" },
      { ...at, duration: 3500, state: "moved" },
    ]);
  });

  it("is told of a platform's player by its messages, and of no other frame", () => {
    const times: MediaTime[] = [];
    const root = mount([video(YOUTUBE)], { onMediaTime: (time) => times.push(time) });
    const frame = press(root);
    const info = (now: object) => says(frame, { event: "infoDelivery", info: now });
    info({ playerState: -1, currentTime: 0, duration: 900 });
    info({ playerState: 1 });
    info({ currentTime: 61 });
    info({ playerState: 3 });
    info({ playerState: 2 });
    info({ playerState: 2 });
    window.dispatchEvent(
      new MessageEvent("message", {
        source: window,
        data: JSON.stringify({ event: "infoDelivery", info: { currentTime: 7 } }),
      }),
    );
    expect(times.map(({ at, duration, state }) => [at, duration, state])).toEqual([
      [0, 900, "moved"],
      [61, 900, "playing"],
      [61, 900, "stopped"],
    ]);
  });

  it("is where a file and a platform's player start, unless the file is shorter by now", () => {
    const placeOf = (src: string) => (src === VIMEO ? undefined : 754.5);
    const root = mount([audio(), video(YOUTUBE), video(VIMEO)], { placeOf });
    const player = get<HTMLAudioElement>(root, "audio");
    expect(player.currentTime).toBe(0);
    length = 3600;
    player.dispatchEvent(new Event("loadedmetadata"));
    expect(player.currentTime).toBe(754.5);
    // Only the first time: from then on it is where the member puts it.
    player.currentTime = 3;
    player.dispatchEvent(new Event("loadedmetadata"));
    expect(player.currentTime).toBe(3);
    for (const button of root.querySelectorAll<HTMLElement>(".reader-play")) button.click();
    expect([...root.querySelectorAll("iframe")].map((frame) => frame.src)).toEqual([
      "https://www.youtube-nocookie.com/embed/Pa_e9EeCdy8?autoplay=1&enablejsapi=1&start=754",
      "https://player.vimeo.com/video/123456?autoplay=1",
    ]);
    const short = mount([audio()], { placeOf });
    length = 700;
    get(short, "audio").dispatchEvent(new Event("loadedmetadata"));
    expect(get<HTMLAudioElement>(short, "audio").currentTime).toBe(0);
  });

  it("gives way to the second a passage or a moment asks for", () => {
    const root = mount([audio()], { placeOf: () => 754 });
    loaded = 0;
    length = 3600;
    views.at(-1)?.playAt(AUDIO, 30);
    const player = get<HTMLAudioElement>(root, "audio");
    player.dispatchEvent(new Event("loadedmetadata"));
    expect(player.currentTime).toBe(30);
  });
});

describe("a long recording in the text", () => {
  it("has room for the app's moves: at once by its block, or when its player knows its length", () => {
    const seen: LongRecording[][] = [];
    const root = mount(
      [
        audio({ duration: 600, title: "The whole talk" }),
        audio({ duration: 599 }),
        audio(),
        video(FILE, { duration: 3600 }),
      ],
      { onRecordings: (recordings) => seen.push(recordings) },
    );
    const [first, , third] = [...root.querySelectorAll("audio")] as HTMLAudioElement[];
    expect(seen.map((now) => now.map((r) => [r.audio, r.title]))).toEqual([
      [[first, "The whole talk"]],
    ]);
    expect(first?.nextElementSibling).toBe(seen[0]?.[0]?.room);
    expect(seen[0]?.[0]?.room.getAttribute("aria-label")).toBe("Moves: The whole talk");
    length = 1800;
    third?.dispatchEvent(new Event("durationchange"));
    third?.dispatchEvent(new Event("durationchange"));
    expect(seen.at(-1)?.map((r) => r.audio)).toEqual([first, third]);
    expect(seen).toHaveLength(2);
    // One that does not play has none.
    first?.dispatchEvent(new Event("error"));
    expect(seen.at(-1)?.map((r) => r.audio)).toEqual([third]);
    expect(root.querySelectorAll(".reader-moves")).toHaveLength(1);
  });
});
