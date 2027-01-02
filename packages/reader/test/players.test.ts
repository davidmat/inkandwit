import type { Block } from "@library/schema";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contentText, ReaderView } from "../src/index";
import { leafModelText, leaves, mount as mountView } from "./helpers";

const p = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
const FILE: Block = {
  type: "video",
  src: "https://cdn.example/a.mp4",
  poster: "https://cdn.example/a.jpg",
};
const YOUTUBE: Block = { type: "video", src: "https://www.youtube.com/watch?v=Pa_e9EeCdy8" };
const VIMEO: Block = { type: "video", src: "https://vimeo.com/123456" };
const AUDIO: Block = { type: "audio", src: "https://cdn.example/a.mp3", title: "Episode 1" };
const EMBED: Block = {
  type: "embed",
  url: "https://open.spotify.com/embed/track/1",
  title: "A song",
};

/** jsdom plays nothing, so a player here is what `play` and `pause` say it is. */
const paused = new WeakMap<HTMLMediaElement, boolean>();
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    return paused.get(this) ?? true;
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    paused.set(this, true);
  });
});
/** Every view watches the whole page, so none outlives its test. */
const views: ReturnType<typeof mountView>[] = [];
const mount = (blocks: Block[]) => {
  const view = mountView(blocks);
  views.push(view);
  return view;
};
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.restoreAllMocks();
});
// A player is asked every quarter of a second whether it plays, until its frame is gone: the last
// asking must see that before the test's page goes, or it fails outside every test.
afterAll(() => new Promise((resolve) => setTimeout(resolve, 600)));

function start(media: HTMLMediaElement) {
  paused.set(media, false);
  media.dispatchEvent(new Event("play"));
}

describe("a video its page starts later", () => {
  it("starts there, and at the place kept for it once there is one", () => {
    const played = (place?: string) => {
      const { root } = mount([{ ...YOUTUBE, start: 90 } as Block]);
      const figure = root.querySelector<HTMLElement>("figure.reader-video");
      if (place && figure) figure.dataset.place = place;
      root.querySelector<HTMLButtonElement>(".reader-play")?.click();
      return root.querySelector("iframe")?.src;
    };
    expect(played()).toContain("&start=90");
    expect(played("200")).toContain("&start=200");
  });
});

describe("the text model with media in the text", () => {
  it("holds a player's caption and nothing else, and the page shows exactly that", () => {
    const caption = [{ text: "The " }, { text: "talk", href: "https://a.example/" }];
    const blocks: Block[] = [
      p("Before."),
      { ...FILE, caption },
      YOUTUBE,
      { ...AUDIO, caption: [{ text: "Listen" }] },
      EMBED,
      p("After."),
    ];
    const { root, text } = mount(blocks);
    expect(text).toBe("Before.\nThe talk\n\nListen\n\nAfter.");
    for (const leaf of leaves(root)) {
      const at = Number(leaf.dataset.o);
      const shown = leafModelText(leaf, text);
      expect(shown).toBe(text.slice(at, at + shown.length));
    }
    expect(leaves(root).at(-1)?.dataset.o).toBe(String(text.indexOf("After.")));
  });

  it("is what a picture with the same caption gives", () => {
    const caption = [{ text: "A caption" }];
    const picture: Block = { type: "image", src: "https://cdn.example/a.jpg", alt: "", caption };
    expect(contentText([p("a"), { ...FILE, caption }, p("b")])).toBe(
      contentText([p("a"), picture, p("b")]),
    );
  });

  it("draws nothing for a kind of block it does not know, and keeps the rest", () => {
    const unknown = { type: "hologram", src: "x" } as unknown as Block;
    const { root, text } = mount([p("Before."), unknown, p("After.")]);
    expect([...root.children].map((el) => el.tagName)).toEqual(["P", "P"]);
    expect(leaves(root).at(-1)?.dataset.o).toBe(String(text.indexOf("After.")));
  });
});

describe("players", () => {
  it("load nothing before they are pressed", () => {
    const { root } = mount([FILE, { ...FILE, loop: true }, YOUTUBE, VIMEO, AUDIO, EMBED]);
    expect(root.querySelector("iframe, script")).toBeNull();
    const media = [...root.querySelectorAll<HTMLMediaElement>("video, audio")];
    expect(media).toHaveLength(3);
    for (const player of media) {
      expect(player.preload).toBe("none");
      expect(player.controls).toBe(true);
      expect(player.autoplay).toBe(false);
    }
    expect(root.querySelector("video")?.poster).toBe("https://cdn.example/a.jpg");
    expect(root.querySelector("video")?.hasAttribute("playsinline")).toBe(true);
    // The only addresses in the page are posters: none of the platform's player.
    expect([...root.querySelectorAll("img")].map((img) => img.src)).toEqual([
      "https://i.ytimg.com/vi/Pa_e9EeCdy8/hqdefault.jpg",
    ]);
  });

  it("repeat a silent clip silently", () => {
    const { root } = mount([{ ...FILE, loop: true }]);
    const clip = root.querySelector("video");
    expect(clip?.loop).toBe(true);
    expect(clip?.muted).toBe(true);
  });

  it("put the platform's player in the button's place when it is pressed", () => {
    const { root } = mount([
      { ...YOUTUBE, caption: [{ text: "The talk" }] },
      VIMEO,
      { type: "video", src: "https://vimeo.com/99/abc123" },
    ]);
    const buttons = [...root.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "Play on YouTube: The talk",
      "Play on Vimeo",
      "Play on Vimeo",
    ]);
    for (const button of buttons) button.click();
    expect(root.querySelectorAll(".reader-platform button")).toHaveLength(0);
    expect([...root.querySelectorAll("iframe")].map((frame) => frame.src)).toEqual([
      "https://www.youtube-nocookie.com/embed/Pa_e9EeCdy8?autoplay=1&enablejsapi=1",
      "https://player.vimeo.com/video/123456?autoplay=1",
      "https://player.vimeo.com/video/99?autoplay=1&h=abc123",
    ]);
    // The app's pages name themselves to no site (decision 1180), and YouTube plays only for a
    // page that names its site: each frame says so for itself.
    expect(
      [...root.querySelectorAll("iframe")].map((frame) => frame.getAttribute("referrerpolicy")),
    ).toEqual(Array(3).fill("strict-origin-when-cross-origin"));
    expect(document.activeElement).toBe(root.querySelectorAll("iframe")[2]);
  });

  it("give way to the poster and a link when the file does not play", () => {
    const { root } = mount([FILE, AUDIO]);
    root.querySelector("video")?.dispatchEvent(new Event("error"));
    root.querySelector("audio")?.dispatchEvent(new Event("error"));
    expect(root.querySelector("video, audio")).toBeNull();
    expect(root.querySelector(".reader-video img")?.getAttribute("src")).toBe(
      "https://cdn.example/a.jpg",
    );
    expect([...root.querySelectorAll(".reader-not-played p")].map((el) => el.textContent)).toEqual([
      "This video cannot be played here. Open it at cdn.example.",
      "This recording cannot be played here. Open it at cdn.example.",
    ]);
    expect(root.querySelector(".reader-video a")?.getAttribute("href")).toBe(
      "https://cdn.example/a.mp4",
    );
    expect(root.querySelector(".reader-media-title")?.textContent).toBe("Episode 1");
  });

  it("use http and https addresses only", () => {
    const { root } = mount([
      { type: "video", src: "javascript:alert(1)", poster: "javascript:alert(2)" },
      { type: "video", src: "/items/x/file" },
      { type: "audio", src: "data:audio/mpeg;base64,AAAA" },
      { type: "embed", url: "javascript:alert(3)", title: "A pen" },
    ]);
    expect(root.querySelector("video, audio, a, img, iframe")).toBeNull();
    expect(root.innerHTML).not.toContain("javascript:");
    expect(root.querySelector(".reader-embed")?.textContent).toBe("A pen");
  });

  it("name an embed by its title, or by its site", () => {
    const { root } = mount([EMBED, { type: "embed", url: "https://codepen.io/a/embed/b" }]);
    const cards = [...root.querySelectorAll(".reader-embed")];
    expect(cards.map((card) => card.querySelector("a")?.textContent)).toEqual([
      "A song",
      "codepen.io",
    ]);
    expect(cards.map((card) => card.querySelector("span")?.textContent)).toEqual([
      "open.spotify.com",
      undefined,
    ]);
  });
});

describe("one thing plays at a time", () => {
  it("pauses every other player of the page, the item's own included", () => {
    const { root } = mount([FILE, AUDIO]);
    const own = document.body.appendChild(document.createElement("audio"));
    const [video, audio] = [...root.querySelectorAll<HTMLMediaElement>("video, audio")];
    start(own);
    start(video as HTMLMediaElement);
    expect(own.paused).toBe(true);
    start(audio as HTMLMediaElement);
    expect(video?.paused).toBe(true);
    expect(audio?.paused).toBe(false);
    start(own);
    expect(audio?.paused).toBe(true);
    expect(own.paused).toBe(false);
  });

  it("pauses the files when a platform's player is pressed, and that player when a file starts", () => {
    const { root } = mount([FILE, YOUTUBE]);
    const own = document.body.appendChild(document.createElement("iframe"));
    own.src = "https://www.youtube-nocookie.com/embed/ownVideo1?enablejsapi=1";
    const told = vi.spyOn(own.contentWindow as Window, "postMessage").mockImplementation(() => {});
    const video = root.querySelector("video") as HTMLVideoElement;
    start(video);
    const pause = JSON.stringify({ event: "command", func: "pauseVideo", args: [] });
    expect(told).toHaveBeenLastCalledWith(pause, "https://www.youtube-nocookie.com");
    root.querySelector<HTMLButtonElement>(".reader-play")?.click();
    expect(video.paused).toBe(true);
    expect(told).toHaveBeenCalledTimes(2);
  });

  it("hears a platform's player start, and only its start", () => {
    const { root } = mount([FILE]);
    const own = document.body.appendChild(document.createElement("iframe"));
    own.src = "https://www.youtube-nocookie.com/embed/ownVideo1?enablejsapi=1";
    const video = root.querySelector("video") as HTMLVideoElement;
    const says = (playerState: number, source: Window | null = own.contentWindow) =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source,
          data: JSON.stringify({ event: "infoDelivery", info: { playerState } }),
        }),
      );
    start(video);
    says(1, window);
    expect(video.paused).toBe(false);
    says(1);
    expect(video.paused).toBe(true);
    // The video starts again; what the frame still says of itself does not pause it.
    start(video);
    says(1);
    expect(video.paused).toBe(false);
    says(2);
    says(1);
    expect(video.paused).toBe(true);
  });

  it("stops watching when the text is gone", () => {
    const view = mount([FILE]);
    const own = document.body.appendChild(document.createElement("audio"));
    start(own);
    view.destroy();
    const other = document.body.appendChild(document.createElement("audio"));
    start(other);
    expect(own.paused).toBe(false);
  });
});

describe("a video that the app plays itself", () => {
  it("is offered to it, from the place it was left, and put in the page when it is not taken", () => {
    let takes = true;
    const asked: [string, number][] = [];
    const root = document.createElement("div");
    document.body.append(root);
    const view = new ReaderView(root, [YOUTUBE, FILE], {
      placeOf: (src) => (src === (YOUTUBE as { src: string }).src ? 90 : undefined),
      onPlayVideo: (src, at) => {
        asked.push([src, at]);
        return takes;
      },
    });
    const src = (YOUTUBE as { src: string }).src;
    const press = () => (root.querySelector(".reader-play") as HTMLElement).click();
    press();
    expect(asked).toEqual([[src, 90]]);
    expect(root.querySelector("iframe")).toBeNull();
    Element.prototype.scrollIntoView ??= () => {};
    expect(view.playAt(src, 12)).toBe(true);
    expect(asked.at(-1)).toEqual([src, 12]);
    // A file plays in the page, and nobody is asked.
    expect(root.querySelectorAll("video")).toHaveLength(1);
    takes = false;
    press();
    expect(root.querySelector("iframe")).not.toBeNull();
    view.destroy();
    root.remove();
  });
});
