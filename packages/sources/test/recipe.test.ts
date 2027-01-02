import { describe, expect, it } from "vitest";
import { feedConnector } from "../src/feed/connector";
import { parseFeed } from "../src/feed/parse";
import {
  decodePage,
  MAX_PAGE_ENTRIES,
  pageDate,
  pageOutline,
  pageTitle,
  type Recipe,
  readRecipe,
  robotsAllow,
  robotsFor,
  runRecipe,
  writeAtom,
  writeJsonFeed,
} from "../src/recipe";

const PAGE = `<!doctype html><html><head><title>News | Example</title>
<meta property="og:title" content="Example news"></head><body>
<nav><a href="/">Home</a></nav>
<ul class="posts">
<li class="post"><h2><a href="/news/one#top">One &amp; only</a></h2><time datetime="2026-12-20T10:00:00Z">Dec 20</time><p>The first.</p></li>
<li class="post"><h2><a href="two">Two</a></h2><span class="when">December 18, 2026</span></li>
<li class="post"><h2><a href="/news/one">One again</a></h2></li>
<li class="post"><h2><a href="mailto:a@example.com">Mail</a></h2></li>
<li class="post"><h2><a href="/news/">The page itself</a></h2></li>
<li class="post"><h2><a href="/news/three"></a></h2></li>
</ul></body></html>`;
const ADDRESS = "https://example.com/news/";
const RECIPE: Recipe = {
  entry: "li.post",
  link: "h2 a",
  title: null,
  date: "time, .when",
  summary: "p",
};

describe("a page that says its charset only in itself (#1080)", () => {
  // Written as windows-1252, where a dash is 0x96.
  const bytes = (text: string) =>
    Uint8Array.from(text.replace("–", "\u0096"), (c) => c.charCodeAt(0));

  it("gives the town's news its accents, in its name, its entries and the model's outline", () => {
    const town = `<!doctype html><html><head><meta http-equiv="Content-Type" content="text/html; charset=windows-1252"><title>Actualités – Mairie</title></head><body><ul>
<li class="n"><a href="/a">Réunion du conseil à 18 h</a> <span class="d">3 January 2026</span></li>
<li class="n"><a href="/b">Fête de l'été: programme</a> <span class="d">2 January 2026</span></li></ul></body></html>`;
    const page = decodePage(bytes(town), "text/html");
    expect(pageTitle(page)).toBe("Actualités – Mairie");
    const recipe = { entry: "li.n", link: "a", title: null, date: ".d", summary: null };
    expect(runRecipe(page, "https://mairie.example/", recipe).map((e) => e.title)).toEqual([
      "Réunion du conseil à 18 h",
      "Fête de l'été: programme",
    ]);
    expect(pageOutline(page)).toContain("Réunion du conseil à 18 h");
  });

  it("names the page in Add's check as it names itself", async () => {
    const cafe = `<!doctype html><html><head><meta charset="iso-8859-1"><title>Café Müller</title><link rel="alternate" type="application/rss+xml" href="/feed"></head></html>`;
    const io = {
      now: 0,
      fetch: async () => new Response(bytes(cafe), { headers: { "Content-Type": "text/html" } }),
    };
    expect(JSON.stringify(await feedConnector.recognise?.("https://cafe.example/", io))).toContain(
      "Café Müller",
    );
  });
});

describe("running a recipe", () => {
  it("reads title, absolute link, date and summary, each address once", () => {
    expect(runRecipe(PAGE, ADDRESS, RECIPE)).toEqual([
      {
        url: "https://example.com/news/one",
        title: "One & only",
        published: Date.UTC(2026, 11, 20, 10),
        summary: "The first.",
      },
      {
        url: "https://example.com/news/two",
        title: "Two",
        published: Date.UTC(2026, 11, 18),
        summary: null,
      },
    ]);
  });

  it("takes the entry's own element as the link, and the page's base address", () => {
    const html = `<html><head><base href="https://cdn.example.com/a/"></head><body>
      <a class="card" href="x"><h3>Ex</h3></a><a class="card" href="y"><h3>Why</h3></a></body></html>`;
    const found = runRecipe(html, ADDRESS, {
      entry: "a.card",
      link: null,
      title: "h3",
      date: null,
      summary: null,
    });
    expect(found.map((e) => [e.url, e.title])).toEqual([
      ["https://cdn.example.com/a/x", "Ex"],
      ["https://cdn.example.com/a/y", "Why"],
    ]);
  });

  it("reads a date an element only carries, and a title that is a picture (#1173)", () => {
    const row = (title: string, date: string) => `<li class="post"><h2>${title}</h2>${date}</li>`;
    const page = `<html><body><ul>
      ${row('<a href="/a"><img alt="First story"></a>', '<span class="when" title="2026-12-20T10:00:00Z">3 days ago</span>')}
      ${row('<a href="/b" aria-label="Second story"></a>', '<span class="when"><abbr title="December 18, 2026">last week</abbr></span>')}
      ${row('<a href="/c">Third</a>', '<span class="when" data-date="1766000000">recently</span>')}
      ${row('<a href="/d">Fourth</a>', '<meta class="when" itemprop="datePublished" content="2026-12-01">')}
    </ul></body></html>`;
    expect(
      runRecipe(page, ADDRESS, { ...RECIPE, date: ".when" }).map((e) => [e.title, e.published]),
    ).toEqual([
      ["First story", Date.UTC(2026, 11, 20, 10)],
      ["Second story", Date.UTC(2026, 11, 18)],
      ["Third", 1_766_000_000_000],
      ["Fourth", Date.UTC(2026, 11, 1)],
    ]);
    const outline = pageOutline(page);
    for (const seen of ['alt="First story"', 'aria-label="Second', "title=", "data-date=", "<meta"])
      expect(outline).toContain(seen);
  });

  it("reads an entry made of elements side by side (#1173)", () => {
    const term = (n: number) =>
      `<dt><a href="/${n}">arXiv:${n}</a></dt><dd><div class="t">Paper ${n}</div><i>${n} Dec 2026</i></dd>`;
    const list = `<html><body><dl>${term(1)}${term(2)}<dt><a href="/3">arXiv:3</a></dt></dl></body></html>`;
    for (const step of ["+", "~"])
      expect(
        runRecipe(list, ADDRESS, {
          entry: "dt",
          link: "a",
          title: `${step} dd .t`,
          date: `${step} dd i`,
          summary: null,
        }).map((e) => [e.url, e.title, e.published]),
        step,
      ).toEqual([
        ["https://example.com/1", "Paper 1", Date.UTC(2026, 11, 1)],
        ["https://example.com/2", "Paper 2", Date.UTC(2026, 11, 2)],
      ]);
    expect(readRecipe({ entry: "+ dt", link: "a" })).toBeNull();
  });

  it("stops at its limit", () => {
    const rows = Array.from(
      { length: 200 },
      (_, i) => `<li class="post"><h2><a href="/${i}">${i}</a></h2></li>`,
    );
    expect(runRecipe(`<html><body>${rows.join("")}</body></html>`, ADDRESS, RECIPE)).toHaveLength(
      MAX_PAGE_ENTRIES,
    );
  });

  it("names the selector that cannot be read", () => {
    expect(() => runRecipe(PAGE, ADDRESS, { ...RECIPE, link: "h2 >>> [" })).toThrow(
      "the recipe's selector for the link cannot be read",
    );
  });

  it("takes time by the page's length, whatever the selector and however deep the page", {
    timeout: 60_000,
  }, () => {
    const deep = (n: number, inside: string) =>
      `<html><body>${"<div>".repeat(n)}${inside}${"</div>".repeat(n)}</body></html>`;
    const list = '<li class="p"><a href="/1">One</a></li><li class="p"><a href="/2">Two</a></li>';
    const chain = `section ${"div ".repeat(11)}li.p`;
    const began = performance.now();
    expect(
      runRecipe(deep(30, list), ADDRESS, { ...RECIPE, entry: chain, link: "a", date: null }),
    ).toEqual([]);
    runRecipe(deep(8_000, "<h3><a href='/1'>One</a></h3>"), ADDRESS, {
      ...RECIPE,
      entry: "div:has(h3 a)",
    });
    // A few milliseconds, where trying every way to fit the chain would take half an hour.
    expect(performance.now() - began).toBeLessThan(20_000);
  });

  it("refuses a selector it cannot answer, before a feed is made with it", () => {
    for (const entry of ["li >>> a", "li:has-text(news)", "li::before", "a || b", "li:hover"])
      expect(readRecipe({ entry }), entry).toBeNull();
    for (const entry of ["ul > li:has(> h2 a)", "li:not(.ad):nth-child(2n+1)", 'a[href^="/news/"]'])
      expect(readRecipe({ entry }), entry).not.toBeNull();
  });

  it("reads a recipe only from data shaped like one", () => {
    expect(readRecipe({ entry: " li ", link: "", title: "h2", other: 1 })).toEqual({
      entry: "li",
      link: null,
      title: "h2",
      date: null,
      summary: null,
    });
    for (const no of [null, "li", {}, { entry: "" }, { entry: 3 }, { entry: "x".repeat(301) }])
      expect(readRecipe(no)).toBeNull();
  });

  it("names the page", () => {
    expect(pageTitle(PAGE)).toBe("Example news");
    expect(pageTitle("<html><head><title> A\n b </title></head></html>")).toBe("A b");
    expect(pageTitle("<html></html>")).toBeNull();
  });
});

describe("dates on a page", () => {
  const day = Date.UTC(2026, 11, 2);
  it.each([
    ["2026-12-02", day],
    ["2026/12/2", day],
    ["Posted on December 2nd, 2026 by Ann", day],
    ["2 Dec 2026", day],
    ["2 December, 2026 · 5 min", day],
    ["Dec. 2, 2026", day],
    ["December 2026", Date.UTC(2026, 11, 1)],
    ["2026-12-02T08:30:00+01:00", Date.UTC(2026, 11, 2, 7, 30)],
    ["2. Dezember 2026", day],
    ["2 décembre 2026", day],
    ["2 december 2026", day],
    ["2 de diciembre de 2026", day],
    ["1er mars 2026", Date.UTC(2026, 2, 1)],
    ["3. März 2026", Date.UTC(2026, 2, 3)],
    ["2026年12月2日", day],
    ["02.12.2026", day],
    ["Dec 2, 2026 at 2:30 PM EST", Date.UTC(2026, 11, 2, 19, 30)],
    ["Sold out 2026", null],
    ["02/12/2026", null],
    ["3 days ago", null],
    ["February 31, 2026", null],
    ["Mayor of 2026", null],
    ["", null],
  ])("%s", (text, at) => {
    expect(pageDate(text)).toBe(at);
  });
});

describe("the outline of a page", () => {
  it("keeps what selectors need and shortens long lists", () => {
    const rows = Array.from(
      { length: 40 },
      (_, i) => `<li class="post"><a href="/${i}">Post ${i}</a></li>`,
    );
    const outline = pageOutline(
      `<html><body><script>var secret</script><ul id="list">${rows.join("")}</ul><footer>End</footer></body></html>`,
    );
    expect(outline).toContain('<ul id="list">');
    expect(outline).toContain('<a href="/5">');
    expect(outline).not.toContain('<a href="/6">');
    expect(outline).toContain("End");
    expect(outline).not.toContain("secret");
  });

  it("reads a page that leaves its body tag out", () => {
    const outline = pageOutline(
      "<!doctype html><title>Notes</title><ul class=posts><li><a href=/a>One</a><li><a href=/b>Two</a></ul>",
    );
    expect(outline).toContain('<ul class="posts">');
    expect(outline).toContain('<a href="/b">');
  });

  it("gives up the site's menus before the list, on a page that is too long", () => {
    const menu = Array.from({ length: 60 }, (_, i) => `<b class="m${i}">Menu ${i}</b>`).join("");
    const entry = '<article><header><a href="/a">One</a></header></article>';
    const page = `<html><body><header>${menu}</header><nav>${menu}</nav><main>${entry}</main></body></html>`;
    expect(pageOutline(page)).toContain("Menu 3");
    const short = pageOutline(page, 1000);
    expect(short).not.toContain("Menu 3");
    // An entry's own header stays.
    expect(short).toContain('<a href="/a">');
  });

  it("shortens entries shown whole, so more than the first is seen", () => {
    const whole = (n: number) =>
      `<article class="post"><h2><a href="/${n}">Post ${n}</a></h2>${"<p>Some words of it.</p><pre>code</pre>".repeat(80)}</article>`;
    const outline = pageOutline(`<html><body>${[1, 2, 3].map(whole).join("")}</body></html>`, 3000);
    expect(outline).toContain('<a href="/1">');
    expect(outline).toContain('<a href="/3">');
  });

  it("stays within its limit", () => {
    const deep = Array.from({ length: 500 }, (_, i) => `<div class="c${i}">Text ${i}</div>`).join(
      "",
    );
    expect(pageOutline(`<html><body>${deep}</body></html>`, 2000).length).toBeLessThanOrEqual(2000);
  });
});

describe("writing the feed", () => {
  const feed = {
    id: "https://feeds.example.com/abc",
    title: 'News <of> "today" & more',
    siteUrl: ADDRESS,
    updated: Date.UTC(2026, 11, 20),
    entries: [
      {
        url: "https://example.com/a?b=1&c=2",
        title: "A <b>bold</b> \u0007claim & more",
        published: Date.UTC(2026, 11, 20),
        summary: "Short & sweet",
      },
      {
        url: "https://example.com/b",
        title: "Plain",
        published: Date.UTC(2026, 11, 19),
        summary: null,
      },
    ],
  };

  it.each([
    ["atom", writeAtom(feed, `${feed.id}.atom`)],
    [
      "json",
      writeJsonFeed(
        {
          ...feed,
          entries: feed.entries.map((e) => ({ ...e, title: e.title.replace("\u0007", "") })),
        },
        `${feed.id}.json`,
      ),
    ],
  ])("as %s reads back as it was", (format, body) => {
    const read = parseFeed(body, `${feed.id}.${format}`);
    if (read.format === "html") throw new Error("not a feed");
    expect(read.format).toBe(format);
    expect(read.title).toBe(feed.title);
    expect(read.siteUrl).toBe(ADDRESS);
    expect(read.items.map((i) => [i.id, i.url, i.title, i.published, i.summary])).toEqual([
      [
        feed.entries[0]?.url,
        feed.entries[0]?.url,
        "A <b>bold</b> claim & more",
        feed.entries[0]?.published,
        "Short & sweet",
      ],
      [feed.entries[1]?.url, feed.entries[1]?.url, "Plain", feed.entries[1]?.published, null],
    ]);
  });
});

describe("robots.txt", () => {
  it("is kept as the rules for this robot alone, which say the same", () => {
    const at = (path: string) => `https://a.example${path}`;
    const others = Array.from(
      { length: 20_000 },
      (_, i) => `User-agent: bot-${i}\nDisallow: /${i}\n`,
    ).join("");
    const all = `${others}User-agent: *\nDisallow: /a # a note\nAllow: /a/b\nDisallow: /*.php$\nDisallow: /%7Ejo\nDisallow: /a\nSitemap: https://a.example/s.xml\n`;
    const kept = robotsFor(all, 1_000) as string;
    expect(kept.length).toBeLessThan(100);
    for (const path of ["/", "/a", "/a/b", "/x.php", "/x.php?a=1", "/~jo", "/7", "/b"])
      expect(robotsAllow(kept, at(path)), path).toBe(robotsAllow(all, at(path)));
    // A group of its own goes before the one for everybody, and keeps doing so.
    const own = robotsFor(`${all}\nUser-agent: LibraryBot\nDisallow: /b\n`, 1_000) as string;
    expect(robotsAllow(own, at("/a"))).toBe(true);
    expect(robotsAllow(own, at("/b"))).toBe(false);
    expect(robotsFor("User-agent: LibraryBot\nDisallow:\n", 1_000)).toBe("");
    // Rules that do not fit are no rules to keep half of.
    expect(robotsFor(all, 20)).toBeNull();
  });

  const at = (path: string) => `https://example.com${path}`;
  it("follows the group that names the robot, else the one for all", () => {
    const robots =
      "User-agent: *\nDisallow: /\n\nUser-agent: Other\nUser-agent: LibraryBot\nDisallow: /private # no\n";
    expect(robotsAllow(robots, at("/news"))).toBe(true);
    expect(robotsAllow(robots, at("/private/x"))).toBe(false);
    expect(robotsAllow(robots, at("/news"), "someone")).toBe(false);
  });

  it("lets the longest rule win, and an allow win a tie", () => {
    const robots = "User-agent: *\nDisallow: /a\nAllow: /a/b\nDisallow: /c\nAllow: /c\nDisallow:\n";
    expect(robotsAllow(robots, at("/a/x"))).toBe(false);
    expect(robotsAllow(robots, at("/a/b/c"))).toBe(true);
    expect(robotsAllow(robots, at("/c"))).toBe(true);
    expect(robotsAllow("", at("/a"))).toBe(true);
  });

  it("reads wildcards and the end mark", () => {
    const robots = "User-agent: *\nDisallow: /*.php$\nDisallow: /*/feed/*x\nDisallow: /%7Ejo\n";
    expect(robotsAllow(robots, at("/a/b.php"))).toBe(false);
    expect(robotsAllow(robots, at("/a/b.php?x=1"))).toBe(true);
    expect(robotsAllow(robots, at("/a/feed/abcx"))).toBe(false);
    expect(robotsAllow(robots, at("/a/feed/abc"))).toBe(true);
    expect(robotsAllow(robots, at("/~jo/page"))).toBe(false);
  });
});
