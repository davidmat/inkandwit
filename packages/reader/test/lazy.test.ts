/** Code and formulas whose library comes after the text (#896). */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Block } from "@library/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rangeBetween, select } from "./helpers";

const BLOCKS: Block[] = [
  { type: "paragraph", content: [{ text: "Energy is " }, { math: "E = mc^2" }, { text: "." }] },
  { type: "code", language: "python", text: "def total():\n    return 1" },
  { type: "code", language: "nonsense", text: "as it is" },
  { type: "math", latex: "a^2" },
];

// A page that carries neither library: the package anew, without the tests' own setup.
beforeEach(() => vi.resetModules());
async function page() {
  const { ReaderView, PAINTED } = await import("../src/index");
  const painters = await import("../src/painters");
  const root = document.createElement("div");
  document.body.replaceChildren(root);
  return { ReaderView, PAINTED, root, ...painters };
}
const katex = async () => (await import("katex")).default;
const hljs = async () => (await import("highlight.js/lib/common")).default;

describe("the package's own files", () => {
  it("name the two libraries only in the two that load them", () => {
    const at = join(import.meta.dirname, "../src");
    const naming = readdirSync(at)
      .filter((name) => name.endsWith(".ts"))
      .filter((name) =>
        /(?:from|import)\s*\(?\s*["'](?:katex|highlight\.js)/.test(
          readFileSync(join(at, name), "utf8"),
        ),
      );
    expect(naming.sort()).toEqual(["lazy.ts", "painted.ts"]);
  });
});

describe("a text whose painters come later", () => {
  it("is plain at first, then painted, with its highlights and its selection as they were", async () => {
    const { ReaderView, PAINTED, root, paintOnceLoaded } = await page();
    paintOnceLoaded({ code: hljs, math: katex });
    const painted = vi.fn();
    root.addEventListener(PAINTED, painted);
    const view = new ReaderView(root, BLOCKS);
    expect(root.querySelector("code")?.textContent).toBe("def total():\n    return 1");
    expect(root.querySelector(".hljs-keyword, .katex")).toBeNull();
    const start = view.text.indexOf("total");
    view.setHighlights([{ id: "h", position: { start, end: start + 5 } }]);
    select(rangeBetween(root, "def", "total"));
    const selected = view.currentSelection();

    await vi.waitFor(() => expect(painted).toHaveBeenCalledTimes(2));
    expect(root.querySelector(".hljs-keyword")?.textContent).toBe("def");
    expect(root.querySelectorAll(".katex").length).toBe(2);
    expect(root.querySelector(".reader-math-block .katex-display")).not.toBeNull();
    expect(root.querySelector("[data-waits]")).toBeNull();
    expect(view.markOf("h")?.textContent).toBe("total");
    expect(root.querySelectorAll("mark").length).toBe(1);
    expect(view.currentSelection()).toEqual(selected);
    // The next text is painted as it is drawn.
    const next = document.createElement("div");
    new ReaderView(next, BLOCKS);
    expect(next.querySelector(".hljs-keyword")).not.toBeNull();
  });

  it("asks for nothing a text does not hold", async () => {
    const { ReaderView, root, paintOnceLoaded } = await page();
    const code = vi.fn(hljs);
    const math = vi.fn(katex);
    paintOnceLoaded({ code, math });
    new ReaderView(root, [
      { type: "paragraph", content: [{ text: "Words." }] },
      { type: "code", language: null, text: "plain" },
      { type: "code", language: "mermaid", text: "not a diagram" },
    ]);
    expect([code.mock.calls.length, math.mock.calls.length]).toEqual([0, 0]);
  });

  it("stays readable when a library does not load, and asks again with the next text", async () => {
    const { ReaderView, root, paintOnceLoaded } = await page();
    const code = vi.fn(hljs).mockRejectedValueOnce(new Error("offline"));
    paintOnceLoaded({ code, math: katex });
    const view = new ReaderView(root, BLOCKS);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(root.querySelector("code")?.textContent).toBe("def total():\n    return 1");
    view.destroy();
    new ReaderView(root, BLOCKS);
    await vi.waitFor(() => expect(root.querySelector(".hljs-keyword")).not.toBeNull());
  });
});
