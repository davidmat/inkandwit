/** Pages a site refuses our server (issue #1270, decisions 1970 to 1972). */
import { env } from "cloudflare:test";
import { ItemContent, SaveResponse, SyncPage } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { BLUESKY_GONE, BLUESKY_MEMBERS_ONLY } from "../src/integrations/posts";
import { isForMember, Refused, SAVE_IT_YOURSELF } from "../src/reasons";
import { goneMessage, refusedMessage } from "../src/what-came";
import { call, createUser, drainQueue, noFetch, queued } from "./helpers";

beforeEach(() => {
  queued.length = 0;
});

const save = async (cookie: string, body: { url: string; html?: string }) =>
  SaveResponse.parse(
    await (await call("/items", { method: "POST", cookie, body: JSON.stringify(body) })).json(),
  );
const itemOf = async (cookie: string, id: string) =>
  (await (await call(`/items/${id}`, { cookie })).json()) as Record<string, unknown>;
const textOf = async (cookie: string, id: string) =>
  JSON.stringify(
    ItemContent.parse(await (await call(`/items/${id}/content`, { cookie })).json()).blocks,
  );

const refusing = {
  ...noFetch,
  fetchPage: async (url: string) => {
    throw new Refused(refusedMessage(url));
  },
};
const sentence = (i: number) =>
  `<p>In the winter of year ${i} the harbour froze, and nobody could say when the boats would leave again.</p>`;
const story = (n: number) => Array.from({ length: n }, (_, i) => sentence(i)).join("");
const page = (n: number, end = "") =>
  `<!doctype html><html><head><title>The ice</title></head><body><article><h1>The ice</h1>${story(n)}${end}</article></body></html>`;

describe("a page the site refuses our server", () => {
  it("is read from the feed the site offers, says so, and still takes the browser's page", async () => {
    const { cookie } = await createUser();
    const url = "https://writer.medium.com/the-ice-62c8fa57ea01";
    const { id } = await save(cookie, { url });
    const asked: string[] = [];
    await drainQueue({
      ...refusing,
      fetchSource: async (input) => {
        asked.push(input);
        return new Response(
          `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Stories</title><item><title>The ice</title><link>${url}?source=rss-1</link><content:encoded><![CDATA[${story(12)}]]></content:encoded></item></channel></rss>`,
        );
      },
    });
    expect(asked).toEqual(["https://writer.medium.com/feed"]);
    const item = await itemOf(cookie, id);
    expect(item).toMatchObject({ status: "ready", title: "The ice", error: null, url });
    expect(item).not.toHaveProperty("refused");
    const text = await textOf(cookie, id);
    expect(text).toContain("The page itself could not be read");
    expect(text).toContain("winter of year 11");

    await save(cookie, { url, html: page(14) });
    await drainQueue();
    expect(await textOf(cookie, id)).not.toContain("The page itself could not be read");
  });

  it("fails as one the member's own browser can open, in the item and in the sync", async () => {
    const { cookie } = await createUser();
    const { id } = await save(cookie, { url: "https://www.example-news.com/refused" });
    await drainQueue(refusing);
    expect(await itemOf(cookie, id)).toMatchObject({
      status: "failed",
      refused: true,
      error: expect.stringContaining(SAVE_IT_YOURSELF),
    });
    const sync = SyncPage.parse(await (await call("/sync", { cookie })).json());
    expect(sync.items.find((i) => i.id === id)?.refused).toBe(true);

    await save(cookie, { url: "https://www.example-news.com/refused", html: page(12) });
    await drainQueue();
    const item = await itemOf(cookie, id);
    expect(item.status).toBe("ready");
    expect(item).not.toHaveProperty("refused");
  });

  it("is no such item when the page is not there", async () => {
    const { cookie } = await createUser();
    const url = "https://www.example-news.com/gone";
    const { id } = await save(cookie, { url });
    for (const gone of [goneMessage(url), BLUESKY_GONE]) {
      await env.DB.prepare("UPDATE items SET status = 'failed', error = ? WHERE id = ?")
        .bind(gone, id)
        .run();
      expect(await itemOf(cookie, id)).not.toHaveProperty("refused");
    }
    queued.length = 0;
  });

  it("is one too when only who is signed in may read it", () => {
    expect(isForMember(BLUESKY_MEMBERS_ONLY)).toBe(true);
  });
});

describe("a page the member's browser sent before (decision 1972)", () => {
  it("gives way to one that says clearly more, and to no other", async () => {
    const { cookie } = await createUser();
    const url = "https://www.example-news.com/members-only";
    const { id } = await save(cookie, { url, html: page(5, "<p>Sign in to read on.</p>") });
    await drainQueue();
    expect(await textOf(cookie, id)).not.toContain("winter of year 29");

    // As it was, but for a line: a press of the extension's button changes nothing.
    expect((await save(cookie, { url, html: page(6) })).status).toBe("ready");
    expect(queued).toEqual([]);

    expect(await save(cookie, { url, html: page(30) })).toMatchObject({ id, status: "queued" });
    await drainQueue();
    expect(await textOf(cookie, id)).toContain("winter of year 29");

    expect((await save(cookie, { url, html: page(5) })).status).toBe("ready");
    expect(await textOf(cookie, id)).toContain("winter of year 29");
  });
});
