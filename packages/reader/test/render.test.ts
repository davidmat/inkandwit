import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { markdownToBlocks } from "@library/extractor";
import type { Block } from "@library/schema";
import { describe, expect, it, vi } from "vitest";
import { contentText } from "../src/index";
import { describedText } from "../src/text";
import { ALL_BLOCKS, CODE } from "./fixtures";
import { leafModelText, leaves, mount } from "./helpers";

/** Every leaf shows exactly its slice of the text model, in order, without overlaps. */
function expectLeavesMatchModel(blocks: Block[]) {
  const view = mount(blocks);
  const text = contentText(blocks);
  expect(view.text).toBe(text);
  let covered = 0;
  let previousEnd = 0;
  for (const leaf of leaves(view.root)) {
    const start = Number(leaf.dataset.o);
    const shown = leafModelText(leaf, text);
    expect(start).toBeGreaterThanOrEqual(previousEnd);
    expect(shown).toBe(text.slice(start, start + shown.length));
    if (leaf.dataset.l !== undefined) expect(leaf.title).toBe(shown); // math atoms: their LaTeX
    covered += shown.length;
    previousEnd = start + shown.length;
  }
  // Everything else in the model is a separator.
  const separators = text.length - covered;
  expect(separators).toBeGreaterThanOrEqual(0);
  expect(previousEnd).toBeLessThanOrEqual(text.length);
  return view;
}

describe("reading view", () => {
  it("renders every block type", () => {
    const { root } = expectLeavesMatchModel(ALL_BLOCKS);
    expect(root.querySelector("h2")?.textContent).toBe("A heading");
    expect(root.querySelector("p strong")?.textContent).toBe("bold");
    const link = root.querySelector("a") as HTMLAnchorElement;
    expect(link.href).toBe("https://example.com/");
    expect(link.querySelector("code")?.textContent).toBe("linked code");
    expect(root.querySelector("p br")).not.toBeNull();
    expect(root.querySelectorAll(".reader-math .katex")).toHaveLength(1);
    expect(root.querySelector(".reader-math-block .katex-display")).not.toBeNull();
    const ol = root.querySelector("ol") as HTMLOListElement;
    expect(ol.start).toBe(3);
    expect(ol.querySelectorAll(":scope > li")).toHaveLength(2);
    expect(ol.querySelector("ul li")?.textContent).toBe("Nested");
    expect(root.querySelector("blockquote")?.textContent).toBe("A quoted line.");
    const images = root.querySelectorAll("img");
    expect([...images].map((img) => img.alt)).toEqual(["A picture", "No caption"]);
    expect(root.querySelector("figure.reader-image figcaption")?.textContent).toBe("Its caption");
    expect([...root.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["Name", "Value"]);
    expect([...root.querySelectorAll("td")].map((td) => td.textContent)).toEqual(["x", "42"]);
    expect(root.querySelectorAll("pre")).toHaveLength(2);
  });

  it("draws a break between two parts, which has no text", () => {
    const say = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
    const { root } = expectLeavesMatchModel([say("One"), { type: "rule" }, say("Two")]);
    expect(root.querySelector("p + hr + p")?.textContent).toBe("Two");
  });

  it("sets a cell over the columns and rows it stands over", () => {
    const cell = (text: string, over = {}) => ({ header: false, content: [{ text }], ...over });
    const { root } = expectLeavesMatchModel([
      {
        type: "table",
        rows: [
          { cells: [cell("A"), cell("B", { colspan: 2 })] },
          { cells: [cell("C", { rowspan: 2 }), cell("1"), cell("2")] },
          { cells: [cell("3"), cell("4")] },
        ],
      },
    ]);
    const cells = [...root.querySelectorAll("td")];
    expect(cells.map((td) => [td.colSpan, td.rowSpan])).toEqual([
      [1, 1],
      [2, 1],
      [1, 2],
      [1, 1],
      [1, 1],
      [1, 1],
      [1, 1],
    ]);
  });

  it("gives each block the direction of its own words, and code and math none but its own", () => {
    const say = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
    const { root } = expectLeavesMatchModel([
      say("שלום עולם."),
      { type: "quote", blocks: [say("… مرحبا بالعالم")] },
      { type: "quote", blocks: [say("Hello, שלום")] },
      { type: "list", ordered: false, items: [[say("مرحبا")], [say("Hello")]] },
      { type: "code", language: "js", text: "let a = 1;" },
      { type: "math", latex: "a" },
    ]);
    expect(root.querySelector("p")?.dir).toBe("auto");
    expect([...root.querySelectorAll("blockquote")].map((el) => el.dir)).toEqual(["rtl", "ltr"]);
    expect(root.querySelector("ul")?.dir).toBe("rtl");
    expect(root.querySelector<HTMLElement>(".reader-code")?.dir).toBe("ltr");
    expect(root.querySelector<HTMLElement>(".reader-math-block")?.dir).toBe("ltr");
  });

  it("gives a picture's description to a screen reader where its alt text is empty, and shows it nowhere", () => {
    const picture = (alt: string, description?: string): Block => ({
      type: "image",
      src: "https://example.com/chart.png",
      alt,
      caption: [{ text: "Figure 3" }],
      ...(description ? { description } : {}),
    });
    const { root } = expectLeavesMatchModel([
      picture("", "A falling line."),
      picture(" ", "A falling line."),
      picture("A chart", "A falling line."),
      picture(""),
    ]);
    const alts = [...root.querySelectorAll("img")].map((img) => img.alt);
    expect(alts).toEqual(["A falling line.", "A falling line.", "A chart", ""]);
    expect(root.textContent).not.toContain("falling");
  });

  it("writes a picture's description after its caption in the text that is read, not in the text model", () => {
    const image: Block = { type: "image", src: "https://a/1.png", alt: "", description: "Birds." };
    const blocks: Block[] = [
      { type: "quote", blocks: [{ ...image, caption: [{ text: "Figure 1" }] }] },
      { type: "list", ordered: false, items: [[image]] },
      { type: "paragraph", content: [{ text: "After." }] },
    ];
    expect(describedText(blocks)).toBe("Figure 1\n[Picture: Birds.]\n[Picture: Birds.]\nAfter.");
    expect(contentText(blocks)).toBe("Figure 1\n\nAfter.");
  });

  it("syntax-highlights code and keeps its text exactly", () => {
    const { root } = mount(ALL_BLOCKS);
    const [js, plain] = [...root.querySelectorAll("pre code")] as HTMLElement[];
    expect(js?.textContent).toBe(CODE);
    expect(js?.querySelector(".hljs-keyword")?.textContent).toBe("function");
    expect(js?.querySelector(".hljs-string")).not.toBeNull();
    expect(js?.className).toContain("language-js");
    expect(plain?.textContent).toBe("plain text\n  indented");
    expect(plain?.children).toHaveLength(0);
  });

  it("makes code blocks horizontally scrollable", () => {
    const { root } = mount(ALL_BLOCKS);
    for (const pre of root.querySelectorAll("pre")) {
      expect(pre.style.overflowX).toBe("auto");
      expect(pre.style.whiteSpace).toBe("pre");
      expect(pre.tabIndex).toBe(0);
    }
  });

  it("copies a code block's exact text", async () => {
    const copy = vi.fn(async () => {});
    const { root } = mount(ALL_BLOCKS, { copy });
    const button = root.querySelector<HTMLButtonElement>(".reader-copy") as HTMLButtonElement;
    expect(button.getAttribute("aria-label")).toBe("Copy js code");
    button.click();
    await vi.waitFor(() => expect(button.textContent).toBe("Copied"));
    expect(copy).toHaveBeenCalledWith(CODE);
  });
});

describe("math limits (#252)", () => {
  const shown = (latex: string) =>
    mount([{ type: "math", latex }]).root.querySelector(".reader-math-block") as HTMLElement;

  it("draws an oversized rule no larger than the limit", () => {
    const math = shown("\\rule{1000em}{1000em}");
    const drawn = math.querySelector(".katex-html")?.innerHTML ?? "";
    expect(drawn).toContain("border-top-width: 20em");
    expect(drawn).not.toContain("1000em");
  });

  it("stops a macro that expands without end, quickly", () => {
    const start = performance.now();
    const math = shown("\\def\\a{\\a\\a}\\a");
    expect(math.querySelector(".katex-error")).not.toBeNull();
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("still draws a long real formula", () => {
    const terms = Array.from({ length: 120 }, (_, i) => `\\frac{x_{${i}}^2}{${i + 1}}`).join(" + ");
    const math = shown(`\\sum_{k=0}^{n} a_k = ${terms}`);
    expect(math.querySelector(".katex-error")).toBeNull();
    expect(math.querySelector(".katex-display")).not.toBeNull();
  });
});

// One test per page: each renders a whole page (highlighting and math included) in jsdom.
describe("corpus pages", () => {
  const corpus = join(process.cwd(), "../../corpus");
  const pages = readdirSync(corpus).filter((name) => statSync(join(corpus, name)).isDirectory());

  it("include at least 40 pages", () => {
    expect(pages.length).toBeGreaterThanOrEqual(40);
  });

  // The longest pages (awesome lists, reference docs) take several seconds to render in jsdom.
  it.each(pages)(
    "%s: rendered text maps to its text model",
    (slug) => {
      const blocks = markdownToBlocks(readFileSync(join(corpus, slug, "expected.md"), "utf8"));
      expectLeavesMatchModel(blocks);
    },
    30_000,
  );
});

describe("links and code labels from saved pages", () => {
  it("renders only http, https and mailto links; other schemes become plain text", () => {
    const view = mount([
      {
        type: "paragraph",
        content: [
          { text: "safe", href: "https://example.com/" },
          { text: " mail", href: "mailto:a@example.com" },
          { text: " bad", href: "JavaScript:alert(1)" },
          { text: " data", href: "data:text/html,<script>alert(1)</script>" },
          { text: " relative", href: "/somewhere" },
        ],
      },
    ]);
    const hrefs = Array.from(view.root.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["https://example.com/", "mailto:a@example.com"]);
    expect(view.root.textContent).toContain("bad");
  });

  it("loads pictures from the web, inline pictures and the API's own paths only (#250)", () => {
    const srcs = [
      "https://example.com/a.png",
      "/items/i1/assets/cover.png",
      "data:image/png;base64,AAAA",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "//evil.example/x.png",
      "/\\evil.example/x.png",
      "/\t/evil.example/x.png",
      "/\n/evil.example/x.png",
      "mailto:a@example.com",
    ];
    const view = mount(srcs.map((src) => ({ type: "image" as const, src, alt: "" })));
    const loaded = Array.from(view.root.querySelectorAll("img")).map((img) =>
      img.getAttribute("src"),
    );
    expect(loaded.filter(Boolean)).toEqual(srcs.slice(0, 3));
  });

  it("renders a code block whose language label has a space", () => {
    const view = mount([{ type: "code", language: "shell script", text: "echo hi" }]);
    const code = view.root.querySelector("code") as HTMLElement;
    expect(code.dataset.language).toBe("shell script");
    expect(code.textContent).toContain("echo hi");
  });
});
