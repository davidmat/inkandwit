import { describe, expect, it, vi } from "vitest";
import { ALL_BLOCKS, CODE } from "./fixtures";
import { findText, mount, rangeBetween, select } from "./helpers";

describe("highlighter", () => {
  it("turns a selection into a selector with quote and context", () => {
    const view = mount(ALL_BLOCKS);
    select(rangeBetween(view.root, "bold", "linked"));
    const selector = view.currentSelection();
    expect(selector?.quote).toBe("bold and linked");
    expect(selector?.prefix.endsWith("A heading\nPlain, ")).toBe(true);
    expect(selector?.suffix.startsWith(" code, then ")).toBe(true);
    const { start, end } = selector?.position ?? { start: 0, end: 0 };
    expect(view.text.slice(start, end)).toBe("bold and linked");
  });

  it("keeps exact text, line breaks and indentation inside code blocks", () => {
    const view = mount(ALL_BLOCKS);
    const range = rangeBetween(view.root, "if (!name)", "return `hello");
    const selector = view.selectorFor(range);
    const expected = 'if (!name) {\n    return "hello";\n  }\n\treturn `hello';
    expect(selector?.quote).toBe(expected);
    expect(CODE).toContain(expected);

    // Shown on screen, the marks hold the same characters, and the code is otherwise unchanged.
    const code = view.root.querySelector("pre code") as HTMLElement;
    const marks = view.show({ id: "h1", position: selector?.position ?? { start: 0, end: 0 } });
    expect(marks.length).toBeGreaterThan(1); // spans several highlighted tokens
    expect(marks.map((m) => m.textContent).join("")).toBe(expected);
    expect(code.textContent).toBe(CODE);
    // A break between lines and the next line's indentation are in the highlight, but not
    // painted: the code is marked, not the room before it (#385).
    const gaps = marks.filter((m) => m.classList.contains("reader-highlight-gap"));
    expect(gaps.map((m) => m.textContent)).toEqual(["\n    ", "\n  ", "\n\t"]);
    for (const mark of marks)
      if (!gaps.includes(mark)) expect(mark.textContent).not.toContain("\n");
    view.hide("h1");
    expect(code.querySelector("mark")).toBeNull();
    expect(code.textContent).toBe(CODE);
  });

  it("leaves the indentation unpainted when a highlight in code starts at a line's start", () => {
    const view = mount(ALL_BLOCKS);
    const at = view.text.indexOf('    return "hello"');
    // From the line's first space to the end of the next line, and a second one inside a line.
    const marks = view.show({ id: "h2", position: { start: at, end: at + 23 } });
    expect(marks.map((m) => m.textContent).join("")).toBe('    return "hello";\n  }');
    expect(marks[0]?.textContent).toBe("    ");
    expect(marks[0]?.classList.contains("reader-highlight-gap")).toBe(true);
    const inside = view.show({ id: "h3", position: { start: at + 6, end: at + 12 } });
    expect(inside.map((m) => m.textContent).join("")).toBe('turn "');
    expect(inside.some((m) => m.classList.contains("reader-highlight-gap"))).toBe(false);
    // Outside code nothing is a gap: a line break in a paragraph is painted as before.
    const prose = view.root.querySelector("p") as HTMLElement;
    const words = view.show({ id: "h4", position: { start: 0, end: view.text.indexOf("\n") + 8 } });
    expect(words.some((m) => m.classList.contains("reader-highlight-gap"))).toBe(false);
    expect(prose.querySelector("mark")).not.toBeNull();
    for (const id of ["h2", "h3", "h4"]) view.hide(id);
    expect((view.root.querySelector("pre code") as HTMLElement).textContent).toBe(CODE);
    expect(view.root.querySelector("mark")).toBeNull();
  });

  it("selects from the middle of an indented line across a line break", () => {
    const view = mount(ALL_BLOCKS);
    const [node, at] = findText(view.root, "indented");
    const [start, startAt] = findText(view.root, "plain text");
    const range = document.createRange();
    range.setStart(start, startAt + 6); // "text"
    range.setEnd(node, at + 3);
    expect(view.selectorFor(range)?.quote).toBe("text\n  ind");
  });

  it("never cuts an emoji or a math letter in half when it paints (#277)", () => {
    const line = "Smile 🙂 and 𝑥 too";
    const view = mount([{ type: "paragraph", content: [{ text: line }] }]);
    const at = view.text.indexOf(line);
    const smile = at + line.indexOf("🙂");
    const x = at + line.indexOf("𝑥");
    // Start between the emoji's two halves, end between the math letter's.
    const marks = view.show({ id: "s", position: { start: smile + 1, end: x + 1 } });
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const painted = marks.map((m) => m.textContent).join("");
    expect(painted).toBe("🙂 and 𝑥");
    for (const node of Array.from(view.root.querySelectorAll("p, mark")))
      for (const child of Array.from(node.childNodes))
        if (child.nodeType === 3) expect(lone.test((child as Text).data)).toBe(false);
    expect(view.root.textContent).toContain(line);
    view.hide("s");
    expect(view.root.textContent).toContain(line);
  });

  it("highlights across blocks, and removes the highlight without a trace", () => {
    const view = mount(ALL_BLOCKS);
    const before = view.root.innerHTML;
    const selector = view.selectorFor(rangeBetween(view.root, "First", "Second"));
    expect(selector?.quote).toBe("First item\nSecond");
    const marks = view.show({ id: "x", position: selector?.position ?? { start: 0, end: 0 } });
    expect(marks.map((m) => m.textContent)).toEqual(["First item", "Second"]);
    view.hide("x");
    expect(view.root.innerHTML).toBe(before);
  });

  it("snaps a selection edge inside math to the whole formula", () => {
    const view = mount(ALL_BLOCKS);
    const math = view.root.querySelector(".reader-math") as HTMLElement;
    const inside = math.querySelector(".katex-html")?.firstChild as Node;
    const [then, thenAt] = findText(view.root, "then");
    const range = document.createRange();
    range.setStart(then, thenAt);
    range.setEnd(inside, 0);
    expect(view.selectorFor(range)?.quote).toBe("then e^{i\\pi}+1=0");
    const marks = view.show({
      id: "m",
      position: view.selectorFor(range)?.position ?? { start: 0, end: 0 },
    });
    expect(marks.some((mark) => mark.contains(math))).toBe(true);
  });

  it("ignores the copy button and clips selections that start outside the content", () => {
    const view = mount(ALL_BLOCKS);
    const outside = document.createElement("h1");
    outside.textContent = "Title";
    document.body.prepend(outside);
    const button = view.root.querySelector(".reader-copy") as HTMLElement;
    const range = document.createRange();
    range.setStart(outside.firstChild as Node, 0);
    range.setEnd(button.firstChild as Node, 2);
    const selector = view.selectorFor(range);
    expect(selector?.quote.startsWith("A heading\nPlain")).toBe(true);
    expect(selector?.quote.endsWith("line break.")).toBe(true);
  });

  it("returns nothing for a selection with no content text", () => {
    const view = mount(ALL_BLOCKS);
    const button = view.root.querySelector(".reader-copy") as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(button);
    expect(view.selectorFor(range)).toBeNull();
  });

  it("reports clicks on highlights and marks those with notes", () => {
    const onHighlightClick = vi.fn();
    const view = mount(ALL_BLOCKS, { onHighlightClick });
    const selector = view.selectorFor(rangeBetween(view.root, "A quoted", "line"));
    view.show({ id: "q", position: selector?.position ?? { start: 0, end: 0 }, hasNote: true });
    const mark = view.markOf("q") as HTMLElement;
    expect(mark.classList.contains("has-note")).toBe(true);
    mark.click();
    expect(onHighlightClick).toHaveBeenCalledWith("q", mark);
  });

  it("leaves a drag that ends on a highlight as a selection (#277)", () => {
    const onHighlightClick = vi.fn();
    const view = mount(ALL_BLOCKS, { onHighlightClick });
    const selector = view.selectorFor(rangeBetween(view.root, "A quoted", "line"));
    view.show({ id: "q", position: selector?.position ?? { start: 0, end: 0 } });
    const mark = view.markOf("q") as HTMLElement;
    // The owner drags from before the highlight into it: the click that ends the drag selects.
    const selection = document.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(rangeBetween(view.root, "A quoted", "line"));
    mark.click();
    expect(onHighlightClick).not.toHaveBeenCalled();
    selection.removeAllRanges();
    mark.click();
    expect(onHighlightClick).toHaveBeenCalledWith("q", mark);
  });

  it("opens a highlight inside a link without following the link", () => {
    const onHighlightClick = vi.fn();
    const view = mount(
      [{ type: "paragraph", content: [{ text: "a linked phrase", href: "https://example.com/" }] }],
      { onHighlightClick },
    );
    view.show({ id: "l", position: { start: 2, end: 8 } });
    const mark = view.markOf("l") as HTMLElement;
    expect(mark.closest("a")).not.toBeNull();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    mark.dispatchEvent(click);
    expect(onHighlightClick).toHaveBeenCalledWith("l", mark);
    expect(click.defaultPrevented).toBe(true);
  });

  it("does not follow the link when a drag ends on a highlight inside it (#277)", () => {
    const onHighlightClick = vi.fn();
    const view = mount(
      [{ type: "paragraph", content: [{ text: "a linked phrase", href: "https://example.com/" }] }],
      { onHighlightClick },
    );
    view.show({ id: "l", position: { start: 2, end: 8 } });
    const mark = view.markOf("l") as HTMLElement;
    const selection = document.getSelection() as Selection;
    selection.removeAllRanges();
    selection.addRange(rangeBetween(view.root, "linked", "phrase"));
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    mark.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(onHighlightClick).not.toHaveBeenCalled();
    selection.removeAllRanges();
  });

  it("shows overlapping highlights", () => {
    const view = mount(ALL_BLOCKS);
    const a = view.selectorFor(rangeBetween(view.root, "Plain", "bold"))?.position;
    const b = view.selectorFor(rangeBetween(view.root, "bold", "and"))?.position;
    view.setHighlights([
      { id: "a", position: a ?? { start: 0, end: 0 } },
      { id: "b", position: b ?? { start: 0, end: 0 } },
    ]);
    expect(view.markOf("a")).not.toBeNull();
    expect(view.markOf("b")).not.toBeNull();
    view.setHighlights([]);
    expect(view.root.querySelector("mark")).toBeNull();
  });
});
