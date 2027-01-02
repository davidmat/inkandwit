import type { Block } from "@library/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReaderView } from "../src/index";

const NASTY = `note"] #x, [data-here`;
const TEXT: Block[] = [
  {
    type: "paragraph",
    content: [
      { text: "Skip to " },
      { text: "the end", to: "end" },
      { text: ", or not" },
      { text: "1", id: "ref", to: NASTY },
      { text: " and nowhere", to: "gone" },
    ],
  },
  { type: "heading", level: 2, content: [{ text: "The end", id: "end" }] },
  {
    type: "list",
    ordered: true,
    items: [
      [
        { type: "paragraph", content: [{ text: "A note.", id: NASTY }] },
        { type: "paragraph", content: [{ text: "↩", to: "ref" }] },
      ],
    ],
  },
];

const gone: string[] = [];
Element.prototype.scrollIntoView = function (this: Element) {
  gone.push(this.textContent ?? "");
};

function draw(onMoved?: (back: (() => void) | null) => void) {
  const root = document.createElement("div");
  document.body.replaceChildren(root);
  const view = new ReaderView(root, TEXT, onMoved ? { onMoved } : {});
  const link = (text: string) => {
    const found = [...root.querySelectorAll<HTMLElement>("[role=link]")].find(
      (a) => a.textContent === text,
    );
    if (!found) throw new Error(`no link ${text}`);
    return found;
  };
  return { root, view, link };
}

afterEach(() => {
  gone.length = 0;
});

describe("links inside a text (#1102)", () => {
  it("moves to a note and back to the number that was pressed", () => {
    const moved = vi.fn();
    const { link, root } = draw(moved);
    link("1").click();
    expect(gone).toEqual(["A note.↩"]);
    expect(document.activeElement).toBe(root.querySelector("li"));
    // The note has its own way back, so none is offered beside it.
    expect(moved).toHaveBeenLastCalledWith(null);
    link("↩").click();
    expect(gone.at(-1)).toBe("1");
    expect(document.activeElement).toBe(link("1"));
    expect(moved).toHaveBeenLastCalledWith(null);
  });

  it("moves to a heading with Enter, and back by the way it hands out", () => {
    const moved = vi.fn();
    const { link, root } = draw(moved);
    link("the end").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(gone).toEqual(["The end"]);
    expect(root.querySelector("h2")?.classList.contains("reader-arrived")).toBe(true);
    moved.mock.lastCall?.[0]?.();
    expect(gone.at(-1)).toBe("the end");
  });

  it("offers no link to a place that is not in the text, and puts no name of a place in the page", () => {
    const { root, view } = draw();
    expect(root.querySelectorAll("[role=link]")).toHaveLength(3);
    expect(root.querySelector("[id], a[href]")).toBeNull();
    expect(view.text).toContain("or not1 and nowhere");
    // The text that is no link is still a part of the text that can be highlighted.
    view.show({ id: "h", position: { start: 24, end: 36 } });
    expect(root.querySelectorAll("mark").length).toBeGreaterThan(0);
  });

  it("takes the way back away with the text", () => {
    const moved = vi.fn();
    const { link, view } = draw(moved);
    link("the end").click();
    expect(moved).toHaveBeenLastCalledWith(expect.any(Function));
    view.destroy();
    expect(moved).toHaveBeenLastCalledWith(null);
  });
});

describe("the size of a picture (#1103)", () => {
  const drawn = (block: Block) => {
    const root = document.createElement("div");
    new ReaderView(root, [block]);
    return root;
  };
  const picture = { type: "image", src: "https://example.com/a.png", alt: "" } as const;

  it("is on the picture before it loads, and only when it is one", () => {
    const img = drawn({ ...picture, width: 1200, height: 800 }).querySelector("img");
    expect([img?.getAttribute("width"), img?.getAttribute("height")]).toEqual(["1200", "800"]);
    expect(drawn(picture).querySelector("img")?.hasAttribute("width")).toBe(false);
    const ratio = drawn({ ...picture, width: 16, height: 9 }).querySelector("img");
    expect(ratio?.hasAttribute("width")).toBe(false);
  });

  it("gives a video its page's ratio", () => {
    const src = "https://example.com/a.mp4";
    const video = drawn({ type: "video", src, width: 720, height: 1280 }).querySelector("video");
    expect(video?.style.aspectRatio.replaceAll(" ", "")).toBe("auto720/1280");
  });
});
