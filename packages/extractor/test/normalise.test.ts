/**
 * Page clean-up that runs before the generic extractors (src/dom.ts), code block text
 * (src/blocks.ts) and the MathML-to-LaTeX conversion (src/mathml.ts). The corpus covers these
 * on real pages; these tests pin each rule on a small page.
 */
import { describe, expect, it } from "vitest";
import { codeLanguage, codeText, htmlToBlocks, srcset } from "../src/blocks";
import { parseDocument, prepareForExtraction } from "../src/dom";
import { mathmlToLatex } from "../src/mathml";

const prepared = (body: string) => {
  const document = parseDocument(`<html><body>${body}</body></html>`);
  prepareForExtraction(document);
  return document;
};

describe("code block text", () => {
  it("drops trailing spaces and Twoslash query lines", () => {
    const document = parseDocument(
      `<pre class="twoslash"><code><div class="line">let x = 1;   </div><div class="meta-line">let x: number</div><div class="line">x = 2;</div></code></pre>`,
    );
    expect(codeText(document.querySelector("pre") as Element)).toBe("let x = 1;\nx = 2;");
  });

  it("keeps blank lines from the page's own line breaks", () => {
    const document = parseDocument("<pre><code>a\n\n\nb\n</code></pre>");
    expect(codeText(document.querySelector("pre") as Element)).toBe("a\n\n\nb");
  });

  it("reads a newline between inline elements as a space, and a <br> as a line break", () => {
    const document = parseDocument(
      '<html><body><p><br>runs <code>nginx</code>\n<a href="/h">Docker Hub</a> image<br>next</p></body></html>',
    );
    expect(htmlToBlocks(document.body)).toEqual([
      {
        type: "paragraph",
        content: [
          { text: "runs " },
          { text: "nginx", marks: ["code"] },
          { text: " Docker Hub image" },
          { text: "\n" },
          { text: "next" },
        ],
      },
    ]);
  });

  it("reads the language from GitHub's grammar class without the dialect", () => {
    const document = parseDocument(
      `<div class="highlight highlight-text-html-basic"><pre>&lt;p&gt;</pre></div>`,
    );
    expect(codeLanguage(document.querySelector("pre") as Element)).toBe("html");
  });
});

describe("links", () => {
  it("keeps http, https and mailto links and drops script and data links in any case", () => {
    const document = parseDocument(
      `<html><body><p><a href="/a">rel</a> <a href="mailto:x@example.com">mail</a> <a href="JavaScript:alert(1)">js</a> <a href=" javascript:alert(1)">js2</a> <a href="data:text/html,x">data</a></p></body></html>`,
    );
    const blocks = htmlToBlocks(document.body, { baseUrl: "https://example.com/page" });
    const hrefs = JSON.stringify(blocks).match(/"href":"[^"]*"/g);
    expect(hrefs).toEqual(['"href":"https://example.com/a"', '"href":"mailto:x@example.com"']);
  });
});

describe("page clean-up", () => {
  it("drops ad slot labels and figures that only hold a player, and keeps text figures", () => {
    const text =
      "A quoted exchange between two players, long enough to be the figure's content. ".repeat(3);
    const document = prepared(
      `<h1>The episode</h1>
       <script type="application/ld+json">{"@type":"VideoObject","name":"The episode"}</script>
       <div><p>Advertisement</p><a href="#after">SKIP ADVERTISEMENT</a></div>
       <figure id="video"><span>Video</span><nyt-betamax><span>The episode</span></nyt-betamax><figcaption>Summary</figcaption></figure>
       <figure id="audio"><div class="nytd-player-container"><button aria-label="Play Audio"></button><span>Listen · 64 min</span></div></figure>
       <figure id="quote"><div class="player-stats"><p>${text}</p></div></figure>
       <figure id="card"><div class="playerCard">Top scorer</div><figcaption>The season</figcaption></figure>`,
    );
    expect(document.body.textContent).not.toMatch(/advertisement/i);
    expect(document.querySelector("#video")).toBeNull();
    expect(document.querySelector("#audio")).toBeNull();
    expect(document.querySelector("#quote")).not.toBeNull();
    // A class that merely contains "player" is not a media player.
    expect(document.querySelector("#card")?.textContent).toContain("The season");
  });

  it("keeps a clip and its caption in an article that is not the clip's page", () => {
    const document = prepared(
      `<h1>Testing the new rocket</h1>
       <script type="application/ld+json">{"@type":"VideoObject","name":"Footage of the 2024 test flight"}</script>
       <figure id="clip"><video src="flight.mp4"></video><figcaption>Footage of the 2024 test flight</figcaption></figure>`,
    );
    expect(document.querySelector("#clip figcaption")?.textContent).toBe(
      "Footage of the 2024 test flight",
    );
  });

  it("removes hidden copies of a code block", () => {
    const document = prepared(`<pre hidden>copy</pre><pre><code>shown</code></pre>`);
    expect(Array.from(document.querySelectorAll("pre")).map((pre) => pre.textContent)).toEqual([
      "shown",
    ]);
  });

  it("turns Ace editor lines into one code block without the line numbers", () => {
    const document = prepared(
      `<pre><code class="ace_editor"><div class="ace_gutter">12</div><div class="ace_text-layer"><div class="ace_line">fn main() {</div><div class="ace_line">}</div></div></code></pre>`,
    );
    expect(document.querySelector("pre code")?.textContent).toBe("fn main() {\n}");
  });

  it("sets a bare <code> in a <figure> as a code block", () => {
    const document = prepared(`<figure data-lang="rust"><code>let x;\nx = 1;</code></figure>`);
    expect(document.querySelector("figure > pre > code")?.textContent).toBe("let x;\nx = 1;");
  });

  it("keeps a heading's words when they link to the heading itself", () => {
    const document = prepared(
      `<h3 id="ex"><a href="#ex">example 3: </a><a href="/x">x.org</a></h3>`,
    );
    expect(document.querySelector("h3")?.textContent).toBe("example 3: x.org");
    expect(document.querySelector('h3 a[href="#ex"]')).toBeNull();
  });

  it("keeps a heading whose id starts with ad-", () => {
    const document = prepared(`<h4 id="ad-hoc-tools">Ad-hoc tools</h4>`);
    expect(document.querySelector("h4")?.hasAttribute("id")).toBe(false);
  });

  it("removes a byline set inside the title heading", () => {
    const document = prepared(`<h1>Version SAT<div class="when">Posted on Tuesday.</div></h1>`);
    expect(document.querySelector("h1")?.textContent).toBe("Version SAT");
  });

  it("removes icon-font glyphs, pagers and edit links", () => {
    const document = prepared(
      `<span class="language-tag"></span><dl><dt>Next post ↑</dt><dd><a href="/n">N</a></dd></dl><a href="https://github.com/o/r/edit/main/a.md">Edit this page</a><p>Text</p>`,
    );
    expect(document.body.textContent?.trim()).toBe("Text");
  });

  it("removes what a platform sets into a text: adverts, a site's icon, a quoted member's face", () => {
    const document = prepared(
      `<p>Text</p><div class="js-billboard"><h3>Take our survey</h3></div>
       <aside class="onebox"><header><img class="site-icon" src="/i.png"></header><img class="thumbnail" src="/t.png"></aside>
       <aside class="quote"><div class="title"><img class="avatar" src="/a.png">Ann:</div><blockquote><img src="/q.png"></blockquote></aside>
       <div class="c-embed"><img src="/cover.jpg"><img class="c-embed__favicon" src="/f.png"></div>`,
    );
    expect(document.body.textContent).not.toContain("survey");
    expect(document.querySelector(".quote .title")?.textContent).toBe("Ann:");
    expect(
      Array.from(document.querySelectorAll("img")).map((img) => img.getAttribute("src")),
    ).toEqual(["/t.png", "/q.png", "/cover.jpg"]);
  });

  it("drops a rendered preview set beside an example's code", () => {
    const document = prepared(
      `<figure><div class="not-prose"><p>198 others</p></div><div><pre><code>&lt;div&gt;</code></pre></div></figure>`,
    );
    expect(document.querySelector("figure")?.textContent).toBe("<div>");
  });

  it("puts a code block's file name before it", () => {
    const document = prepared(
      `<figure><span class="file-name">Filename: src/lib.rs</span><pre><code>fn a() {}</code></pre></figure>`,
    );
    expect(document.querySelector("figure > p")?.textContent).toBe("Filename: src/lib.rs");
  });

  it("turns Kotlin Playground's CodeMirror lines into one code block without its bar", () => {
    const document = prepared(
      `<div class="code-block"><code mode="kotlin" style="display: none;">fun main() {}</code><div class="CodeMirror"><div class="CodeMirror-measure"><pre class="CodeMirror-line-like">xxxxxxxxxx</pre></div><div class="CodeMirror-code"><pre class=" CodeMirror-line ">fun main() {</pre><pre class=" CodeMirror-line "><span cm-text="">\u200b</span></pre><pre class=" CodeMirror-line ">}</pre></div></div><div class="compiler-info"><a>Open in Playground →</a><span>Target: JVM</span></div></div>`,
    );
    const pre = document.querySelector(".code-block > pre");
    expect(pre?.textContent).toBe("fun main() {\n\n}");
    expect(pre?.getAttribute("data-lang")).toBe("kotlin");
    expect(document.body.textContent).not.toContain("Target");
  });

  it("turns an embedded gist's line table into one code block", () => {
    const document = prepared(
      `<table class="js-file-line-container" data-tagsearch-path="gistfile1.sql"><tr><td class="blob-num" data-line-number="1"></td><td class="blob-code">SELECT 1</td></tr><tr><td class="blob-num" data-line-number="2"></td><td class="blob-code">  FROM t;</td></tr></table>`,
    );
    expect(document.querySelector("table")).toBeNull();
    expect(document.querySelector("pre code")?.textContent).toBe("SELECT 1\n  FROM t;");
    expect(document.querySelector("pre")?.getAttribute("data-lang")).toBe("sql");
  });

  it("puts a Kubernetes sample's file name before its box", () => {
    const document = prepared(
      `<div class="highlight code-sample"><div class="copy-code-icon"><a download="a.yaml"><code>a.yaml</code></a><img></div><div class="includecode"><pre><code>kind: Pod</code></pre></div></div>`,
    );
    expect(document.querySelector("p + .code-sample")).not.toBeNull();
    expect(document.querySelector("p")?.textContent).toBe("a.yaml");
    expect(document.querySelector(".copy-code-icon")).toBeNull();
  });

  it("removes screen-reader-only labels and lists of other posts in a series", () => {
    const document = prepared(
      `<h3 class="a11y-title">note</h3><p>Text</p><h2>Other Posts In This Series</h2><ul><li><a href="/a">A</a></li><li><a href="/b">B</a></li></ul>`,
    );
    expect(document.body.textContent?.trim()).toBe("Text");
  });
});

describe("MathML to LaTeX", () => {
  const latex = (markup: string) =>
    mathmlToLatex(
      parseDocument(`<html><body><math>${markup}</math></body></html>`).querySelector(
        "math",
      ) as Element,
    );

  it("writes fractions, scripts and Greek letters", () => {
    expect(latex("<mfrac><mn>1</mn><mi>n</mi></mfrac>")).toBe("\\frac{1}{n}");
    expect(latex("<msup><mi>e</mi><mrow><mi>i</mi><mi>θ</mi></mrow></msup>")).toBe("e^{i\\theta}");
    expect(latex("<msub><mi>x</mi><mn>1</mn></msub>")).toBe("x_1");
  });

  it("writes square roots and function names", () => {
    expect(latex("<msqrt><mi>x</mi></msqrt>")).toBe("\\sqrt{x}");
    expect(latex("<mi>sin</mi><mi>x</mi>")).toBe("\\sin x");
  });
});

describe("review fixes (#277)", () => {
  it("keeps a page whose in-page link has a stray percent sign", () => {
    expect(() => prepared(`<p><a href="#50%-off">Sale</a></p><p id="x">Text</p>`)).not.toThrow();
  });

  it("looks past a code label that names no language", () => {
    const document = parseDocument(
      `<div class="highlight-python3"><pre class="highlight-default"><code>x = 1</code></pre></div>`,
    );
    expect(codeLanguage(document.querySelector("pre") as Element)).toBe("python3");
  });

  it("takes a lazy image's real address over an empty or placeholder src", () => {
    const blocks = htmlToBlocks(
      parseDocument(
        `<html><body><p>Before</p><img src="data:image/gif;base64,R0lGOD" data-src="https://example.com/a.png" alt="A"><img src="" srcset="  https://example.com/b.png 2x" alt="B"></body></html>`,
      ).body,
      { baseUrl: "https://example.com/" },
    );
    expect(blocks.filter((block) => block.type === "image").map((block) => block.src)).toEqual([
      "https://example.com/a.png",
      "https://example.com/b.png",
    ]);
  });

  it("reads a srcset's addresses as the standard splits them", () => {
    const urls = (value: string) => srcset(value).map(({ url }) => url);
    expect(urls("a.png, b.png 2x")).toEqual(["a.png", "b.png"]);
    expect(urls("a.png 1x,b.png 2x")).toEqual(["a.png", "b.png"]);
    expect(urls("  data:image/gif;base64,R0,lGOD 1x, c.png 2x")).toEqual([
      "data:image/gif;base64,R0,lGOD",
      "c.png",
    ]);
  });

  it("keeps a formula whose display-style braces are not one group", () => {
    const blocks = htmlToBlocks(
      parseDocument(
        '<html><body><p><math><semantics><mrow/><annotation encoding="application/x-tex">{\\displaystyle a} + {\\displaystyle b}</annotation></semantics></math></p></body></html>',
      ).body,
    );
    expect(JSON.stringify(blocks)).toContain("{\\\\displaystyle a} + {\\\\displaystyle b}");
  });

  it("skips hidden text inside a paragraph", () => {
    const blocks = htmlToBlocks(
      parseDocument(
        `<html><body><p>Seen <span aria-hidden="true">twice</span><span hidden>gone</span>once</p></body></html>`,
      ).body,
    );
    expect(JSON.stringify(blocks)).not.toMatch(/twice|gone/);
  });
});
