/** Transcripts under the players in the text (docs/mixed-media.md, step 2). */
import type { Block, BlockTranscript } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contentText, offsetAtTop, type ReaderView, timeAt } from "../src/index";
import { leafModelText, leaves, mount as mountView } from "./helpers";

const p = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
const said = (start: number, text: string): Block => ({
  type: "paragraph",
  content: [{ text }],
  time: { start, end: start + 10 },
});
const SPOKEN = [said(0, "First words."), said(70, "Second words.")];
const FILE = "https://cdn.example/a.mp3";
const TUBE = "https://www.youtube.com/watch?v=Pa_e9EeCdy8";
const audio = (more: object = {}): Block => ({ type: "audio", src: FILE, ...more });
const video = (more: object = {}): Block => ({ type: "video", src: TUBE, ...more });

const views: ReaderView[] = [];
const mount = (blocks: Block[], options = {}) => {
  const view = mountView(blocks, options);
  views.push(view);
  return view;
};
const play = vi.fn(async () => {});
beforeEach(() => {
  play.mockClear();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  vi.restoreAllMocks();
});

/** Every leaf shows the text the model has at its place. */
function expectModel({ root, text }: ReaderView) {
  for (const leaf of leaves(root)) {
    const at = Number(leaf.dataset.o);
    const shown = leafModelText(leaf, text);
    expect(shown).toBe(text.slice(at, at + shown.length));
  }
}
const details = (view: ReaderView) =>
  view.root.querySelector<HTMLDetailsElement>("details.reader-transcript") as HTMLDetailsElement;

describe("a transcript in the text model", () => {
  it("follows the caption as blocks do, and alone where there is none", () => {
    const caption = [{ text: "The talk" }];
    const blocks = [
      p("Before."),
      audio({ caption, transcript: SPOKEN }),
      video({ transcript: SPOKEN }),
      audio({ caption, transcript: [] }),
      audio({ caption: [], transcript: SPOKEN }),
      p("After."),
    ];
    const view = mount(blocks);
    const spoken = "First words.\nSecond words.";
    expect(view.text).toBe(`Before.\nThe talk\n${spoken}\n${spoken}\nThe talk\n${spoken}\nAfter.`);
    expectModel(view);
    expect(leaves(view.root).at(-1)?.dataset.o).toBe(String(view.text.indexOf("After.")));
    expect(view.root.querySelectorAll("details")).toHaveLength(3);
  });

  it("gives a span in it the time it is spoken at, wherever the player stands", () => {
    const media = audio({ caption: [{ text: "Talk" }], transcript: SPOKEN });
    for (const blocks of [
      [p("Before."), media, p("After.")],
      [p("Before."), { type: "quote", blocks: [p("In it."), media] } as Block],
      [{ type: "list", ordered: false, items: [[p("One")], [p("Two"), media]] } as Block],
    ]) {
      const start = contentText(blocks).indexOf("Second");
      expect(timeAt(blocks, { start, end: start + 13 })).toEqual({ start: 70, end: 80 });
      const caption = contentText(blocks).indexOf("Talk");
      expect(timeAt(blocks, { start: caption, end: caption + 4 })).toBeNull();
    }
  });
});

describe("a transcript in the reader", () => {
  it("is folded, and opens for a highlight in it and for a place in it", () => {
    const view = mount([p("Before."), audio({ transcript: SPOKEN }), p("After.")]);
    expect(details(view).open).toBe(false);
    const start = view.text.indexOf("Second");
    view.show({ id: "h1", position: { start, end: start + 6 } });
    expect(view.markOf("h1")?.textContent).toBe("Second");
    expect(details(view).open).toBe(false);
    expect(view.reveal("h1")?.textContent).toBe("Second");
    expect(details(view).open).toBe(true);
    details(view).open = false;
    Element.prototype.scrollIntoView = vi.fn();
    view.scrollToOffset(start);
    expect(details(view).open).toBe(true);
  });

  it("is not taken for the place at the top of the window while it is folded", () => {
    const view = mount([audio({ transcript: SPOKEN }), p("After.")]);
    // A browser that gives folded text a place on the page all the same.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 10, 100, 20),
    );
    expect(offsetAtTop(view.root)).toBe(view.text.indexOf("After."));
    details(view).open = true;
    expect(offsetAtTop(view.root)).toBe(0);
  });

  it("plays its own file from a passage and from a highlight, not the item's player", () => {
    const onTimeClick = vi.fn();
    const blocks = [audio({ transcript: SPOKEN }), said(5, "The item's own.")];
    const view = mount(blocks, { onTimeClick });
    const player = view.root.querySelector("audio") as HTMLAudioElement;
    const passages = view.root.querySelectorAll<HTMLElement>("p[data-start]");
    passages[1]?.click();
    expect(player.currentTime).toBe(70);
    expect(play).toHaveBeenCalledTimes(1);
    expect(onTimeClick).not.toHaveBeenCalled();
    passages[2]?.click();
    expect(onTimeClick).toHaveBeenCalledWith(5);

    const at = (words: string) => {
      const start = view.text.indexOf(words);
      return { start, end: start + words.length };
    };
    view.show({ id: "in", position: at("First") });
    view.show({ id: "out", position: at("own") });
    expect(view.playFrom("in", 3)).toBe(true);
    expect(player.currentTime).toBe(3);
    expect(view.playFrom("out", 3)).toBe(false);
  });

  it("puts YouTube's player there at the time, and moves one that has answered", () => {
    const view = mount([video({ transcript: SPOKEN })]);
    const passages = view.root.querySelectorAll<HTMLElement>("p[data-start]");
    passages[1]?.click();
    const frame = view.root.querySelector("iframe") as HTMLIFrameElement;
    expect(frame.src).toContain("&start=70");
    const post = vi.fn();
    Object.defineProperty(frame.contentWindow, "postMessage", { value: post });
    window.dispatchEvent(
      new MessageEvent("message", { source: frame.contentWindow, data: '{"event":"onReady"}' }),
    );
    post.mockClear();
    passages[0]?.click();
    expect(view.root.querySelector("iframe")).toBe(frame);
    expect(post.mock.calls.map(([said]) => JSON.parse(said).func)).toEqual(["seekTo", "playVideo"]);
  });
});

describe("how a transcript stands", () => {
  const state = (status: BlockTranscript["status"], error: string | null = null) => [
    { src: FILE, status, error },
  ];
  const line = (view: ReaderView) => view.root.querySelector(".reader-transcript-state");

  it("is said under its player, with the button to ask for it", () => {
    const onGetTranscript = vi.fn();
    const view = mount([audio({ title: "The walk" }), video()], { onGetTranscript });
    expect(line(view)).toBeNull();
    view.setTranscripts(state("none"));
    const button = line(view)?.querySelector("button") as HTMLButtonElement;
    expect(button.textContent).toBe("Get the transcript");
    expect(button.getAttribute("aria-label")).toBe("Get the transcript: The walk");
    expect(view.root.querySelectorAll(".reader-transcript-state")).toHaveLength(1);
    button.focus();
    button.click();
    expect(onGetTranscript).toHaveBeenCalledWith(FILE);

    view.setTranscripts(state("pending"));
    expect(line(view)?.textContent).toBe("Making the transcript…");
    // The keyboard is not thrown back to the top of the page.
    expect(document.activeElement).toBe(line(view));
    view.setTranscripts(state("failed", "nothing is said in it"));
    expect(line(view)?.textContent).toBe("No transcript: nothing is said in it. Try again");
    view.setTranscripts([]);
    expect(line(view)).toBeNull();
    // None of it is text of the item.
    expect(view.text).toBe("\n");
  });

  it("gives way to the transcript when it arrives, while the player goes on", () => {
    const before = [p("Before."), audio(), p("After.")];
    const after = [p("Before."), audio({ transcript: SPOKEN }), p("After.")];
    const view = mount(before);
    view.setTranscripts(state("pending"));
    const player = view.root.querySelector("audio");
    (line(view) as HTMLElement).tabIndex = -1;
    (line(view) as HTMLElement).focus();
    const last = view.root.lastElementChild;
    view.show({ id: "h1", position: { start: 9, end: 14 } });
    expect(view.addTranscripts(after)).toBe(true);
    expect(view.root.querySelector("audio")).toBe(player);
    expect(view.root.lastElementChild).toBe(last);
    expect(line(view)).toBeNull();
    expect(document.activeElement).toBe(details(view).querySelector("summary"));
    expect(view.text).toBe(contentText(after));
    expectModel(view);
    // A highlight shown again at its new place is on the same words.
    const start = view.text.indexOf("After");
    view.setHighlights([{ id: "h1", position: { start, end: start + 5 } }]);
    expect(view.markOf("h1")?.textContent).toBe("After");
  });

  it("does not take content that changed in another way", () => {
    const view = mount([p("Before."), audio(), p("After.")]);
    const html = view.root.innerHTML;
    for (const blocks of [
      [p("Before."), audio({ transcript: SPOKEN }), p("Other words.")],
      [p("Before."), video({ transcript: SPOKEN }), p("After.")],
      [p("Before."), p("After.")],
    ])
      expect(view.addTranscripts(blocks)).toBe(false);
    expect(view.root.innerHTML).toBe(html);
  });
});
