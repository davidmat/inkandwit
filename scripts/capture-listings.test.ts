import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scrub } from "./capture-feeds.ts";
import { parseListingList, slimPage } from "./capture-listings.ts";

const CORPUS = new URL("../listing-corpus/", import.meta.url).pathname;

describe("listing capture", () => {
  it("reads the capture list", () => {
    expect(
      parseListingList("# a comment\n\nnotes https://notes.example/ https://notes.example/feed\n"),
    ).toEqual([
      { slug: "notes", page: "https://notes.example/", feed: "https://notes.example/feed" },
    ]);
    expect(() => parseListingList("notes https://notes.example/")).toThrow("bad capture line");
    expect(() => parseListingList("../up https://a.example/ https://a.example/f")).toThrow();
    expect(() => parseListingList("a http://127.0.0.1/ https://a.example/f")).toThrow();
  });

  it("keeps what a selector reads and drops the rest of the page", () => {
    const slim = slimPage(
      '<html><head><style>a{}</style><script>let a = "</div>"</script></head><body><!-- x -->' +
        '<article class="post" data-id="4" style="color:red" onclick="go()"><a href="/a">One</a>' +
        '<svg><path d="M0"/></svg><time datetime="2026-12-01">1 Dec</time></article></body></html>',
    );
    expect(slim).toBe(
      '<html><head></head><body><article class="post" data-id="4"><a href="/a">One</a>' +
        '<time datetime="2026-12-01">1 Dec</time></article></body></html>',
    );
  });

  it("names each site once in the list", () => {
    const slugs = parseListingList(readFileSync(join(CORPUS, "capture.txt"), "utf8")).map(
      (listing) => listing.slug,
    );
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("finds nothing left to scrub in the saved pages and feeds", () => {
    for (const slug of readdirSync(CORPUS, { withFileTypes: true })) {
      if (!slug.isDirectory()) continue;
      for (const file of ["page.html", "feed.xml", "feed.json"]) {
        const path = join(CORPUS, slug.name, file);
        if (!existsSync(path)) continue;
        const saved = readFileSync(path);
        expect(scrub(saved).equals(saved), `${slug.name}/${file}`).toBe(true);
      }
    }
  });
});
