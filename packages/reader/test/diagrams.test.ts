/** Drawings and diagram source in the reader (docs/mixed-media.md, step 4), with Mermaid itself. */
import type { Block } from "@library/schema";
import { describe, expect, it, vi } from "vitest";
import { contentText } from "../src/index";
import { findText, mount } from "./helpers";

const SOURCE = "flowchart LR\n    scan[Scan the page] --> print[Print]";
const before: Block = { type: "paragraph", content: [{ text: "Before the diagram." }] };
const after: Block = { type: "paragraph", content: [{ text: "After the diagram." }] };
const diagram = (text = SOURCE): Block => ({ type: "code", language: "mermaid", text });

const parts = (root: HTMLElement) => ({
  figure: root.querySelector<HTMLElement>("figure[data-diagram]") as HTMLElement,
  pre: root.querySelector("pre") as HTMLElement,
  place: root.querySelector<HTMLElement>(".reader-diagram"),
  picture: root.querySelector<HTMLImageElement>(".reader-diagram img"),
  button: root.querySelector<HTMLButtonElement>(".reader-source"),
});
const drawn = (root: HTMLElement) =>
  vi.waitFor(() => expect(parts(root).picture).not.toBeNull(), { timeout: 10_000 });

describe("a drawing kept from the page", () => {
  it("is a picture on paper, with its name and caption", () => {
    const src = "data:image/svg+xml;base64,PHN2Zy8+";
    const { root } = mount([
      { type: "image", src, alt: "Sales", caption: [{ text: "By year" }] },
      { type: "image", src: "https://example.com/a.png", alt: "" },
    ]);
    const [figure, photo] = Array.from(root.querySelectorAll("figure"));
    expect(figure?.classList.contains("reader-drawing")).toBe(true);
    expect(figure?.querySelector("img")?.getAttribute("src")).toBe(src);
    expect(figure?.querySelector("img")?.alt).toBe("Sales");
    expect(root.querySelector("svg")).toBeNull();
    expect(photo?.classList.contains("reader-drawing")).toBe(false);
  });
});

describe("a diagram's source", () => {
  it("is drawn as a picture, and one press shows it", async () => {
    const view = mount([before, diagram(), after]);
    // Until it is drawn it is the code it was.
    expect(parts(view.root).pre.hidden).toBe(false);
    await drawn(view.root);
    const { pre, place, picture, button } = parts(view.root);
    expect(picture?.src).toMatch(/^data:image\/svg\+xml,/);
    expect(decodeURIComponent(picture?.src ?? "")).toContain("Scan the page");
    expect(picture?.alt).toBe("Diagram (flowchart)");
    expect([pre.hidden, place?.hidden, button?.getAttribute("aria-pressed")]).toEqual([
      true,
      false,
      "false",
    ]);
    button?.click();
    expect([pre.hidden, place?.hidden, button?.getAttribute("aria-pressed")]).toEqual([
      false,
      true,
      "true",
    ]);
    expect(pre.textContent).toBe(SOURCE);
    button?.click();
    expect(pre.hidden).toBe(true);
  });

  it("is drawn in the page's colours, and again when the theme changes (#901)", async () => {
    const real = window.getComputedStyle.bind(window);
    const colour = vi.spyOn(window, "getComputedStyle");
    let fill = "rgb(250, 250, 250)";
    colour.mockImplementation(((element: HTMLElement, pseudo?: string) => {
      if (element.style?.color?.includes("--reader-code-bg")) return { color: fill };
      if (element.style?.color?.startsWith("var(--reader-")) return { color: "rgb(1, 2, 3)" };
      return real(element, pseudo);
    }) as typeof getComputedStyle);
    const view = mount([diagram()]);
    await drawn(view.root);
    const { picture } = parts(view.root);
    expect(decodeURIComponent(picture?.src ?? "")).toContain("rgb(250, 250, 250)");
    fill = "rgb(18, 18, 18)";
    document.documentElement.dataset.theme = "dark";
    await vi.waitFor(() =>
      expect(decodeURIComponent(picture?.src ?? "")).toContain("rgb(18, 18, 18)"),
    );
    expect(view.root.querySelectorAll(".reader-diagram").length).toBe(1);
    delete document.documentElement.dataset.theme;
    colour.mockRestore();
  });

  it("takes the name its source gives the diagram", async () => {
    const view = mount([diagram("flowchart LR\n  accTitle: How a page is printed\n  A --> B")]);
    await drawn(view.root);
    expect(parts(view.root).picture?.alt).toBe("Diagram: How a page is printed");
  });

  it("stays code when it cannot be drawn, and so does another language", async () => {
    const view = mount([
      diagram("flowchart LR\n  scan[Scan"),
      { type: "code", language: "python", text: "print(1)" },
      diagram("flowchart LR\n  A --> B"),
    ]);
    await drawn(view.root);
    const [broken, python, good] = Array.from(view.root.querySelectorAll("figure"));
    for (const figure of [broken, python]) {
      expect(figure?.querySelector("img, .reader-source")).toBeNull();
      expect(figure?.querySelector("pre")?.hidden).toBe(false);
    }
    expect(good?.querySelector(".reader-diagram")).not.toBeNull();
  });

  it("keeps a highlight on its words, and opening it shows the source", async () => {
    const blocks = [before, diagram(), after];
    const view = mount(blocks);
    await drawn(view.root);
    const text = contentText(blocks);
    expect(view.text).toBe(text);
    const start = text.indexOf("Scan the page");
    view.show({ id: "h1", position: { start, end: start + 13 } });
    expect(view.markOf("h1")?.textContent).toBe("Scan the page");
    expect(parts(view.root).pre.hidden).toBe(true);
    expect(view.reveal("h1")?.textContent).toBe("Scan the page");
    const { pre, button } = parts(view.root);
    expect(pre.hidden).toBe(false);
    expect(button?.getAttribute("aria-pressed")).toBe("true");
    // The words after it are where they were.
    const range = document.createRange();
    const [node, offset] = findText(view.root, "After the");
    range.setStart(node, offset);
    range.setEnd(node, offset + 9);
    expect(view.selectorFor(range)?.position?.start).toBe(text.indexOf("After the"));
  });

  it("stays shown when a highlight in it was opened before it was drawn", async () => {
    const view = mount([diagram()]);
    view.show({ id: "h1", position: { start: 0, end: 9 } });
    view.reveal("h1");
    await drawn(view.root);
    expect(parts(view.root).pre.hidden).toBe(false);
    expect(parts(view.root).place?.hidden).toBe(true);
  });

  it("goes back to the source when the browser cannot show the picture", async () => {
    const view = mount([diagram()]);
    await drawn(view.root);
    parts(view.root).picture?.dispatchEvent(new Event("error"));
    expect(parts(view.root)).toMatchObject({ place: null, button: null });
    expect(parts(view.root).pre.hidden).toBe(false);
  });

  it("is not drawn on a page that was left", async () => {
    const view = mount([diagram()]);
    const figure = parts(view.root).figure;
    view.destroy();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(figure.querySelector("img")).toBeNull();
  });
});
