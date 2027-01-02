import { env } from "cloudflare:test";
import { contentText } from "@library/reader/text";
import { type Block, SaveResponse } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { switchKey } from "../src/integrations/gateway";
import {
  type ApiAnswer,
  type ApiPost,
  Mapper,
  snowflakeTime,
  XApi,
  xCapture,
  xPostsToday,
} from "../src/integrations/x-api";
import { X_NO_ANSWER, X_POST_UNAVAILABLE } from "../src/integrations/x-capture";
import {
  PART_REMOVED_BLOCKS,
  REMOVED_BLOCKS,
  readWhatIsLeft,
  removeCaptures,
  runXCompliance,
} from "../src/integrations/x-compliance";
import { noteEdits, rereadEditedPosts } from "../src/integrations/x-edits";
import { refreshOldXArticles } from "../src/integrations/x-refresh";
import { useStoreBindings } from "../src/store/member-store";
import { libraryOf } from "../src/store/remote";
import {
  call,
  createUser,
  drainQueue,
  noFetch,
  queued,
  resetModels,
  testEnv,
  withPortalSetting,
} from "./helpers";
import { moveToStore } from "./store-copy";

/**
 * Threads read through X's API, as a small X of made-up posts answers: what a save holds when a
 * read fails, is cut, or is made again, and what is left when a post is deleted.
 */

beforeEach(() => {
  resetModels();
  queued.length = 0;
});
afterEach(() => vi.restoreAllMocks());

const DAY = 86_400_000;
const ADA = { id: "11", name: "Ada Lovelace", username: "adalovelace" };
const BABBAGE = { id: "22", name: "Charles Babbage", username: "babbage" };

let order = BigInt(Math.floor(Math.random() * 4_000_000));
/** An id of a post made at a time: X's ids hold it. */
const idAt = (at: number) => {
  order = (order + 1n) % 4_194_304n;
  return (((BigInt(at) - 1288834974657n) << 22n) + order).toString();
};
// Threads of their own time, in 2025, unless a test says when.
let clock = Date.UTC(2025, 2, 1) + Math.floor(Math.random() * 1e9);

const later = () => {
  clock += 30 * DAY;
  return clock;
};

type Made = ApiPost & { deleted?: boolean };

/** X as its API answers for these posts, newest first in a search, a hundred at a time. */
function smallX(posts: Made[], extra: Partial<NonNullable<ApiAnswer["includes"]>> = {}) {
  const calls: URL[] = [];
  const state: Partial<Record<"search" | "article" | "lookup", number | undefined>> = {};
  const shown = (id: string | undefined) => posts.find((p) => p.id === id && !p.deleted);
  const plain = ({ deleted: _, article: __, ...post }: Made): ApiPost => post;
  const answer = (found: Made[]): ApiAnswer => {
    const named = found.flatMap((p) => p.referenced_tweets ?? []).map(({ id }) => id);
    return {
      data: found.map(plain),
      includes: {
        users: [ADA, BABBAGE],
        tweets: named.flatMap((id) => shown(id) ?? []).map(plain),
        ...extra,
      },
      errors: named
        .filter((id) => !shown(id))
        .map((id) => ({ resource_id: id, type: "https://api.x.com/problems/resource-not-found" })),
    };
  };
  const failing = (status: number) => Response.json({ errors: [{ detail: "No" }] }, { status });
  const api = new XApi("token", (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.pathname === "/2/tweets") {
      if (state.lookup) return failing(state.lookup);
      const id = url.searchParams.get("ids") ?? "";
      const post = shown(id);
      return Response.json(
        post
          ? answer([post])
          : {
              errors: [{ resource_id: id, type: "https://api.x.com/problems/resource-not-found" }],
            },
      );
    }
    if (url.pathname === "/2/tweets/search/all") {
      if (state.search) return failing(state.search);
      const conversation = /conversation_id:(\d+)/.exec(url.searchParams.get("query") ?? "")?.[1];
      const from = Date.parse(url.searchParams.get("start_time") ?? "");
      const to = Date.parse(url.searchParams.get("end_time") ?? "") || Number.POSITIVE_INFINITY;
      const found = posts
        .filter((p) => !p.deleted && p.author_id === ADA.id && p.in_reply_to_user_id === ADA.id)
        .filter((p) => p.conversation_id === conversation)
        .filter((p) => {
          const at = snowflakeTime(p.id).getTime();
          return at >= from && at < to;
        })
        .reverse();
      const at = Number(url.searchParams.get("next_token") ?? 0);
      return Response.json({
        ...answer(found.slice(at, at + 100)),
        meta: found.length > at + 100 ? { next_token: String(at + 100) } : {},
      });
    }
    const post = shown(url.pathname.split("/").at(-1));
    if (state.article) return failing(state.article);
    return Response.json({ data: post && { ...plain(post), article: post.article } });
  }) as typeof fetch);
  return { api, calls, state, deps: { ...noFetch, xApi: api } };
}

/** Ada's thread: each post answers the one before it, a minute apart. */
function threadOfPosts(texts: string[], at = later()): Made[] {
  const ids = texts.map((_, i) => idAt(at + i * 60_000));
  return texts.map((text, i) => ({
    id: ids[i] as string,
    text,
    author_id: ADA.id,
    conversation_id: ids[0] as string,
    created_at: new Date(at + i * 60_000).toISOString(),
    ...(i
      ? {
          in_reply_to_user_id: ADA.id,
          referenced_tweets: [{ type: "replied_to" as const, id: ids[i - 1] as string }],
        }
      : {}),
  }));
}

const address = (post: ApiPost | undefined) => `https://x.com/adalovelace/status/${post?.id}`;

async function saveLink(cookie: string, post: ApiPost | undefined): Promise<SaveResponse> {
  const body = JSON.stringify({ url: address(post) });
  return SaveResponse.parse(await (await call("/items", { method: "POST", cookie, body })).json());
}

async function item(id: string, db: D1Database = env.DB) {
  const row = await db
    .prepare(
      "SELECT i.status, i.error, c.blocks FROM items i LEFT JOIN contents c ON c.item_id = i.id WHERE i.id = ?",
    )
    .bind(id)
    .first<{ status: string; error: string | null; blocks: string | null }>();
  const blocks = JSON.parse(row?.blocks ?? "[]") as Block[];
  return { status: row?.status, error: row?.error, blocks, text: contentText(blocks) };
}

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `${i + 1}/ more`);

describe("a read of X that fails half-way (#1136, #1143)", () => {
  const essay = (): Made[] => {
    const [post] = threadOfPosts(["https://t.co/art"]) as [Made];
    return [
      {
        ...post,
        entities: {
          urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${post.id}` }],
        },
        article: { title: "On engines", plain_text: "The whole essay." },
      },
    ];
  };

  it("tries the save again when it passes, and no part of the thread is taken for the whole", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [posts, part, whole] of [
      [threadOfPosts(["The first of two.", "The second."]), "search", "The second."],
      [essay(), "article", "The whole essay."],
    ] as const) {
      const x = smallX([...posts]);
      const ada = await createUser();
      x.state[part] = 429;
      const saved = await saveLink(ada.cookie, posts[0]);
      expect(await drainQueue(x.deps)).toMatchObject([{ result: "retry" }]);
      expect((await item(saved.id)).status).not.toBe("ready");
      // Still so at the last try: the item says it in a sentence, without X's words or an id.
      queued.push({ stage: "snapshot", userId: ada.id, itemId: saved.id });
      await drainQueue(x.deps, 6);
      expect(await item(saved.id)).toMatchObject({ status: "failed", error: X_NO_ANSWER });
      expect(X_NO_ANSWER).not.toMatch(/\d/);
      // The link saved again reads it whole.
      x.state[part] = undefined;
      await saveLink(ada.cookie, posts[0]);
      await drainQueue(x.deps);
      expect(await item(saved.id)).toMatchObject({ status: "ready" });
      expect((await item(saved.id)).text).toContain(whole);
    }
  });

  it("keeps the post and says there may be more when it will not pass, and reads it again on a save", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const posts = threadOfPosts(["The first of two.", "The second."]);
    const x = smallX(posts);
    const ada = await createUser();
    x.state.search = 403;
    const saved = await saveLink(ada.cookie, posts[0]);
    await drainQueue(x.deps);
    const short = await item(saved.id);
    expect(short.status).toBe("ready");
    expect(short.text).toContain("The first of two.");
    expect(short.text).toContain("X did not give the rest of this thread");

    // X is down when the link is saved again: the item keeps what it had.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    x.state.lookup = 503;
    await saveLink(ada.cookie, posts[0]);
    await drainQueue(x.deps, 6);
    expect(await item(saved.id)).toMatchObject({ status: "ready", text: short.text });

    x.state.lookup = undefined;
    x.state.search = undefined;
    expect((await saveLink(ada.cookie, posts[0])).id).toBe(saved.id);
    await drainQueue(x.deps);
    const whole = await item(saved.id);
    expect(whole.text).toContain("The second.");
    expect(whole.text).not.toContain("X did not give");
  });

  it("says so when X refuses an Article's text for good", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const posts = essay();
    const x = smallX(posts);
    x.state.article = 403;
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, posts[0]);
    await drainQueue(x.deps);
    expect((await item(saved.id)).text).toContain("X did not give this Article's text.");
  });

  it("looks for no thread under a post nobody answered", async () => {
    const [post] = threadOfPosts(["Alone."]) as [Made];
    const x = smallX([{ ...post, public_metrics: { reply_count: 0 } }]);
    expect(await xCapture(env.DB, x.api, address(post))).toContain("Alone.");
    expect(x.calls).toHaveLength(1);
  });
});

describe("a thread longer than what is read of one (#1142)", () => {
  it("holds its first 200 posts when its first is saved, says that it goes on, and is kept", async () => {
    const posts = threadOfPosts(numbered(1000));
    const x = smallX(posts);
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, posts[0]);
    await drainQueue(x.deps);
    const { text } = await item(saved.id);
    expect(text).toContain("\n200/ more\n");
    expect(text).not.toContain("201/ more");
    expect(text).toContain("This thread goes on.");
    // The newest hundred, which say nothing of the start, and then little more than what is held.
    expect(x.api.postsRead).toBeLessThan(450);
    // The next save is given the same copy: it is all that is kept of such a thread.
    const calls = x.calls.length;
    const grace = await createUser();
    await saveLink(grace.cookie, posts[0]);
    await saveLink(ada.cookie, posts[0]);
    await drainQueue(x.deps);
    expect(x.calls).toHaveLength(calls);
  });

  it("finds the start of one that was written fast first and slowly later", async () => {
    const start = later();
    const posts = threadOfPosts(numbered(450), start);
    // 300 posts in five minutes, then one a minute.
    const ids = new Map(
      posts.map((p, i) => [p.id, idAt(start + (i < 300 ? i * 1000 : i * 60_000))]),
    );
    const moved = posts.map((p) => ({
      ...p,
      id: ids.get(p.id) as string,
      conversation_id: ids.get(p.conversation_id as string) as string,
      ...(p.referenced_tweets
        ? {
            referenced_tweets: p.referenced_tweets.map((r) => ({
              ...r,
              id: ids.get(r.id) as string,
            })),
          }
        : {}),
    }));
    const html = await xCapture(env.DB, smallX(moved).api, address(moved[0]));
    expect(html).toContain("200/ more");
    expect(html).toContain('"missing":"after"');
  });

  it("is whole when it is a little longer than one answer, from any of its posts", async () => {
    for (const at of [0, 149]) {
      const posts = threadOfPosts(numbered(150));
      const html = await xCapture(env.DB, smallX(posts).api, address(posts[at]));
      expect(html).toContain("1/ more");
      expect(html).toContain("150/ more");
      expect(html).not.toContain('"missing"');
    }
  });

  it("says that posts are missing before those it holds when its last is saved", async () => {
    const posts = threadOfPosts(numbered(251));
    const x = smallX(posts);
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, posts[250]);
    await drainQueue(x.deps);
    const { text } = await item(saved.id);
    expect(text).toContain("251/ more");
    expect(text).toContain("52/ more");
    expect(text).not.toContain("\n51/ more");
    expect(text).toContain("Earlier posts of this thread are not here.");
    expect(text).not.toContain("This thread goes on.");
    // Recorded for the check, and read again for nobody who has it already: it would end the same.
    const calls = x.calls.length;
    await saveLink(ada.cookie, posts[250]);
    await drainQueue(x.deps);
    expect(x.calls).toHaveLength(calls);
  });
});

describe("what a post from the API shows", () => {
  const mapped = (post: Partial<ApiPost>, includes: ApiAnswer["includes"] = {}) => {
    const mapper = new Mapper();
    const whole = { id: "1", text: "", author_id: ADA.id, ...post };
    mapper.add({ data: whole, includes: { users: [ADA, BABBAGE], ...includes } });
    return mapper.map(whole);
  };

  it("is a long post whole, its links where they are in the whole text (#1140)", () => {
    const text = `${"word ".repeat(80)}end. https://t.co/essay and then https://t.co/pic`;
    // X cuts the short text and ends it with a link to the post itself: those offsets, 276 to 299,
    // would cut a hole in the long one.
    const post = {
      text: `${"word ".repeat(55)}… https://t.co/self`,
      entities: {
        urls: [
          {
            start: 276,
            end: 295,
            url: "https://t.co/self",
            expanded_url: "https://x.com/i/web/status/1",
          },
          {
            start: 276,
            end: 299,
            url: "https://t.co/pic",
            expanded_url: "https://x.com/ada/status/1/photo/1",
            media_key: "3_1",
          },
          {
            start: 1,
            end: 5,
            url: "https://t.co/essay",
            expanded_url: "https://example.com/essay",
            display_url: "example.com/essay",
          },
        ],
      },
      note_tweet: { text },
    };
    const words = (post: Partial<ApiPost>) => mapped(post).text.flat();
    expect(words(post)).toEqual([
      { text: `${"word ".repeat(80)}end. ` },
      { text: "example.com/essay", href: "https://example.com/essay" },
      { text: " and then" },
    ]);
    const own = { urls: [{ start: 0, end: 4, expanded_url: "https://example.com/word" }] };
    expect(words({ ...post, note_tweet: { text, entities: own } })[0]).toEqual({
      text: "https://example.com/word",
      href: "https://example.com/word",
    });
  });

  it("is the link to a quoted post that X did not give, or that it is not shown with (#1141)", () => {
    const post = {
      text: "As he said https://t.co/q",
      entities: { urls: [{ start: 11, end: 25, expanded_url: "https://x.com/babbage/status/2" }] },
      referenced_tweets: [{ type: "quoted" as const, id: "2" }],
    };
    expect(mapped(post).text.flat().at(-1)?.href).toBe("https://x.com/babbage/status/2");
    const quoted = { id: "2", text: "The engine.", author_id: BABBAGE.id };
    expect(mapped(post, { tweets: [quoted] })).toMatchObject({
      text: [[{ text: "As he said" }]],
      quoted: { handle: "babbage" },
    });
  });

  it("is a quoted Article by its name (#1141)", () => {
    const quoted = {
      id: "2",
      text: "https://t.co/art",
      author_id: BABBAGE.id,
      entities: { urls: [{ start: 0, end: 16, expanded_url: "https://x.com/i/article/5" }] },
    };
    const post = mapped(
      { text: "Read this.", referenced_tweets: [{ type: "quoted", id: "2" }] },
      { tweets: [quoted] },
    );
    expect(post.quoted).toMatchObject({ text: [], article: { title: null, html: "" } });
  });

  it("is a link once: as a card at the end of the text, where X names the page (#1141)", () => {
    const link = (over: object, text = "Read https://t.co/a") =>
      mapped({
        text,
        entities: {
          urls: [
            {
              start: 5,
              end: 19,
              expanded_url: "https://example.com/a",
              display_url: "example.com/a",
              ...over,
            },
          ],
        },
      });
    expect(link({ title: "An essay" })).toMatchObject({
      text: [[{ text: "Read" }]],
      card: { url: "https://example.com/a", title: "An essay" },
    });
    expect(link({})).toMatchObject({ text: [[{}, { text: "example.com/a" }]], card: null });
    expect(link({ title: "An essay" }, "Read https://t.co/a today")).toMatchObject({
      text: [[{}, { text: "example.com/a" }, { text: " today" }]],
      card: null,
    });
  });

  it("is the post it answers, and its poll (#1145)", async () => {
    const at = later();
    const asked: Made = { id: idAt(at), text: "Cards or gears?", author_id: BABBAGE.id };
    const post: Made = {
      id: idAt(at + 60_000),
      text: "Let us vote.",
      author_id: ADA.id,
      conversation_id: asked.id,
      in_reply_to_user_id: BABBAGE.id,
      referenced_tweets: [{ type: "replied_to", id: asked.id }],
      attachments: { poll_ids: ["p1"] },
    };
    const x = smallX([asked, post], {
      polls: [
        {
          id: "p1",
          voting_status: "closed",
          options: [
            { position: 2, label: "Gears", votes: 1 },
            { position: 1, label: "Cards", votes: 3 },
          ],
        },
      ],
    });
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, post);
    await drainQueue(x.deps);
    const { blocks, text } = await item(saved.id);
    expect(blocks.map(({ type }) => type)).toEqual([
      "heading",
      "quote",
      "paragraph",
      "list",
      "paragraph",
    ]);
    expect(text).toMatch(/Cards or gears\?.*Let us vote\..*Cards: 75%.*Gears: 25%.*4 votes/s);
    // The check for deleted posts asks about the answered post too.
    const kept = await env.DB.prepare("SELECT all_ids FROM x_captures WHERE post_id = ?")
      .bind(post.id)
      .first<{ all_ids: string }>();
    expect(JSON.parse(kept?.all_ids ?? "[]")).toEqual([post.id, asked.id]);
  });
});

describe("a thread its author goes on with (#1146)", () => {
  it("is read again when its link is saved again, once a day, until it is a week old", async () => {
    const posts = threadOfPosts(
      ["1/ The start.", "2/ Later.", "3/ Later still."],
      Date.now() - DAY,
    );
    for (const post of posts.slice(1)) post.deleted = true; // not written yet
    const x = smallX(posts);
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, posts[0]);
    await drainQueue(x.deps);
    (posts[1] as Made).deleted = false;
    const again = async () => {
      const calls = x.calls.length;
      expect((await saveLink(ada.cookie, posts[0])).id).toBe(saved.id);
      await drainQueue(x.deps);
      return x.calls.length - calls;
    };
    const readAgo = (ms: number) =>
      env.DB.prepare("UPDATE x_captures SET fetched_at = ? WHERE post_id = ?")
        .bind(Date.now() - ms, posts[0]?.id)
        .run();
    expect(await again()).toBe(0);
    await readAgo(DAY);
    expect(await again()).toBeGreaterThan(0);
    expect((await item(saved.id)).text).toContain("2/ Later.");
    expect(await again()).toBe(0);

    // X is down the next time: the copy that is kept is used, and nobody's item fails.
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await readAgo(DAY);
    x.state.lookup = 503;
    expect(await again()).toBeGreaterThan(0);
    expect(await item(saved.id)).toMatchObject({ status: "ready" });
    expect((await item(saved.id)).text).toContain("2/ Later.");

    // X says that the post is gone: nobody is given the kept copy of it any more.
    x.state.lookup = undefined;
    (posts[0] as Made).deleted = true;
    await readAgo(DAY);
    const grace = await createUser();
    const hers = await saveLink(grace.cookie, posts[0]);
    await drainQueue(x.deps);
    expect(await item(hers.id)).toMatchObject({
      status: "failed",
      error: X_POST_UNAVAILABLE,
      text: "",
    });
  });

  it("is not read again when its copy was made long after it ended", async () => {
    const posts = threadOfPosts(["An old thread."]);
    const x = smallX(posts);
    const ada = await createUser();
    await saveLink(ada.cookie, posts[0]);
    await drainQueue(x.deps);
    await env.DB.prepare("UPDATE x_captures SET fetched_at = ? WHERE post_id = ?")
      .bind(Date.now() - 30 * DAY, posts[0]?.id)
      .run();
    const calls = x.calls.length;
    await saveLink(ada.cookie, posts[0]);
    await drainQueue(x.deps);
    expect(x.calls).toHaveLength(calls);
  });
});

it("counts a thread's posts once each in a day, however often X returns them (#1148)", async () => {
  const posts = threadOfPosts(numbered(20));
  const x = smallX(posts);
  const now = Date.UTC(2031, 4, 5, 12);
  expect(await xPostsToday(env.DB, now)).toBe(0);
  await xCapture(env.DB, x.api, address(posts[0]), { now });
  expect(await xPostsToday(env.DB, now)).toBe(20);
  // The same day costs nothing more, and the next day is a new one.
  await xCapture(env.DB, x.api, address(posts[0]), { now, again: true });
  expect(await xPostsToday(env.DB, now)).toBe(20);
  await xCapture(env.DB, x.api, address(posts[0]), { now: now + DAY, again: true });
  expect(await xPostsToday(env.DB, now + DAY)).toBe(20);
});

describe("a post deleted on X (#1137)", () => {
  /** Ada's thread of three, the second quoting Babbage, saved from its first post. */
  async function savedThread(at = 0) {
    const posts = threadOfPosts(["1/ My own argument.", "2/ As he said:", "3/ And my conclusion."]);
    const quoted: Made = { id: idAt(clock - DAY), text: "The engine.", author_id: BABBAGE.id };
    posts[1]?.referenced_tweets?.push({ type: "quoted", id: quoted.id });
    const all = [quoted, ...posts];
    const x = smallX(all);
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, posts[at]);
    await drainQueue(x.deps);
    const made = await call(`/items/${saved.id}/highlights`, {
      method: "POST",
      cookie: ada.cookie,
      body: JSON.stringify({ quote: "And my conclusion.", prefix: "", suffix: "" }),
    });
    expect(made.ok).toBe(true);
    const quote = async () =>
      (
        await env.DB.prepare("SELECT quote FROM highlights WHERE item_id = ?")
          .bind(saved.id)
          .first<{ quote: string }>()
      )?.quote;
    const remove = async (post: Made | undefined, now = Date.now()) => {
      if (post) post.deleted = true;
      return removeCaptures(testEnv, [post?.id ?? ""], now, x.api);
    };
    const named = async () =>
      (
        await env.DB.prepare("SELECT all_ids FROM x_captures WHERE removed_at IS NULL").all<{
          all_ids: string;
        }>()
      ).results.flatMap((row) => JSON.parse(row.all_ids) as string[]);
    return { posts, quoted, x, ada, saved, quote, remove, named };
  }

  it("takes a quoted post out of the thread that quotes it, and leaves the rest", async () => {
    const { quoted, x, saved, quote, remove, named } = await savedThread();
    expect((await item(saved.id)).text).toContain("The engine.");
    expect(await remove(quoted)).toEqual({ captures: 1, items: 0, trimmed: 1 });
    await drainQueue(x.deps);
    const { text } = await item(saved.id);
    for (const words of ["My own argument.", "As he said:", "And my conclusion."])
      expect(text).toContain(words);
    expect(text).not.toContain("The engine.");
    expect(await quote()).toBe("And my conclusion.");
    // It is asked about no more, and no snapshot holds it.
    expect(await named()).not.toContain(quoted.id);
    const { results } = await env.DB.prepare("SELECT r2_key FROM snapshots WHERE item_id = ?")
      .bind(saved.id)
      .all<{ r2_key: string }>();
    for (const { r2_key } of results)
      expect(await (await env.SNAPSHOTS.get(r2_key))?.text()).not.toContain("The engine.");
  });

  it("takes one post of a thread, and keeps the others with the highlights in them", async () => {
    const { posts, x, saved, quote, remove } = await savedThread();
    await remove(posts[1]);
    await drainQueue(x.deps);
    const { text } = await item(saved.id);
    expect(text).toContain("My own argument.");
    expect(text).toContain("And my conclusion.");
    expect(text).not.toContain("As he said");
    expect(await quote()).toBe("And my conclusion.");
  });

  it("keeps the thread of an item when another post than its own was the first", async () => {
    const { posts, x, saved, remove } = await savedThread(2);
    await remove(posts[0]);
    await drainQueue(x.deps);
    const { text } = await item(saved.id);
    expect(text).toContain("As he said:");
    expect(text).not.toContain("My own argument.");
  });

  it("empties the item of the post itself", async () => {
    const { posts, saved, quote, remove } = await savedThread();
    expect(await remove(posts[0])).toMatchObject({ items: 1 });
    expect((await item(saved.id)).blocks).toEqual(REMOVED_BLOCKS);
    expect(await quote()).toBe("");
  });

  it("empties it when the rest cannot be read now, and brings the rest back when it can", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { quoted, x, saved, remove } = await savedThread();
    x.state.search = 503;
    expect(await remove(quoted)).toEqual({ captures: 1, items: 1 });
    expect((await item(saved.id)).blocks).toEqual(PART_REMOVED_BLOCKS);
    // Nor while X is switched off.
    x.state.search = undefined;
    await withPortalSetting(switchKey("x"), "0", async () => {
      expect(await readWhatIsLeft(testEnv, x.api)).toEqual({});
    });
    expect(await readWhatIsLeft(testEnv, x.api)).toEqual({ restored: 1 });
    await drainQueue(x.deps);
    const { text } = await item(saved.id);
    expect(text).toContain("And my conclusion.");
    expect(text).not.toContain("The engine.");
    expect(await readWhatIsLeft(testEnv, x.api)).toEqual({});
  });

  it("keeps no new copy in which X still shows the post", async () => {
    const { quoted, x, saved, remove } = await savedThread();
    const reported = removeCaptures(testEnv, [quoted.id], Date.now(), x.api);
    expect(await reported).toMatchObject({ items: 1 });
    expect((await item(saved.id)).text).not.toContain("The engine.");
    await remove(quoted);
    expect(await readWhatIsLeft(testEnv, x.api)).toEqual({ restored: 1 });
  });

  it("is removed from a library in its member's own store too (#649)", async () => {
    const posts = threadOfPosts(["1/ Kept in a store.", "2/ Soon gone."]);
    const x = smallX(posts);
    const ada = await createUser();
    const grace = await createUser();
    await moveToStore(ada.id);
    const flag = (store: string) =>
      env.DB.prepare("UPDATE users SET store = ? WHERE id = ?").bind(store, ada.id).run();
    useStoreBindings(() => ({ AI: testEnv.AI, VECTORS: testEnv.VECTORS, INGEST: testEnv.INGEST }));
    await flag("own");
    try {
      const store = libraryOf(testEnv, ada.id, "own");
      const there = await saveLink(ada.cookie, posts[0]);
      const gone = await saveLink(ada.cookie, posts[1]);
      const here = await saveLink(grace.cookie, posts[0]);
      await drainQueue(x.deps);
      expect((await item(there.id, store)).text).toContain("Soon gone.");

      // So are the other two steps of X's upkeep: an edited post, and a copy in an older form.
      (posts[0] as Made).text = "1/ Kept in a store, edited.";
      await noteEdits(env.DB, [posts[0]?.id ?? ""]);
      expect(await rereadEditedPosts(testEnv, x.api)).toEqual({ edited: 1, recaptured: 3 });
      await drainQueue(x.deps);
      expect((await item(there.id, store)).text).toContain("Kept in a store, edited.");
      (posts[0] as Made).text = "1/ Kept in a store, read again.";
      await env.DB.prepare(
        `UPDATE x_captures SET thread = json_set(thread, '$[0].media', json('[{"kind":"video","src":"https://pbs.twimg.com/a.jpg","alt":""}]')) WHERE post_id = ?`,
      )
        .bind(posts[0]?.id)
        .run();
      expect((await refreshOldXArticles(testEnv, x.api, Date.now() + 1)).refreshed).toBe(3);
      await drainQueue(x.deps);
      expect((await item(there.id, store)).text).toContain("Kept in a store, read again.");

      (posts[1] as Made).deleted = true;
      // A store that cannot be asked holds up no other library, and is reached by the next check.
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const away = { ...testEnv, MEMBER_STORE: {} as typeof testEnv.MEMBER_STORE };
      expect(await removeCaptures(away, [posts[1]?.id ?? ""], Date.now(), x.api)).toEqual({
        captures: 1,
        items: 0,
        trimmed: 1,
        // Other tests' members have stores too.
        unreached: expect.any(Number),
      });
      await drainQueue(x.deps);
      expect((await item(here.id)).text).not.toContain("Soon gone.");
      expect((await item(there.id, store)).text).toContain("Soon gone.");
      errors.mockRestore();

      const counts = await removeCaptures(testEnv, [posts[1]?.id ?? ""], Date.now(), x.api);
      expect(counts).toEqual({ captures: 1, items: 1, trimmed: 2 });
      await drainQueue(x.deps);
      for (const { text } of [await item(there.id, store), await item(here.id)]) {
        expect(text).toContain("Kept in a store, read again.");
        expect(text).not.toContain("Soon gone.");
      }
      expect((await item(gone.id, store)).blocks).toEqual(REMOVED_BLOCKS);
    } finally {
      await flag("shared");
      useStoreBindings(null);
    }
  });
});

describe("the check for deleted posts after a restore (#1149)", () => {
  /**
   * The step looks into fifty items a run, in no set order, and the test files share one database:
   * the posts other tests saved are set aside, or this test's own may wait for a later run.
   */
  async function alone(itemId: string) {
    await env.DB.prepare(
      "UPDATE contents SET extractor_name = 'set-aside' WHERE extractor_name = 'site-x' AND item_id <> ?",
    )
      .bind(itemId)
      .run();
  }

  /** X's compliance API, and what was sent to it. */
  function check() {
    let sent = "";
    const api = new XApi("token", (async () =>
      Response.json({
        data: {
          id: `job-${crypto.randomUUID()}`,
          status: "created",
          upload_url: "https://storage.example/upload",
          download_url: "https://storage.example/download",
        },
      })) as typeof fetch);
    const files = (async (_: RequestInfo | URL, init?: RequestInit) => {
      sent = String(init?.body ?? "");
      return new Response(null);
    }) as typeof fetch;
    return async (now: number) => {
      await env.DB.prepare("DELETE FROM x_compliance_jobs").run();
      await runXCompliance(testEnv, api, files, true, now);
      return sent.split("\n");
    };
  }

  it("asks about every post an item holds, though the kept copies are in no backup", async () => {
    const posts = threadOfPosts(["1/ From the backup.", "2/ With it."]);
    const x = smallX(posts);
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, posts[0]);
    await drainQueue(x.deps);
    // As the keeper leaves it: the items are there, and what it does not back up is empty.
    for (const table of ["x_capture_posts", "x_captures"])
      await env.DB.prepare(`DELETE FROM ${table}`).run();
    await alone(saved.id);
    const sent = await check()(Date.now());
    for (const post of posts) expect(sent).toContain(post.id);
    // So a removal reaches it again.
    for (const post of posts) post.deleted = true;
    await removeCaptures(testEnv, [posts[1]?.id ?? "", posts[0]?.id ?? ""], Date.now(), x.api);
    expect((await item(saved.id)).blocks).toEqual(REMOVED_BLOCKS);
  });

  it("takes away again what a member's restore brought back of a removed post", async () => {
    const posts = threadOfPosts(["Gone since the backup."]);
    const x = smallX(posts);
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, posts[0]);
    await drainQueue(x.deps);
    const backup = await env.DB.prepare(
      "SELECT blocks, extractor_name FROM contents WHERE item_id = ?",
    )
      .bind(saved.id)
      .first<{ blocks: string; extractor_name: string }>();
    (posts[0] as Made).deleted = true;
    await removeCaptures(testEnv, [posts[0]?.id ?? ""], Date.now(), x.api);
    await env.DB.prepare("UPDATE contents SET blocks = ?, extractor_name = ? WHERE item_id = ?")
      .bind(backup?.blocks, backup?.extractor_name, saved.id)
      .run();
    expect((await item(saved.id)).text).toContain("Gone since the backup.");
    await alone(saved.id);
    await check()(Date.now());
    expect((await item(saved.id)).blocks).toEqual(REMOVED_BLOCKS);
  });
});
