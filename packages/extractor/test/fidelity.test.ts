import { readFileSync } from "node:fs";
import { type Block, Block as BlockSchema, type Inline } from "@library/schema";
import { describe, expect, it } from "vitest";
import { codeText, htmlToBlocks, isPixel, pictureAddress } from "../src/blocks";
import { parseDocument } from "../src/dom";
import { isDrawing } from "../src/drawing";
import { extract, feedBlocks } from "../src/index";
import { blocksToMarkdown, markdownToBlocks, tableGrid } from "../src/markdown";

/** What a page's own parts become, through the whole chain and through a feed. */

const URL_ = "https://example.com/post";
const WORDS =
  "Some words that make a paragraph of a real article, long enough for an extractor to keep it.";
const filler = `<p>${WORDS}</p>`.repeat(6);

async function page(body: string): Promise<Block[]> {
  const html = `<html><head><title>A post</title></head><body><article><h1>A post</h1>${filler}${body}${filler}</article></body></html>`;
  const { blocks } = await extract({ html, url: URL_ });
  for (const block of blocks) BlockSchema.parse(block);
  return blocks;
}
const feed = (body: string) => feedBlocks(body, URL_);
const of = <T extends Block["type"]>(blocks: Block[], type: T) =>
  blocks.filter((block): block is Extract<Block, { type: T }> => block.type === type);
const runs = (blocks: Block[]): Exclude<Inline, { math: string }>[] =>
  blocks.flatMap((block) =>
    "content" in block
      ? block.content.flatMap((part) => ("math" in part ? [] : [part]))
      : block.type === "list"
        ? block.items.flatMap(runs)
        : block.type === "quote"
          ? runs(block.blocks)
          : [],
  );
const text = (blocks: Block[]) =>
  runs(blocks)
    .map((run) => run.text)
    .join("");
/** Both ways a text comes in. */
const both = async (body: string) => [await page(body), feed(body)];

/** The processor time this thread has used: a busy machine makes a test wait, not work more. */
const worked = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

function within(ms: number, work: () => unknown): void {
  const start = worked();
  work();
  expect(worked() - start).toBeLessThan(ms);
}

describe("large pages", { timeout: 60_000 }, () => {
  const pre = (inside: string) =>
    parseDocument(`<body><pre>${inside}</pre></body>`).querySelector("pre") as Element;

  it("reads a large code block in a moment", () => {
    const spaces = pre(`a${" ".repeat(1_000_000)}b`);
    const lines = pre(`a${"\n".repeat(1_000_000)}b`);
    within(400, () => expect(codeText(spaces)).toHaveLength(1_000_002));
    within(400, () => expect(codeText(lines)).toHaveLength(1_000_002));
  });

  it.each(["div", "span"])("reads an article in many boxes (%s)", async (box) => {
    for (const word of ["", "x "]) {
      const body = `<${box}>${word}`.repeat(5000) + filler + `</${box}>`.repeat(5000);
      const start = worked();
      const [whole, entry] = await both(body);
      expect(worked() - start).toBeLessThan(4000);
      for (const blocks of [whole, entry] as Block[][])
        expect(text(blocks).split(WORDS).length).toBeGreaterThanOrEqual(7);
    }
  });

  it("reads a page with many links into itself", () => {
    const links = Array.from(
      { length: 20_000 },
      (_, i) => `<a id="n${i}" href="#n${(i * 7) % 20_000}">n</a> `,
    );
    within(3000, () => expect(feed(`<p>${links.join("")}</p>`)).toHaveLength(1));
  });

  it("reads a long paragraph of many pieces", () => {
    within(3000, () => expect(feed(`<p>${"a &amp; ".repeat(100_000)}</p>`)).toHaveLength(1));
    within(3000, () => expect(feed(`<p>${'<i id="x">a</i> '.repeat(20_000)}</p>`)).toHaveLength(1));
  });

  it("judges a drawing of many parts in a moment, and drops one far over the limit", () => {
    const drawing = (parts: number) => {
      const uses = Array.from({ length: parts }, () => '<use href="#dot"></use>').join("");
      return parseDocument(
        `<body><svg width="400" height="300"><defs><circle id="dot" r="2"></circle></defs>${uses}</svg></body>`,
      ).querySelector("svg") as Element;
    };
    const many = drawing(12_000);
    within(400, () => expect(isDrawing(many)).toBe(true));
    expect(isDrawing(drawing(60_000))).toBe(false);
  });
});

describe("code", () => {
  const LISTINGS = {
    Pygments: `<div class="highlight"><table class="highlighttable"><tr><td class="linenos"><div class="linenodiv"><pre><span class="normal">1</span>\n<span class="normal">2</span></pre></div></td><td class="code"><div><pre><code class="language-python">def f():\n    return 1</code></pre></div></td></tr></table></div>`,
    Rouge: `<div class="language-python highlighter-rouge"><div class="highlight"><pre class="highlight"><code><table class="rouge-table"><tbody><tr><td class="rouge-gutter gl"><pre class="lineno">1\n2\n</pre></td><td class="rouge-code"><pre>def f():\n    return 1\n</pre></td></tr></tbody></table></code></pre></div></div>`,
    Chroma: `<div class="highlight"><table class="lntable"><tr><td class="lntd"><pre class="chroma"><code><span class="lnt">1\n</span><span class="lnt">2\n</span></code></pre></td><td class="lntd"><pre class="chroma"><code class="language-python" data-lang="python">def f():\n    return 1\n</code></pre></td></tr></table></div>`,
    "highlight.js": `<pre><code class="hljs language-python"><table class="hljs-ln"><tr><td class="hljs-ln-numbers">1</td><td class="hljs-ln-code">def f():</td></tr><tr><td class="hljs-ln-numbers">2</td><td class="hljs-ln-code">    return 1</td></tr></table></code></pre>`,
  };
  it.each(Object.entries(LISTINGS))("keeps a listing in a table (%s)", async (_, html) => {
    for (const blocks of await both(html)) {
      expect(of(blocks, "code")).toEqual([
        { type: "code", language: "python", text: "def f():\n    return 1" },
      ]);
      expect(of(blocks, "table")).toEqual([]);
    }
  });

  it("keeps SyntaxHighlighter's spaces and line breaks", () => {
    const html = `<div><div class="syntaxhighlighter python"><table><tbody><tr><td class="gutter"><div class="line">1</div><div class="line">2</div></td><td class="code"><div class="container"><div class="line"><code class="keyword">def</code> <code class="plain">f():</code></div><div class="line"><code>    </code><code class="keyword">return</code> <code>1</code></div></div></td></tr></tbody></table></div></div>`;
    expect(of(feed(html), "code")[0]?.text).toBe("def f():\n    return 1");
  });

  it("reads an example that a script would make an editor, without its buttons", async () => {
    const html = `<div class="sandpack"><div><a href="https://codesandbox.io/api/v1/sandboxes/define?x=1"><span>Fork</span></a></div><div class="sp-code-editor"><div class="sp-pristine sp-javascript sp-cm" role="textbox"><pre class="sp-pre-placeholder"><span>const</span> a = 1;</pre></div></div></div>`;
    for (const blocks of await both(html)) {
      expect(of(blocks, "code")).toEqual([{ type: "code", language: "js", text: "const a = 1;" }]);
      expect(JSON.stringify(blocks)).not.toContain("Fork");
    }
  });

  it("reads lines that are elements, and the language from its other places", () => {
    const code = (html: string) => of(feed(html), "code")[0];
    expect(code("<pre><ol><li>one</li><li>two</li></ol></pre>")?.text).toBe("one\ntwo");
    expect(code("<pre><div>one</div><div></div><div>two</div></pre>")?.text).toBe("one\n\ntwo");
    expect(code('<pre class="sourceCode haskell"><code>x</code></pre>')?.language).toBe("haskell");
    expect(code('<pre><code class="hljs rust">x</code></pre>')?.language).toBe("rust");
    expect(code('<pre lang="go">x</pre>')?.language).toBe("go");
    expect(code('<div lang="de"><pre>x</pre></div>')?.language).toBe(null);
  });
});

describe("formulas", () => {
  it("keeps the structure of a formula without a source", async () => {
    const math =
      "<p>So <math><mfrac><mi>a</mi><msup><mi>b</mi><mn>2</mn></msup></mfrac></math> it is, and that is the whole of it.</p>";
    for (const blocks of await both(math))
      expect(JSON.stringify(blocks)).toContain(JSON.stringify({ math: "\\frac{a}{b^2}" }));
  });

  it("drops a fraction's line only where it has none", () => {
    const tex = (thickness: string) =>
      JSON.stringify(
        feed(
          `<p>So <math><mfrac linethickness="${thickness}"><mi>n</mi><mi>k</mi></mfrac></math> it is.</p>`,
        ),
      );
    for (const none of ["0", "0px", "0.0em"]) expect(tex(none), none).toContain("genfrac");
    for (const line of ["0.5pt", ".06em", "thin", "1", ""])
      expect(tex(line), line).toContain("\\\\frac{n}{k}");
  });
});

describe("hidden parts", () => {
  it("leaves out what an element's own style hides", async () => {
    const styles = [
      "display:none",
      "visibility: hidden",
      "opacity:0",
      "max-height:0;overflow:hidden",
      "font-size:0px",
    ];
    for (const style of styles)
      for (const blocks of await both(`<div style="${style}">Words for the inbox</div>`))
        expect(text(blocks)).not.toContain("inbox");
  });

  it("keeps what will fade in, pictures included", () => {
    const shown = feed(
      `<div style="opacity:0;transition:opacity 1s"><p>Seen</p></div><p><img src="/a.png" style="opacity:0"></p>`,
    );
    expect(text(shown)).toContain("Seen");
    expect(of(shown, "image")).toHaveLength(1);
  });

  it("drops a picture that only counts its readers", () => {
    const pixel = (attributes: string) =>
      isPixel(parseDocument(`<body><img ${attributes}></body>`).querySelector("img") as Element);
    for (const attributes of ['width="1"', 'height="0px"', 'style="width:1px;height:1px"'])
      expect(pixel(attributes)).toBe(true);
    for (const attributes of ['width="10"', 'style="width:100%"', 'style="border-width:1px"'])
      expect(pixel(attributes)).toBe(false);
  });
});

describe("pictures", () => {
  const src = (blocks: Block[]) => of(blocks, "image").map((image) => image.src);
  const CASES: [string, string][] = [
    [
      '<img src="thumb.jpg" srcset="a-400.jpg 400w, a-800.jpg 800w, a-1600.jpg 1600w, a-4000.jpg 4000w">',
      "a-1600.jpg",
    ],
    ['<img src="a.jpg" srcset="a.jpg 1x, a2.jpg 2x">', "a2.jpg"],
    [
      '<img src="/placeholder.gif" data-srcset="real-400.jpg 400w, real-800.jpg 800w">',
      "real-800.jpg",
    ],
    ['<img src="/spacer.gif" data-src="/real.jpg">', "real.jpg"],
    ['<img src="/spacer.gif" data-lazy-src="/real.jpg">', "real.jpg"],
    ['<img src="/spacer.gif" data-original="/real.jpg">', "real.jpg"],
    [
      '<picture><source media="(prefers-color-scheme: dark)" srcset="dark.webp"><source srcset="real.webp"><img alt="x"></picture>',
      "real.webp",
    ],
  ];
  it.each(CASES)("keeps the picture that is shown: %s", async (html, name) => {
    for (const blocks of await both(`<figure>${html}</figure>`))
      expect(src(blocks)).toEqual([`https://example.com/${name}`]);
  });

  it("never keeps a `data:` picture's address", async () => {
    for (const blocks of await both('<p><img src="data:image/png;base64,AAAA"></p>'))
      expect(JSON.stringify(blocks)).not.toContain("data:");
    const img = parseDocument('<body><img src="mailto:a@b.example"></body>').querySelector("img");
    expect(pictureAddress(img as Element, URL_)).toBeUndefined();
  });

  it("keeps a size only where the page gives both sides", async () => {
    for (const blocks of await both('<p><img src="/a.png" width="1200" height="800" alt="A"></p>'))
      expect(of(blocks, "image")).toEqual([
        { type: "image", src: "https://example.com/a.png", alt: "A", width: 1200, height: 800 },
      ]);
    expect(of(feed('<img src="/a.png" width="100%" height="800">'), "image")[0]).not.toHaveProperty(
      "height",
    );
  });

  it("reads AMP's pictures and WordPress's captions", async () => {
    const blocks = await page(
      '<div class="wp-caption"><img src="/a.png" width="600" height="400"><p class="wp-caption-text">Under it</p></div><amp-img src="/b.png" width="600" height="400"></amp-img>',
    );
    expect(src(blocks)).toEqual(["https://example.com/a.png", "https://example.com/b.png"]);
    expect(of(blocks, "image")[0]?.caption).toEqual([{ text: "Under it" }]);
  });
});

describe("places in the text", () => {
  const NOTES = `<p id="intro">A claim<sup id="ref1"><a href="#note1">1</a></sup> that needs a note, and <a href="https://example.com/post#more">more of it</a> below.</p><h2 id="more">More</h2><p>${WORDS}</p><p>See <a href="#nowhere">a place that is gone</a>.</p><div class="notes"><p id="note1">The note's own words, which say a little more. <a href="#ref1">↩</a></p></div>`;

  it("joins a note's number and its note, both ways", async () => {
    for (const blocks of await both(NOTES)) {
      const all = runs(blocks);
      const to = (words: string) => all.find((run) => run.text.includes(words))?.to;
      const at = (id: string | undefined) => all.filter((run) => id && run.id === id);
      const number = all.find((run) => run.text === "1");
      expect(at(number?.to)).toHaveLength(1);
      expect(at(number?.to)[0]?.text).toContain("The note's own words");
      expect(at(to("↩"))[0]?.text).toBe("1");
      expect(at(to("more of it"))[0]?.text).toBe("More");
      expect(to("a place that is gone")).toBeUndefined();
      // No run has both, and nothing is a place that no run leads to.
      expect(all.filter((run) => run.to && run.href)).toEqual([]);
      const wanted = new Set(all.map((run) => run.to));
      expect(all.filter((run) => run.id && !wanted.has(run.id))).toEqual([]);
    }
  });

  it("leads from each of a real page's five notes back to its number (#1102)", async () => {
    const dir = new URL("../../../corpus/danluu-bug-blindness/", import.meta.url);
    const html = readFileSync(new URL("source.html", dir), "utf8");
    const { url } = JSON.parse(readFileSync(new URL("meta.json", dir), "utf8"));
    const all = runs((await extract({ html, url })).blocks);
    const back = all.filter((run) => run.text.includes("↩"));
    expect(back).toHaveLength(5);
    for (const run of back) {
      const number = all.find((other) => run.to && other.id === run.to);
      expect(number?.text).toMatch(/\d|\*/);
      expect(all.some((other) => number?.to && other.id === number.to)).toBe(true);
    }
  });

  it("finds the words an empty anchor or a section stands for", () => {
    const blocks = htmlToBlocks(
      parseDocument(
        `<html><body><p><a href="#a">a</a> <a href="#b">b</a></p><a name="a"></a><h2>First</h2><section id="b"><p>Second</p></section></body></html>`,
      ).body,
      { baseUrl: URL_ },
    );
    const all = runs(blocks);
    expect(all.filter((run) => run.id).map((run) => [run.text, run.id])).toEqual([
      ["First", "a"],
      ["Second", "b"],
    ]);
  });

  it("keeps a whole address whose place is not in the text", () => {
    expect(runs(feed('<p><a href="https://example.com/post#gone">there</a></p>'))).toEqual([
      { text: "there", href: "https://example.com/post#gone" },
    ]);
  });
});

describe("rules, tasks and tables", () => {
  it("keeps a break between two parts, and none at an edge", async () => {
    const kinds = feed("<hr><p>One</p><hr><hr><p>Two</p><hr>").map((block) => block.type);
    expect(kinds).toEqual(["paragraph", "rule", "paragraph"]);
    expect(of(await page("<hr>"), "rule")).toHaveLength(1);
  });

  it("says which task is done", async () => {
    const list =
      '<ul><li><input type="checkbox" checked disabled> done task</li><li><input type="checkbox"> open task</li></ul>';
    for (const blocks of await both(list)) {
      expect(text(blocks).replace(/\s+/g, " ")).toMatch(/☑ done task ?☐ open task/);
    }
  });

  it("keeps a cell over two columns or rows", async () => {
    const table = `<table><thead><tr><th>Name</th><th colspan="2">Dimensions</th></tr></thead><tbody><tr><td rowspan="2">Box</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></tbody></table>`;
    for (const blocks of await both(table)) {
      const rows = of(blocks, "table")[0]?.rows ?? [];
      expect(rows[0]?.cells[1]).toMatchObject({ colspan: 2 });
      expect(rows[1]?.cells[0]).toMatchObject({ rowspan: 2 });
      expect(tableGrid(rows).map((row) => row.length)).toEqual([3, 3, 3]);
      expect(blocksToMarkdown([{ type: "table", rows }])).toBe(
        "| Name | Dimensions |  |\n|---|---|---|\n| Box | 1 | 2 |\n|  | 3 | 4 |\n",
      );
    }
  });
});

describe("Markdown that is kept", () => {
  const blocks: Block[] = [
    {
      type: "paragraph",
      content: [
        { text: "See the " },
        { text: "specification [2]", href: "https://example.com/spec_(new)", marks: ["bold"] },
        { text: "." },
      ],
    },
    { type: "rule" },
    {
      type: "image",
      src: "https://example.com/a b.png",
      alt: "A [chart]",
      caption: [{ text: "Sales" }],
    },
    { type: "video", src: "https://www.youtube.com/watch?v=aaaaaaaaaaa" },
    { type: "audio", src: "https://example.com/a.mp3", title: "Episode 1" },
    { type: "embed", url: "https://open.spotify.com/x", title: "A song" },
    { type: "image", src: "data:image/svg+xml;base64,AA", alt: "A drawing" },
  ];

  it("holds links, pictures and the way to what plays, and reads back", () => {
    const markdown = blocksToMarkdown(blocks, { links: true, media: true });
    expect(markdown).toContain("[Episode 1](https://example.com/a.mp3)");
    expect(markdown).toContain("[A song](https://open.spotify.com/x)");
    expect(markdown).not.toContain("data:");
    const back = markdownToBlocks(markdown);
    expect(runs(back).flatMap((run) => run.href ?? [])).toEqual([
      "https://example.com/spec_(new)",
      "https://www.youtube.com/watch?v=aaaaaaaaaaa",
      "https://example.com/a.mp3",
      "https://open.spotify.com/x",
    ]);
    expect(back.map((block) => block.type)).toContain("rule");
    expect(of(back, "image")).toEqual([
      { type: "image", src: "https://example.com/a%20b.png", alt: "A [chart]" },
    ]);
  });

  it("leaves them out for the corpus", () => {
    expect(blocksToMarkdown(blocks)).toBe("See the **specification [2]**.\n\n---\n\nSales\n");
  });
});
