import { env } from "cloudflare:test";
import { type Block, LinkList, SaveResponse } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { threadArticleLinks } from "../src/captures";
import { call, createUser, drainQueue, queued, resetModels, withPortalSetting } from "./helpers";

beforeEach(() => {
  resetModels();
  queued.length = 0;
});

/** The thread as the extension captures it (`renderXCapture` in the extractor), JSON part only. */
type Post = {
  id: string;
  url: string;
  handle: string;
  name: string | null;
  time: string | null;
  text: { text: string; href?: string }[][];
  media: never[];
  card: { url: string; title: string | null } | null;
  quoted: Omit<Post, "quoted"> | null;
};
const capture = (posts: Post[]) =>
  `<!DOCTYPE html><html><head><title>Thread</title><meta name="library-capture" content="x-thread"></head>
<body><main><article><p>${posts[0]?.text[0]?.[0]?.text}</p></article></main>
<script type="application/json" id="library-x-thread">${JSON.stringify({ url: posts[0]?.url, posts })}</script></body></html>`;

const post = (over: Partial<Post>): Post => ({
  id: "1900000000000000001",
  url: "https://x.com/adalovelace/status/1900000000000000001",
  handle: "adalovelace",
  name: "Ada Lovelace",
  time: null,
  text: [[{ text: "A thread about engines." }]],
  media: [],
  card: null,
  quoted: null,
  ...over,
});

const THREAD = [
  post({
    text: [
      [
        { text: "Read " },
        { text: "the essay", href: "https://example.com/essay" },
        { text: " with " },
        { text: "@babbage", href: "https://x.com/babbage" },
      ],
    ],
    quoted: {
      ...post({ id: "2", handle: "babbage" }),
      text: [[{ text: "mine", href: "https://example.org/quoted" }]],
    },
  }),
  post({
    id: "1900000000000000002",
    url: "https://x.com/adalovelace/status/1900000000000000002",
    text: [[{ text: "And the follow-up." }]],
    card: { url: "https://t.co/abc", title: "Analytical engines, revisited" },
  }),
];

describe("a saved thread's linked articles", () => {
  it("are the author's web links, not X's own links or quoted posts' links", async () => {
    const blocks: Block[] = [
      { type: "heading", level: 1, content: [{ text: "Ada Lovelace on X" }] },
      {
        type: "paragraph",
        content: [
          { text: "Read " },
          { text: "the essay", href: "https://example.com/essay#part-2" },
          { text: " with " },
          { text: "@babbage", href: "https://x.com/babbage" },
          { text: "photo", href: "https://pbs.twimg.com/media/a.jpg" },
        ],
      },
      {
        type: "quote",
        blocks: [{ type: "paragraph", content: [{ text: "mine", href: "https://example.org/q" }] }],
      },
      { type: "paragraph", content: [{ text: "again", href: "https://example.com/essay" }] },
      {
        type: "paragraph",
        content: [{ text: "Analytical engines, revisited", href: "https://t.co/abc" }],
      },
    ];
    expect(threadArticleLinks(blocks)).toEqual([
      { url: "https://example.com/essay", text: "the essay" },
      { url: "https://t.co/abc", text: "Analytical engines, revisited" },
    ]);
  });

  it("are not saved past the member's saves for the day, and the thread is kept all the same", async () => {
    const { id: userId, cookie } = await createUser();
    await withPortalSetting("daily_saves", "1", async () => {
      const response = await call("/items", {
        method: "POST",
        cookie,
        body: JSON.stringify({ url: THREAD[0]?.url, html: capture(THREAD) }),
      });
      expect(response.status).toBe(202);
      // The thread was the day's one save: its two articles would be more, and are left as links.
      await drainQueue();
      const { results } = await env.DB.prepare(
        "SELECT url, status FROM items WHERE user_id = ? ORDER BY created_at",
      )
        .bind(userId)
        .all<{ url: string; status: string }>();
      expect(results).toEqual([{ url: THREAD[0]?.url, status: "ready" }]);
    });
  });

  it("are saved as items of their own and linked to the thread", async () => {
    const { id: userId, cookie } = await createUser();
    // The essay is in the library already, under another spelling of its address (#340); the
    // card's article is not.
    const existing = SaveResponse.parse(
      await (
        await call("/items", {
          method: "POST",
          cookie,
          body: JSON.stringify({
            url: "https://www.example.com/essay/?utm_source=feed",
            html: "<p>Essay</p>",
          }),
        })
      ).json(),
    );
    const response = await call("/items", {
      method: "POST",
      cookie,
      body: JSON.stringify({
        url: THREAD[0]?.url,
        html: capture(THREAD),
      }),
    });
    const { id: threadId } = SaveResponse.parse(await response.json());
    // The card's article is fetched by the server, which this test does not reach.
    await drainQueue();

    const { results } = await env.DB.prepare(
      "SELECT id, url FROM items WHERE user_id = ? ORDER BY created_at",
    )
      .bind(userId)
      .all<{ id: string; url: string }>();
    expect(results.map((r) => r.url)).toEqual([
      "https://www.example.com/essay/?utm_source=feed",
      THREAD[0]?.url,
      "https://t.co/abc",
    ]);
    const cardItem = results[2]?.id as string;
    const links = LinkList.parse(
      await (await call(`/items/${threadId}/links`, { cookie })).json(),
    ).links;
    expect(
      links.map((l) => [l.target.id, l.relation.key, l.decidedBy, l.evidence.source]).sort(),
    ).toEqual(
      [
        [existing.id, "links_to", "capture", "the essay"],
        [cardItem, "links_to", "capture", "Analytical engines, revisited"],
      ].sort(),
    );
    // The article's page shows the link too.
    const back = LinkList.parse(await (await call(`/items/${cardItem}/links`, { cookie })).json());
    expect(back.links.map((l) => l.source.id)).toEqual([threadId]);
  });
});
