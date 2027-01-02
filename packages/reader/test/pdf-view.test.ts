import type { PageRect } from "@library/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PdfView } from "../src/index";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("lets go of a page's picture once it is far away, and draws it again", async () => {
  let tell: (entries: Partial<IntersectionObserverEntry>[]) => void = () => {};
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(seen: typeof tell) {
        tell = seen;
      }
      observe() {}
      disconnect() {}
    },
  );
  const drawn: number[] = [];
  const root = document.createElement("div");
  const page = { width: 600, height: 800, spans: [] };
  const view = new PdfView(
    root,
    { pages: [page, page] },
    "",
    async (index, canvas) => {
      drawn.push(index);
      canvas.width = 100;
    },
    { letsGo: true },
  );
  const first = root.querySelector(".pdf-page") as HTMLElement;
  const width = () => first.querySelector("canvas")?.width;
  const near = (isIntersecting: boolean) => tell([{ target: first, isIntersecting }]);
  near(true);
  await Promise.resolve();
  expect(width()).toBe(100);
  near(false);
  expect(width()).toBe(0);
  // Left before it was drawn, it holds no picture either.
  near(true);
  near(false);
  await new Promise((resolve) => setTimeout(resolve));
  expect(width()).toBe(0);
  near(true);
  await new Promise((resolve) => setTimeout(resolve));
  expect(width()).toBe(100);
  expect(drawn).toEqual([0, 0, 0]);
  view.destroy();
  vi.unstubAllGlobals();
});

const PAGE = { width: 600, height: 800, spans: [{ o: 0, l: 5, x: 0.1, y: 0.1, w: 0.2, h: 0.02 }] };
const open = (render: ConstructorParameters<typeof PdfView>[3], pages = 2) => {
  const root = document.createElement("div");
  document.body.replaceChildren(root);
  return { root, view: new PdfView(root, { pages: Array(pages).fill(PAGE) }, "Words", render) };
};
const settled = () => new Promise((resolve) => setTimeout(resolve));

it("fits its words and draws its pages again when the column has another width", async () => {
  let resized = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(seen: () => void) {
        resized = seen;
      }
      observe() {}
      disconnect() {}
    },
  );
  const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(600);
  const drawn: [number, number][] = [];
  const { root, view } = open(async (index, canvas, at) => {
    drawn.push([index, at]);
    canvas.width = at;
  });
  await settled();
  const first = root.querySelector("canvas") as HTMLCanvasElement;
  expect(root.style.getPropertyValue("--pdf-page-width")).toBe("600px");
  vi.useFakeTimers();
  width.mockReturnValue(900);
  resized();
  // The words follow at once; the picture stays until the new one is there.
  expect(root.style.getPropertyValue("--pdf-page-width")).toBe("900px");
  expect(root.querySelector("canvas")).toBe(first);
  resized();
  await vi.advanceTimersByTimeAsync(1000);
  expect(drawn).toEqual([
    [0, 600],
    [1, 600],
    [0, 900],
    [1, 900],
  ]);
  expect(root.querySelector("canvas")?.width).toBe(900);
  expect(root.querySelectorAll("canvas").length).toBe(2);
  view.destroy();
});

it("says so on a page that could not be drawn, or only in part", async () => {
  const { root } = open(async (index) => {
    if (index === 0) throw new Error("no such picture");
    return "partly";
  });
  await settled();
  expect(
    [...root.querySelectorAll(".pdf-page")].map((page) => page.lastElementChild?.textContent),
  ).toEqual(["This page could not be drawn.", "Part of this page could not be drawn."]);
});

describe("choosing a region", () => {
  const start = () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const top = (this as HTMLElement).dataset?.page === "1" ? 1000 : 0;
      return { left: 0, top, right: 100, bottom: top + 800, width: 100, height: 800 } as DOMRect;
    });
    const { root, view } = open(async () => {});
    const chosen: PageRect[] = [];
    const cancelled = vi.fn();
    view.captureRegion((rect) => chosen.push(rect), cancelled);
    const page = root.querySelectorAll(".pdf-page")[0] as HTMLElement;
    const pointer = (type: string, clientX: number, clientY: number) =>
      page.dispatchEvent(
        new MouseEvent(type, { clientX, clientY, bubbles: true, cancelable: true }),
      );
    const key = (name: string, shiftKey = false) =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true }),
      );
    return { root, chosen, cancelled, pointer, key };
  };

  it("takes a drag", () => {
    const { root, chosen, pointer } = start();
    pointer("pointerdown", 10, 80);
    pointer("pointermove", 40, 200);
    pointer("pointerup", 60, 400);
    expect(chosen).toEqual([{ page: 0, x: 0.1, y: 0.1, w: 0.5, h: 0.4 }]);
    expect(root.classList.contains("capturing")).toBe(false);
    expect(root.querySelector(".pdf-marquee")).toBeNull();
  });

  it("takes two presses, each a corner", () => {
    const { root, chosen, pointer } = start();
    pointer("pointerdown", 60, 400);
    pointer("pointerup", 61, 400);
    expect(chosen).toEqual([]);
    expect(root.querySelector(".pdf-marquee")).not.toBeNull();
    pointer("pointerdown", 10, 80);
    pointer("pointerup", 10, 80);
    expect(chosen).toEqual([{ page: 0, x: 0.1, y: 0.1, w: 0.5, h: 0.4 }]);
  });

  it("takes a frame moved and sized with the arrows, and Enter", () => {
    const { root, chosen, key } = start();
    // Without a frame yet, Enter is not the region's.
    expect(key("Enter")).toBe(true);
    key("ArrowDown");
    const frame = root.querySelector<HTMLElement>(".pdf-marquee");
    expect(document.activeElement).toBe(frame);
    key("ArrowRight");
    key("ArrowUp");
    key("ArrowRight", true);
    expect(frame?.getAttribute("aria-label")).toMatch(/^Frame on page 1: 27% from the left/);
    expect(key("Enter")).toBe(false);
    expect(chosen.length).toBe(1);
    expect(chosen[0]).toMatchObject({ page: 0, x: 0.27, w: 0.52, h: 0.2 });
  });

  it("ends with Escape", () => {
    const { root, chosen, cancelled, key } = start();
    key("ArrowDown");
    key("Escape");
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(chosen).toEqual([]);
    expect(root.querySelector(".pdf-marquee")).toBeNull();
  });
});

describe("the words over the pages (#1116)", () => {
  const LONG = Array.from({ length: 6 }, (_, n) => `Words of page ${n + 1}. `).join("");
  const spanOf = (n: number) => ({ o: n * 17, l: 16, x: 0.1, y: 0.5, w: 0.5, h: 0.02 });
  /** Six pages of 800 pixels each, the fourth a picture without words, scrolled by `at.top`. */
  const start = () => {
    let tell: (entries: Partial<IntersectionObserverEntry>[]) => void = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(seen: typeof tell) {
          tell = seen;
        }
        observe() {}
        disconnect() {}
      },
    );
    const at = { top: 0 };
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const top = Number((this as HTMLElement).dataset?.page ?? 0) * 800 - at.top;
      return { left: 0, top, right: 600, bottom: top + 800, width: 600, height: 800 } as DOMRect;
    });
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const pages = Array.from({ length: 6 }, (_, n) => ({
      width: 600,
      height: 800,
      spans: n === 3 ? [] : [spanOf(n)],
      links:
        n === 0
          ? [
              { href: "https://example.com/paper", x: 0.1, y: 0.495, w: 0.16, h: 0.03 },
              { href: "javascript:alert(1)", x: 0.5, y: 0.5, w: 0.1, h: 0.02 },
            ]
          : [],
    }));
    const clicked = vi.fn();
    const view = new PdfView(root, { pages }, LONG, async () => {}, {
      letsGo: true,
      onHighlightClick: clicked,
    });
    const boxes = [...root.querySelectorAll<HTMLElement>(".pdf-page")];
    const near = (index: number, isIntersecting: boolean) =>
      tell([{ target: boxes[index] as Element, isIntersecting }]);
    const laid = () => boxes.flatMap((box, n) => (box.querySelector(".pdf-text-layer") ? [n] : []));
    return { root, view, boxes, near, laid, at, clicked };
  };

  it("are there only near the screen, and for the browser's search everywhere else", () => {
    const { boxes, near, laid } = start();
    expect(laid()).toEqual([]);
    const words = boxes[1]?.querySelector(".pdf-words");
    expect(words?.textContent).toBe("Words of page 2.");
    expect(words?.getAttribute("hidden")).toBe("until-found");
    near(0, true);
    near(1, true);
    expect(laid()).toEqual([0, 1]);
    expect(boxes[1]?.querySelector(".pdf-words")).toBeNull();
    near(0, false);
    expect(laid()).toEqual([1]);
    expect(boxes[0]?.querySelector(".pdf-words")).not.toBeNull();
  });

  it("stay while some of them are selected, and go after that", () => {
    const { view, boxes, near, laid } = start();
    near(0, true);
    near(1, true);
    const word = (n: number) => boxes[n]?.querySelector("[data-o]")?.firstChild as Text;
    document.getSelection()?.setBaseAndExtent(word(0), 0, word(1), 5);
    near(0, false);
    expect(laid()).toEqual([0, 1]);
    expect(view.currentSelection()?.position).toEqual({ start: 0, end: 22 });
    document.getSelection()?.removeAllRanges();
    near(5, true);
    expect(laid()).toEqual([1, 5]);
  });

  it("are all in a selection of everything", () => {
    const { root, view, near } = start();
    near(2, true);
    document.getSelection()?.selectAllChildren(root);
    expect(view.currentSelection()?.position).toEqual({ start: 0, end: 5 * 17 + 16 });
    document.getSelection()?.removeAllRanges();
  });

  it("give a place, and are gone to, where none are laid out", () => {
    const { view, laid, at } = start();
    const scrolled: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? "");
    };
    expect(view.offsetAtTop()).toBe(0);
    at.top = 2 * 800 + 100;
    expect(view.offsetAtTop()).toBe(2 * 17);
    // On the page without words the next ones are those of the page after it.
    at.top = 3 * 800 + 10;
    expect(view.offsetAtTop()).toBe(4 * 17);
    at.top = 7 * 800;
    expect(view.offsetAtTop()).toBe(5 * 17 + 16);
    expect(laid()).toEqual([]);
    expect(view.scrollToOffset(4 * 17 + 3)).toBe(true);
    expect(laid()).toEqual([4]);
    expect(scrolled).toEqual(["Words of page 5."]);
  });

  it("have the file's own links over them, by their words (decision 1887)", () => {
    const { root, view, near, clicked } = start();
    near(0, true);
    const links = [...root.querySelectorAll<HTMLAnchorElement>("a")];
    expect(links.map((a) => [a.href, a.getAttribute("aria-label")])).toEqual([
      ["https://example.com/paper", "Words"],
    ]);
    expect(links[0]?.style.left).toBe("10%");
    view.setHighlights([{ id: "h", rects: [{ page: 0, x: 0, y: 0, w: 1, h: 1 }] }]);
    root.addEventListener("click", (event) => event.preventDefault());
    links[0]?.click();
    expect(clicked).not.toHaveBeenCalled();
    root.querySelector<HTMLElement>("[data-o]")?.click();
    expect(clicked).toHaveBeenCalledTimes(1);
  });
});
