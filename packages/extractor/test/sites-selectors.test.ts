import type { Block } from "@library/schema";
import { describe, expect, it } from "vitest";
import { blocksToMarkdown, extract } from "../src/index";

const WORDS = "Everything a reader wants to know is told here in plain and simple words. ".repeat(
  8,
);

async function read(url: string, body: string): Promise<{ text: string; blocks: Block[] }> {
  const result = await extract({
    url,
    html: `<html><head><title>Page</title></head><body>${body}</body></html>`,
    stages: ["site"],
  });
  expect(result.extractor.name).toMatch(/^site-/);
  return { text: blocksToMarkdown(result.blocks), blocks: result.blocks };
}

describe("Podcast pages", () => {
  it("Acquired: the transcript and the sources follow the notes", async () => {
    const { text } = await read(
      "https://www.acquired.fm/episodes/nvidia",
      `<article id="transcript"><div class="episode-rich-text"><p>Ben: Welcome. ${WORDS}</p></div></article>
      <div id="sources-popup"><div class="sources-rich-text"><h3>Books</h3><ul><li>A book</li></ul></div></div>
      <main><h1>Nvidia</h1><div class="episode-page-right">
        <div>No items found.</div>
        <div><h2>A big bet</h2><div class="episode-rich-text"><p>He wears leather.</p></div></div>
        <div><h2>More on the episode</h2><div class="episode-rich-text"><h2>Links</h2><ul><li>One</li></ul></div></div>
      </div></main>`,
    );
    expect(
      text
        .trim()
        .split("\n\n")
        .map((line) => line.trim()),
    ).toEqual([
      "# Nvidia",
      "## A big bet",
      "He wears leather.",
      "## More on the episode",
      "### Links",
      "- One",
      "## Transcript",
      `Ben: Welcome. ${WORDS}`.trim(),
      "## Sources",
      "### Books",
      "- A book",
    ]);
  });

  it("Changelog: a turn begins with its speaker, and the site's own lines go", async () => {
    const turn = (name: string, words: string) =>
      `<div class="transcript-item"><div class="transcript-item-speaker"><img src="/a.png"><p class="transcript-item-speaker-name"><a href="#t">${name}</a></p></div><div class="transcript-item-text"><p>${words}</p></div></div>`;
    const section = (id: string, inner: string) =>
      `<section class="episode-body-section"><a id="${id}"></a>${inner}</section>`;
    const { text } = await read(
      "https://changelog.com/podcast/584",
      `<article class="episode"><header><h2>Changelog</h2><h1 class="episode-header-title">Flipped</h1><h3 class="episode-header-subtitle">with Den</h3></header>
      <div class="episode-body-summary-description"><p>Two interviews.</p></div><p>Changelog++ members save time.</p>
      ${section("sponsors", "<h3>Sponsors</h3><p>Buy this.</p>")}
      ${section("transcript", `<h3>Transcript</h3>${turn("Changelog", "Play the audio")}${turn("Jerod", WORDS)}`)}
      </article>`,
    );
    expect(text).toContain("# Flipped\n\n### with Den\n\nTwo interviews.\n\n### Transcript");
    expect(text).toContain("**Jerod**\n\nEverything a reader");
    expect(text).not.toMatch(/sponsors|buy this|members|play the audio/i);
  });

  it("ATP: the episode's title, notes and recording, without the sponsors", async () => {
    const { text, blocks } = await read(
      "https://atp.fm/600",
      `<h1>Accidental Tech Podcast</h1><article><header><h2>600: Crab</h2><div>August 15</div></header>
      <audio src="https://cdn.example/600.mp3"></audio><p>Rumors. ${WORDS}</p><ul><li>Follow-up</li></ul>
      <p>Sponsored by:</p><ul><li>A shop</li></ul><p><a href="/join">Become a member</a> for more!</p>
      <div class="prevnext">Previous Episode</div></article>`,
    );
    expect(blocks.map((b) => b.type)).toEqual(["heading", "audio", "paragraph", "list"]);
    expect(text).toContain("# 600: Crab");
    expect(text).not.toMatch(/shop|member|previous|august/i);
  });
});

describe("King Arthur's recipes", () => {
  it("keep the times, the ingredients and every step, and no class for sale", async () => {
    const { text } = await read(
      "https://www.kingarthurbaking.com/recipes/bread",
      `<main><div class="quickview__title">Bread</div><div class="quickview__description"><p>${WORDS}</p></div>
      <aside class="quickview__sidebar"><div class="stat__item"><div class="label">Bake</div><span> 30 mins </span></div><div class="stat__item"><button>Save</button></div></aside>
      <aside><h2>Ingredients</h2><div class="ingredients-list"><ul><li>Flour</li></ul></div></aside>
      <article class="recipe__instructions"><ol class="recipe-steps__list"><li><p>Mix.</p><div id="lesson-wrap-bread">Take our class</div></li></ol><aside>Perfect your technique</aside><ol class="recipe-steps__list" start="2"><li>Bake.</li></ol></article>
      <div class="recipe__tips"><h2>Tips</h2><p>Use less.</p></div><h3>Recommended for you</h3></main>`,
    );
    expect(text).toContain("Bake: 30 mins\n\n## Ingredients\n\n- Flour\n\n## Instructions");
    expect(text).toContain("Mix.");
    expect(text).toContain("Bake.");
    expect(text).toContain("## Tips\n\nUse less.");
    expect(text).not.toMatch(/save|class|technique|recommended/i);
  });
});

describe("Interactive articles", () => {
  it("Josh W. Comeau: the words and the code stay, the live demos go", async () => {
    const { text } = await read(
      "https://www.joshwcomeau.com/css/flexbox/",
      `<h1>Flexbox</h1><article><div><nav><a href="#a">Contents</a></nav></div>
      <h2 id="a"><a href="#a-1"><span>Link to this heading</span></a>Alignment</h2>
      <p>Like a <button popovertarget="x"><span>kebab<span>?</span></span></button><span id="x" role="tooltip">Meat on a stick</span>, no?<button popovertarget="y">*</button> ${WORDS}</p>
      <div><div><label>Width: <input type="range"></label><div>Hello</div></div></div>
      <aside><div><svg></svg></div><strong>Careful</strong><div><p>It breaks.</p><div><input type="range">Demo</div></div></aside>
      <div><aside><strong>Better on desktop</strong><p>Phones only.</p></aside></div>
      <div><div><header><p>Ball demo</p><button>Reset</button></header><label><textarea>&lt;b&gt;
  A &amp;amp; B
&lt;/b&gt;</textarea><pre aria-hidden="true">&lt;b&gt;  A&lt;/b&gt;</pre></label></div></div>
      <div><h3>Last updated on</h3><p>Today</p><button>Hits</button></div></article>`,
    );
    expect(text).toContain("## Alignment\n\nLike a kebab, no? Everything");
    expect(text).toContain("**Careful**\n\nIt breaks.");
    expect(text).toContain("Ball demo\n\n```html\n<b>\n  A &amp; B\n</b>\n```");
    expect(text).not.toMatch(
      /contents|link to|stick|width|demo\b(?<!ball demo)|phones|updated|hits/i,
    );
  });

  it("Red Blob Games: a choice in a sentence is text, a line of choices is not", async () => {
    const choice = (word: string) => `<label><input type="radio" value="${word}">${word}</label>`;
    const { text } = await read(
      "https://www.redblobgames.com/grids/hexagons/",
      `<main><h1>Hexagons</h1><address>Mar 2013</address><p>${WORDS}</p>
      <figure><strong>Pick a type:</strong> ${choice("odd")}<svg><text>+1, 0</text></svg><figcaption>Six sides</figcaption></figure>
      <p>The code for ${choice("flat")} or ${choice("pointy")} is:</p><pre>x = 1</pre>
      <div>Code for: ${choice("flat")}</div></main>`,
    );
    expect(text).toContain("Six sides");
    expect(text).toContain("The code for flat or pointy is:");
    expect(text).not.toMatch(/2013|pick|odd|\+1|code for:/i);
  });
});

describe("Wikipedia's media", () => {
  it("keeps a recording from a caption's Listen box, a gallery and a player with no file left", async () => {
    const { blocks } = await read(
      "https://en.wikipedia.org/wiki/Doppler_effect",
      `<h1 id="firstHeading">Doppler effect</h1><div id="mw-content-text"><div class="mw-parser-output">
      <figure><img src="/wave.gif"><figcaption>A wave<div class="side-box listen noprint"><div class="haudio"><div class="listen-file-header"><a href="/wiki/File:Horn.ogg">Car horn</a></div>
      <audio data-mw-tmh="" data-durationhint="3" resource="https://en.wikipedia.org/wiki/File:Horn.ogg"></audio></div></div></figcaption></figure>
      <p>${WORDS}</p>
      <ul class="gallery"><li class="gallerybox"><div class="thumb"><img src="/still.gif"></div><div class="gallerytext">Standing still</div></li></ul>
      </div></div>`,
    );
    expect(blocks.slice(1).map((b) => (b.type === "paragraph" ? b.type : b))).toMatchObject([
      { type: "image", caption: [{ text: "A wave" }] },
      {
        type: "audio",
        src: "https://en.wikipedia.org/wiki/Special:FilePath/Horn.ogg",
        duration: 3,
        caption: [{ text: "Car horn" }],
      },
      "paragraph",
      { type: "image", caption: [{ text: "Standing still" }] },
    ]);
  });
});
