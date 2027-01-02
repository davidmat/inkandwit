import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extract, parseDocument } from "../src/index";
import {
  mergeXPosts,
  postText,
  readXPosts,
  renderXCapture,
  selectThread,
  threadBlocks,
  threadEnded,
  type XPostData,
  xTitle,
} from "../src/sites/x";
import { contentText } from "./text";

const fixture = (name: string) =>
  readFileSync(new URL(`fixtures/x/${name}`, import.meta.url), "utf8");
const THREAD = "https://x.com/adalovelace/status/1900000000000000001";

describe("X threads", () => {
  it("reads every post of a signed-in page with its author, text, media and quoted post", () => {
    const posts = readXPosts(parseDocument(fixture("signed-in-thread.html")));
    expect(posts.map((post) => post.handle)).toEqual([
      "adalovelace",
      "adalovelace",
      "adalovelace",
      "adalovelace",
      "charlesb",
    ]);
    const [first, second, third, fourth] = posts;
    expect(first?.name).toBe("Ada Lovelace");
    expect(first?.time).toBe("2025-03-03T10:00:00.000Z");
    expect(first?.text).toEqual([
      [{ text: "A short thread on why legacy code deserves respect. 🧵" }],
      [{ text: "First: it works. It has survived years of real use." }],
    ]);
    expect(first?.media).toEqual([
      {
        kind: "image",
        src: "https://pbs.twimg.com/media/DIAGRAM1?format=jpg&name=small",
        alt: "Diagram of a system that has run for ten years",
      },
    ]);
    // The quoted post's text and image belong to the quote, not to the post quoting it.
    expect(second?.media).toEqual([]);
    expect(second?.quoted).toMatchObject({
      handle: "graceh",
      name: "Grace Hopper",
      text: [
        [
          {
            text: 'The most dangerous phrase in the language is "we\'ve always done it this way."',
          },
        ],
      ],
      media: [{ kind: "image", alt: "A nanosecond of wire" }],
    });
    expect(third?.media).toEqual([
      {
        kind: "video",
        src: "https://pbs.twimg.com/amplify_video_thumb/1800/img/VIDEOPOSTER.jpg",
        alt: "Embedded video",
      },
    ]);
    expect(fourth?.text).toEqual([
      [
        { text: "Finally, the longer version is on my blog: " },
        {
          text: "https://example.com/legacy-code-respect",
          href: "https://example.com/legacy-code-respect",
        },
      ],
    ]);
    // The card links X's short address; the link in the text says where that leads (#1139).
    expect(fourth?.card).toEqual({
      url: "https://example.com/legacy-code-respect",
      title: "example.com",
    });
  });

  it("selects the author's unbroken run of posts, from any post in it", () => {
    const posts = readXPosts(parseDocument(fixture("signed-in-thread.html")));
    const ids = (url: string) => selectThread(posts, url).map((post) => post.id.slice(-1));
    expect(ids(THREAD)).toEqual(["1", "2", "3", "4"]);
    expect(ids("https://x.com/adalovelace/status/1900000000000000003")).toEqual([
      "1",
      "2",
      "3",
      "4",
    ]);
    expect(threadEnded(posts, THREAD)).toBe(true);
    expect(threadEnded(posts.slice(0, 3), THREAD)).toBe(false);
  });

  it("merges posts read at different scroll positions in conversation order", () => {
    const posts = readXPosts(parseDocument(fixture("signed-in-thread.html")));
    const [a, b, c, d, e] = posts;
    if (!a || !b || !c || !d || !e) throw new Error("fixture changed");
    const merged = [
      [a, b],
      [b, c, d],
      [d, e],
    ].reduce(mergeXPosts, []);
    expect(merged.map((post) => post.id)).toEqual(posts.map((post) => post.id));
  });

  it("extracts a captured thread as one tweet item with quotes and media", async () => {
    const posts = readXPosts(parseDocument(fixture("signed-in-thread.html")));
    const html = renderXCapture(selectThread(posts, THREAD), THREAD);
    const result = await extract({ html, url: THREAD });
    expect(result.extractor.name).toBe("site-x");
    expect(result.type).toBe("tweet");
    expect(result.author).toBe("Ada Lovelace (@adalovelace)");
    expect(result.title).toBe(
      'Ada Lovelace on X: "A short thread on why legacy code deserves respect. 🧵"',
    );
    const text = contentText(result.blocks);
    for (const passage of [
      "First: it works.",
      "Ask before you delete it.",
      "we've always done it this way.",
      "A walkthrough of my notes:",
      "the longer version is on my blog",
    ])
      expect(text).toContain(passage);
    expect(text).not.toContain("test before you touch");
    expect(
      result.blocks
        .filter((block) => block.type === "image")
        .map((block) => block.type === "image" && block.src),
    ).toEqual([
      "https://pbs.twimg.com/media/DIAGRAM1?format=jpg&name=small",
      "https://pbs.twimg.com/amplify_video_thumb/1800/img/VIDEOPOSTER.jpg",
    ]);
    const quote = result.blocks.find((block) => block.type === "quote");
    expect(quote && contentText([quote])).toContain("Grace Hopper (@graceh)");
  });

  it("extracts an uncaptured signed-in page by reading the posts on it", async () => {
    const result = await extract({ html: fixture("signed-in-thread.html"), url: THREAD });
    expect(result.extractor.name).toBe("site-x");
    expect(contentText(result.blocks)).toContain("Ask before you delete it.");
  });

  it("reads X's signed-out page structure", async () => {
    const url = "https://x.com/fabianstelzer/status/1893632058049610185";
    const result = await extract({ html: fixture("signed-out-post.html"), url });
    expect(result.extractor.name).toBe("site-x");
    expect(result.type).toBe("tweet");
    expect(result.author).toBe("fabian (@fabianstelzer)");
    const text = contentText(result.blocks);
    expect(text).toContain("fascinating: you can insert glitch tokens into Grok 3");
    expect(text).toContain("for example, if you put FriedGangliaPartyTrap");
    expect(text).not.toContain("not part of the thread");
  });

  it("captures an Article (long-form post) with its title, cover, text and figures (acceptance round 1)", async () => {
    const url = "https://x.com/adalovelace/status/1900000000000000101";
    const posts = readXPosts(parseDocument(fixture("signed-in-article-2026.html")));
    // The status link inside the Article's text is not the post's own permalink.
    expect(posts.map((post) => post.id)).toEqual(["1900000000000000101"]);
    const [post] = posts;
    expect(post?.media).toEqual([]);
    expect(post?.article?.title).toBe("Notes on the Engine, Exactly?");
    expect(post?.article?.cover).toBe("https://pbs.twimg.com/media/COVER1.jpg");
    expect(post?.article?.html).not.toMatch(/style|data-article|tailwind|target=/);

    const html = renderXCapture(selectThread(posts, url), url);
    const result = await extract({ html, url });
    expect(result.extractor.name).toBe("site-x");
    // The Article's own page, which the extension reads the same way (#1085).
    const own = url.replace("/status/", "/article/");
    expect(selectThread(posts, own)).toHaveLength(1);
    expect((await extract({ html: renderXCapture(posts, own), url: own })).blocks).toEqual(
      result.blocks,
    );
    // Saved under the Article's title; the title, the post and the Article's text each once.
    expect(result.title).toBe("Notes on the Engine, Exactly?");
    expect(result.author).toBe("Ada Lovelace (@adalovelace)");
    const text = contentText(result.blocks);
    expect(text.match(/Notes on the Engine/g)).toHaveLength(1);
    expect(text.match(/A long one today/g)).toHaveLength(1);
    for (const passage of [
      "Charles spent this past weekend",
      "arguing for a new engine",
      "at what level",
      "What is a program?",
      "A program is a series of operations",
      "The engine as first drawn.",
    ])
      expect(text).toContain(passage);
    // The author's bio under the Article is not part of it.
    expect(text).not.toContain("Mathematician");
    expect(
      result.blocks.some((b) => b.type === "heading" && contentText([b]) === "What is a program?"),
    ).toBe(true);
    expect(
      result.blocks.filter((b) => b.type === "image").map((b) => b.type === "image" && b.src),
    ).toEqual([
      "https://pbs.twimg.com/media/COVER1.jpg",
      "https://pbs.twimg.com/media/FIGURE1.jpg",
    ]);
  });

  it("reads an Article whose body is split by videos, from the page itself", async () => {
    const url = "https://x.com/enginestudio/status/1900000000000000201";
    const result = await extract({ html: fixture("signed-in-article-video-2026.html"), url });
    expect(result.title).toBe("Try the engine in your own workshop");
    const text = contentText(result.blocks);
    expect(text).toContain("Starting today, the engine runs in three more workshops.");
    expect(text).toContain("Open the workshop settings and choose the engine.");
    expect(text.indexOf("Here is how")).toBeLessThan(text.indexOf("Step one"));
    expect(result.blocks.some((b) => b.type === "quote")).toBe(true);
    expect(
      result.blocks.filter((b) => b.type === "image").map((b) => b.type === "image" && b.src),
    ).toEqual([
      "https://pbs.twimg.com/media/COVER2.jpg",
      "https://pbs.twimg.com/amplify_video_thumb/1/img/POSTER1.jpg",
    ]);
  });
});

describe("an X Article's body (#250)", () => {
  const post: XPostData = {
    id: "1",
    url: "https://x.com/a/status/1",
    handle: "a",
    name: "A",
    time: null,
    text: [],
    media: [],
    card: null,
    article: { title: "T", cover: null, html: '<p>Body text</p><img src="x" onerror="alert(1)">' },
    quoted: null,
  };

  it("is parsed in an inert document, never in the page's own", () => {
    const inert = parseDocument("<html><body></body></html>");
    const page = {
      implementation: { createHTMLDocument: () => inert },
      createElement: () => {
        throw new Error("parsed in the live page");
      },
    } as unknown as Document;
    expect(JSON.stringify(threadBlocks([post], page))).toContain("Body text");
  });

  it("is left out rather than parsed in the live page when no inert document can be made", () => {
    const live = {
      createElement: () => {
        throw new Error("parsed in the live page");
      },
    } as unknown as Document;
    const scope = globalThis as { document?: Document | undefined };
    const saved = scope.document;
    scope.document = live;
    try {
      expect(JSON.stringify(threadBlocks([post]))).not.toContain("Body text");
    } finally {
      scope.document = saved;
    }
  });
});

describe("a thread as content", () => {
  const post = (over: Partial<XPostData> = {}): XPostData => ({
    id: "1",
    url: "https://x.com/adalovelace/status/1",
    handle: "adalovelace",
    name: "Ada Lovelace",
    time: null,
    text: [[{ text: "On engines." }]],
    media: [],
    card: null,
    quoted: null,
    ...over,
  });
  const babbage = {
    ...post({ id: "2", handle: "babbage", name: "Charles Babbage" }),
    url: "https://x.com/babbage/status/2",
    text: [[{ text: "Will it ever be built?" }]],
  };

  it("keeps X's short address when the link's text is not where it leads (#1139)", () => {
    const body = (link: string) =>
      postText(
        parseDocument(`<html><body><p>${link}</p></body></html>`).querySelector("p") as Element,
      );
    const href = (text: string) => body(`<a href="https://t.co/a">${text}</a>`)[0]?.[0]?.href;
    expect(href("https://example.com/long/path…")).toBe("https://example.com/long/path");
    expect(href("example.com/long/pa…")).toBe("https://t.co/a");
    expect(href("read this")).toBe("https://t.co/a");
    expect(href("https://t.co/b")).toBe("https://t.co/a");
  });

  it("shows the post that is answered above the answer, with a link (#1145)", () => {
    const blocks = threadBlocks([post({ answers: babbage })]);
    expect(blocks.map((block) => block.type)).toEqual(["heading", "quote", "paragraph"]);
    expect(blocks[1]).toEqual({
      type: "quote",
      blocks: [
        {
          type: "paragraph",
          content: [
            { text: "In reply to " },
            {
              text: "Charles Babbage (@babbage)",
              marks: ["bold"],
              href: "https://x.com/babbage/status/2",
            },
          ],
        },
        { type: "paragraph", content: [{ text: "Will it ever be built?" }] },
      ],
    });
  });

  it("lists a poll's options with their share (#1145)", () => {
    const poll = {
      options: [
        { label: "Cards", votes: 3 },
        { label: "Gears", votes: 1 },
      ],
      open: false,
    };
    const text = contentText(threadBlocks([post({ poll })]));
    expect(text).toContain("Cards: 75%");
    expect(text).toContain("Gears: 25%");
    expect(text).toContain("Poll: 4 votes.");
    const none = { options: [{ label: "Cards", votes: 0 }], open: true };
    const asked = contentText(threadBlocks([post({ poll: none })]));
    expect(asked).toContain("Cards");
    expect(asked).not.toContain("%");
    expect(asked).toContain("still open when it was saved: 0 votes");
  });

  it("says where posts are missing from a thread (#1136, #1142)", () => {
    const text = (missing: XPostData["missing"]) =>
      contentText(threadBlocks([post(missing ? { missing } : {})]));
    expect(text("before")).toMatch(/Earlier posts of this thread are not here.*On engines/s);
    expect(text("after")).toMatch(/On engines.*This thread goes on\.\s*Read the rest on X/s);
    expect(text("unknown")).toMatch(/On engines.*if there is more\.\s*Read the rest on X/s);
    expect(text(undefined)).not.toContain("Read");
  });

  it("shows a quoted Article as a line that links to it (#1141)", () => {
    const quoted = { ...babbage, text: [], article: { title: null, cover: null, html: "" } };
    const quote = threadBlocks([post({ quoted })]).at(-1);
    expect(quote).toMatchObject({
      blocks: [{}, { content: [{ text: "Article on X", href: "https://x.com/babbage/status/2" }] }],
    });
  });

  it("cuts a title at whole characters (#1141)", () => {
    const family = "👩‍👩‍👧‍👦";
    const title = xTitle([post({ text: [[{ text: `${"a".repeat(98)}${family}bc` }]] })]);
    expect(title).toBe(`Ada Lovelace on X: "${"a".repeat(98)}${family}…"`);
    expect(xTitle([post({ text: [[{ text: "😀".repeat(100) }]] })])).not.toContain("…");
  });

  it("gives the author's own links, not an Article's or another person's (#1144)", async () => {
    const thread = [
      post({
        text: [[{ text: "See " }, { text: "example.com/a", href: "https://example.com/a" }]],
        card: { url: "https://example.com/card", title: "A card" },
        article: {
          title: "T",
          cover: null,
          html: '<p><a href="https://example.com/cited">c</a></p>',
        },
        quoted: { ...babbage, card: { url: "https://example.com/theirs", title: "Theirs" } },
      }),
    ];
    const url = "https://x.com/adalovelace/status/1";
    const result = await extract({ html: renderXCapture(thread, url), url });
    expect(contentText(result.blocks)).toContain("c");
    expect(result.links).toEqual([
      { url: "https://example.com/a", text: "example.com/a" },
      { url: "https://example.com/card", text: "A card" },
    ]);
  });
});
