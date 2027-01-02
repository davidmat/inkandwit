/** An article looked up in the feed its site offers (decision 1970). */
import { describe, expect, it } from "vitest";
import { publishedArticle, type SourceIo } from "../src";

const LONG = `<p>${"The harbour froze in the winter of that year, and the boats stayed in. ".repeat(20)}</p>`;

const entry = (title: string, link: string, body = LONG) =>
  `<item><title>${title}</title><link>${link}</link><dc:creator>A. Writer</dc:creator><content:encoded><![CDATA[${body}]]></content:encoded></item>`;
const feed = (...items: string[]) =>
  `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Notes</title><link>https://notes.example.org/</link>${items.join("")}</channel></rss>`;

/** A stand-in for the internet; anything not listed answers 404. */
function web(served: Record<string, string | number>) {
  const asked: string[] = [];
  const io: SourceIo = {
    now: 0,
    async fetch(input) {
      asked.push(input);
      const answer = served[input] ?? 404;
      return typeof answer === "number"
        ? new Response("", { status: answer })
        : new Response(answer);
    },
  };
  return { asked, io };
}

describe("an article its site publishes in a feed", () => {
  const MEDIUM = "https://someone.medium.com/feed";

  it("is found by its address, without what counts the visit", async () => {
    const { asked, io } = web({
      [MEDIUM]: feed(
        entry("Another", "https://someone.medium.com/another-story-0123456789ab"),
        entry("Ice", "https://someone.medium.com/the-ice-62c8fa57ea01?source=rss-1------2"),
      ),
    });
    const found = await publishedArticle("https://someone.medium.com/the-ice-62c8fa57ea01", io);
    expect(found).toMatchObject({ title: "Ice", author: "A. Writer", site: "Notes" });
    expect(found?.html).toContain("The harbour froze");
    expect(asked).toEqual([MEDIUM]);
  });

  it("is found when the site has it at another address of its own", async () => {
    const { io } = web({
      "https://medium.com/feed/@someone": feed(
        entry("Ice", "https://someone.medium.com/the-ice-62c8fa57ea01?source=rss"),
      ),
    });
    const at = "https://medium.com/@someone/the-ice-62c8fa57ea01";
    expect((await publishedArticle(at, io))?.title).toBe("Ice");
  });

  it("is not another site's of the same name", async () => {
    const { io } = web({
      "https://notes.example.org/feed": feed(
        entry("Theirs", "https://elsewhere.example.com/the-winter-of-the-ice"),
      ),
    });
    const at = "https://notes.example.org/2027/the-winter-of-the-ice";
    expect(await publishedArticle(at, io)).toBeNull();
  });

  it("is not another page of its site under the same name, unless that name holds an id", async () => {
    const { io } = web({
      "https://notes.example.org/feed": feed(
        entry("The tag", "https://notes.example.org/tag/the-winter-of-the-ice"),
      ),
      "https://medium.com/feed/@someone": feed(
        entry("Ice", "https://medium.com/a-journal/the-ice-62c8fa57ea01"),
      ),
    });
    const named = "https://notes.example.org/the-winter-of-the-ice";
    expect(await publishedArticle(named, io)).toBeNull();
    const at = "https://medium.com/@someone/the-ice-62c8fa57ea01";
    expect((await publishedArticle(at, io))?.title).toBe("Ice");
  });

  it("is not taken from a feed that sends its opening alone, or has it no more", async () => {
    const at = "https://someone.medium.com/the-ice-62c8fa57ea01";
    const taste = `<rss version="2.0"><channel><title>Notes</title><item><title>Ice</title><link>${at}</link><description>The harbour froze. Continue reading on Medium »</description></item></channel></rss>`;
    expect(await publishedArticle(at, web({ [MEDIUM]: taste }).io)).toBeNull();
    const gone = feed(entry("Another", "https://someone.medium.com/another-story-0123456789ab"));
    expect(await publishedArticle(at, web({ [MEDIUM]: gone }).io)).toBeNull();
  });

  it("is looked for at the usual addresses of a site it does not know, one at a time", async () => {
    const at = "https://notes.example.org/2027/the-ice";
    const { asked, io } = web({
      "https://notes.example.org/feed": "<!doctype html><html><body>Not here</body></html>",
      "https://notes.example.org/rss.xml": feed(entry("Ice", at)),
    });
    expect((await publishedArticle(at, io))?.title).toBe("Ice");
    expect(asked).toEqual(["https://notes.example.org/feed", "https://notes.example.org/rss.xml"]);
  });

  it("leaves a site alone that asks for it", async () => {
    const { asked, io } = web({ "https://notes.example.org/feed": 429 });
    expect(await publishedArticle("https://notes.example.org/2027/the-ice", io)).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it("asks The Atlantic's feed of every section", async () => {
    const at = "https://www.theatlantic.com/ideas/2027/01/the-ice/689927/";
    const { asked, io } = web({
      "https://www.theatlantic.com/feed/all/": feed(entry("Ice", `${at}?utm_source=feed`)),
    });
    expect((await publishedArticle(at, io))?.title).toBe("Ice");
    expect(asked).toHaveLength(1);
  });
});
