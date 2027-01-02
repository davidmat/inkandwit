/**
 * The extraction chain from docs/architecture.md: a site-specific extractor, then Defuddle, then
 * Readability when the result is thin, then model repair when both generic extractors fail the
 * quality check. Each test uses a page built so that a particular stage is the first to succeed,
 * and checks the trace to prove the earlier stages ran first and the later ones did not.
 */
import { readFileSync } from "node:fs";
import { type Block, inlineText } from "@library/schema";
import { describe, expect, it, vi } from "vitest";
import * as dom from "../src/dom";
import {
  DEFUDDLE_VERSION,
  extract,
  READABILITY_VERSION,
  REPAIR_INPUT_LIMIT,
  STAGES,
} from "../src/index";
import { authorName } from "../src/title";

const paragraphs = (n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<p>Paragraph ${i} explains how the library stores every saved article, keeps its snapshot and indexes the canonical text for search.</p>`,
  ).join("");
const page = (body: string, title = "Saving articles") =>
  `<html lang="en"><head><title>${title}</title></head><body>${body}</body></html>`;

// Recorded output of the `repair` workload for the link-list page below.
const recordedRepair = readFileSync(
  new URL("./fixtures/repair-link-list.md", import.meta.url),
  "utf8",
);

/** A page of links alone, which neither generic extractor takes for an article. */
const linkList = `<nav><ul>${Array.from(
  { length: 10 },
  (_, i) => `<li><a href="/x${i}">Link item number ${i} about various topics</a></li>`,
).join("")}</ul></nav>`;

const outcomes = (trace: { stage: string; outcome: string }[]) =>
  trace.map((t) => `${t.stage}:${t.outcome}`);

describe("extraction chain", () => {
  it("runs the stages in the documented order", () => {
    expect(STAGES).toEqual(["site", "defuddle", "readability", "repair"]);
  });

  it("1. uses a site-specific extractor when one matches, and stops there", async () => {
    const repair = vi.fn();
    const html = page(
      `<h1 id="firstHeading">Bloom filter</h1><div id="mw-content-text"><div class="mw-parser-output">${paragraphs(6)}</div></div>`,
      "Bloom filter - Wikipedia",
    );
    const result = await extract({
      html,
      url: "https://en.wikipedia.org/wiki/Bloom_filter",
      repair,
    });
    expect(result.extractor).toEqual({ name: "site-wikipedia", version: "2" });
    expect(outcomes(result.trace)).toEqual(["site:accepted"]);
    expect(repair).not.toHaveBeenCalled();
  });

  it("2. uses Defuddle when no site extractor matches", async () => {
    const repair = vi.fn();
    const html = page(
      `<nav><a href="/">Home</a> <a href="/about">About</a></nav><article><h1>Saving articles</h1>${paragraphs(6)}</article><footer>© Example</footer>`,
    );
    const result = await extract({ html, url: "https://example.com/saving", repair });
    expect(result.extractor).toEqual({ name: "defuddle", version: DEFUDDLE_VERSION });
    expect(outcomes(result.trace)).toEqual(["site:no-match", "defuddle:accepted"]);
    expect(result.blocks[0]).toMatchObject({ type: "heading", level: 1 });
    expect(
      result.blocks.some(
        (b) => b.type === "paragraph" && inlineText(b.content).includes("Paragraph 5"),
      ),
    ).toBe(true);
    expect(JSON.stringify(result.blocks)).not.toContain("About");
    expect(repair).not.toHaveBeenCalled();
  });

  it("3. falls back to Readability when Defuddle's result is thin", async () => {
    // Defuddle discards a container classed as a sidebar; Readability scores its paragraphs.
    const repair = vi.fn();
    const html = page(`<div class="sidebar">${paragraphs(8)}</div>`);
    const result = await extract({ html, url: "https://example.com/sidebar", repair });
    expect(result.extractor).toEqual({ name: "readability", version: READABILITY_VERSION });
    expect(outcomes(result.trace)).toEqual([
      "site:no-match",
      "defuddle:thin",
      "readability:accepted",
    ]);
    expect(repair).not.toHaveBeenCalled();
  });

  it("4. asks the model to repair the page when both generic extractors are thin", async () => {
    const html = page(linkList, "Reading list");
    const repair = vi.fn(async (_input: { html: string; url: string }) => recordedRepair);
    const result = await extract({ html, url: "https://example.com/links", repair });
    expect(outcomes(result.trace)).toEqual([
      "site:no-match",
      "defuddle:thin",
      "readability:thin",
      "repair:accepted",
    ]);
    expect(result.extractor).toEqual({ name: "model-repair", version: "1" });
    expect(repair).toHaveBeenCalledOnce();
    expect(repair.mock.calls[0]?.[0]).toMatchObject({ url: "https://example.com/links" });
    expect(result.blocks).toContainEqual(expect.objectContaining({ type: "list", ordered: false }));
  });

  it("keeps the best thin result when repair is unavailable", async () => {
    const html = page(`<nav><ul><li><a href="/a">Only a link</a></li></ul></nav>`);
    const result = await extract({ html, url: "https://example.com/empty" });
    expect(outcomes(result.trace)).toEqual([
      "site:no-match",
      "defuddle:thin",
      "readability:thin",
      "repair:skipped",
    ]);
  });

  it("records a failed repair and still returns a result", async () => {
    const html = page(linkList);
    const result = await extract({
      html,
      url: "https://example.com/empty",
      repair: async () => {
        throw new Error("gateway unavailable");
      },
    });
    expect(result.trace.at(-1)).toMatchObject({ stage: "repair", outcome: "failed" });
  });
});

describe("extractor versions", () => {
  // The stored extractor version must name the library that produced the content.
  const installed = (name: string) =>
    (
      JSON.parse(
        readFileSync(new URL(`../node_modules/${name}/package.json`, import.meta.url), "utf8"),
      ) as {
        version: string;
      }
    ).version;

  it("match the installed packages", () => {
    expect(DEFUDDLE_VERSION).toBe(installed("defuddle"));
    expect(READABILITY_VERSION).toBe(installed("@mozilla/readability"));
  });
});

describe("what is no page (#1077)", () => {
  const url = "https://arxiv.org/pdf/1706.03762";
  it("reads nothing from a file's bytes and asks no model", async () => {
    const repair = vi.fn(async () => "# Made up");
    const png = new TextDecoder("latin1").decode(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]),
    );
    for (const html of ["%PDF-1.5\n1 0 obj\n<< /Length 3 >>", png]) {
      const result = await extract({ html, url, repair });
      expect(result).toMatchObject({ blocks: [], title: null, quality: 0 });
    }
    expect(repair).not.toHaveBeenCalled();
  });

  it("reads a page that has no <html> element, and throws on nothing", async () => {
    const words = "A paragraph of a page somebody wrote by hand, with no element around it. ";
    const html = `<h1>By hand</h1>${`<p>${words.repeat(4)}</p>`.repeat(4)}`;
    const result = await extract({ html, url });
    expect(result.blocks.filter((block) => block.type === "paragraph")).toHaveLength(4);
    for (const nothing of ["", "{}", "only words"])
      await expect(extract({ html: nothing, url })).resolves.toBeDefined();
  });
});

const url = "https://example.com/post";
const text = (blocks: Block[]) => JSON.stringify(blocks);
const lists = (blocks: Block[]) =>
  blocks.flatMap((block) =>
    block.type === "list"
      ? [
          block.items.map((item) =>
            item.map((b) => (b.type === "paragraph" ? inlineText(b.content) : "")).join(),
          ),
        ]
      : [],
  );
const article = (...parts: string[]) =>
  page(`<article><h1>Saving articles</h1>${parts.join("")}</article>`);

describe("what the author wrote stays (#1088)", () => {
  const fruit =
    "<ul><li>Apples</li><li>Pears</li><li>Plums</li><li>Cherries</li><li>Figs</li></ul>";

  it("keeps a short list near the start or the end", async () => {
    const early = await extract({ html: article(paragraphs(3), fruit, paragraphs(3)), url });
    expect(lists(early.blocks)).toEqual([["Apples", "Pears", "Plums", "Cherries", "Figs"]]);
    expect(early.blocks[4]?.type).toBe("list");
    const numbered = await extract({
      html: article(paragraphs(3), "<ol><li>five</li><li>four</li></ol>", paragraphs(3)),
      url,
    });
    expect(lists(numbered.blocks)).toEqual([["five", "four"]]);
    const late = await extract({ html: article(paragraphs(6), fruit), url });
    expect(late.blocks.at(-1)?.type).toBe("list");
  });

  it("still leaves out a byline's list and a list of links", async () => {
    const byline = "<ul><li>Ben Johnson</li><li>@benbjohnson</li></ul>";
    const links = '<ul><li><a href="/tag/go">Go</a></li><li><a href="/tag/sql">SQL</a></li></ul>';
    for (const html of [
      article(paragraphs(1), byline, paragraphs(6)),
      article(paragraphs(6), byline),
      article(paragraphs(6), links),
    ])
      expect(lists((await extract({ html, url })).blocks)).toEqual([]);
  });

  it("keeps further reading written in sentences, and no list of related pages", async () => {
    const section = (heading: string, body: string) =>
      `<section><h2>${heading}</h2>${body}</section>`;
    const written =
      '<p>The tech blog of <a href="/n">Netflix</a> has a lot about keeping many services up at once.</p>';
    const related =
      '<ul><li><a href="/a">Another post of ours</a></li><li><a href="/b">One more post</a></li></ul>';
    const kept = await extract({
      html: article(paragraphs(8), section("Further reading", written)),
      url,
    });
    expect(text(kept.blocks)).toContain("Further reading");
    expect(text(kept.blocks)).toContain("keeping many services up");
    for (const [heading, body] of [
      ["Further reading", related],
      [
        "About the author",
        "<p>Jo writes about databases and lives in a small town near the sea.</p>",
      ],
    ] as const) {
      const { blocks } = await extract({
        html: article(paragraphs(8), section(heading, body)),
        url,
      });
      expect(text(blocks)).not.toContain(heading);
    }
  });

  it("keeps who a quotation is by as its last paragraph", async () => {
    const quote =
      "<blockquote><p>Simplicity is prerequisite for reliability.</p><footer>— <cite>Edsger Dijkstra</cite></footer></blockquote>";
    const { blocks } = await extract({ html: article(paragraphs(3), quote, paragraphs(3)), url });
    const found = blocks.find((block) => block.type === "quote");
    expect(found?.type === "quote" && found.blocks.length).toBe(2);
    expect(text([found as Block])).toContain("Edsger Dijkstra");
  });
});

describe("a title is the article's own (#1089)", () => {
  const titled = (title: string, body: string, head = "") =>
    `<html><head><title>${title}</title>${head}</head><body>${body}</body></html>`;

  it("takes the heading the page shows, and not the site's", async () => {
    const blog = await extract({
      html: titled(
        "On saving – The Example Blog",
        `<header><h1>The Example Blog</h1></header><article><h2>On saving</h2>${paragraphs(6)}</article>`,
      ),
      url,
    });
    expect(blog.title).toBe("On saving");
    expect(text(blog.blocks)).not.toContain("The Example Blog");
    const docs = await extract({
      html: titled(
        "Models | Django documentation | Django",
        `<main><h1>Models¶</h1>${paragraphs(6)}</main>`,
      ),
      url,
    });
    expect(docs.title).toBe("Models");
  });

  it("leaves the site's name out of a title no heading shows, on one line", async () => {
    const { title, blocks } = await extract({
      html: titled(
        "Saving\n  pages: a guide | Example",
        `<article>${paragraphs(6)}</article>`,
        '<meta property="og:site_name" content="Example">',
      ),
      url,
    });
    expect(title).toBe("Saving pages: a guide");
    expect(blocks[0]).toEqual({ type: "heading", level: 1, content: [{ text: title }] });
  });

  it("adds no heading the article opens with already", async () => {
    const { title, blocks } = await extract({
      html: titled(
        "What is Ownership? - The Rust Programming Language",
        `<main><h2>What Is Ownership?</h2>${paragraphs(6)}</main>`,
      ),
      url,
    });
    expect(title).toBe("What Is Ownership?");
    expect(blocks.filter((block) => block.type === "heading")).toHaveLength(1);
  });

  it("leaves the date out of an author's name", () => {
    expect(authorName("Robert Griesemer and Ian Lance Taylor 22 March 2022")).toBe(
      "Robert Griesemer and Ian Lance Taylor",
    );
    expect(authorName("Ada Lovelace, March 3rd, 1843")).toBe("Ada Lovelace");
    expect(authorName("May April")).toBe("May April");
    expect(authorName("22 March 2022")).toBeNull();
  });
});

describe("one reading of a page (#1090, #1094)", () => {
  it("parses the page once and writes nothing to the log", async () => {
    const html = article(paragraphs(6), "<pre><code>a = 1</code></pre>");
    const parsed = vi.spyOn(dom, "parseDocument");
    const written = (["log", "info", "warn", "error"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    );
    const { extractor } = await extract({ html, url });
    expect(extractor.name).toBe("defuddle");
    expect(parsed.mock.calls.filter(([given]) => given === html)).toHaveLength(1);
    for (const spy of written) expect(spy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("reads a page's addresses against its <base>", async () => {
    const html = page(
      `<article><h1>Saving articles</h1>${paragraphs(6)}<p>See <a href="next.html">the next part of this long story</a>.</p></article>`,
    ).replace("<title>", '<base href="https://cdn.example.com/book/"><title>');
    expect(text((await extract({ html, url })).blocks)).toContain(
      "https://cdn.example.com/book/next.html",
    );
  });
});

describe("an article in the page's data (#1093)", () => {
  const body = Array.from(
    { length: 6 },
    (_, i) => `Paragraph number ${i} tells how the library keeps a page and why it stays readable.`,
  );
  const withData = (shown: string) =>
    page(shown).replace(
      "</head>",
      `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "NewsArticle", headline: "Saving articles", articleBody: body.join("\n\n") })}</script></head>`,
    );

  it("gives each of its paragraphs a block, and says where the text came from", async () => {
    const { blocks, trace } = await extract({
      html: withData("<article><h1>Saving articles</h1><p>Only a teaser is here.</p></article>"),
      url,
    });
    expect(blocks.map((block) => block.type)).toEqual(["heading", ...body.map(() => "paragraph")]);
    expect(trace.at(-1)).toMatchObject({ stage: "defuddle", source: "data" });
  });

  it("is not used when the page shows the text", async () => {
    const shown = body.map((words) => `<p>${words}</p>`).join("");
    const { trace } = await extract({
      html: withData(`<article><h1>Saving articles</h1>${shown}</article>`),
      url,
    });
    expect(trace.at(-1)).not.toHaveProperty("source");
  });
});

describe("model repair (#1091)", () => {
  it("is not asked for a short page, which keeps its own text", async () => {
    const repair = vi.fn(async () => "# Made up");
    const html = page(
      '<h1>A short note</h1><p>Shipping is a feature. A really important feature.</p><img src="/a.png" alt="A ship">',
      "A short note",
    );
    const { extractor, blocks } = await extract({ html, url, repair });
    expect(repair).not.toHaveBeenCalled();
    expect(extractor.name).not.toBe("model-repair");
    expect(text(blocks)).toContain("really important");
  });

  it("is not asked for a page the model would be given only the beginning of", async () => {
    const repair = vi.fn(async () => "# Made up");
    // Long by its addresses, which cost the other extractors little to read.
    const long = linkList.replaceAll('href="', `href="/${"a".repeat(REPAIR_INPUT_LIMIT / 10)}`);
    await extract({ html: page(long), url, repair });
    expect(repair).not.toHaveBeenCalled();
  });

  it("is refused when its words are not the page's", async () => {
    const apology =
      "I notice that the HTML you have provided does not contain any article content. The page appears to be a list of links, without the text of an article that could be converted. ".repeat(
        2,
      );
    const { extractor, trace, blocks } = await extract({
      html: page(linkList),
      url,
      repair: async () => apology,
    });
    expect(trace.at(-1)).toMatchObject({ stage: "repair", outcome: "failed" });
    expect(extractor.name).not.toBe("model-repair");
    expect(text(blocks)).not.toContain("I notice");
  });

  it("has whole addresses for its links and pictures", async () => {
    const items = Array.from(
      { length: 10 },
      (_, i) => `- [Link item number ${i} about various topics](/x${i})`,
    );
    const { extractor, blocks } = await extract({
      html: page(linkList),
      url,
      repair: async () => `${items.join("\n")}\n\n![A chart](img/chart.png)`,
    });
    expect(extractor.name).toBe("model-repair");
    expect(text(blocks)).toContain("https://example.com/x3");
    expect(text(blocks)).toContain("https://example.com/img/chart.png");
  });
});
