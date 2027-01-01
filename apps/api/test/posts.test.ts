/**
 * Posts of Bluesky and Mastodon (decision 1639): a link to one is asked of its own service and
 * kept with the rest of its author's thread. The answers are written after each service's
 * documentation (docs.joinmastodon.org/entities/Status; the lexicon app.bsky.feed.defs).
 */
import { env } from "cloudflare:test";
import { type Block, SaveResponse } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { threadArticleLinks } from "../src/captures";
import { switchKey } from "../src/integrations/gateway";
import { BLUESKY, postsCapture } from "../src/integrations/posts";
import type { StageDeps } from "../src/pipeline";
import { TryLater } from "../src/what-came";
import { call, createUser, drainQueue, noFetch, queued, withPortalSetting } from "./helpers";

beforeEach(() => {
  queued.length = 0;
});

/** A service that answers the addresses it knows, and says 404 to any other. */
function service(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const fetch = async (input: string) => {
    asked.push(input);
    const answer = answers[input];
    if (answer instanceof Response) return answer.clone();
    return answer === undefined
      ? Response.json({ error: "Record not found" }, { status: 404 })
      : Response.json(answer);
  };
  return { asked, fetch };
}

async function saved(url: string, deps: Partial<StageDeps>, html?: string) {
  const { cookie } = await createUser();
  const response = await call("/items", {
    method: "POST",
    cookie,
    body: JSON.stringify({ url, ...(html ? { html } : {}) }),
  });
  const { id } = SaveResponse.parse(await response.json());
  await drainQueue({ ...noFetch, ...deps } satisfies StageDeps);
  const item = (await (await call(`/items/${id}`, { cookie })).json()) as Record<string, unknown>;
  const snapshot = await env.DB.prepare("SELECT origin FROM snapshots WHERE item_id = ?")
    .bind(id)
    .first<{ origin: string }>();
  const content = await call(`/items/${id}/content`, { cookie });
  const blocks = content.ok ? ((await content.json()) as { blocks: Block[] }).blocks : [];
  return { item, blocks, origin: snapshot?.origin };
}

const SERVER = "https://social.example";
const ADA = {
  id: "7",
  username: "ada",
  acct: "ada",
  display_name: "Ada Byron",
  url: `${SERVER}/@ada`,
};
const BOB = {
  ...ADA,
  id: "8",
  username: "bob",
  acct: "bob",
  display_name: "",
  url: `${SERVER}/@bob`,
};
const status = (id: number, content: string, more: object = {}) => ({
  id: String(id),
  url: `${SERVER}/@ada/${id}`,
  created_at: `2026-11-03T10:${String(id % 60).padStart(2, "0")}:00.000Z`,
  account: ADA,
  content,
  language: "en",
  in_reply_to_id: null,
  in_reply_to_account_id: null,
  media_attachments: [],
  ...more,
});
const reply = (id: number, to: number, content: string, more: object = {}) =>
  status(id, content, { in_reply_to_id: String(to), in_reply_to_account_id: "7", ...more });
const api = (path: string) => `${SERVER}/api/v1/statuses/${path}`;

describe("a post on a Mastodon server", () => {
  it("is saved with its author's thread, its pictures and what it quotes", async () => {
    const first = status(
      101,
      `<p>Notes on <a href="${SERVER}/tags/engines" class="mention hashtag" rel="tag">#<span>engines</span></a> for <span class="h-card"><a href="${SERVER}/@bob" class="u-url mention">@<span>bob</span></a></span>.</p><p>More in <a href="https://essays.example/engines" rel="nofollow"><span class="invisible">https://</span><span>essays.example/engines</span></a></p>`,
      {
        media_attachments: [
          {
            type: "image",
            url: "https://files.example/a.png",
            preview_url: "https://files.example/a-small.png",
            description: "A drawing of an engine",
            meta: { original: { width: 1200, height: 800 } },
          },
          {
            type: "gifv",
            url: "https://files.example/b.mp4",
            preview_url: "https://files.example/b.png",
            meta: { original: { width: 400, height: 300, duration: 3.2 } },
          },
        ],
      },
    );
    const second = reply(102, 101, '<p class="quote-inline">RE: a link</p><p>And this:</p>', {
      quote: {
        state: "accepted",
        quoted_status: status(50, "<p>An older thought</p>", {
          account: BOB,
          url: `${SERVER}/@bob/50`,
        }),
      },
    });
    const third = reply(103, 102, "<p>The end.</p><script>alert(1)</script>", {
      spoiler_text: "Spoiler",
      poll: { options: [{ title: "Yes" }, { title: "No" }] },
    });
    const { asked, fetch } = service({
      [api("102")]: second,
      [api("102/context")]: {
        ancestors: [first],
        descendants: [reply(104, 102, "<p>Nice!</p>", { account: BOB }), third],
      },
      [api("101/context")]: { ancestors: [], descendants: [second, third] },
      [api("103/context")]: { ancestors: [first, second], descendants: [] },
    });
    const { item, blocks, origin } = await saved(`${SERVER}/@ada/102`, { fetchPosts: fetch });
    expect(origin).toBe("fetched");
    expect(asked[0]).toBe(api("102"));
    expect(item).toMatchObject({
      type: "tweet",
      title:
        'Ada Byron on social.example: "Notes on #engines for @bob. More in https://essays.example/engines"',
      author: "Ada Byron (@ada@social.example)",
    });
    expect(JSON.stringify(item)).toContain("2026-11-03");
    expect(blocks.slice(1)).toEqual([
      { type: "paragraph", content: [{ text: "Notes on #engines for @bob." }] },
      {
        type: "paragraph",
        content: [
          { text: "More in " },
          { text: "https://essays.example/engines", href: "https://essays.example/engines" },
        ],
      },
      {
        type: "image",
        src: "https://files.example/a.png",
        alt: "A drawing of an engine",
        width: 1200,
        height: 800,
      },
      expect.objectContaining({ type: "video", src: "https://files.example/b.mp4", loop: true }),
      { type: "paragraph", content: [{ text: "And this:" }] },
      {
        type: "quote",
        blocks: [
          {
            type: "paragraph",
            content: [
              { text: "bob (@bob@social.example)", marks: ["bold"], href: `${SERVER}/@bob/50` },
            ],
          },
          { type: "paragraph", content: [{ text: "An older thought" }] },
        ],
      },
      { type: "paragraph", content: [{ text: "Spoiler", marks: ["bold"] }] },
      { type: "paragraph", content: [{ text: "The end." }] },
      expect.objectContaining({ type: "list" }),
    ]);
  });

  it("asks again where a long thread was cut, and says when it stops before its end", async () => {
    const all = Array.from({ length: 300 }, (_, i) =>
      i ? reply(1000 + i, 999 + i, `<p>Part ${i + 1}.</p>`) : status(1000, "<p>Part 1.</p>"),
    );
    const answers: Record<string, unknown> = { [api("1000")]: all[0] };
    all.forEach((one, i) => {
      answers[api(`${one.id}/context`)] = {
        ancestors: all.slice(Math.max(0, i - 40), i),
        descendants: all.slice(i + 1, i + 21),
      };
    });
    const { asked, fetch } = service(answers);
    const page = (await postsCapture(env.DB, `${SERVER}/@ada/1000`, { fetch })) as string;
    expect(page.match(/<section>/g)).toHaveLength(201);
    expect(page).toContain(`The thread may go on: <a href="${SERVER}/@ada/1200">`);
    expect(asked).toHaveLength(11);
    // Near its end the whole of it is there, and nothing more is said.
    const end = service({ ...answers, [api("1250")]: all[250] });
    const rest = (await postsCapture(env.DB, `${SERVER}/@ada/1250`, {
      fetch: end.fetch,
    })) as string;
    expect(rest).toContain("Part 1.");
    expect(rest).toContain("Part 300.");
    expect(rest).not.toContain("may go on");
  });

  it("says that the thread may go on when the server gives the post alone", async () => {
    const { fetch } = service({ [api("7")]: status(7, "<p>Alone</p>") });
    const page = await postsCapture(env.DB, `${SERVER}/@ada/7`, { fetch });
    expect(page).toContain(`The thread may go on: <a href="${SERVER}/@ada/7">`);
  });

  it("is a page as before when the server is no such server, or the service is off", async () => {
    const other = service({ [api("5")]: new Response("<html>Not found</html>") });
    expect(await postsCapture(env.DB, `${SERVER}/@ada/5`, { fetch: other.fetch })).toBeNull();
    expect(await postsCapture(env.DB, `${SERVER}/@ada/6`, { fetch: other.fetch })).toBeNull();
    expect(await postsCapture(env.DB, `${SERVER}/@ada/a-story`, { fetch: other.fetch })).toBeNull();
    const asked = other.asked.length;
    await withPortalSetting(switchKey("posts"), "0", async () => {
      expect(await postsCapture(env.DB, `${SERVER}/@ada/5`, { fetch: other.fetch })).toBeNull();
    });
    expect(other.asked).toHaveLength(asked);
  });

  it("waits for a server that is busy only when the address is surely a post's", async () => {
    const busy = { fetch: async () => new Response("busy", { status: 503 }) };
    expect(await postsCapture(env.DB, `${SERVER}/@ada/2024`, busy)).toBeNull();
    const post = `${SERVER}/@ada/113320000000000001`;
    await expect(postsCapture(env.DB, post, busy)).rejects.toBeInstanceOf(TryLater);
    expect(await postsCapture(env.DB, post, { ...busy, last: true })).toBeNull();
  });

  it("never asks a server that is not on a public host", async () => {
    const { asked, fetch } = service({});
    expect(await postsCapture(env.DB, "http://127.0.0.1/@ada/5", { fetch })).toBeNull();
    expect(await postsCapture(env.DB, "https://router.local/@ada/5", { fetch })).toBeNull();
    expect(asked).toEqual([]);
  });
});

const DID = "did:plc:ada";
const ACTOR = { did: DID, handle: "ada.example", displayName: "Ada Byron", labels: [] };
const uri = (key: string, did = DID) => `at://${did}/app.bsky.feed.post/${key}`;
const post = (key: string, text: string, more: object = {}, record: object = {}) => ({
  $type: "app.bsky.feed.defs#postView",
  uri: uri(key),
  author: ACTOR,
  record: {
    $type: "app.bsky.feed.post",
    text,
    createdAt: `2026-10-02T08:00:${key.slice(-2)}.000Z`,
    langs: ["en"],
    ...record,
  },
  ...more,
});
const node = (of: object, replies: object[] = [], parent?: object) => ({
  $type: "app.bsky.feed.defs#threadViewPost",
  post: of,
  replies,
  ...(parent ? { parent } : {}),
});
const ask = (at: string, depth = 10) =>
  `${BLUESKY}?uri=${encodeURIComponent(at)}&depth=${depth}&parentHeight=${depth ? 100 : 0}`;
const LINK = "https://bsky.app/profile/ada.example/post/k01";
const ASKED = ask("at://ada.example/app.bsky.feed.post/k01");

describe("a post on Bluesky", () => {
  it("is saved with its links, its author's thread, its pictures and what it quotes", async () => {
    const text = "Héllo 👋 see essays.example/en...\n\nHi @bob.example";
    const from = new TextEncoder().encode("Héllo 👋 see ").length;
    const first = post(
      "k01",
      text,
      {
        embed: {
          $type: "app.bsky.embed.recordWithMedia#view",
          media: {
            $type: "app.bsky.embed.images#view",
            images: [
              {
                thumb: "https://cdn.example/t.jpg",
                fullsize: "https://cdn.example/f.jpg",
                alt: "A graph",
                aspectRatio: { width: 900, height: 600 },
              },
            ],
          },
          record: {
            $type: "app.bsky.embed.record#view",
            record: {
              $type: "app.bsky.embed.record#viewRecord",
              uri: uri("q01", "did:plc:bob"),
              author: { did: "did:plc:bob", handle: "bob.example" },
              value: { text: "Quoted words" },
              embeds: [],
            },
          },
        },
      },
      {
        facets: [
          {
            index: { byteStart: from, byteEnd: from + "essays.example/en...".length },
            features: [
              { $type: "app.bsky.richtext.facet#link", uri: "https://essays.example/engines" },
            ],
          },
          {
            index: { byteStart: from + 25, byteEnd: from + 37 },
            features: [{ $type: "app.bsky.richtext.facet#mention", did: "did:plc:bob" }],
          },
        ],
      },
    );
    const second = post("k02", "A film", {
      embed: {
        $type: "app.bsky.embed.video#view",
        playlist: "https://video.example/p.m3u8",
        thumbnail: "https://video.example/t.jpg",
      },
    });
    const bob = { ...post("b01", "Nice!"), author: { did: "did:plc:bob", handle: "bob.example" } };
    const { fetch } = service({ [ASKED]: { thread: node(first, [node(bob), node(second)]) } });
    const { item, blocks, origin } = await saved(LINK, { fetchPosts: fetch });
    expect(origin).toBe("public-id");
    expect(item).toMatchObject({
      type: "tweet",
      title: 'Ada Byron on Bluesky: "Héllo 👋 see essays.example/en... Hi @bob.example"',
      author: "Ada Byron (@ada.example)",
    });
    expect(blocks.slice(1)).toEqual([
      {
        type: "paragraph",
        content: [
          { text: "Héllo 👋 see " },
          { text: "essays.example/en...", href: "https://essays.example/engines" },
        ],
      },
      { type: "paragraph", content: [{ text: "Hi @bob.example" }] },
      { type: "image", src: "https://cdn.example/f.jpg", alt: "A graph", width: 900, height: 600 },
      {
        type: "quote",
        blocks: [
          {
            type: "paragraph",
            content: [
              {
                text: "bob.example (@bob.example)",
                marks: ["bold"],
                href: "https://bsky.app/profile/bob.example/post/q01",
              },
            ],
          },
          { type: "paragraph", content: [{ text: "Quoted words" }] },
        ],
      },
      { type: "paragraph", content: [{ text: "A film" }] },
      {
        type: "image",
        src: "https://video.example/t.jpg",
        alt: "",
        caption: [{ text: "Video", href: "https://bsky.app/profile/ada.example/post/k02" }],
      },
    ]);
  });

  it("starts where its author's thread starts, and is asked again where a part of it ends", async () => {
    const all = Array.from({ length: 24 }, (_, i) =>
      post(`k${String(i + 1).padStart(2, "0")}`, `Part ${i + 1}.`),
    );
    /** What Bluesky answers for the post at `i`: ten levels below, and everything above. */
    const part = (i: number) => {
      let below: object[] = [];
      for (let j = Math.min(all.length - 1, i + 10); j > i; j--)
        below = [node(all[j] as object, below)];
      let above: object | undefined;
      for (let j = 0; j < i; j++) above = node(all[j] as object, [], above);
      return { thread: node(all[i] as object, below, above) };
    };
    const { asked, fetch } = service({
      [ask("at://ada.example/app.bsky.feed.post/k03")]: part(2),
      [ask(uri("k13"))]: part(12),
      [ask(uri("k23"))]: part(22),
    });
    const page = (await postsCapture(env.DB, LINK.replace("k01", "k03"), { fetch })) as string;
    expect([...page.matchAll(/Part (\d+)\./g)].map((m) => Number(m[1]))).toEqual([
      // The title begins with the first as well.
      1,
      ...all.map((_, i) => i + 1),
    ]);
    expect(asked).toHaveLength(3);
  });

  it("says that the thread may go on when its next part does not come", async () => {
    const chain = (i: number): object =>
      node(post(`k0${i}`, `Part ${i}`), i < 9 ? [chain(i + 1)] : []);
    const deep = node(post("a00", "First"), [node(post("a01", "Second"), [chain(1)])]);
    const { fetch } = service({ [ASKED]: { thread: deep } });
    const page = await postsCapture(env.DB, LINK, { fetch });
    expect(page).toContain("The thread may go on: <a");
  });

  it("says why a post is not shown, unless the client sent its own page of it", async () => {
    const gone = service({
      [ASKED]: Response.json({ error: "NotFound", message: "Post not found" }, { status: 400 }),
    });
    const { item } = await saved(LINK, { fetchPosts: gone.fetch });
    expect(JSON.stringify(item)).toContain("Bluesky does not show this post");
    const hidden = service({
      [ASKED]: {
        thread: node({
          ...post("k01", "For members"),
          author: { ...ACTOR, labels: [{ val: "!no-unauthenticated" }] },
        }),
      },
    });
    await expect(postsCapture(env.DB, LINK, { fetch: hidden.fetch })).rejects.toThrow(
      "only to people who are signed in",
    );
    expect(await postsCapture(env.DB, LINK, { fetch: hidden.fetch, sent: true })).toBeNull();
  });

  it("waits for a service that is away, and reads the page on the last try", async () => {
    const away = service({
      [ASKED]: new Response("busy", { status: 429, headers: { "Retry-After": "30" } }),
    });
    const waits = postsCapture(env.DB, LINK, { fetch: away.fetch });
    await expect(waits).rejects.toBeInstanceOf(TryLater);
    await expect(waits).rejects.toMatchObject({ seconds: 30 });
    expect(await postsCapture(env.DB, LINK, { fetch: away.fetch, last: true })).toBeNull();
  });

  it("is the post by itself when it has too many replies to read", async () => {
    const { asked, fetch } = service({
      [ASKED]: new Response(`{"thread":"${"x".repeat(9 * 1024 * 1024)}"}`),
      [ask("at://ada.example/app.bsky.feed.post/k01", 0)]: { thread: node(post("k01", "Alone")) },
    });
    const page = (await postsCapture(env.DB, LINK, { fetch })) as string;
    expect(page).toContain("<p>Alone</p>");
    expect(page).toContain(`The thread may go on: <a href="${LINK}">`);
    expect(asked).toHaveLength(2);
  });
});

it("saves no other post as an article its thread links to", () => {
  const links = [LINK, `${SERVER}/@bob/113320000000000001`, "https://essays.example/@bob/2024"];
  expect(
    threadArticleLinks([
      { type: "paragraph", content: links.map((href) => ({ text: "a", href })) },
    ]).map(({ url }) => url),
  ).toEqual(["https://essays.example/@bob/2024"]);
});
