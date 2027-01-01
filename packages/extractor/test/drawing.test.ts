/** Drawings, diagram source, embedded posts and gists (docs/mixed-media.md, step 4). */
import type { Block } from "@library/schema";
import { describe, expect, it } from "vitest";
import { MAX_DRAWING_BYTES, MAX_DRAWINGS_LENGTH, withRoomForDrawings } from "../src/drawing";
import { extract, feedBlocks, htmlToBlocks, parseFragment } from "../src/index";
import { mediaPasses } from "../src/scoring";

const BASE = "https://blog.example/post";
const blocks = (html: string) => htmlToBlocks(parseFragment(html), { baseUrl: BASE });
const para = (name: string) =>
  `<p>${`${name} is a paragraph of an ordinary article, with words enough to be read as one. `.repeat(4)}</p>`;
/** The page's blocks after its title, by the generic extractors; paragraphs stand for places. */
const page = async (body: string, stage: "defuddle" | "readability" = "defuddle") => {
  const result = await extract({
    url: BASE,
    stages: [stage],
    html: `<html><head><title>A post</title></head><body><nav>Home</nav><article><h1>A post</h1>${body}</article></body></html>`,
  });
  return result.blocks
    .slice(1)
    .map((b) =>
      b.type === "paragraph" &&
      "text" in (b.content[0] ?? {}) &&
      /is a paragraph/.test(JSON.stringify(b))
        ? "p"
        : b,
    );
};
/** The drawing a picture's address holds. */
const drawing = (block: Block | string | undefined) => {
  if (typeof block !== "object" || block.type !== "image") throw new Error("no picture");
  const [head, data = ""] = block.src.split(",");
  expect(head).toBe("data:image/svg+xml;base64");
  return Buffer.from(data, "base64").toString("utf8");
};
const chart = (inside = "", attributes = 'viewBox="0 0 400 200"') =>
  `<svg ${attributes}><title>Sales</title><rect width="40" height="90"/><rect x="60" width="40" height="120"/>${inside}</svg>`;

describe("a drawing made in the page", () => {
  it.each(["defuddle", "readability"] as const)(
    "is a picture where it stood, with its name and caption (%s)",
    async (stage) => {
      const out = await page(
        `${para("One")}<figure>${chart()}<figcaption>Sales by <a href="/y">year</a></figcaption></figure>${para("Two")}<div class="wrap">${chart("<text>2026</text>")}</div>${para("Three")}`,
        stage,
      );
      expect(out.map((b) => (typeof b === "string" ? b : b.type))).toEqual([
        "p",
        "image",
        "p",
        "image",
        "p",
      ]);
      expect(out[1]).toMatchObject({
        alt: "Sales",
        caption: [{ text: "Sales by " }, { text: "year", href: "https://blog.example/y" }],
      });
      expect(drawing(out[1])).toContain('viewBox="0 0 400 200" width="400" height="200"');
      expect(drawing(out[3])).toContain("<text>2026</text>");
    },
  );

  it("is not an icon, a logo, a formula, or one inside a link, a button or navigation", () => {
    const icon = '<svg width="24" viewBox="0 0 512 512"><path d="M0 0"/><path d="M1 1"/></svg>';
    for (const html of [
      icon,
      `<figure><p>Words.</p>${icon}</figure>`,
      `<figure><img src="/a.png"><figcaption>${chart()}A picture</figcaption></figure>`,
      `<a href="/">${chart()}</a>`,
      `<figure><a href="/large">${chart()}</a></figure>`,
      `<button>${chart()}</button>`,
      `<div role="button">${chart()}</div>`,
      `<nav>${chart()}</nav>`,
      `<header>${chart()}</header>`,
      `<mjx-container>${chart()}</mjx-container>`,
      `<div style="display: none">${chart()}</div>`,
      `<svg viewBox="0 0 1440 80" aria-hidden="true"><path d="M0 0"/><path d="M1 1"/></svg>`,
      '<svg viewBox="0 0 400 200"><path d="M0 0"/></svg>',
      '<svg viewBox="0 0 400 200"><use href="#a"/><use href="/icons.svg#b"/></svg>',
    ])
      expect(
        blocks(html).filter((b) => b.type === "image" && b.src.startsWith("data:")),
        html,
      ).toEqual([]);
  });

  it("holds nothing that can run or fetch", () => {
    const [block] = blocks(
      chart(
        `<script>alert(1)</script>
        <style>@import url(https://evil.example/a.css); @font-face { font-family: x; src: url(https://evil.example/f.woff) } .a { fill: red; background: url("https://evil.example/b") }</style>
        <style>.b { background: \\75rl(https://evil.example/c) }</style>
        <image href="https://evil.example/p.png" width="9" height="9"/><image href="data:image/png;base64,iVBORw0KGgo=" width="9" height="9"/>
        <image href="data:image/svg+xml,&lt;svg onload='steal()'/>"/>
        <use xlink:href="https://evil.example/s.svg#x"/><use xlink:href="#own"/>
        <a href="javascript:steal()" onclick="steal()"><circle id="own" r="4" fill="url(#grad)" stroke="url(https://evil.example/g)" style="fill: url(//evil.example/h); stroke: blue"/></a>
        <set attributeName="href" to="javascript:steal()"/><animate attributeName="x" to="9"/>
        <foreignObject width="100" height="40"><div onclick="steal()" style="color: red">A <b>label</b><br><iframe src="https://evil.example"></iframe><img src="https://evil.example/i.png" onerror="steal()"><form><input value="x"></form><script>steal()</script></div></foreignObject>
        <evil:node xmlns:evil="https://evil.example"/><metadata>evil</metadata>`,
        'viewBox="0 0 400 200" onload="steal()" @click="steal()" data-src="https://evil.example"',
      ),
    );
    const svg = drawing(block);
    expect(svg).not.toMatch(/evil|steal|alert|script|<set|animate|@import|@font-face|\son\w+=/i);
    expect(svg.match(/https?:[^"]*/g)).toEqual([
      "http://www.w3.org/2000/svg",
      "http://www.w3.org/1999/xhtml",
    ]);
    // What is its own stays.
    expect(svg).toContain('<image href="data:image/png;base64,iVBORw0KGgo="');
    expect(svg).toContain('<use href="#own"/>');
    expect(svg).toContain('fill="url(#grad)"');
    expect(svg).toContain("stroke: blue");
    expect(svg).toContain(".a { fill: red;");
    expect(svg).toContain("A <b>label</b><br/>");
  });

  it("reads an attribute's escapes before it trusts it", () => {
    const svg = drawing(
      blocks(
        chart(
          '<circle r="4" fill="u\\72l(https://evil.example/a)" stroke="url(#grad)"/><text clip-path="ur/**/l(//evil.example/b)">A</text>',
        ),
      )[0],
    );
    expect(svg).not.toContain("evil");
    expect(svg).toContain('stroke="url(#grad)"');
  });

  it("is written as XML a picture can be read from", () => {
    const [block] = blocks(
      chart(
        `<lineargradient id="g"><stop offset="0"/></lineargradient><text>Fish &amp; chips &lt; 5 \u0001é</text>`,
        'viewbox="0 0 400 200" preserveaspectratio="none" sodipodi:docname="x"',
      ),
    );
    const svg = drawing(block);
    expect(svg).toContain("<linearGradient id=");
    expect(svg).toContain('viewBox="0 0 400 200"');
    expect(svg).toContain('preserveAspectRatio="none"');
    expect(svg).not.toContain("sodipodi");
    expect(svg).toContain("Fish &amp; chips &lt; 5 é");
  });

  it("shows outlines where only the page's stylesheet names a colour", () => {
    const shapes = (html: string) => drawing(blocks(html)[0]);
    const cells = '<g class="cell"><rect width="9" height="9"/></g><text>40</text>';
    expect(shapes(chart(cells))).toContain(
      '<rect width="9" height="9" fill="none" stroke="currentColor"/>',
    );
    expect(shapes(chart(`<style>.cell{fill:red}</style>${cells}`))).not.toContain("currentColor");
    expect(shapes(chart(`<g fill="red">${cells}</g>`))).not.toContain("currentColor");
  });

  it("is left out when it is too large, and leaves its caption", async () => {
    const large = chart(`<text>${"x".repeat(MAX_DRAWING_BYTES)}</text>`);
    expect(blocks(large)).toEqual([]);
    const figure = `<figure>${large}<figcaption>Too large</figcaption></figure>`;
    expect(blocks(figure)).toEqual([{ type: "paragraph", content: [{ text: "Too large" }] }]);
    expect(await page(`${para("One")}${figure}${para("Two")}`)).toContainEqual({
      type: "paragraph",
      content: [{ text: "Too large" }],
    });
  });

  it("has a share of the room one item has", () => {
    const one = (n: number): Block => ({
      type: "image",
      src: `data:image/svg+xml;base64,${"A".repeat(MAX_DRAWINGS_LENGTH * 0.4)}`,
      alt: String(n),
      caption: [{ text: `Drawing ${n}` }],
    });
    expect(
      withRoomForDrawings([one(1), { type: "quote", blocks: [one(2)] }, one(3)]).map((b) => b.type),
    ).toEqual(["image", "quote", "paragraph"]);
  });

  it("cannot be slipped in by a page that writes a stand-in itself", () => {
    const forged = JSON.stringify({
      kind: "drawing",
      src: chart('<script>steal()</script><circle r="1" onclick="steal()"/>'),
    });
    const [block] = blocks(
      `<img src="https://media.invalid/embedded?is=${encodeURIComponent(forged)}">`,
    );
    expect(drawing(block)).not.toContain("steal");
  });

  it("is kept from an entry of a feed too", () => {
    expect(feedBlocks(`<figure>${chart()}</figure>`, BASE).map((b) => b.type)).toEqual(["image"]);
  });
});

describe("a diagram's source", () => {
  const source = "flowchart LR\n  A[Scan] --> B[Print]";
  const code = { type: "code", language: "mermaid", text: source };

  it("is a code block in Mermaid's box, in GitHub's and in a labelled one", async () => {
    for (const html of [
      `<pre class="mermaid">${source}</pre>`,
      `<div class="mermaid">\n${source}\n</div>`,
      `<pre lang="mermaid" aria-label="Raw mermaid code">${source}</pre>`,
      `<pre><code class="language-mermaid">${source}</code></pre>`,
    ])
      expect(await page(`${para("One")}${html}${para("Two")}`), html).toEqual(["p", code, "p"]);
    expect(feedBlocks(`<div class="mermaid">A tail is not a diagram.</div>`, BASE)).toEqual([
      { type: "paragraph", content: [{ text: "A tail is not a diagram." }] },
    ]);
  });

  it("takes the place of the drawing beside it, and a drawing alone stays", async () => {
    const drawn = chart("", 'class="mermaid" viewBox="0 0 400 200"');
    expect(
      await page(
        `${para("One")}<div><div>${drawn}</div><div><pre><code class="language-mermaid">${source}</code></pre></div></div>${para("Two")}`,
      ),
    ).toEqual(["p", code, "p"]);
    const alone = await page(`${para("One")}<pre class="mermaid">${drawn}</pre>${para("Two")}`);
    expect(alone.map((b) => (typeof b === "string" ? b : b.type))).toEqual(["p", "image", "p"]);
  });
});

describe("an embedded post", () => {
  const text = (text: string, href?: string) => ({ text, ...(href ? { href } : {}) });

  it("of X is a quote with its words, its author and the way to it", async () => {
    const tweet = `<blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">Data is <a href="https://twitter.com/hashtag/x?src=hash&amp;ref_src=twsrc%5Etfw">#hard</a></p>&mdash; Josh (@josh) <a href="https://twitter.com/josh/status/198?ref_src=twsrc%5Etfw">May 3, 2012</a></blockquote><script async src="https://platform.twitter.com/widgets.js"></script>`;
    const quote = {
      type: "quote",
      blocks: [
        {
          type: "paragraph",
          content: [text("Data is "), text("#hard", "https://twitter.com/hashtag/x")],
        },
        {
          type: "paragraph",
          content: [
            text("— Josh (@josh) "),
            text("May 3, 2012", "https://twitter.com/josh/status/198"),
          ],
        },
      ],
    };
    expect(await page(`${para("One")}${tweet}${para("Two")}`)).toEqual(["p", quote, "p"]);
    expect(await page(`${para("One")}${tweet}${para("Two")}`, "readability")).toEqual([
      "p",
      quote,
      "p",
    ]);
    expect(feedBlocks(tweet, BASE)).toEqual([quote]);
    // As WordPress sets it.
    expect(await page(`${para("One")}<figure><div>${tweet}</div></figure>${para("Two")}`)).toEqual([
      "p",
      quote,
      "p",
    ]);
  });

  it("of Bluesky is a quote, and one without words the link to it", async () => {
    const post = "https://bsky.app/profile/did:plc:abc/post/3kx";
    const bluesky = `<blockquote class="bluesky-embed" data-bluesky-uri="at://did:plc:abc/app.bsky.feed.post/3kx"><p lang="en">Hello sky</p>&mdash; Ada (<a href="https://bsky.app/profile/did:plc:abc?ref_src=embed">@ada.example</a>) <a href="${post}?ref_src=embed">1 May 2026</a></blockquote>`;
    const mastodon = `<blockquote class="mastodon-embed" data-embed-url="https://mastodon.social/@Gargron/123/embed"><a href="https://mastodon.social/@Gargron/123" target="_blank"><svg width="32" viewBox="0 0 79 75"><path d="M0 0"/></svg><div>Post by @Gargron@mastodon.social</div><div>View on Mastodon</div></a></blockquote>`;
    expect(await page(`${para("One")}${bluesky}${para("Two")}${mastodon}${para("Three")}`)).toEqual(
      [
        "p",
        {
          type: "quote",
          blocks: [
            { type: "paragraph", content: [text("Hello sky")] },
            {
              type: "paragraph",
              content: [
                text("— Ada ("),
                text("@ada.example", "https://bsky.app/profile/did:plc:abc"),
                text(") "),
                text("1 May 2026", post),
              ],
            },
          ],
        },
        "p",
        {
          type: "quote",
          blocks: [
            {
              type: "paragraph",
              content: [
                text("Post by @Gargron@mastodon.social", "https://mastodon.social/@Gargron/123"),
              ],
            },
          ],
        },
        "p",
      ],
    );
  });

  it("that is only the platform's frame is a card that links to the post", async () => {
    const frames = [
      "https://platform.twitter.com/embed/Tweet.html?dnt=false&amp;id=198093512149958656&amp;theme=light",
      "https://embed.bsky.app/embed/did:plc:abc/app.bsky.feed.post/3kx?id=1",
      "https://fosstodon.org/@ada/123/embed",
    ];
    expect(
      await page(
        frames.map((src, i) => `${para(`P${i}`)}<iframe src="${src}"></iframe>`).join("") +
          para("Last"),
      ),
    ).toEqual([
      "p",
      { type: "embed", url: "https://x.com/i/status/198093512149958656", title: "Post on X" },
      "p",
      {
        type: "embed",
        url: "https://bsky.app/profile/did:plc:abc/post/3kx",
        title: "Post on Bluesky",
      },
      "p",
      {
        type: "embed",
        url: "https://fosstodon.org/@ada/123",
        title: "Post by @ada on fosstodon.org",
      },
      "p",
    ]);
    // X's own counters and buttons are no post.
    expect(
      blocks('<iframe src="https://platform.twitter.com/widgets/widget_iframe.html"></iframe>'),
    ).toEqual([]);
  });
});

describe("an embedded gist", () => {
  const id = "ce8615e96a5002fbaf401678064c0ab8";
  const script = `<script src="https://gist.github.com/ada/${id}.js"></script>`;
  const file = (name: string, lines: string[]) =>
    `<div class="gist-file"><div class="gist-data"><table class="highlight js-file-line-container"><tbody>${lines
      .map(
        (line, i) =>
          `<tr><td class="blob-num" data-line-number="${i + 1}"></td><td class="blob-code js-file-line">${line}</td></tr>`,
      )
      .join(
        "",
      )}</tbody></table></div><div class="gist-meta"><a href="https://gist.github.com/ada/${id}/raw/1/${name}">view raw</a><a href="https://gist.github.com/ada/${id}#file-${name.replace(".", "-")}">${name}</a> hosted with love by <a href="https://github.com">GitHub</a></div></div>`;

  it("that was drawn is a code block for each file, with its language", async () => {
    const gist = `${script}<link rel="stylesheet" href="https://github.githubassets.com/a.css"><div id="gist1" class="gist">${file("press.py", ["def ink():", "    <span>return</span> 2"])}${file("Dockerfile", ["FROM node"])}</div>`;
    const expected = [
      { type: "code", language: "python", text: "def ink():\n    return 2" },
      { type: "code", language: "dockerfile", text: "FROM node" },
    ];
    expect(await page(`${para("One")}${gist}${para("Two")}`)).toEqual(["p", ...expected, "p"]);
    expect(feedBlocks(gist, BASE)).toEqual(expected);
  });

  it("that is still only its script is a card that links to it", async () => {
    expect(
      await page(
        `${para("One")}<p>${script}</p>${para("Two")}<script src="https://gist.github.com/ada/${id}.js?file=press.py"></script>${para("Three")}`,
      ),
    ).toEqual([
      "p",
      { type: "embed", url: `https://gist.github.com/ada/${id}`, title: "Gist by ada" },
      "p",
      {
        type: "embed",
        url: `https://gist.github.com/ada/${id}#file-press-py`,
        title: "press.py (Gist by ada)",
      },
      "p",
    ]);
  });
});

describe("the Media measure", () => {
  it("counts drawings in order with the players (decision 1062)", () => {
    const video = { type: "video", src: "https://v.example/a.mp4" } as const;
    const diagram = { type: "diagram" } as const;
    expect(mediaPasses([video, diagram], [video, diagram])).toBe(true);
    expect(mediaPasses([video, diagram], [diagram, video])).toBe(false);
    expect(mediaPasses([], [diagram])).toBe(false);
  });
});
