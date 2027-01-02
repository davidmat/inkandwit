/** What changes in the text when its highlights change (#899), and what the keyboard reaches. */
import type { Block } from "@library/schema";
import { describe, expect, it, vi } from "vitest";
import { mount, rangeBetween, select } from "./helpers";

const p = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
const at = (text: string, words: string) => {
  const start = text.indexOf(words);
  return { start, end: start + words.length };
};

describe("setHighlights", () => {
  it("touches only what changed", () => {
    const view = mount([p("One two three four."), p("Five six seven.")]);
    const marks = (id: string) =>
      [...view.root.querySelectorAll<HTMLElement>("mark")].filter(
        (m) => m.dataset.highlight === id,
      );
    const a = { id: "a", position: at(view.text, "two three") };
    const b = { id: "b", position: at(view.text, "three four") };
    const c = { id: "c", position: at(view.text, "six") };
    view.setHighlights([a, b, c]);
    const before = [...marks("a"), ...marks("c")];
    const seen = vi.fn();
    const observer = new MutationObserver(seen);
    observer.observe(view.root, { childList: true, subtree: true, attributes: true });
    view.setHighlights([{ ...a }, { ...b }, { ...c }]);
    expect(observer.takeRecords()).toEqual([]);
    view.setHighlights([a, b, { ...c, hasNote: true }]);
    expect(observer.takeRecords().map((r) => [r.type, r.target])).toEqual([
      ["attributes", view.markOf("c")],
    ]);
    expect(view.markOf("c")?.classList.contains("has-note")).toBe(true);
    // One goes and its neighbour, which it overlaps, stays whole.
    view.setHighlights([a, c]);
    expect(marks("b")).toEqual([]);
    expect(
      marks("a")
        .map((m) => m.textContent)
        .join(""),
    ).toBe("two three");
    expect([...marks("a"), ...marks("c")]).toEqual(before);
    view.setHighlights([]);
    expect(view.root.querySelector("mark")).toBeNull();
    expect(view.root.querySelector("p span")?.childNodes.length).toBe(1);
  });

  it("moves a highlight whose position changed", () => {
    const view = mount([p("One two three four.")]);
    view.setHighlights([{ id: "a", position: at(view.text, "two") }]);
    view.setHighlights([{ id: "a", position: at(view.text, "four") }]);
    expect(view.root.querySelectorAll("mark").length).toBe(1);
    expect(view.markOf("a")?.textContent).toBe("four");
  });

  it("keeps a selection that crosses a mark, whatever comes and goes", () => {
    const view = mount([p("One two three four five."), p("Six seven.")]);
    const a = { id: "a", position: at(view.text, "two three") };
    view.setHighlights([a]);
    const selection = document.getSelection() as Selection;
    for (const isBackward of [false, true]) {
      select(rangeBetween(view.root, "three", "Six"));
      const range = selection.getRangeAt(0);
      if (isBackward)
        selection.setBaseAndExtent(
          range.endContainer,
          range.endOffset,
          range.startContainer,
          range.startOffset,
        );
      const before = view.currentSelection();
      expect(before?.quote).toBe("three four five.\nSix");
      view.setHighlights([a]);
      expect(view.currentSelection()).toEqual(before);
      view.setHighlights([{ id: "b", position: at(view.text, "four") }]);
      expect(view.currentSelection()).toEqual(before);
      view.setHighlights([a]);
      expect(view.currentSelection()).toEqual(before);
      expect(selection.anchorNode?.textContent?.includes("Six")).toBe(isBackward);
    }
  });
});

describe("the keyboard", () => {
  it("reaches a picture that can be captured, and a drawing not", () => {
    const pressed = vi.fn();
    const view = mount(
      [
        { type: "image", src: "https://example.com/a.png", alt: "A map" },
        { type: "image", src: "https://example.com/b.png", alt: "" },
        { type: "image", src: "data:image/svg+xml;base64,PHN2Zy8+", alt: "Drawn" },
      ],
      { onImagePress: pressed },
    );
    const images = [...view.root.querySelectorAll("img")];
    expect(images.map((i) => [i.tabIndex, i.getAttribute("aria-label")])).toEqual([
      [0, "A map (capture)"],
      [0, "Capture image"],
      [-1, null],
    ]);
    images[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    images[1]?.click();
    images[2]?.click();
    expect(pressed.mock.calls.map(([image]) => image)).toEqual(images.slice(0, 2));
  });

  it("is given no stop at a picture nobody captures", () => {
    const view = mount([{ type: "image", src: "https://example.com/a.png", alt: "A map" }]);
    expect(view.root.querySelector("img")?.hasAttribute("tabindex")).toBe(false);
  });

  it("reaches a table that is wider than its column, by its name", () => {
    const wide = vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(900);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(500);
    const cell = (text: string, header = false) => ({ header, content: [{ text }] });
    const table: Block = {
      type: "table",
      rows: [
        { cells: [cell("Year", true), cell("Sales", true)] },
        { cells: [cell("2026", true), cell("12")] },
      ],
    };
    const frame = () => mount([table]).root.querySelector(".reader-table") as HTMLElement;
    const first = frame();
    expect([first.tabIndex, first.getAttribute("role"), first.getAttribute("aria-label")]).toEqual([
      0,
      "region",
      "Table: Year, Sales",
    ]);
    expect([...first.querySelectorAll("th")].map((th) => th.scope)).toEqual(["col", "col", "row"]);
    wide.mockReturnValue(500);
    expect(frame().hasAttribute("tabindex")).toBe(false);
    vi.restoreAllMocks();
  });
});

describe("headings", () => {
  it("are the places of a text, without one that is hidden", () => {
    const h = (level: 1 | 2 | 3, text: string): Block => ({
      type: "heading",
      level,
      content: [{ text }],
    });
    const view = mount([h(1, "The title"), p("Words."), h(2, "First"), h(3, "  Deeper ")]);
    view.root.querySelector("h1")?.setAttribute("hidden", "");
    expect(view.headings().map(({ level, text }) => [level, text])).toEqual([
      [2, "First"],
      [3, "Deeper"],
    ]);
  });
});
