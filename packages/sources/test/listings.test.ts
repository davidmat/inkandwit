/**
 * Recipes written by hand, run over the saved listing pages (docs/generated-feeds.md): what each
 * finds is held against the feed the same site had at that moment.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseFeed } from "../src";
import { pageOutline, type Recipe, runRecipe } from "../src/recipe";

const CORPUS = fileURLToPath(new URL("../../../listing-corpus/", import.meta.url));
const recipe = (entry: string, rest: Partial<Recipe> = {}): Recipe => ({
  entry,
  link: null,
  title: null,
  date: null,
  summary: null,
  ...rest,
});

/** Recipes for pages built in different ways, and whether they show a whole date. */
const RECIPES: [slug: string, recipe: Recipe, dated: boolean][] = [
  ["danluu", recipe("ul > li", { link: "a", date: "d" }), false],
  ["drewdevault", recipe("div.article", { link: ".link a", date: ".date" }), true],
  ["krebsonsecurity", recipe("article.post", { link: "h2.entry-title a", date: ".date" }), true],
  ["matklad", recipe("ul.post-list > li", { link: "h2 a", date: "time" }), true],
  ["nullprogram", recipe("ul.post-list > li", { link: "a", date: "time" }), true],
  [
    "overreacted",
    recipe("a:has(> article)", { title: "h2", date: "h2 + p", summary: "p.mt-1" }),
    true,
  ],
  ["postgresql-news", recipe("h2.news", { link: "a" }), false],
  ["troyhunt", recipe("article.article_content", { link: "h2 a", date: "time" }), true],
];

const read = (slug: string) => {
  const dir = `${CORPUS}${slug}/`;
  const meta = JSON.parse(readFileSync(`${dir}meta.json`, "utf8")) as {
    page: string;
    feed: string;
  };
  return { dir, meta, html: readFileSync(`${dir}page.html`, "utf8") };
};
const place = (url: string | null) => url?.replace(/^https?:\/\/(www\.)?|\/$/g, "");

describe("the saved listing pages", () => {
  it.each(RECIPES)("reads %s as its own feed tells it", (slug, wanted, dated) => {
    const { dir, meta, html } = read(slug);
    const found = runRecipe(html, meta.page, wanted);
    const feed = parseFeed(readFileSync(`${dir}feed.xml`, "utf8"), meta.feed);
    if (feed.format === "html") throw new Error("the saved feed is a web page");
    const known = new Map(feed.items.map((item) => [place(item.url), item]));
    const both = found.filter((entry) => known.has(place(entry.url)));
    expect(both.length).toBeGreaterThanOrEqual(5);
    for (const entry of found) {
      expect(entry.url).toMatch(/^https?:\/\//);
      expect(entry.title).not.toBe("");
      if (dated) expect(entry.published, entry.url).not.toBeNull();
    }
    for (const entry of both) {
      const item = known.get(place(entry.url));
      expect(entry.title).toBe(item?.title);
      // Within two days: a page gives a day, a feed a moment in some time zone.
      if (dated)
        expect(Math.abs((entry.published ?? 0) - (item?.published ?? 0))).toBeLessThan(
          2 * 86_400_000,
        );
    }
  });

  // A test for each page: read in one test, they take longer than its limit on a busy machine.
  it.each(readdirSync(CORPUS).filter((slug) => existsSync(`${CORPUS}${slug}/page.html`)))(
    "gives %s an outline that holds something of its list",
    (slug) => {
      const outline = pageOutline(read(slug).html);
      expect(outline.length).toBeLessThanOrEqual(40_000);
      expect(outline.match(/href="/g)?.length ?? 0).toBeGreaterThanOrEqual(5);
    },
  );
});
