import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Block, inlineText } from "@library/schema";
import { describe, expect, it } from "vitest";
import { extract } from "../src/index";
import { stackOverflow } from "../src/sites/stack-overflow";
import { MAX_NESTING, type ThreadPost, threadBlocks } from "../src/sites/thread";
import { wikipedia } from "../src/sites/wikipedia";

const corpus = join(import.meta.dirname, "../../../corpus");
const saved = (slug: string) => readFileSync(join(corpus, slug, "source.html"), "utf8");

/** Every post as "depth author", in reading order. */
function outline(blocks: Block[], depth = 0): string[] {
  return blocks.flatMap((block) => {
    if (block.type === "quote") return outline(block.blocks, depth + 1);
    const name = block.type === "paragraph" ? block.content[0] : undefined;
    return name && "text" in name && name.marks?.includes("bold") ? [`${depth} ${name.text}`] : [];
  });
}

const post = (author: string, depth: number): ThreadPost => ({
  author,
  depth,
  blocks: [{ type: "paragraph", content: [{ text: `${author} says` }] }],
});

// Whole saved pages: a shared machine takes ten times as long as a quiet one.
describe("discussions (issue #1121)", { timeout: 300_000 }, () => {
  it("sets a reply below what it answers, and the next one back where it belongs", () => {
    const blocks = threadBlocks([
      post("a", 0),
      post("b", 1),
      post("c", 2),
      post("d", 1),
      post("e", 0),
    ]);
    expect(outline(blocks)).toEqual(["0 a", "1 b", "2 c", "1 d", "0 e"]);
  });

  it("names whom a reply answers once it can go no deeper", () => {
    const posts = Array.from({ length: MAX_NESTING + 3 }, (_, depth) => post(`p${depth}`, depth));
    const blocks = threadBlocks(posts);
    expect(outline(blocks).at(-1)).toBe(`${MAX_NESTING} p${MAX_NESTING + 2}`);
    expect(JSON.stringify(blocks)).toContain(`, answering p${MAX_NESTING + 1}`);
  });

  it("places a reply whose parent was deleted under what is left", () => {
    expect(outline(threadBlocks([post("a", 0), post("c", 2), post("d", 1)]))).toEqual([
      "0 a",
      "1 c",
      "1 d",
    ]);
  });

  it("shows each comment of a Hacker News page with its author and its depth", async () => {
    for (const slug of ["hn-dropbox-launch", "hn-sqlite-production"]) {
      const html = saved(slug);
      const { url } = JSON.parse(readFileSync(join(corpus, slug, "meta.json"), "utf8"));
      const { blocks, author } = await extract({ url, html });
      // What the page itself says, read without the extractor.
      const said = html
        .split('class="athing comtr')
        .slice(1)
        .filter((row) => row.includes('class="commtext'))
        .map((row) => {
          const depth = Number(/class="ind" indent="(\d+)"/.exec(row)?.[1]);
          const name = /<a href="user\?id=([\w-]+)"/.exec(row)?.[1];
          return `${Math.min(depth, MAX_NESTING)} ${name}`;
        });
      const shown = outline(blocks);
      // A word of a comment may be bold as well; no comment of these two begins with one.
      expect(shown, slug).toEqual(said);
      expect(author, slug).toBeTruthy();
    }
  });

  it("marks each answer of a question with its votes, and names who asked", async () => {
    const html = saved("stackoverflow-regex-html");
    const path = "/questions/1732348/regex-match-open-tags-except-xhtml-self-contained-tags";
    const page = await extract({ url: `https://stackoverflow.com${path}`, html });
    const answers = page.blocks.filter((block) => block.type === "heading" && block.level === 2);
    expect(answers).toHaveLength(30);
    expect(inlineText((answers[0] as Block & { type: "heading" }).content)).toBe(
      "Accepted answer by bobince · 4,393 votes",
    );
    expect(page).toMatchObject({ author: "Jeff", published: "2009-11-13" });
    // Its sister sites share the page (issue #1119).
    for (const host of ["superuser.com"]) {
      const sister = await extract({ url: `https://${host}${path}`, html });
      expect(sister.extractor.name).toBe("site-stack-overflow");
      const plain = (blocks: Block[]) =>
        JSON.stringify(blocks).replaceAll(host, "stackoverflow.com");
      expect(plain(sister.blocks)).toBe(plain(page.blocks));
    }
    for (const host of ["unix.stackexchange.com", "ru.stackoverflow.com", "mathoverflow.net"])
      expect(stackOverflow.matches(new URL(`https://${host}${path}`)), host).toBe(true);
    expect(stackOverflow.matches(new URL(`https://superuser.com.example${path}`))).toBe(false);
  });
});

describe("papers and articles (issue #1122)", { timeout: 300_000 }, () => {
  it("gives an arXiv abstract its date and the ways to the paper", async () => {
    const result = await extract({
      url: "https://arxiv.org/abs/1706.03762",
      html: saved("arxiv-attention-abstract"),
    });
    expect(result.published).toBe("2017-06-12");
    const links = result.blocks.flatMap((block) =>
      "content" in block
        ? block.content.flatMap((part) => ("text" in part && part.href) || [])
        : [],
    );
    expect(links).toContain("https://arxiv.org/pdf/1706.03762");
    expect(links).toContain("https://arxiv.org/html/1706.03762v7");
  });

  it("opens an article with its infobox's picture and keeps its plain facts", async () => {
    const result = await extract({
      url: "https://nl.wikipedia.org/wiki/Edsger_Dijkstra",
      html: saved("wikipedia-nl-dijkstra"),
    });
    expect(result.blocks[1]).toMatchObject({
      type: "image",
      src: expect.stringContaining("Edsger_Wybe_Dijkstra.jpg"),
    });
    const at = result.blocks.findIndex((block) => block.type === "table");
    expect(result.blocks[at - 1]?.type).toBe("paragraph");
    expect(result.blocks[at]).toMatchObject({
      rows: expect.arrayContaining([
        { cells: [expect.objectContaining({ header: true }), expect.objectContaining({})] },
      ]),
    });
  });

  it("reads a permanent link, and no other page of the wiki's script", () => {
    const matches = (address: string) => wikipedia.matches(new URL(address));
    expect(matches("https://en.wikipedia.org/w/index.php?title=Raft_(algorithm)&oldid=1")).toBe(
      true,
    );
    expect(matches("https://en.wikipedia.org/w/index.php?search=raft")).toBe(false);
  });

  it("drops the end matter of Portuguese, Russian, Polish and Swedish articles", async () => {
    for (const heading of ["Ligações externas", "См. также", "Linki zewnętrzne", "Källor"]) {
      const html = `<html><body><h1 id="firstHeading">X</h1><div id="mw-content-text"><div class="mw-parser-output"><p>${"word ".repeat(60)}</p><div class="mw-heading"><h2>${heading}</h2></div><ul><li>Elsewhere</li></ul></div></div></body></html>`;
      const { blocks } = await extract({ url: "https://pt.wikipedia.org/wiki/X", html });
      expect(JSON.stringify(blocks), heading).not.toContain("Elsewhere");
    }
  });
});

describe("posts of other services (issue #1123)", () => {
  const LINK = "https://bsky.app/profile/ada.example/post/3l6oveex3ii2l";
  /** The tags Bluesky's server puts in a post's page, without its scripts. */
  const shell = (url: string, more = "") =>
    `<!doctype html><html><head><title>Post by @ada.example — Bluesky</title>
<meta property="og:site_name" content="Bluesky Social"><meta property="profile:username" content="ada.example">
<meta property="og:url" content="${url}"><meta property="og:title" content="Ada Byron (@ada.example)">
<meta property="og:description" content="First line &amp; more.\n\nSecond part.">
<meta property="article:published_time" content="2024-10-17T07:06:51.491Z">${more}</head>
<body><div id="root"><p>JavaScript is required for this page.</p></div></body></html>`;

  it("reads a post's words from what its page says of itself", async () => {
    const picture = `<meta property="og:image" content="https://cdn.example/a.jpg">`;
    const large = `${picture}<meta name="twitter:card" content="summary_large_image">`;
    const result = await extract({ url: LINK, html: shell(LINK, large) });
    expect(result).toMatchObject({
      type: "tweet",
      title: 'Ada Byron on Bluesky: "First line & more. Second part."',
      author: "Ada Byron (@ada.example)",
      published: "2024-10-17",
    });
    expect(result.blocks.slice(1)).toEqual([
      { type: "paragraph", content: [{ text: "First line & more." }] },
      { type: "paragraph", content: [{ text: "Second part." }] },
      { type: "image", src: "https://cdn.example/a.jpg", alt: "" },
    ]);
    // A small card shows the author's own picture.
    const small = `${picture}<meta name="twitter:card" content="summary">`;
    const plain = await extract({ url: LINK, html: shell(LINK, small) });
    expect(plain.blocks.filter((block) => block.type === "image")).toEqual([]);
  });

  it("leaves the tags of another post of the same app alone", async () => {
    const other = await extract({ url: LINK, html: shell(LINK.replace("3l6", "3l7")) });
    expect(other.extractor.name).not.toBe("site-posts");
  });
});
