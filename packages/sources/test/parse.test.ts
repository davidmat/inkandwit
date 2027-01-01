import { describe, expect, it } from "vitest";
import { SourceError } from "../src";
import { type Feed, parseDate, parseFeed } from "../src/feed/parse";
import { htmlToText } from "../src/text";
import { fixture } from "./fixtures";

function feed(name: string, address = "https://feed.example.com/feed"): Feed {
  const parsed = parseFeed(fixture(name), address);
  if (parsed.format === "html") throw new Error(`${name} parsed as a page`);
  return parsed;
}

describe("well-formed feeds", () => {
  it("reads RSS 2.0 with content:encoded, dc:creator and CDATA", () => {
    const parsed = feed("wordpress-rss2.xml");
    expect(parsed).toMatchObject({
      format: "rss",
      title: "Field Notes on Software",
      siteUrl: "https://fieldnotes.example.org/",
    });
    expect(parsed.items).toHaveLength(2);
    const [first] = parsed.items;
    expect(first).toMatchObject({
      id: "https://fieldnotes.example.org/?p=2201",
      url: "https://fieldnotes.example.org/2026/12/queues-beat-cron/",
      title: "Why queues beat cron jobs for pipelines",
      author: "Ana Lima",
      published: Date.UTC(2026, 11, 4, 9, 12, 40),
    });
    // HTML becomes text: paragraphs kept, scripts dropped, entities decoded.
    expect(first?.content).toContain("fail — and retry — on its own.\n\nIdempotent stages");
    expect(first?.content).not.toContain("trackView");
    expect(first?.summary).toMatch(/^A scheduled job/);
  });

  it("reads Atom with escaped HTML content and the alternate link", () => {
    const parsed = feed("github-atom.xml");
    expect(parsed).toMatchObject({
      format: "atom",
      title: "Release notes from widget",
      siteUrl: "https://github.com/example/widget/releases",
    });
    expect(parsed.items[0]).toMatchObject({
      id: "tag:github.com,2008:Repository/1234/v2.1.0",
      url: "https://github.com/example/widget/releases/tag/v2.1.0",
      title: "v2.1.0",
      author: "someone",
      published: Date.UTC(2026, 11, 2, 15, 20, 31),
      content: "What's Changed\n\nFaster parsing by @someone\n\nFix crash on empty input",
    });
  });

  it("reads Atom with xml:base, XHTML content, the feed's author and a date-only update", () => {
    const parsed = feed("blog-atom-xhtml.xml");
    expect(parsed.siteUrl).toBe("https://writing.example.net/");
    expect(parsed.items[0]).toMatchObject({
      url: "https://writing.example.net/posts/sourdough",
      title: "Sourdough & patience",
      author: "Mo Chen",
      published: Date.UTC(2026, 11, 1, 9),
      summary: "It took eleven tries.",
      content: "It took eleven tries.\nThe twelfth was edible.",
    });
    // rel="related" is not the entry's page.
    expect(parsed.items[1]?.url).toBe("https://writing.example.net/posts/link-post");
    expect(parsed.items[1]?.published).toBe(Date.UTC(2026, 10, 20));
  });

  it("reads JSON Feed 1.1 with authors, content_html and external_url", () => {
    const parsed = feed("microblog.json");
    expect(parsed).toMatchObject({ format: "json", title: "Daily Links" });
    expect(parsed.items).toEqual([
      {
        id: "https://links.example.com/2026/12/05/vector-search",
        url: "https://links.example.com/2026/12/05/vector-search",
        title: "Vector search, explained slowly",
        author: "Sam Ortiz",
        published: Date.UTC(2026, 11, 5, 13, 30),
        updated: null,
        summary: null,
        content: "The best introduction I have read. Read it.",
        html: '<p>The best introduction I have read. <a href="https://example.org/vectors">Read it</a>.</p>',
        fullContent: true,
        image: null,
        enclosures: [],
        kind: "excerpt",
      },
      {
        id: "2",
        url: "https://example.org/a-quiet-tool",
        title: null,
        author: "Guest Writer",
        published: Date.UTC(2026, 11, 4, 21),
        updated: null,
        summary: null,
        content: "A quiet tool that does one thing well.",
        html: "<p>A quiet tool that does one thing well.</p>",
        fullContent: true,
        image: null,
        enclosures: [],
        kind: "full",
      },
    ]);
  });

  it("reads JSON Feed 1.0 with numeric ids and relative URLs, skipping non-objects", () => {
    const parsed = feed("jsonfeed-v1.json", "https://old.example.com/feed.json");
    expect(parsed.items.map((i) => [i.id, i.url])).toEqual([
      ["42", "https://old.example.com/posts/42"],
      ["no-url", null],
    ]);
    expect(parsed.items[0]?.author).toBe("Pat");
  });

  it("reads RSS 1.0 (RDF), whose items sit beside the channel", () => {
    const parsed = feed("rss1-rdf.xml");
    expect(parsed.format).toBe("rdf");
    expect(parsed.items.map((i) => [i.url, i.author, i.published])).toEqual([
      ["https://science.example.edu/papers/101", "R. Okafor", Date.UTC(2026, 10, 30, 12)],
      ["https://science.example.edu/papers/102", null, Date.UTC(2026, 10, 29)],
    ]);
  });
});

describe("malformed feeds", () => {
  it("survives a byte-order mark, undeclared HTML entities, raw ampersands and unclosed tags", () => {
    const parsed = feed("malformed-entities.xml");
    expect(parsed.title).toBe("Café & Code Weekly");
    expect(parsed.items.map((i) => i.title)).toEqual([
      "Tom & Jerry’s guide to bold",
      "No closing item tag",
      "Third, after the broken one",
    ]);
    expect(parsed.items[0]).toMatchObject({
      url: "https://cafe.example.com/post?id=1&ref=rss",
      author: "Tom Field",
      summary: "Escaped markup & an unclosed tag",
      published: Date.UTC(2026, 11, 1, 7, 5),
    });
    expect(parsed.items[2]?.published).toBe(Date.UTC(2026, 11, 3, 15));
  });

  it("keeps what arrived of a truncated feed", () => {
    expect(feed("truncated.xml").items.map((i) => i.url)).toEqual([
      "https://cut.example.com/1",
      "https://cut.example.com/2",
    ]);
  });

  it("reads each field on its own: bad dates, relative links, guid-only items, unsafe links", () => {
    const items = feed("odd-fields.xml", "https://odd.example.com/rss").items;
    expect(items.map((i) => i.url)).toEqual([
      "https://odd.example.com/posts/relative",
      "https://odd.example.com/posts/guid-only",
      null, // a guid that is not a permalink is no address
      "https://odd.example.com/posts/untitled",
      "https://odd.example.com/posts/dup",
      "https://odd.example.com/posts/dup",
      null, // javascript: is never an address
      "https://odd.example.com/posts/sept",
    ]);
    expect(items.map((i) => i.published)).toEqual([
      Date.UTC(2026, 10, 29, 8),
      null,
      null,
      Date.UTC(2026, 10, 28, 14, 30),
      null,
      null,
      null,
      Date.UTC(2026, 8, 15, 6),
    ]);
  });

  it("refuses broken JSON and text that is no feed, with a message for the owner", () => {
    expect(() => parseFeed(fixture("broken.json"), "https://x.example.com/")).toThrow(
      new SourceError("the feed is not valid JSON"),
    );
    expect(() => parseFeed(fixture("not-a-feed.txt"), "https://x.example.com/")).toThrow(
      SourceError,
    );
    expect(() => parseFeed("<html-ish><p>hello</p>", "https://x.example.com/")).toThrow(
      "the address did not return a feed",
    );
  });

  it("finds the feeds a web page names", () => {
    expect(parseFeed(fixture("site-page.html"), "https://fieldnotes.example.org/")).toEqual({
      format: "html",
      feeds: [
        "https://fieldnotes.example.org/feed/",
        "https://fieldnotes.example.org/comments/feed/",
      ],
    });
    expect(parseFeed(fixture("page-without-feed.html"), "https://x.example.com/")).toEqual({
      format: "html",
      feeds: [],
    });
  });
});

describe("parseDate", () => {
  it.each([
    ["Mon, 06 Sep 2021 16:45:00 +0000", Date.UTC(2021, 8, 6, 16, 45)],
    ["06 Sep 2021 16:45:00 GMT", Date.UTC(2021, 8, 6, 16, 45)],
    ["Mon, 6 Sep 21 16:45:00 UT", Date.UTC(2021, 8, 6, 16, 45)],
    ["Lun, 06 Sep 2021 16:45:00 +0200", Date.UTC(2021, 8, 6, 14, 45)],
    ["2021-09-06T16:45:00Z", Date.UTC(2021, 8, 6, 16, 45)],
    ["2021-09-06T16:45:00.123+02:00", Date.UTC(2021, 8, 6, 14, 45, 0, 123)],
    ["2021-09-06T16:45", Date.UTC(2021, 8, 6, 16, 45)],
    ["2021-09-06", Date.UTC(2021, 8, 6)],
  ])("reads %s", (value, expected) => {
    expect(parseDate(value)).toBe(expected);
  });

  it.each(["", "  ", "yesterday", "0000-00-00", "Mon, 01 Jan 1970 00:00:00 GMT", "31/12/2026"])(
    "gives up on %j",
    (value) => {
      expect(parseDate(value)).toBeNull();
    },
  );
});

describe("content for the reader (decision 431)", () => {
  it("keeps the full content as HTML, with every author and addresses resolved", () => {
    const parsed = feed("hostile-rss.xml");
    expect(parsed.icon).toBe("https://hostile.example.com/icon.png");
    const [first, second] = parsed.items;
    expect(first?.url).toBe("https://hostile.example.com/posts/survive?a=1&b=2");
    expect(first?.author).toBe("Ana Lima, Bo Chen");
    expect(first?.fullContent).toBe(true);
    expect(first?.html).toContain('<a href="https://hostile.example.com/relative"');
    expect(first?.html).toContain('src="https://hostile.example.com/posts/images/figure.png"');
    // Plain text for the Librarian is made as before: scripts and styles never in it.
    expect(first?.content).not.toMatch(/alert|display: none/);
    expect(first?.summary).toBe("A short summary.");
    // HTML escaped twice is decoded once more.
    expect(second?.html).toMatch(/^<p>A post escaped <em>twice<\/em>/);
    expect(second?.fullContent).toBe(false);
  });

  it("reads enclosures, Media RSS, iTunes authors and the feed's image", () => {
    const parsed = feed("media-rss.xml");
    expect(parsed.icon).toBe("https://cast.example.com/cover.jpg");
    const [first, second] = parsed.items;
    expect(first).toMatchObject({
      author: "Sam Ortiz",
      enclosures: [{ url: "https://cdn.example.com/1.mp3", type: "audio/mpeg", length: 1234 }],
      kind: "full",
    });
    expect(second).toMatchObject({
      author: "Only In iTunes",
      summary: "A description that lives in media:group.\n\nWith a second paragraph.",
      html: "<p>A description that lives in media:group.</p>\n<p>With a second paragraph.</p>",
      image: "https://cdn.example.com/2.jpg",
      enclosures: [{ url: "https://cdn.example.com/2.mp4", type: "video/mp4", length: null }],
    });
  });

  it("serialises Atom XHTML without its div and resolves against xml:base", () => {
    const [first] = feed("blog-atom-xhtml.xml").items;
    expect(first?.html).not.toMatch(/^<div/);
    expect(first?.html).toContain("<em>eleven</em> tries");
  });

  it("keeps an image-only entry, and reads the entry's update time", () => {
    const parsed = parseFeed(
      `<feed xmlns="http://www.w3.org/2005/Atom"><title>Comics</title><entry><title>One</title><id>https://comics.example.com/1</id><link href="https://comics.example.com/1"/><updated>2026-12-07T00:00:00Z</updated><summary type="html">&lt;img src="/c/1.png" alt="A comic"&gt;</summary></entry></feed>`,
      "https://comics.example.com/atom.xml",
    );
    if (parsed.format === "html") throw new Error("parsed as a page");
    expect(parsed.items[0]).toMatchObject({
      html: '<img src="https://comics.example.com/c/1.png" alt="A comic">',
      updated: Date.UTC(2026, 11, 7),
      published: Date.UTC(2026, 11, 7),
      kind: "full",
    });
  });
});

describe("full, excerpt or none (decision 440)", () => {
  const item = (over: Record<string, unknown>) =>
    parseFeed(
      `<rss><channel><title>T</title>${[0, 1, 2]
        .map(
          (i) =>
            `<item><title>Post ${i}</title><link>https://x.example.com/${i}</link>${over.body ?? ""}</item>`,
        )
        .join("")}</channel></rss>`,
      "https://x.example.com/feed",
    );
  const kinds = (body: string) => {
    const parsed = item({ body });
    return parsed.format === "html" ? [] : parsed.items.map((i) => i.kind);
  };

  it("classes an entry without text as none, and a teaser that leads on as an excerpt", () => {
    expect(kinds("")).toEqual(["none", "none", "none"]);
    expect(kinds("<description>Comments</description>")).toEqual(["none", "none", "none"]);
    expect(
      kinds("<description>A new release of the tool is ready for testing today.</description>"),
    ).toEqual(["excerpt", "excerpt", "excerpt"]);
    const words = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
    expect(kinds(`<description>${words} Read the full story at Example.</description>`)[0]).toBe(
      "excerpt",
    );
    expect(kinds(`<description>${words}.</description>`)[0]).toBe("full");
  });

  it("takes a closing Source link on its own line as a teaser, not a post ending in the word", () => {
    const words = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
    expect(
      kinds(
        `<description><![CDATA[<p>${words}.</p><p><a href="/a">Source</a></p>]]></description>`,
      )[0],
    ).toBe("excerpt");
    expect(
      kinds(
        `<description><![CDATA[<p>${words} and the code is open source</p>]]></description>`,
      )[0],
    ).toBe("full");
  });

  it("classes a post with headings or code in its content as full", () => {
    expect(
      kinds(
        "<content:encoded><![CDATA[<h2>Setup</h2><p>Install it.</p><pre><code>npm i</code></pre>]]></content:encoded>",
      )[0],
    ).toBe("full");
  });
});

describe("JSON Feed entries of pictures alone (#277)", () => {
  it("keeps the picture and counts the entry as whole", () => {
    const parsed = parseFeed(
      JSON.stringify({
        version: "https://jsonfeed.org/version/1.1",
        title: "Comics",
        items: [
          { id: "1", url: "https://comics.example.com/1", content_html: '<img src="/1.png">' },
        ],
      }),
      "https://comics.example.com/feed.json",
    );
    if (parsed.format === "html") throw new Error("parsed as a page");
    expect(parsed.items[0]).toMatchObject({ content: null, fullContent: true });
    expect(parsed.items[0]?.html).toContain("https://comics.example.com/1.png");
  });

  it("uses the summary when the HTML beside it has no text, such as a tracking pixel", () => {
    const parsed = parseFeed(
      JSON.stringify({
        version: "https://jsonfeed.org/version/1.1",
        title: "Beacons",
        items: [
          {
            id: "1",
            url: "https://beacons.example.com/1",
            content_html: '<img src="https://track.example/p.gif" width="1" height="1">',
            summary: "The real text of the entry.",
          },
        ],
      }),
      "https://beacons.example.com/feed.json",
    );
    if (parsed.format === "html") throw new Error("parsed as a page");
    expect(parsed.items[0]).toMatchObject({
      fullContent: false,
      html: expect.stringContaining("The real text of the entry."),
    });
    expect(parsed.items[0]?.html).not.toContain("p.gif");
  });

  it("uses the entry's text when the HTML beside it has no text, such as a tracking pixel", () => {
    const parsed = parseFeed(
      JSON.stringify({
        version: "https://jsonfeed.org/version/1.1",
        title: "Beacons",
        items: [
          {
            id: "1",
            url: "https://beacons.example.com/1",
            content_html: '<img src="https://track.example/p.gif" width="1" height="1">',
            content_text: "The whole text of the entry.",
          },
        ],
      }),
      "https://beacons.example.com/feed.json",
    );
    if (parsed.format === "html") throw new Error("parsed as a page");
    expect(parsed.items[0]).toMatchObject({
      content: "The whole text of the entry.",
      fullContent: true,
      html: expect.stringContaining("The whole text of the entry."),
    });
    expect(parsed.items[0]?.html).not.toContain("p.gif");
  });
});

it("never cuts an entry's markup in the middle of a tag", () => {
  const endless = `<p>${'<b title="long">word '.repeat(60_000)}`;
  const json = parseFeed(
    JSON.stringify({
      version: "https://jsonfeed.org/version/1.1",
      title: "Long",
      items: [{ id: "1", url: "https://long.example.org/1", content_html: endless }],
    }),
    "https://long.example.org/feed",
  );
  const atom = parseFeed(
    `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>One</title><content type="html"><![CDATA[${endless}]]></content></entry></feed>`,
    "https://long.example.org/feed",
  );
  for (const feed of [json, atom]) {
    if (feed.format === "html") throw new Error("no feed");
    expect(feed.items[0]?.html ?? null, feed.format).toBeNull();
  }
});

// Two entries of a million characters: half a second alone, and many times that on a busy runner.
it("keeps the first blocks of a long entry whose markup is written with entities", {
  timeout: 30_000,
}, () => {
  const long = `&amp;lt;p&amp;gt;${"A paragraph of it. ".repeat(50)}&amp;lt;/p&amp;gt;`.repeat(
    1_200,
  );
  for (const body of [
    `<rss version="2.0"><channel><title>Long</title><item><title>One</title><description>${long}</description></item></channel></rss>`,
    `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>One</title><content type="html">${long}</content></entry></feed>`,
  ]) {
    const feed = parseFeed(body, "https://long.example.org/feed");
    if (feed.format === "html") throw new Error("no feed");
    const html = feed.items[0]?.html ?? "";
    expect(html.startsWith("<p>A paragraph of it. "), feed.format).toBe(true);
    expect(html.endsWith("</p>")).toBe(true);
    expect(html.length).toBeGreaterThan(900_000);
  }
});

it("reads every entry of a feed whose entries hold line breaks that nothing closes", () => {
  const item = `<item><title>One</title><description>${"Words<br>".repeat(50)}</description></item>`;
  const feed = parseFeed(
    `<rss version="2.0"><channel><title>Breaks</title>${item.repeat(400)}</channel></rss>`,
    "https://breaks.example.org/feed",
  );
  if (feed.format === "html") throw new Error("no feed");
  expect(feed.items).toHaveLength(400);
});

describe("a feed that is made to be slow (#1150)", () => {
  const MANY = 1_000_000;
  const many = (text: string) => text.repeat(Math.ceil(MANY / text.length));
  const rss = (items: string) =>
    `<rss version="2.0"><channel><title>Slow</title>${items}</channel></rss>`;
  const atom = (entries: string) => `<feed xmlns="http://www.w3.org/2005/Atom">${entries}</feed>`;
  const entry = (fields: string) => rss(`<item><title>One</title>${fields}</item>`);
  const cdata = (text: string) => `<![CDATA[${text}]]>`;

  it.each([
    ["comments never closed", entry(`<description>${cdata(many("<!-- "))}</description>`)],
    ["scripts never closed", entry(`<description>${cdata(many("<script "))}</description>`)],
    ["tags never closed", entry(`<description>${cdata(many("<p "))}</description>`)],
    ["brackets before one tag", entry(`<description>${cdata(`${many("<")}<p>`)}</description>`)],
    ["escaped tags", entry(`<description>${cdata(many("&lt;a "))}</description>`)],
    ["an endless author", entry(`<author>${cdata(many("(a@b."))}</author>`)],
    ["an endless address", entry(`<author>${cdata(many("a@"))}</author>`)],
    ["entries never closed", rss(many("<item><title>One"))],
    ["elements never closed", entry(many("<b>"))],
    ["Atom entries never closed", atom(many("<entry><title>One</title><content>One"))],
    ["Atom markup never closed", atom(many('<entry><content type="html">One &lt;b '))],
  ])("reads %s in the time its length asks for", (_name, body) => {
    const started = performance.now();
    const feed = parseFeed(body, "https://slow.example.org/feed");
    // Some tens of milliseconds here; what grew with the square of it took minutes.
    expect(performance.now() - started).toBeLessThan(4000);
    expect(feed.format).toBe(body.startsWith("<rss") ? "rss" : "atom");
  });

  it("takes out what is never shown, and keeps what a missing closing leaves", () => {
    expect(
      htmlToText("<p>One<!-- no --> <script>no</script ><STYLE>no</style>two</p><!-- <p>three</p>"),
    ).toBe("One two\n\nthree");
    expect(htmlToText("a <!-- <script> --> b <script>no</script> 1 < 2")).toBe("a b 1 < 2");
  });

  it("ends a field where the next entry begins", () => {
    const feed = parseFeed(rss("<item><title>One<item><title>Two"), "https://slow.example.org/");
    expect(feed.format === "rss" && feed.items.map((i) => i.title)).toEqual(["One", "Two"]);
  });
});
