/**
 * Finding a site's feeds from an address on it (decisions 1010 and 1011), against made-up sites and
 * against the saved pages of the extraction corpus whose sites' feeds are in the feed corpus.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type SourceIo, withScheme } from "../src";
import { feedConnector } from "../src/feed/connector";
import { MAX_FOUND, MAX_READS } from "../src/feed/discover";
import { hostFeeds, youTubePageFeed } from "../src/feed/hosts";
import { fixture } from "./fixtures";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

type Served = string | { status: number; location?: string } | "down";

/** A stand-in for the internet; anything not listed answers 404. */
function web(routes: Record<string, Served>) {
  const asked: string[] = [];
  const io: SourceIo = {
    now: Date.UTC(2026, 11, 22),
    async fetch(input) {
      asked.push(input);
      const served = routes[input];
      if (served === undefined) return new Response("not found", { status: 404 });
      if (served === "down") throw new Error("connection refused");
      if (typeof served === "string") return new Response(served);
      return new Response("", {
        status: served.status,
        headers: served.location ? { Location: served.location } : {},
      });
    },
  };
  const discover = async (address: string) => {
    const discovery = await feedConnector.discover?.({ address }, io);
    if (!discovery) throw new Error("the connector does not discover");
    return discovery;
  };
  return { asked, discover };
}

const page = (body = "", head = "") =>
  `<!doctype html><html><head><title>A site</title>${head}</head><body>${body}</body></html>`;
const named = (href: string, type = "application/rss+xml") =>
  `<link rel="alternate" type="${type}" href="${href}">`;

/** A small feed whose entries are under `site`. */
const rss = (title: string, site: string, n = 2, text = "A line.") =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title><link>${site}</link>${Array.from(
    { length: n },
    (_, i) =>
      `<item><title>${title} ${i + 1}</title><link>${site}${i + 1}</link><description>${text}</description><pubDate>${new Date(Date.UTC(2026, 11, 1 + i)).toUTCString()}</pubDate></item>`,
  ).join("")}</channel></rss>`;

const addresses = (found: { settings: Record<string, string> }[]) =>
  found.map((f) => f.settings.address);

describe("discovery", () => {
  const SITE = "https://site.example.org/";

  it("answers a feed's own address with that feed alone, and what it holds", async () => {
    const { asked, discover } = web({ [`${SITE}feed`]: rss("Notes", SITE, 5) });
    const { found, problem } = await discover(`${SITE}feed`);
    expect(problem).toBeNull();
    expect(found).toEqual([
      {
        settings: { address: `${SITE}feed` },
        title: "Notes",
        detail: "RSS",
        latest: [
          { title: "Notes 5", publishedAt: Date.UTC(2026, 11, 5) },
          { title: "Notes 4", publishedAt: Date.UTC(2026, 11, 4) },
          { title: "Notes 3", publishedAt: Date.UTC(2026, 11, 3) },
        ],
        self: true,
      },
    ]);
    expect(asked).toEqual([`${SITE}feed`]);
  });

  it("offers every feed a page names, comments last, and leaves out what is no feed", async () => {
    const { discover } = web({
      [SITE]: page(
        "",
        named("/comments/feed/") + named("/feed/") + named("/links.xml") + named("/broken.xml"),
      ),
      [`${SITE}comments/feed/`]: rss("Comments for Site", `${SITE}c/`),
      [`${SITE}feed/`]: rss("Site", `${SITE}p/`),
      [`${SITE}links.xml`]: rss("Links", `${SITE}l/`),
      [`${SITE}broken.xml`]: page("Not here"),
    });
    const { found } = await discover(SITE);
    expect(found.map((f) => f.title)).toEqual(["Site", "Links", "Comments for Site"]);
    expect(found.every((f) => !f.self)).toBe(true);
  });

  it("keeps a feed of few entries apart from the site's, though they start alike", async () => {
    // The tag's only post is the site's newest; the releases and tags of a young repository match.
    const few = (title: string, n: number) => rss("Post", SITE, n).replace("Post", title);
    const { discover } = web({
      [SITE]: page("", named("/feed") + named("/tag/a/feed") + named("/releases") + named("/tags")),
      [`${SITE}feed`]: few("Site", 6),
      [`${SITE}tag/a/feed`]: few("Tag a", 1),
      [`${SITE}releases`]: few("Releases", 2),
      [`${SITE}tags`]: few("Tags", 2),
    });
    expect(addresses((await discover(SITE)).found)).toEqual([
      `${SITE}feed`,
      `${SITE}tag/a/feed`,
      `${SITE}releases`,
      `${SITE}tags`,
    ]);
  });

  it("offers one feed in two formats or at two addresses once, as the one with whole articles", async () => {
    const whole = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
    const { discover } = web({
      [SITE]: page("", named("/short.xml") + named("/full.xml") + named("/also.xml")),
      [`${SITE}short.xml`]: rss("Site", SITE, 2, "An opening…"),
      [`${SITE}full.xml`]: rss(
        "Site",
        SITE,
        2,
        `&lt;h2&gt;Part&lt;/h2&gt;&lt;p&gt;${whole}.&lt;/p&gt;`,
      ),
      [`${SITE}also.xml`]: { status: 301, location: `${SITE}full.xml` },
    });
    expect(addresses((await discover(SITE)).found)).toEqual([`${SITE}full.xml`]);
  });

  it("says so when a known site shows its page and not its feed", async () => {
    const { discover } = web({ "https://www.reddit.com/r/programming/": page("A wall") });
    expect(await discover("https://www.reddit.com/r/programming/")).toEqual({
      found: [],
      problem: "This site has a feed for this address, but does not let it be read.",
    });
  });

  it("finds a feed only linked in the page's text, and no other site's", async () => {
    const { asked, discover } = web({
      [SITE]: page(
        `<a href="https://other.example.com/feed">A friend</a> <a href="/about">About</a>
         <a href="/blog/atom.xml">Subscribe</a> <a href="https://feeds.example.net/site">RSS</a>`,
      ),
      [`${SITE}blog/atom.xml`]: rss("Blog", `${SITE}b/`),
      "https://feeds.example.net/site": rss("Everything", `${SITE}e/`),
    });
    expect((await discover(SITE)).found.map((f) => f.title)).toEqual(["Blog", "Everything"]);
    expect(asked).not.toContain("https://other.example.com/feed");
    expect(asked).not.toContain(`${SITE}about`);
  });

  it("goes from an article to the site's front page when the article names nothing", async () => {
    const { asked, discover } = web({
      [`${SITE}2026/an-essay`]: page("An essay"),
      [SITE]: page("", named("/everything.xml")),
      [`${SITE}everything.xml`]: rss("Site", SITE),
    });
    expect(addresses((await discover(`${SITE}2026/an-essay`)).found)).toEqual([
      `${SITE}everything.xml`,
    ]);
    // Found, so no address was guessed.
    expect(asked).toHaveLength(3);
  });

  it("tries the usual addresses, the section's before the site's", async () => {
    const { asked, discover } = web({
      [`${SITE}blog/`]: page(),
      [`${SITE}blog/index.xml`]: rss("Blog", `${SITE}blog/`),
      [`${SITE}rss.xml`]: rss("Site", SITE),
    });
    expect(addresses((await discover(`${SITE}blog/`)).found)).toEqual([`${SITE}blog/index.xml`]);
    expect(asked).not.toContain(`${SITE}rss.xml`);
    // Nothing is asked twice.
    expect(new Set(asked).size).toBe(asked.length);
  });

  it("tries WordPress's own feeds when a WordPress page names none", async () => {
    const { discover } = web({
      [SITE]: page('<img src="/wp-content/uploads/a.png">'),
      [`${SITE}feed/`]: rss("Site", SITE),
      [`${SITE}comments/feed/`]: rss("Comments for Site", `${SITE}c/`),
    });
    expect((await discover(SITE)).found).toHaveLength(2);
  });

  it("still finds the feed of a site that refuses to show its page", async () => {
    const { discover } = web({ [SITE]: { status: 403 }, [`${SITE}feed`]: rss("Site", SITE) });
    expect(addresses((await discover(SITE)).found)).toEqual([`${SITE}feed`]);
  });

  it("says why an address could not be read, and leaves a dead or private host alone", async () => {
    const { asked, discover } = web({
      [SITE]: "down",
      "https://refuses.example.org/": { status: 403 },
      "https://inward.example.org/": { status: 302, location: "http://169.254.169.254/latest" },
      "https://quiet.example.org/": page("Nothing"),
    });
    expect(await discover(SITE)).toEqual({ found: [], problem: "The site did not answer." });
    expect(asked).toEqual([SITE]);
    expect(await discover("https://inward.example.org/")).toEqual({
      found: [],
      problem: "This address is not on the public web.",
    });
    expect(asked.some((a) => a.includes("169.254"))).toBe(false);
    expect((await discover("https://refuses.example.org/")).problem).toBe(
      "The site refused to show this page.",
    );
    expect((await discover("https://gone.example.org/x")).problem).toBe(
      "There is no page at this address.",
    );
    // A page that was read and names nothing is no problem: there is only nothing to offer.
    expect(await discover("https://quiet.example.org/")).toEqual({ found: [], problem: null });
  });

  it("keeps to a number of addresses, however many a page links to", async () => {
    const many = Array.from({ length: 200 }, (_, i) => `/${i}/feed`);
    const { asked, discover } = web({
      [SITE]: page(
        many.map((m) => `<a href="${m}">x</a>`).join(""),
        many.map((m) => named(`${m}.xml`)).join(""),
      ),
      ...Object.fromEntries(
        many.map((m, i) => [new URL(`${m}.xml`, SITE).href, rss(`Feed ${i}`, `${SITE}${i}/`)]),
      ),
    });
    expect((await discover(SITE)).found).toHaveLength(MAX_FOUND);
    expect(asked.length).toBeLessThan(20);
  });

  it("reads no more than its budget on a site where every address leads to nothing", async () => {
    const links = (from: string) =>
      page("", Array.from({ length: 40 }, (_, i) => named(`/${from}${i}.xml`)).join(""));
    const { asked, discover } = web({ [`${SITE}blog/post`]: links("a"), [SITE]: links("b") });
    expect((await discover(`${SITE}blog/post`)).found).toEqual([]);
    expect(asked).toHaveLength(MAX_READS);
  });

  it("keeps what was found when the time is up", async () => {
    const stop = new AbortController();
    const io: SourceIo = {
      now: 0,
      async fetch(input) {
        if (stop.signal.aborted) throw new Error("aborted");
        if (input === SITE) return new Response(page("", named("/a.xml") + named("/slow.xml")));
        if (input === `${SITE}a.xml`) return new Response(rss("A", `${SITE}a/`));
        return new Promise((_, reject) => {
          stop.signal.addEventListener("abort", () => reject(new Error("aborted")));
          setTimeout(() => stop.abort(), 10);
        });
      },
    };
    const discovery = await feedConnector.discover?.({ address: SITE }, io);
    expect(discovery?.found.map((f) => f.title)).toEqual(["A"]);
  });

  it("knows a post without a title by its first words", async () => {
    const { discover } = web({ [`${SITE}feed.json`]: fixture("microblog.json") });
    const { found } = await discover(`${SITE}feed.json`);
    expect(found[0]?.detail).toBe("JSON Feed");
    expect(found[0]?.latest.length).toBeGreaterThan(0);
    for (const entry of found[0]?.latest ?? []) expect(entry.title).toMatch(/\S/);
  });
});

describe("feeds named in an unusual way (#1170)", () => {
  const SITE = "https://site.example.org/";
  const FEED = rss("Posts", SITE, 3);
  const recognise = (html: string) =>
    feedConnector.recognise?.(`${SITE}post/`, {
      now: 0,
      fetch: async () => new Response(html, { headers: { "Content-Type": "text/html" } }),
    });

  it.each([
    ["typed as plain XML", '<link rel="alternate" type="text/xml" title="RSS" href="/posts.xml">'],
    ["with no type", '<link rel="alternate" title="RSS feed" href="/posts.xml">'],
    ["by rel=feed", '<link rel="feed" type="application/xml" href="/posts.xml">'],
    ["under the page's base", `<base href="/static/">${named("../posts.xml")}`],
  ])("finds one %s", async (_what, head) => {
    const { discover } = web({ [SITE]: page("", head), [`${SITE}posts.xml`]: FEED });
    expect(addresses((await discover(SITE)).found)).toEqual([`${SITE}posts.xml`]);
  });

  it("takes no JSON document for a feed, and no comments for the site", async () => {
    const data = '<link rel="alternate" type="application/json" title="Metadata" href="/api/a">';
    expect(await recognise(page("", data))).toBeNull();
    const json = '<link rel="alternate" type="application/json" title="JSON Feed" href="/f.json">';
    expect(await recognise(page("", json))).toMatchObject({
      settings: { address: `${SITE}f.json` },
    });
    const comments =
      '<link rel="alternate" type="application/rss+xml" title="A post Comments Feed" href="/post/feed/">';
    expect(await recognise(page("", comments))).toBeNull();
    expect(await recognise(page("", comments + named("/feed/")))).toMatchObject({
      settings: { address: `${SITE}feed/` },
    });
  });

  it("recognises a large page by its start, whatever it repeats", { timeout: 30_000 }, async () => {
    const hostile = `${named("/f")}${"<title".repeat(17_000)}${"x".repeat(5_000_000)}`;
    const began = performance.now();
    expect(await recognise(`<!doctype html><html><head>${hostile}`)).toMatchObject({
      settings: { address: `${SITE}f` },
    });
    // A few milliseconds, and room for a busy runner.
    expect(performance.now() - began).toBeLessThan(3_000);
  });
});

describe("what is offered (#1175)", () => {
  const SITE = "https://site.example.org/";

  it("puts a feed with nothing in it after the others", async () => {
    const { discover } = web({
      [SITE]: page("", named("/releases.xml") + named("/commits.xml")),
      [`${SITE}releases.xml`]: rss("Releases", SITE, 0),
      [`${SITE}commits.xml`]: rss("Commits", SITE, 2),
    });
    expect((await discover(SITE)).found.map((f) => f.title)).toEqual(["Commits", "Releases"]);
  });

  it("keeps the address that lasts: the one asked, or where it moved for good", async () => {
    const signed = "https://cdn.example.net/f.xml?sig=abc";
    const { discover } = web({
      [`${SITE}feed`]: { status: 302, location: signed },
      [signed]: rss("Posts", SITE),
      "http://site.example.org/rss/": { status: 301, location: `${SITE}rss/` },
      [`${SITE}rss/`]: rss("News", SITE),
      [SITE]: page("", named("http://site.example.org/rss/")),
    });
    expect(addresses((await discover(`${SITE}feed`)).found)).toEqual([`${SITE}feed`]);
    for (const from of [SITE, `${SITE}rss/`, "http://site.example.org/rss/"])
      expect(addresses((await discover(from)).found), from).toEqual([`${SITE}rss/`]);
  });

  it("says that Spotify names no feed, and asks it nothing", async () => {
    const { asked, discover } = web({});
    expect((await discover("https://open.spotify.com/show/abc")).problem).toContain("Spotify");
    expect(asked).toEqual([]);
  });

  it("reads an address with a port, and one a browser's feed link gives", () => {
    expect(withScheme("example.com:8080/feed")).toBe("https://example.com:8080/feed");
    expect(withScheme("feed://example.com/rss")).toBe("https://example.com/rss");
    expect(withScheme("feed:https://example.com/rss")).toBe("https://example.com/rss");
    expect(withScheme("mailto:a@example.com")).toBe("mailto:a@example.com");
  });
});

describe("known sites", () => {
  const CHANNEL = "UCaaaaaaaaaaaaaaaaaaaaaa";
  const VIDEOS = "https://www.youtube.com/feeds/videos.xml";

  it.each([
    [`https://www.youtube.com/channel/${CHANNEL}`, [`${VIDEOS}?channel_id=${CHANNEL}`]],
    ["https://www.youtube.com/playlist?list=PLabc_1-2", [`${VIDEOS}?playlist_id=PLabc_1-2`]],
    ["https://www.youtube.com/@someone", []],
    [
      "https://github.com/cloudflare/workers-sdk",
      ["releases", "commits", "tags"].map(
        (f) => `https://github.com/cloudflare/workers-sdk/${f}.atom`,
      ),
    ],
    ["https://github.com/simonw", ["https://github.com/simonw.atom"]],
    ["https://old.reddit.com/r/rust/comments/1/x", ["https://www.reddit.com/r/rust/.rss"]],
    ["https://www.reddit.com/u/someone", ["https://www.reddit.com/user/someone/.rss"]],
    [
      "https://bsky.app/profile/simonwillison.net/post/3k",
      ["https://bsky.app/profile/simonwillison.net/rss"],
    ],
    ["https://hachyderm.io/@someone", ["https://hachyderm.io/@someone.rss"]],
    ["https://hachyderm.io/@someone@mastodon.social", ["https://mastodon.social/@someone.rss"]],
    ["https://medium.com/@someone/a-post-1a2b", ["https://medium.com/feed/@someone"]],
    ["https://medium.com/tag/programming", ["https://medium.com/feed/tag/programming"]],
    ["https://someone.medium.com/a-post", ["https://someone.medium.com/feed"]],
    ["https://someone.substack.com/p/a-post", ["https://someone.substack.com/feed"]],
    ["https://open.substack.com/pub/someone/p/a-post", ["https://someone.substack.com/feed"]],
    ["https://on.substack.com/abc", []],
    ["https://substack.com/@someone", ["https://someone.substack.com/feed"]],
    ["https://example.com/@", []],
    ["https://example.com/blog", []],
  ])("%s", (address, feeds) => {
    expect(hostFeeds(new URL(address)).feeds).toEqual(feeds);
  });

  it("reads a handle's channel from its page, not a channel the page only mentions", () => {
    const at = new URL("https://www.youtube.com/@someone");
    const other = "UCbbbbbbbbbbbbbbbbbbbbbb";
    expect(youTubePageFeed(at, `{"channelId":"${other}"} {"externalId":"${CHANNEL}"}`)).toBe(
      `${VIDEOS}?channel_id=${CHANNEL}`,
    );
    expect(youTubePageFeed(at, "Before you continue to YouTube")).toBeNull();
    expect(
      youTubePageFeed(new URL("https://example.com/"), `"externalId":"${CHANNEL}"`),
    ).toBeNull();
  });

  it("offers a repository's releases, commits and tags that hold something, and guesses no more", async () => {
    const REPO = "https://github.com/someone/thing";
    const { asked, discover } = web({
      [REPO]: page("", named(`${REPO}/commits/main.atom`, "application/atom+xml")),
      [`${REPO}/releases.atom`]: rss("Release notes from thing", `${REPO}/releases/`),
      [`${REPO}/commits.atom`]: rss("Recent Commits to thing:main", `${REPO}/commit/`),
      [`${REPO}/commits/main.atom`]: rss("Recent Commits to thing:main", `${REPO}/commit/`),
    });
    expect(addresses((await discover(REPO)).found)).toEqual([
      `${REPO}/releases.atom`,
      `${REPO}/commits.atom`,
    ]);
    expect(asked).not.toContain("https://github.com/feed");
  });
});

describe("saved pages of sites whose feed is in the feed corpus", () => {
  // Pages of a site's documentation, which link to no feed: the site's front page names it, and
  // that page is not in the corpus. (LWN's page links to another of its feeds.)
  const NAMES_NONE = /^(cloudflare-(d1|queues|vectorize|workers)-|go-tour|lwn-|node|postgres-)/;
  const plain = (url: string) => url.replace(/^http:/, "https:").replace(/\/$/, "");
  const read = (path: string) => readFileSync(`${ROOT}${path}`, "utf8");
  const feeds = readdirSync(`${ROOT}feed-corpus`, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map(({ name }) => ({
      name,
      url: plain((JSON.parse(read(`feed-corpus/${name}/meta.json`)) as { url: string }).url),
    }));
  const pages = readdirSync(`${ROOT}corpus`, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap(({ name }) => {
      const { url } = JSON.parse(read(`corpus/${name}/meta.json`)) as { url: string };
      // The site's feed: on the same host, and the only one of it in the feed corpus.
      const own = feeds.filter((f) => new URL(f.url).host === new URL(url).host);
      return own.length === 1 && own[0] && !NAMES_NONE.test(name)
        ? [{ name, url, feed: own[0] }]
        : [];
    });

  it("has pages to try", () => expect(pages.length).toBeGreaterThan(20));

  it.each(pages)("$name leads to $feed.name", async ({ name, url, feed }) => {
    const html = read(`corpus/${name}/source.html`);
    const xml = read(`feed-corpus/${feed.name}/source.xml`);
    const io: SourceIo = {
      now: 0,
      fetch: async (input) =>
        input === url
          ? new Response(html)
          : plain(input) === feed.url
            ? new Response(xml)
            : new Response("", { status: 404 }),
    };
    const discovery = await feedConnector.discover?.({ address: url }, io);
    expect(discovery?.found.map((f) => plain(f.settings.address ?? ""))).toEqual([feed.url]);
  });
});
