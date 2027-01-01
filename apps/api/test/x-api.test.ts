import { env } from "cloudflare:test";
import { monthStart } from "@library/ai";
import { contentText, describe as describeSpan } from "@library/reader/text";
import { type Block, SaveResponse } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectiveConfig } from "../src/ai";
import { holdXPosts } from "../src/fair-use";
import {
  type ApiAnswer,
  type ApiPost,
  articleHtml,
  textRuns,
  threadOf,
  transientXError,
  videoFile,
  XApi,
  XApiError,
  XReadInProgress,
  xApiFor,
  xArticleLacksText,
  xCapture,
  xPostsToday,
} from "../src/integrations/x-api";
import { X_USD_A_POST, xReader } from "../src/integrations/x-booking";
import { REMOVED_BLOCKS, removedIds, runXCompliance } from "../src/integrations/x-compliance";
import { itemsOfPosts, refreshOldXArticles } from "../src/integrations/x-refresh";
import { Ledger } from "../src/ledger";
import { Library } from "../src/library";
import { X_POST_UNAVAILABLE } from "../src/pipeline";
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

beforeEach(() => {
  resetModels();
  queued.length = 0;
});

// X's API answers, written by hand in the shape X documents (decision 666): tests run offline.
let next = 1_900_000_000_000_000_000n + BigInt(Math.floor(Math.random() * 1e12)) * 1_000_000n;
const newPostId = () => {
  next += 1000n;
  return next.toString();
};

const ADA = { id: "11", name: "Ada Lovelace", username: "adalovelace" };

function apiPost(id: string, text: string, over: Partial<ApiPost> = {}): ApiPost {
  return {
    id,
    text,
    author_id: ADA.id,
    conversation_id: id,
    created_at: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}

/** A fetch that answers X's API from a table of routes and counts every call. */
function fakeX(routes: (url: URL) => ApiAnswer | Response | null) {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    calls.push(
      `${url.pathname}${url.searchParams.get("ids") ? `?ids=${url.searchParams.get("ids")}` : ""}`,
    );
    const answer = routes(url);
    if (answer instanceof Response) return answer;
    if (!answer) return Response.json({ errors: [{ detail: "Not found" }] }, { status: 404 });
    return Response.json(answer);
  }) as typeof fetch;
  return { api: new XApi("token", fetchImpl), calls, fetchImpl };
}

async function itemsOf(userId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM items WHERE user_id = ? ORDER BY created_at",
  )
    .bind(userId)
    .all<{ id: string }>();
  return results.map((row) => row.id);
}

async function blocksOf(itemId: string): Promise<string> {
  const row = await env.DB.prepare("SELECT blocks FROM contents WHERE item_id = ?")
    .bind(itemId)
    .first<{ blocks: string }>();
  return row?.blocks ?? "";
}

/** What the ledger holds of posts read from X for a member (criterion 14). */
async function booked(userId: string) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS rows, COALESCE(SUM(input_units), 0) AS posts, COALESCE(SUM(cost_micro_eur), 0) AS cost FROM usage WHERE user_id = ? AND workload = 'x'",
  )
    .bind(userId)
    .first<{ rows: number; posts: number; cost: number }>();
  return row ?? { rows: 0, posts: 0, cost: 0 };
}

/** What everyone together spent this month, which the ceiling is read from. */
const everyone = async () =>
  (
    await env.DB.prepare("SELECT micro_eur FROM spend_months WHERE month = ?")
      .bind(monthStart(Date.now()))
      .first<{ micro_eur: number }>()
  )?.micro_eur ?? 0;

/** What the Statistics page is told of the app's own reads today, as they happen. */
const upkeepToday = async () => {
  const { results } = await env.DB.prepare(
    "SELECT metric, value FROM stat_days WHERE day = ? AND metric LIKE 'upkeep.x.%'",
  )
    .bind(Math.floor(Date.now() / 86_400_000) * 86_400_000)
    .all<{ metric: string; value: number }>();
  const of = (metric: string) => results.find((row) => row.metric === metric)?.value ?? 0;
  return { reads: of("upkeep.x.reads"), posts: of("upkeep.x.posts"), spend: of("upkeep.x.spend") };
};

/** X answering any post by its id, and a thread search with the post it was asked about. */
const anyPost = () =>
  fakeX((url) => {
    const id =
      url.searchParams.get("ids") ??
      /conversation_id:(\d+)/.exec(url.searchParams.get("query") ?? "")?.[1] ??
      "0";
    return { data: [apiPost(id, `Post ${id}`)], includes: { users: [ADA] } };
  });

async function saveLink(cookie: string, url: string): Promise<SaveResponse> {
  const response = await call("/items", { method: "POST", cookie, body: JSON.stringify({ url }) });
  return SaveResponse.parse(await response.json());
}

describe("an X post's text from the API", () => {
  it("keeps the author's links, drops the links that stand for media, a quote or an Article", () => {
    const text = "Engines &amp; looms: https://t.co/a\n\nSee https://t.co/q https://t.co/p";
    const runs = textRuns(
      text,
      {
        urls: [
          {
            start: 21,
            end: 35,
            expanded_url: "https://example.com/essay",
            display_url: "example.com/essay",
          },
          { start: 41, end: 55, expanded_url: "https://x.com/babbage/status/42" },
          {
            start: 56,
            end: 70,
            expanded_url: "https://x.com/ada/status/1/photo/1",
            media_key: "3_1",
          },
        ],
      },
      (e) => Boolean(e.media_key) || (e.expanded_url ?? "").includes("/status/42"),
    );
    expect(runs).toEqual([
      [
        { text: "Engines & looms: " },
        { text: "example.com/essay", href: "https://example.com/essay" },
      ],
      [{ text: "See" }],
    ]);
  });
});

describe("the X API client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("calls the global fetch as a plain function by default", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", function (this: unknown, input: RequestInfo | URL) {
      // workerd's fetch refuses any `this` but the global one.
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      seen.push(String(input));
      return Promise.resolve(Response.json({ data: [] }));
    });
    await new XApi("t").lookup("1");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("https://api.x.com/2/tweets?ids=1");
  });
});

describe("an X thread from the API", () => {
  it("is the chain of the author's replies to their own posts through the saved one", () => {
    const head = apiPost("1", "one");
    const reply = (id: string, to: string) =>
      apiPost(id, id, {
        conversation_id: "1",
        referenced_tweets: [{ type: "replied_to", id: to }],
      });
    // 4 answers someone else's reply (5, not the author's): not part of the thread.
    const posts = [reply("2", "1"), reply("3", "2"), reply("4", "5"), head];
    expect(threadOf(reply("2", "1"), posts).map((p) => p.id)).toEqual(["1", "2", "3"]);
    expect(threadOf(head, posts).map((p) => p.id)).toEqual(["1", "2", "3"]);
  });
});

describe("saving a link to an X post", () => {
  it("reads the thread through the X API once, for every member", async () => {
    const first = newPostId();
    const second = newPostId();
    const aside = newPostId();
    const quoted = newPostId();
    const posts = [
      apiPost(first, "A thread about engines. https://t.co/q", {
        entities: {
          urls: [{ start: 24, end: 38, expanded_url: `https://x.com/babbage/status/${quoted}` }],
        },
        referenced_tweets: [{ type: "quoted", id: quoted }],
        attachments: { media_keys: ["3_1"] },
      }),
      apiPost(second, "And the follow-up.", {
        conversation_id: first,
        referenced_tweets: [{ type: "replied_to", id: first }],
      }),
      apiPost(aside, "Thanks!", {
        conversation_id: first,
        in_reply_to_user_id: "22",
        referenced_tweets: [{ type: "replied_to", id: "99" }],
      }),
    ];
    const includes = {
      users: [ADA, { id: "22", name: "Charles Babbage", username: "babbage" }],
      media: [
        {
          media_key: "3_1",
          type: "photo" as const,
          url: "https://pbs.twimg.com/media/engine.jpg",
          alt_text: "An engine",
        },
      ],
      tweets: [apiPost(quoted, "The difference engine.", { author_id: "22" })],
    };
    const x = fakeX((url) => {
      if (url.pathname === "/2/tweets") {
        const id = url.searchParams.get("ids");
        const post = posts.find((p) => p.id === id);
        return post
          ? { data: [post], includes }
          : { errors: [{ detail: "Not found", resource_id: id ?? "" }] };
      }
      if (url.pathname === "/2/tweets/search/all") {
        expect(url.searchParams.get("query")).toBe(
          `conversation_id:${first} from:adalovelace to:adalovelace`,
        );
        return { data: [...posts].reverse(), includes, meta: { result_count: 3 } };
      }
      return null;
    });
    const deps = { ...noFetch, xApi: x.api };

    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${first}`);
    await drainQueue(deps);
    const blocks = await blocksOf(saved.id);
    expect(blocks).toContain("A thread about engines.");
    expect(blocks).toContain("And the follow-up.");
    expect(blocks).toContain("The difference engine.");
    expect(blocks).toContain("https://pbs.twimg.com/media/engine.jpg");
    expect(blocks).not.toContain("Thanks!");
    expect(blocks).not.toContain("t.co/q");
    const item = await env.DB.prepare("SELECT type, title FROM items WHERE id = ?")
      .bind(saved.id)
      .first<{ type: string; title: string }>();
    expect(item).toEqual({ type: "tweet", title: 'Ada Lovelace on X: "A thread about engines."' });
    expect(x.calls).toEqual([`/2/tweets?ids=${first}`, "/2/tweets/search/all"]);

    // Another member saves the same post, and the first saves a later post of the thread:
    // both come from the kept capture, so X is not asked again.
    const grace = await createUser();
    const again = await saveLink(grace.cookie, `https://twitter.com/adalovelace/status/${first}`);
    const later = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${second}`);
    await drainQueue(deps);
    expect(await blocksOf(again.id)).toContain("And the follow-up.");
    expect(await blocksOf(later.id)).toContain("A thread about engines.");
    expect(x.calls).toHaveLength(2);
  });

  it("books every post read to the member whose save caused it, and none to a member served from the kept copy", async () => {
    const id = newPostId();
    const x = anyPost();
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const grace = await createUser();
    await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    // The post, and the same post from the thread search: X bills for both.
    const read = x.api.postsRead;
    expect(read).toBe(2);
    const { eurPerUsd } = await effectiveConfig(testEnv);
    expect(await booked(ada.id)).toEqual({
      rows: 1,
      posts: read,
      cost: Math.round(read * X_USD_A_POST * eurPerUsd * 1_000_000),
    });
    // It counts in her month as a model call does: fair use sees it.
    const spent = await env.DB.prepare(
      "SELECT priority, cost_micro_eur AS cost FROM usage WHERE user_id = ? AND workload = 'x'",
    )
      .bind(ada.id)
      .first<{ priority: string; cost: number }>();
    expect(spent?.cost).toBeGreaterThan(0);

    // Grace saves the same post: it comes from the kept copy, X is not asked, nothing is booked.
    await saveLink(grace.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    expect(await blocksOf((await itemsOf(grace.id))[0] ?? "")).toContain(`Post ${id}`);
    expect(x.api.postsRead).toBe(read);
    expect(await booked(grace.id)).toEqual({ rows: 0, posts: 0, cost: 0 });
    expect(await booked(ada.id)).toMatchObject({ rows: 1, posts: read });
  });

  it("reads no post past a member's number for the day, while another member's are still read", async () => {
    const first = newPostId();
    const second = newPostId();
    const x = anyPost();
    const fetched: string[] = [];
    const deps = {
      ...noFetch,
      xApi: x.api,
      fetchPage: async (url: string) => {
        fetched.push(url);
        return "<html><body><p>The page as anybody is served it.</p></body></html>";
      },
    };
    const ada = await createUser();
    const grace = await createUser();
    await withPortalSetting("daily_x_posts", "2", async () => {
      await saveLink(ada.cookie, `https://x.com/adalovelace/status/${first}`);
      await drainQueue(deps);
      expect(await booked(ada.id)).toMatchObject({ posts: 2 });
      const calls = x.calls.length;
      // Her day's posts are read: the next save reads the page, and X is not asked.
      await saveLink(ada.cookie, `https://x.com/adalovelace/status/${second}`);
      await drainQueue(deps);
      expect(x.calls).toHaveLength(calls);
      expect(fetched).toEqual([`https://x.com/adalovelace/status/${second}`]);
      expect(await booked(ada.id)).toMatchObject({ rows: 1, posts: 2 });
      // The number is each member's own.
      await saveLink(grace.cookie, `https://x.com/adalovelace/status/${second}`);
      await drainQueue(deps);
      expect(x.calls.length).toBeGreaterThan(calls);
      expect(await booked(grace.id)).toMatchObject({ rows: 1, posts: 2 });
    });
  });

  it("holds a member's posts for the day before X is asked, so saves at once cannot pass the number", async () => {
    const x = anyPost();
    const ada = await createUser();
    const reader = xReader(testEnv, ada.id);
    const read = (id: string) =>
      xCapture(env.DB, x.api, `https://x.com/adalovelace/status/${id}`, { reader });
    await withPortalSetting("daily_x_posts", "10", async () => {
      // Four saves of different posts in the same moment, as an import or several queue
      // consumers make them: each would find the day still empty if it only looked.
      const captures = await Promise.all([1, 2, 3, 4].map(() => read(newPostId())));
      // One read held the day's ten posts; the others found no room, and X was asked once.
      expect(captures.filter((capture) => capture !== null)).toHaveLength(1);
      expect(x.api.postsRead).toBe(2);
      // The hold is settled at what X returned, and a refused read left nothing behind.
      expect(await booked(ada.id)).toMatchObject({ rows: 1, posts: 2 });
      // So the rest of the day is hers again.
      expect(await read(newPostId())).not.toBeNull();
      expect(await booked(ada.id)).toMatchObject({ rows: 2, posts: 4 });
    });
  });

  it("saves a post for a member whose library is in a store of their own", async () => {
    // The kept posts, the claims and the day's count are beside the register (decision 1004). A
    // save hands the capture its member's library, which for this member is a store: on
    // production the first such save failed with the store's refusal (31 December 2026).
    const id = newPostId();
    const x = fakeX((url) =>
      url.pathname.startsWith("/2/tweets")
        ? { data: [apiPost(id, "A post for a library in its store.")] }
        : null,
    );
    const ada = await createUser();
    await moveToStore(ada.id);
    const flag = (store: string) =>
      env.DB.prepare("UPDATE users SET store = ? WHERE id = ?").bind(store, ada.id).run();
    useStoreBindings(() => ({ AI: testEnv.AI, VECTORS: testEnv.VECTORS, INGEST: testEnv.INGEST }));
    await flag("own");
    try {
      const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
      await drainQueue({ ...noFetch, xApi: x.api });
      const item = (await (await call(`/items/${saved.id}`, { cookie: ada.cookie })).json()) as {
        status: string;
        error: string | null;
      };
      expect(item).toMatchObject({ status: "ready", error: null });
      // Kept once, beside the register, and nothing of it in the database's library tables.
      const kept = await env.DB.prepare("SELECT COUNT(*) AS n FROM x_captures WHERE post_id = ?")
        .bind(id)
        .first<{ n: number }>();
      expect(kept?.n).toBe(1);
      const here = await env.DB.prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ?")
        .bind(ada.id)
        .first<{ n: number }>();
      expect(here?.n).toBe(0);
      // The route's own question about an Article is asked of the register too.
      expect(
        await xArticleLacksText(
          libraryOf(testEnv, ada.id, "own"),
          `https://x.com/adalovelace/status/${id}`,
        ),
      ).toBe(false);
      expect(await xPostsToday(libraryOf(testEnv, ada.id, "own"))).toBeGreaterThan(0);
    } finally {
      await flag("shared");
      useStoreBindings(null);
    }
  });

  it("gives a member's hold back when the deployment has read its posts for the day", async () => {
    const x = anyPost();
    const ada = await createUser();
    // A day of its own, on which everyone together has already read all the deployment may.
    const day = Date.now() + 700 * 24 * 3600_000;
    const api = new XApi("token", x.fetchImpl, 5);
    await env.DB.prepare("INSERT INTO x_reads (day, posts) VALUES (?, ?)")
      .bind(new Date(day).toISOString().slice(0, 10), 5)
      .run();
    expect(
      await xCapture(env.DB, api, `https://x.com/adalovelace/status/${newPostId()}`, {
        now: day,
        reader: xReader(testEnv, ada.id),
      }),
    ).toBeNull();
    // Her posts were held first, then given back: X was not asked, and nothing is left of it.
    expect(x.calls).toEqual([]);
    expect(await booked(ada.id)).toEqual({ rows: 0, posts: 0, cost: 0 });
  });

  it("keeps what a read answered when its booking fails, and a failed read its own error", async () => {
    const away = {
      hold: async () => async () => {
        throw new Error("the ledger is away");
      },
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // The read was made and kept, and the booking after it failed: the save has its capture.
      const x = anyPost();
      const id = newPostId();
      const url = `https://x.com/adalovelace/status/${id}`;
      expect(await xCapture(env.DB, x.api, url, { reader: away })).toContain(`Post ${id}`);
      expect(logged).toHaveBeenCalledWith(
        "X read: booking the reader's posts failed",
        expect.objectContaining({ message: "the ledger is away" }),
      );
      // It is kept for everyone and its claim is released, so no save pays for the post again.
      const calls = x.calls.length;
      expect(await xCapture(env.DB, x.api, url)).toContain(`Post ${id}`);
      expect(x.calls).toHaveLength(calls);
      const claims = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM x_capture_claims WHERE post_id = ?",
      )
        .bind(id)
        .first<{ n: number }>();
      expect(claims?.n).toBe(0);

      // A read that failed says why it failed, not what went wrong after it.
      const busy = fakeX(() => new Response("busy", { status: 503 }));
      await expect(
        xCapture(env.DB, busy.api, `https://x.com/adalovelace/status/${newPostId()}`, {
          reader: away,
        }),
      ).rejects.toThrow("503");
    } finally {
      logged.mockRestore();
    }
  });

  it("settles a hold once, however often it is settled", async () => {
    const ada = await createUser();
    // A month of its own, so the sum for everyone is this test's alone.
    const at = Date.UTC(2007, 3, 3, 12);
    const month = () =>
      env.DB.prepare("SELECT micro_eur FROM spend_months WHERE month = ?")
        .bind(monthStart(at))
        .first<{ micro_eur: number }>();
    const ledger = new Ledger(env.DB, ada.id, { clock: () => at });
    const held = await holdXPosts(env.DB, ada.id, 10, at);
    expect(held).not.toBeNull();
    expect(await booked(ada.id)).toEqual({ rows: 1, posts: 10, cost: 0 });
    await ledger.settleX(held ?? "", 3, 13_500);
    await ledger.settleX(held ?? "", 3, 13_500);
    expect(await booked(ada.id)).toEqual({ rows: 1, posts: 3, cost: 13_500 });
    expect(await month()).toEqual({ micro_eur: 13_500 });
  });

  it("tries a booking the database refused once more, so the posts are not left unbooked", async () => {
    const x = anyPost();
    const ada = await createUser();
    // A database whose next batch fails as D1 does when a connection is lost: the settle's.
    let failures = 0;
    const once = new Proxy(env.DB, {
      get(target, property) {
        if (property === "batch" && failures === 0)
          return async () => {
            failures++;
            throw new Error("D1_ERROR: Network connection lost.");
          };
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const { eurPerUsd } = await effectiveConfig(testEnv);
    const settle = await xReader({ ...testEnv, DB: once }, ada.id).hold(10);
    await settle?.(2);
    expect(failures).toBe(1);
    expect(await booked(ada.id)).toEqual({
      rows: 1,
      posts: 2,
      cost: Math.round(2 * X_USD_A_POST * eurPerUsd * 1_000_000),
    });
    // The read itself is unharmed by a booking that fails for good.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const down = new Proxy(env.DB, {
        get(target, property) {
          if (property === "batch")
            return async () => {
              throw new Error("D1_ERROR: Network connection lost.");
            };
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const id = newPostId();
      expect(
        await xCapture(env.DB, x.api, `https://x.com/adalovelace/status/${id}`, {
          reader: xReader({ ...testEnv, DB: down }, ada.id),
        }),
      ).toContain(`Post ${id}`);
      expect(logged).toHaveBeenCalledWith(
        "X read: booking the reader's posts failed",
        expect.any(Error),
      );
    } finally {
      logged.mockRestore();
    }
  });

  it("books a dollar as a euro when the Worker's own rate cannot be read", async () => {
    const ada = await createUser();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const settle = await xReader({ DB: env.DB, WORKLOADS: "{" as never }, ada.id).hold(10);
      await settle?.(3);
      // Three posts at half a cent, and not nothing.
      expect(await booked(ada.id)).toEqual({ rows: 1, posts: 3, cost: 15_000 });
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });

  it("reads an X Article's text with a request of its own", async () => {
    const id = newPostId();
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    const x = fakeX((url) => {
      if (url.pathname === "/2/tweets") return { data: [post], includes: { users: [ADA] } };
      if (url.pathname === "/2/tweets/search/all")
        return { data: [post], includes: { users: [ADA] } };
      if (url.pathname === `/2/tweets/${id}`) {
        expect(url.searchParams.get("tweet.fields")).toBe("article");
        return {
          data: {
            id,
            text: "https://t.co/art",
            article: {
              title: "Notes on the Analytical Engine",
              plain_text: "The engine weaves algebraic patterns.\n\nRead more at https://t.co/m",
              entities: {
                urls: [{ start: 52, end: 66, expanded_url: "https://example.com/more" }],
              },
            },
          },
        };
      }
      return null;
    });
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: x.api });
    const blocks = await blocksOf(saved.id);
    expect(blocks).toContain("The engine weaves algebraic patterns.");
    expect(blocks).toContain("https://example.com/more");
    const item = await env.DB.prepare("SELECT title FROM items WHERE id = ?")
      .bind(saved.id)
      .first<{ title: string }>();
    expect(item?.title).toBe("Notes on the Analytical Engine");
  });

  it("keeps no Article X gave no text for, so a later save reads it again", async () => {
    const id = newPostId();
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`)
        return { data: { id, text: "https://t.co/art", article: { title: "Draft" } } };
      return { data: [post], includes: { users: [ADA] } };
    });
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    // Saved again by the same member: read again into the item it has, not a copy (#340).
    const again = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    expect(again.id).toBe(saved.id);
    await drainQueue(deps);
    // Each save asks for the text with the pictures, then once more without them.
    expect(x.calls.filter((c) => c === `/2/tweets/${id}`)).toHaveLength(4);
    // Another member's save reads it again too, for an item of their own.
    const grace = await createUser();
    await saveLink(grace.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    expect(x.calls.filter((c) => c === `/2/tweets/${id}`)).toHaveLength(6);
  });

  it("lays an Article out from its lines: headings, paragraphs and pictures in their places (#346)", () => {
    const long =
      "A paragraph long enough to read as body text, well past the length of any heading line.";
    const text = [
      "Opening words.",
      " ",
      "Ramp into the singularity",
      long,
      "Two gaps:",
      "Understanding gap",
      "Deployment gap",
      " ",
      "Graph from here.",
      "Why is this so hard?",
      long,
    ].join("\n");
    const pic = (n: number) => ({
      src: `https://pbs.twimg.com/media/P${n}.jpg`,
      alt: "",
      video: false,
    });
    const html = articleHtml(text, undefined, [pic(1), pic(2), pic(3)]);
    expect(html.split("\n")).toEqual([
      "<p>Opening words.</p>",
      '<figure><img src="https://pbs.twimg.com/media/P1.jpg" alt=""></figure>',
      "<h2>Ramp into the singularity</h2>",
      `<p>${long}</p>`,
      "<p>Two gaps:</p>",
      "<p>Understanding gap</p>",
      "<p>Deployment gap</p>",
      '<figure><img src="https://pbs.twimg.com/media/P2.jpg" alt=""></figure>',
      "<p>Graph from here.</p>",
      "<h2>Why is this so hard?</h2>",
      `<p>${long}</p>`,
      '<figure><img src="https://pbs.twimg.com/media/P3.jpg" alt=""></figure>',
    ]);
  });

  it("keeps every later picture in its own gap when one cannot be shown (#346)", () => {
    const pic = (n: number) => ({
      src: `https://pbs.twimg.com/media/P${n}.jpg`,
      alt: "",
      video: false,
    });
    const html = articleHtml("One.\n \nTwo.\n \nThree.\n \nFour.", undefined, [
      pic(1),
      null,
      pic(3),
    ]);
    expect(html.split("\n")).toEqual([
      "<p>One.</p>",
      '<figure><img src="https://pbs.twimg.com/media/P1.jpg" alt=""></figure>',
      "<p>Two.</p>",
      "<p>Three.</p>",
      '<figure><img src="https://pbs.twimg.com/media/P3.jpg" alt=""></figure>',
      "<p>Four.</p>",
    ]);
  });

  it("keeps an Article's text when its links come without usable offsets (#346)", () => {
    const text = "First paragraph.\n\nSecond paragraph with a link.";
    // Offsets missing: such a link used to swallow everything after it.
    const missing = { urls: [{ url: "https://t.co/a" } as never] };
    expect(articleHtml(text, missing)).toBe(
      "<p>First paragraph.</p>\n<p>Second paragraph with a link.</p>",
    );
    // Offsets past the end are left out too.
    const outside = { urls: [{ start: 10, end: 9999, expanded_url: "https://example.com" }] };
    expect(articleHtml(text, outside)).toContain("Second paragraph");
    // A link over the whole text with no address keeps its words.
    const bare = { urls: [{ start: 0, end: Array.from(text).length }] };
    expect(articleHtml(text, bare)).toContain("Second paragraph with a link.");
  });

  it("keeps an Article's cover and pictures from the API (#346)", async () => {
    const id = newPostId();
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    const body =
      "A paragraph long enough to read as body text, well past the length of any heading line.";
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`) {
        expect(url.searchParams.get("expansions")).toBe(
          "article.cover_media,article.media_entities",
        );
        return {
          data: {
            id,
            text: post.text,
            article: {
              title: "Musings",
              plain_text: `Intro.\n \nFirst section\n${body}`,
              cover_media: "3_100",
              media_entities: [{ media_id: "100" }, { media_key: "3_200" }, "300"],
            },
          },
          includes: {
            media: [
              { media_key: "3_100", type: "photo", url: "https://pbs.twimg.com/media/COVER.jpg" },
              {
                media_key: "3_200",
                type: "photo",
                url: "https://pbs.twimg.com/media/CHART.jpg",
                alt_text: "A chart",
              },
              {
                media_key: "7_300",
                type: "video",
                preview_image_url: "https://pbs.twimg.com/media/CLIP.jpg",
              },
            ],
          },
        };
      }
      return { data: [post], includes: { users: [ADA] } };
    });
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: x.api });
    const blocks = await blocksOf(saved.id);
    expect(blocks).toContain("https://pbs.twimg.com/media/COVER.jpg");
    expect(blocks).toContain("https://pbs.twimg.com/media/CHART.jpg");
    expect(blocks).toContain("https://pbs.twimg.com/media/CLIP.jpg");
    expect(blocks.indexOf("CHART.jpg")).toBeLessThan(blocks.indexOf("First section"));
    // The cover is listed among the pictures too, and is shown once.
    expect(blocks.split("COVER.jpg")).toHaveLength(2);
    const parsed = JSON.parse(blocks) as {
      type: string;
      level?: number;
      content?: { text: string }[];
    }[];
    expect(
      parsed.some(
        (b) => b.type === "heading" && b.level === 2 && b.content?.[0]?.text === "First section",
      ),
    ).toBe(true);
  });

  it("reads an Article's text alone when X refuses the pictures' fields (#346)", async () => {
    const id = newPostId();
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`)
        return url.searchParams.get("expansions")
          ? new Response(JSON.stringify({ title: "Invalid Request" }), { status: 400 })
          : { data: { id, text: post.text, article: { title: "T", plain_text: "Text alone." } } };
      return { data: [post], includes: { users: [ADA] } };
    });
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: x.api });
    expect(await blocksOf(saved.id)).toContain("Text alone.");
  });

  it("asks for an Article's text without its pictures when X leaves the text out (#346)", async () => {
    const id = newPostId();
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    const asked: (string | null)[] = [];
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`) {
        const expansions = url.searchParams.get("expansions");
        asked.push(expansions);
        return expansions
          ? { data: { id, text: post.text, article: { title: "Musings" } } }
          : {
              data: {
                id,
                text: post.text,
                article: { title: "Musings", plain_text: "The whole text." },
              },
            };
      }
      return { data: [post], includes: { users: [ADA] } };
    });
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: x.api });
    expect(asked).toEqual(["article.cover_media,article.media_entities", null]);
    expect(await blocksOf(saved.id)).toContain("The whole text.");
  });

  it("chooses the best MP4 up to 2.5 Mbit/s, the lowest when all are above, and none without one", () => {
    const mp4 = (rate: number) => ({
      bit_rate: rate,
      content_type: "video/mp4",
      url: `https://video.twimg.com/v/${rate}.mp4`,
    });
    const hls = { content_type: "application/x-mpegURL", url: "https://video.twimg.com/v/pl.m3u8" };
    const video = { media_key: "7_1", type: "video" as const, duration_ms: 61_500 };
    expect(
      videoFile({ ...video, variants: [hls, mp4(10_368_000), mp4(256_000), mp4(2_176_000)] }),
    ).toEqual({ file: "https://video.twimg.com/v/2176000.mp4", duration: 61.5 });
    expect(videoFile({ ...video, variants: [mp4(10_368_000), mp4(5_000_000)] }).file).toBe(
      "https://video.twimg.com/v/5000000.mp4",
    );
    expect(videoFile({ ...video, variants: [hls] })).toEqual({});
    expect(videoFile(video)).toEqual({});
    expect(videoFile({ media_key: "16_1", type: "animated_gif", variants: [mp4(0)] })).toEqual({
      file: "https://video.twimg.com/v/0.mp4",
      loop: true,
    });
  });

  it("plays a post's own video and GIF, and a quoted post's (decision 1044)", async () => {
    const id = newPostId();
    const quotedId = newPostId();
    const file = (name: string) => ({
      preview_image_url: `https://pbs.twimg.com/${name}.jpg`,
      variants: [
        {
          bit_rate: 832_000,
          content_type: "video/mp4",
          url: `https://video.twimg.com/${name}.mp4`,
        },
      ],
    });
    const post = apiPost(id, "Watch this.", {
      attachments: { media_keys: ["7_1", "16_2", "7_3"] },
      referenced_tweets: [{ type: "quoted", id: quotedId }],
    });
    const x = fakeX((url) => {
      if (url.pathname === "/2/tweets")
        expect(url.searchParams.get("media.fields")).toBe(
          "url,preview_image_url,alt_text,type,variants,duration_ms,width,height",
        );
      return {
        data: [post],
        includes: {
          users: [ADA],
          tweets: [apiPost(quotedId, "The film.", { attachments: { media_keys: ["7_4"] } })],
          media: [
            {
              media_key: "7_1",
              type: "video",
              duration_ms: 12_000,
              width: 1280,
              height: 720,
              ...file("talk"),
            },
            { media_key: "16_2", type: "animated_gif", ...file("gif") },
            {
              media_key: "7_3",
              type: "video",
              preview_image_url: "https://pbs.twimg.com/live.jpg",
            },
            { media_key: "7_4", type: "video", ...file("quoted") },
          ],
        },
      };
    });
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: x.api });
    const blocks = JSON.parse(await blocksOf(saved.id)) as Block[];
    expect(blocks.filter((b) => b.type === "video" || b.type === "image")).toEqual([
      {
        type: "video",
        src: "https://video.twimg.com/talk.mp4",
        poster: "https://pbs.twimg.com/talk.jpg",
        duration: 12,
        width: 1280,
        height: 720,
      },
      {
        type: "video",
        src: "https://video.twimg.com/gif.mp4",
        poster: "https://pbs.twimg.com/gif.jpg",
        loop: true,
      },
      // X named no file for this one: its poster, as before.
      {
        type: "image",
        src: "https://pbs.twimg.com/live.jpg",
        alt: "",
        caption: [{ text: "Video", href: `https://x.com/adalovelace/status/${id}` }],
      },
    ]);
    expect(blocks.find((b) => b.type === "quote")).toMatchObject({
      blocks: [
        { type: "paragraph" },
        { type: "paragraph" },
        { type: "video", src: "https://video.twimg.com/quoted.mp4" },
      ],
    });
  });

  it("gives an Article kept with a poster its video, in the same item, with its highlights in place", async () => {
    const id = newPostId();
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    // As X answered before its files were asked for, and as it answers now.
    let variants: { bit_rate: number; content_type: string; url: string }[] | undefined;
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`)
        return {
          data: {
            id,
            text: post.text,
            article: {
              title: "Musings",
              plain_text: "Before the film.\n \nThe words after it.\nThe end.",
              media_entities: ["7_1"],
            },
          },
          includes: {
            media: [
              {
                media_key: "7_1",
                type: "video",
                preview_image_url: "https://pbs.twimg.com/film.jpg",
                duration_ms: 90_000,
                ...(variants ? { variants } : {}),
              },
            ],
          },
        };
      return { data: [post], includes: { users: [ADA] } };
    });
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    const before = JSON.parse(await blocksOf(saved.id)) as Block[];
    expect(before).toContainEqual({
      type: "image",
      src: "https://pbs.twimg.com/film.jpg",
      alt: "Video",
      caption: [{ text: "Video" }],
    });
    const quoted = (blocks: Block[], quote: string) => {
      const text = contentText(blocks);
      const start = text.indexOf(quote);
      return describeSpan(text, { start, end: start + quote.length });
    };
    for (const quote of ["Before the film", "The words after it"]) {
      const made = await call(`/items/${saved.id}/highlights`, {
        method: "POST",
        cookie: ada.cookie,
        body: JSON.stringify(quoted(before, quote)),
      });
      expect(made.status).toBe(201);
    }
    await env.DB.prepare(
      "UPDATE x_captures SET thread = replace(thread, ',\"layout\":3', ',\"layout\":2') WHERE post_id = ?",
    )
      .bind(id)
      .run();
    variants = [
      { bit_rate: 832_000, content_type: "video/mp4", url: "https://video.twimg.com/film.mp4" },
    ];
    expect((await refreshOldXArticles(testEnv, x.api)).refreshed).toBeGreaterThanOrEqual(1);
    await drainQueue(deps);
    const after = JSON.parse(await blocksOf(saved.id)) as Block[];
    expect(after.map((b) => b.type)).toEqual(
      before.map((b) => (b.type === "image" ? "video" : b.type)),
    );
    expect(after).toContainEqual({
      type: "video",
      src: "https://video.twimg.com/film.mp4",
      poster: "https://pbs.twimg.com/film.jpg",
      duration: 90,
    });
    expect(await itemsOf(ada.id)).toEqual([saved.id]);
    // Both highlights stand on the words they were made on, the second five characters earlier:
    // the word "Video" under the poster is gone.
    const { results } = await env.DB.prepare(
      "SELECT quote, start_offset FROM highlights WHERE item_id = ? AND deleted_at IS NULL ORDER BY start_offset",
    )
      .bind(saved.id)
      .all<{ quote: string; start_offset: number }>();
    expect(results).toEqual(
      ["Before the film", "The words after it"].map((quote) => ({
        quote,
        start_offset: contentText(after).indexOf(quote),
      })),
    );

    // Its transcript stays when the Article is read again once more (step 2, criterion 7).
    const library = new Library(env.DB, ada.id);
    await library.recordTranscript(saved.id, "https://video.twimg.com/film.mp4", [
      { type: "paragraph", content: [{ text: "Said in the film." }], time: { start: 0, end: 4 } },
    ]);
    await env.DB.prepare(
      "UPDATE x_captures SET thread = replace(thread, ',\"layout\":3', ',\"layout\":2') WHERE post_id = ?",
    )
      .bind(id)
      .run();
    queued.length = 0;
    expect((await refreshOldXArticles(testEnv, x.api)).refreshed).toBeGreaterThanOrEqual(1);
    expect((await library.getItem(saved.id))?.status).toBe("queued");
    await drainQueue(deps);
    expect((await library.getItem(saved.id))?.status).toBe("ready");
    const again = JSON.parse(await blocksOf(saved.id)) as Block[];
    expect(again.find((b) => b.type === "video")).toMatchObject({
      src: "https://video.twimg.com/film.mp4",
      transcript: [{ time: { start: 0, end: 4 } }],
    });
  });

  it("gives a post kept with a poster its video, in the same item, and reads it once (#514)", async () => {
    const id = newPostId();
    const post = apiPost(id, "Watch this.", { attachments: { media_keys: ["7_1"] } });
    const x = fakeX(() => ({
      data: [post],
      includes: {
        users: [ADA],
        media: [
          {
            media_key: "7_1",
            type: "video",
            preview_image_url: "https://pbs.twimg.com/kept.jpg",
            variants: [
              {
                bit_rate: 832_000,
                content_type: "video/mp4",
                url: "https://video.twimg.com/kept.mp4",
              },
            ],
          },
        ],
      },
    }));
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    // As it was kept before X was asked for a video's file: the poster alone.
    const kept = await env.DB.prepare("SELECT thread FROM x_captures WHERE post_id = ?")
      .bind(id)
      .first<{ thread: string }>();
    expect(kept?.thread).toContain('"asked":1');
    const old = (
      JSON.parse(kept?.thread ?? "[]") as { media: { kind: string; src: string; alt: string }[] }[]
    ).map((p) => ({
      ...p,
      media: p.media.map(({ kind, src, alt }) => ({ kind, src, alt })),
    }));
    await env.DB.prepare("UPDATE x_captures SET thread = ? WHERE post_id = ?")
      .bind(JSON.stringify(old), id)
      .run();
    const readsBefore = x.api.postsRead;
    expect((await refreshOldXArticles(testEnv, x.api)).refreshed).toBeGreaterThanOrEqual(1);
    await drainQueue(deps);
    const after = JSON.parse(await blocksOf(saved.id)) as Block[];
    expect(after).toContainEqual({
      type: "video",
      src: "https://video.twimg.com/kept.mp4",
      poster: "https://pbs.twimg.com/kept.jpg",
    });
    expect(await itemsOf(ada.id)).toEqual([saved.id]);
    // Read again, it is not picked another time.
    const readsAfter = x.api.postsRead;
    expect(readsAfter).toBeGreaterThan(readsBefore);
    const picked = await env.DB.prepare(
      `SELECT 1 FROM x_captures WHERE post_id = ? AND thread LIKE '%"kind":"video"%' AND thread NOT LIKE '%"asked":1%'`,
    )
      .bind(id)
      .first();
    expect(picked).toBeNull();
  });

  /**
   * Ada's thread of two posts, the first with a video, kept whole and then put back to how it was
   * kept before X was asked for a video's file: a save and the upkeep read it again.
   */
  async function outdatedThread() {
    const first = newPostId();
    const second = newPostId();
    const posts = [
      apiPost(first, "1/ Watch this.", { attachments: { media_keys: ["7_1"] } }),
      apiPost(second, "2/ And the second post.", {
        conversation_id: first,
        referenced_tweets: [{ type: "replied_to", id: first }],
      }),
    ];
    const includes = {
      users: [ADA],
      media: [
        {
          media_key: "7_1",
          type: "video" as const,
          preview_image_url: "https://pbs.twimg.com/kept.jpg",
          variants: [
            {
              bit_rate: 832_000,
              content_type: "video/mp4",
              url: "https://video.twimg.com/kept.mp4",
            },
          ],
        },
      ],
    };
    const state = { limited: false, gone: false };
    const x = fakeX((url) => {
      if (url.pathname === "/2/tweets") {
        const post = posts.find((p) => p.id === url.searchParams.get("ids"));
        return post ? { data: [post], includes } : null;
      }
      if (state.limited) return new Response("slow down", { status: 429 });
      const found = state.gone ? [] : [posts[1] as ApiPost];
      return { data: found, includes, meta: { result_count: found.length } };
    });
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${first}`);
    await drainQueue(deps);
    const grace = await createUser();
    const later = await saveLink(grace.cookie, `https://x.com/adalovelace/status/${second}`);
    await drainQueue(deps);
    const kept = await env.DB.prepare("SELECT thread FROM x_captures WHERE post_id = ?")
      .bind(first)
      .first<{ thread: string }>();
    await env.DB.prepare("UPDATE x_captures SET thread = ? WHERE post_id = ?")
      .bind(
        (kept?.thread ?? "").replaceAll(',"asked":1', "").replace(/,"file":"[^"]*"/g, ""),
        first,
      )
      .run();
    const copy = async () => ({
      row: await env.DB.prepare(
        "SELECT thread, post_ids, all_ids, read_short_at FROM x_captures WHERE post_id = ?",
      )
        .bind(first)
        .first<{
          thread: string;
          post_ids: string;
          all_ids: string;
          read_short_at: number | null;
        }>(),
      found: (
        await env.DB.prepare(
          "SELECT post_id FROM x_capture_posts WHERE capture_id = ? ORDER BY post_id",
        )
          .bind(first)
          .all<{ post_id: string }>()
      ).results.map((row) => row.post_id),
    });
    return { x, deps, state, first, second, saved, later, copy };
  }

  it("keeps a whole thread when it is read again and comes back short (#1135)", async () => {
    const { x, deps, state, first, second, saved, copy } = await outdatedThread();
    const before = await copy();
    expect(before.found).toEqual([first, second]);
    state.limited = true;
    const at = Date.now() + 1000;
    await refreshOldXArticles(testEnv, x.api, at);
    await drainQueue(deps);
    const after = await copy();
    expect(after).toEqual({ ...before, row: { ...before.row, read_short_at: at } });
    expect(await blocksOf(saved.id)).toContain("2/ And the second post.");
    // It waits a week, whatever X would answer now.
    state.limited = false;
    const calls = x.calls.length;
    await refreshOldXArticles(testEnv, x.api, at + 86_400_000);
    expect(x.calls.slice(calls).join()).not.toContain(first);

    // A save meanwhile asks X itself, and is given the whole copy when X answers short again.
    state.limited = true;
    const other = await createUser();
    const item = await saveLink(other.cookie, `https://x.com/adalovelace/status/${second}`);
    await drainQueue(deps);
    expect(await blocksOf(item.id)).toContain("1/ Watch this.");
    expect(await blocksOf(item.id)).toContain("2/ And the second post.");
    expect((await copy()).found).toEqual([first, second]);
  });

  it("brings an item saved from another post of the thread up to date (#1135)", async () => {
    const { x, deps, saved, later } = await outdatedThread();
    for (const id of [saved.id, later.id])
      await env.DB.prepare("UPDATE contents SET blocks = '[]' WHERE item_id = ?").bind(id).run();
    await refreshOldXArticles(testEnv, x.api, Date.now() + 1000);
    await drainQueue(deps);
    for (const id of [saved.id, later.id]) {
      expect(await blocksOf(id)).toContain("https://video.twimg.com/kept.mp4");
      expect(await blocksOf(id)).toContain("2/ And the second post.");
    }
  });

  it("leaves the items a post that is gone from the thread, and finds it there no more (#1135)", async () => {
    const { x, deps, state, first, second, saved, copy } = await outdatedThread();
    state.gone = true;
    await refreshOldXArticles(testEnv, x.api, Date.now() + 1000);
    await drainQueue(deps);
    const after = await copy();
    expect(after.found).toEqual([first]);
    expect(after.row?.thread).not.toContain("second post");
    // X is still asked whether the post was deleted, since an item holds it.
    expect(JSON.parse(after.row?.post_ids ?? "[]")).toEqual([first, second]);
    expect(JSON.parse(after.row?.all_ids ?? "[]")).toEqual([first, second]);
    expect(await blocksOf(saved.id)).toContain("2/ And the second post.");
  });

  it("reads an Article kept in an older layout again into the item that holds it (#346)", async () => {
    const id = newPostId();
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    let text = "The first reading.";
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`)
        return { data: { id, text: post.text, article: { title: "Musings", plain_text: text } } };
      return { data: [post], includes: { users: [ADA] } };
    });
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    // As a capture kept before the layout was marked.
    await env.DB.prepare(
      "UPDATE x_captures SET thread = replace(thread, ',\"layout\":3', '') WHERE post_id = ?",
    )
      .bind(id)
      .run();
    text = "The second reading.";
    const before = await booked(ada.id);
    const month = await everyone();
    const upkeep = await upkeepToday();
    const first = await refreshOldXArticles(testEnv, x.api);
    expect(first.refreshed).toBeGreaterThanOrEqual(1);
    // The read that brings her item up to date is the app's own upkeep: she saved nothing just
    // now, so it is in nobody's allowance and nobody's day, only in the month for everyone.
    expect(await booked(ada.id)).toEqual(before);
    expect(await everyone()).toBeGreaterThan(month);
    // No row of the ledger says it was made, so the day's statistics are told as it happens.
    const told = await upkeepToday();
    expect(told.reads).toBeGreaterThan(upkeep.reads);
    expect(told.posts).toBeGreaterThan(upkeep.posts);
    expect(told.spend).toBeGreaterThan(upkeep.spend);
    await drainQueue(deps);
    expect(await blocksOf(saved.id)).toContain("The second reading.");
    // Now current, it is not picked again.
    const row = await env.DB.prepare("SELECT thread FROM x_captures WHERE post_id = ?")
      .bind(id)
      .first<{ thread: string }>();
    expect(row?.thread).toContain('"layout":3');
  });

  it("brings an old Article up to date for every member who holds it, whatever any of them has left", async () => {
    const id = newPostId();
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    let text = "The first reading.";
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`)
        return { data: { id, text: post.text, article: { title: "Musings", plain_text: text } } };
      return { data: [post], includes: { users: [ADA] } };
    });
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const grace = await createUser();
    const adas = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    const graces = await saveLink(grace.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    // Both rest: each is at twice the allowance, so nothing more is spent for either of them.
    const { allowance } = (await env.DB.prepare(
      "SELECT monthly_budget_micro_eur AS allowance FROM users WHERE id = ?",
    )
      .bind(ada.id)
      .first<{ allowance: number }>()) ?? { allowance: 0 };
    for (const member of [ada, grace])
      await env.DB.prepare(
        "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'relate', 'optional', 0, 0, ?, ?)",
      )
        .bind(crypto.randomUUID(), member.id, allowance * 2, Date.now())
        .run();
    await env.DB.prepare(
      "UPDATE x_captures SET thread = replace(thread, ',\"layout\":3', '') WHERE post_id = ?",
    )
      .bind(id)
      .run();
    text = "The second reading.";
    const before = [await booked(ada.id), await booked(grace.id)];

    // While everyone together is at the month's ceiling, the app's own upkeep waits.
    const calls = x.calls.length;
    await withPortalSetting("spend_ceiling_eur", "0", async () => {
      await refreshOldXArticles(testEnv, x.api);
    });
    expect(x.calls).toHaveLength(calls);
    expect(await blocksOf(adas.id)).toContain("The first reading.");

    // Below it the Article is read once, for both, and booked to neither.
    await refreshOldXArticles(testEnv, x.api);
    await drainQueue(deps);
    expect(await blocksOf(adas.id)).toContain("The second reading.");
    expect(await blocksOf(graces.id)).toContain("The second reading.");
    expect([await booked(ada.id), await booked(grace.id)]).toEqual(before);
  });

  it("leaves an item its text when the refresh read comes back with only the title (#346)", async () => {
    const id = newPostId();
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    let article: { title: string; plain_text?: string } = { title: "T", plain_text: "Kept text." };
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`) return { data: { id, text: post.text, article } };
      return { data: [post], includes: { users: [ADA] } };
    });
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    await env.DB.prepare(
      "UPDATE x_captures SET thread = replace(thread, ',\"layout\":3', '') WHERE post_id = ?",
    )
      .bind(id)
      .run();
    article = { title: "T" };
    const result = await refreshOldXArticles(testEnv, x.api);
    expect(result).toMatchObject({ refreshed: 0, unchanged: 1 });
    await drainQueue(deps);
    const item = await env.DB.prepare("SELECT status FROM items WHERE id = ?")
      .bind(saved.id)
      .first<{ status: string }>();
    expect(item?.status).toBe("ready");
    expect(await blocksOf(saved.id)).toContain("Kept text.");
  });

  it("leaves to a new save the Articles a refresh cannot improve (#346)", async () => {
    const titleOnly = newPostId();
    const fromBrowser = newPostId();
    const article = (id: string) =>
      apiPost(id, "https://t.co/art", {
        entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
      });
    const x = fakeX((url) => {
      const id = url.pathname.split("/").pop() as string;
      if (url.pathname === `/2/tweets/${titleOnly}`)
        return { data: { id, text: "https://t.co/art", article: { title: "Draft" } } };
      if (url.pathname === `/2/tweets/${fromBrowser}`)
        return {
          data: { id, text: "https://t.co/art", article: { title: "T", plain_text: "Text." } },
        };
      const ids = url.searchParams.get("ids") ?? url.searchParams.get("query") ?? "";
      const post = article(ids.includes(titleOnly) ? titleOnly : fromBrowser);
      return { data: [post], includes: { users: [ADA] } };
    });
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    await saveLink(ada.cookie, `https://x.com/adalovelace/status/${titleOnly}`);
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${fromBrowser}`);
    await drainQueue(deps);
    // One as kept before the layout was marked, its item as if saved from the browser.
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE x_captures SET thread = replace(thread, ',\"layout\":3', '') WHERE post_id = ?",
      ).bind(fromBrowser),
      env.DB.prepare("UPDATE snapshots SET capture_method = 'client' WHERE item_id = ?").bind(
        saved.id,
      ),
    ]);
    const reads = x.calls.length;
    await refreshOldXArticles(testEnv, x.api);
    await drainQueue(deps);
    expect(x.calls.length).toBe(reads);
  });

  it("asks once a run for the items of its Articles, and takes no item of another post", async () => {
    // Two Articles kept in the older layout, and a post whose id begins as the first one's does:
    // its address fits the first one's pattern too.
    const first = newPostId();
    const second = newPostId();
    const longer = `${first}7`;
    const article = (id: string) =>
      apiPost(id, "https://t.co/art", {
        entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
      });
    const x = fakeX((url) => {
      const id = url.pathname.split("/").pop() as string;
      if ([first, second, longer].some((known) => url.pathname === `/2/tweets/${known}`))
        return {
          data: { id, text: "https://t.co/art", article: { title: "T", plain_text: "Text." } },
        };
      const ids = url.searchParams.get("ids") ?? url.searchParams.get("query") ?? "";
      const asked = [longer, first, second].find((known) => ids.includes(known)) as string;
      return { data: [article(asked)], includes: { users: [ADA] } };
    });
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const items: Record<string, string> = {};
    for (const id of [first, second, longer])
      items[id] = (await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`)).id;
    await drainQueue(deps);
    expect(await itemsOfPosts(env.DB, [first])).toMatchObject([{ id: items[first], post: first }]);
    const both = await itemsOfPosts(env.DB, [second, first, first]);
    expect(both.map((item) => item.post).sort()).toEqual([first, second].sort());
    expect(await itemsOfPosts(env.DB, [])).toEqual([]);

    await env.DB.prepare(
      "UPDATE x_captures SET thread = replace(thread, ',\"layout\":3', '') WHERE post_id IN (?, ?)",
    )
      .bind(first, second)
      .run();
    let statements = 0;
    const counting = new Proxy(env.DB, {
      get(target, name) {
        if (name === "prepare")
          return (sql: string) => {
            if (/FROM items i\s/.test(sql)) statements++;
            return target.prepare(sql);
          };
        const value = Reflect.get(target, name);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await refreshOldXArticles({ ...testEnv, DB: counting }, x.api);
    // The table of items is read through once for the run, however many Articles it looks at.
    expect(statements).toBe(1);
    await drainQueue(deps);
  });

  it("keeps no Article whose text is only blank, and says the reader got the title only (#346)", async () => {
    const id = newPostId();
    const post = apiPost(id, "So much is happening. https://t.co/art", {
      entities: { urls: [{ start: 22, end: 38, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`)
        return {
          data: { id, text: post.text, article: { title: "Musings", plain_text: " \n\n " } },
        };
      return { data: [post], includes: { users: [ADA] } };
    });
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    const blocks = await blocksOf(saved.id);
    expect(blocks).toContain("X gave only this Article's title, not its text.");
    expect(blocks).toContain(`https://x.com/adalovelace/status/${id}`);
    await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    // Each save asks for the text with the pictures, then once more without them.
    expect(x.calls.filter((c) => c === `/2/tweets/${id}`)).toHaveLength(4);
  });

  it("reads again an Article kept without its text before #346", async () => {
    const id = newPostId();
    const kept = [
      {
        id,
        url: `https://x.com/adalovelace/status/${id}`,
        handle: "adalovelace",
        name: "Ada Lovelace",
        time: null,
        text: [[{ text: "So much is happening." }]],
        media: [],
        card: null,
        article: { title: "Musings", cover: null, html: "" },
        quoted: null,
      },
    ];
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO x_captures (post_id, thread, post_ids, all_ids, fetched_at) VALUES (?, ?, ?, ?, ?)`,
      ).bind(id, JSON.stringify(kept), JSON.stringify([id]), JSON.stringify([id]), Date.now()),
      env.DB.prepare("INSERT INTO x_capture_posts (post_id, capture_id) VALUES (?, ?)").bind(
        id,
        id,
      ),
    ]);
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`)
        return {
          data: {
            id,
            text: post.text,
            article: { title: "Musings", plain_text: "The whole text." },
          },
        };
      return { data: [post], includes: { users: [ADA] } };
    });
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: x.api });
    expect(await blocksOf(saved.id)).toContain("The whole text.");
  });
  it("reads again an Article kept in the layout before its pictures and headings (#346)", async () => {
    const id = newPostId();
    const kept = [
      {
        id,
        url: `https://x.com/adalovelace/status/${id}`,
        handle: "adalovelace",
        name: "Ada Lovelace",
        time: null,
        text: [[{ text: "So much is happening." }]],
        media: [],
        card: null,
        article: { title: "Musings", cover: null, html: "<p>Old one-paragraph layout</p>" },
        quoted: null,
      },
    ];
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO x_captures (post_id, thread, post_ids, all_ids, fetched_at) VALUES (?, ?, ?, ?, ?)`,
      ).bind(id, JSON.stringify(kept), JSON.stringify([id]), JSON.stringify([id]), Date.now()),
      env.DB.prepare("INSERT INTO x_capture_posts (post_id, capture_id) VALUES (?, ?)").bind(
        id,
        id,
      ),
    ]);
    const post = apiPost(id, "https://t.co/art", {
      entities: { urls: [{ start: 0, end: 16, expanded_url: `https://x.com/i/article/${id}` }] },
    });
    const x = fakeX((url) => {
      if (url.pathname === `/2/tweets/${id}`)
        return {
          data: {
            id,
            text: post.text,
            article: { title: "Musings", plain_text: "The whole text." },
          },
        };
      return { data: [post], includes: { users: [ADA] } };
    });
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: x.api });
    expect(await blocksOf(saved.id)).toContain("The whole text.");
  });

  it("does not keep a thread cut at the search cap for anyone else", async () => {
    const head = newPostId();
    const post = apiPost(head, "A very long thread.");
    const filler = (page: number) =>
      Array.from({ length: 100 }, (_, i) =>
        apiPost(`${page}${String(i).padStart(3, "0")}`, `Post ${page}-${i}`, {
          conversation_id: head,
          referenced_tweets: [{ type: "replied_to", id: head }],
        }),
      );
    let pages = 0;
    const x = fakeX((url) => {
      if (url.pathname === "/2/tweets") return { data: [post], includes: { users: [ADA] } };
      if (url.pathname === "/2/tweets/search/all") {
        pages++;
        return { data: filler(pages), includes: { users: [ADA] }, meta: { next_token: "more" } };
      }
      return null;
    });
    const deps = { ...noFetch, xApi: x.api };
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${head}`);
    await drainQueue(deps);
    expect(await blocksOf(saved.id)).toContain("A very long thread.");
    expect(pages).toBe(2);
    const grace = await createUser();
    await saveLink(grace.cookie, `https://x.com/adalovelace/status/${head}`);
    await drainQueue(deps);
    // Not kept: the second save asked X again.
    expect(x.calls.filter((c) => c === `/2/tweets?ids=${head}`)).toHaveLength(2);
    // Still recorded, so the compliance check covers it.
    const recorded = await env.DB.prepare("SELECT all_ids FROM x_captures WHERE post_id = ?")
      .bind(head)
      .first<{ all_ids: string }>();
    expect(JSON.parse(recorded?.all_ids ?? "[]")).toContain(head);
  });

  it("tries again later when X is rate limited or down, instead of keeping the empty page", async () => {
    const id = newPostId();
    for (const status of [429, 503]) {
      const x = fakeX(() => new Response("busy", { status }));
      await expect(
        xCapture(env.DB, x.api, `https://x.com/adalovelace/status/${id}`),
      ).rejects.toThrow(String(status));
    }
    // The claim was released, so the retry can read.
    const claims = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM x_capture_claims WHERE post_id = ?",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(claims?.n).toBe(0);
  });

  it("retries when X cannot be reached, but not for an answer it cannot read", async () => {
    const url = `https://x.com/adalovelace/status/${newPostId()}`;
    const down = new XApi("token", (async () => {
      throw new TypeError("Network connection lost");
    }) as typeof fetch);
    await expect(xCapture(env.DB, down, url)).rejects.toThrow("could not be reached");
    // A bug of ours in reading an answer is final: a retry would pay for the same read again.
    expect(transientXError(new TypeError("Cannot read properties of undefined"))).toBe(false);
    expect(transientXError(new XApiError("busy", 503))).toBe(true);
    expect(transientXError(new XApiError("gone", 404))).toBe(false);
  });

  it("stops reading from X for the day once the daily limit is reached", async () => {
    const first = newPostId();
    const second = newPostId();
    const x = fakeX((url) => {
      const id = url.searchParams.get("ids") ?? first;
      return { data: [apiPost(id, `Post ${id}`)], includes: { users: [ADA] } };
    });
    const api = new XApi("token", x.fetchImpl, 2);
    const day = Date.now() + 200 * 24 * 3600_000;
    expect(
      await xCapture(env.DB, api, `https://x.com/adalovelace/status/${first}`, { now: day }),
    ).toContain(`Post ${first}`);
    expect(api.postsRead).toBe(2);
    const calls = x.calls.length;
    // The limit is reached: the next post is not read from X, and the save reads the page.
    expect(
      await xCapture(env.DB, api, `https://x.com/adalovelace/status/${second}`, { now: day }),
    ).toBeNull();
    expect(x.calls).toHaveLength(calls);
    // A kept post is still served from the cache.
    expect(
      await xCapture(env.DB, api, `https://x.com/adalovelace/status/${first}`, { now: day }),
    ).toContain(`Post ${first}`);
    // The next day reads again.
    expect(
      await xCapture(env.DB, api, `https://x.com/adalovelace/status/${second}`, {
        now: day + 24 * 3600_000,
      }),
    ).toContain(`Post ${second}`);
  });

  it("reserves the daily budget before reading, so saves at once cannot overshoot it", async () => {
    const x = fakeX((url) => {
      const id = url.searchParams.get("ids") ?? "0";
      return { data: [apiPost(id, `Post ${id}`)], includes: { users: [ADA] } };
    });
    const api = new XApi("token", x.fetchImpl, 3);
    const day = Date.now() + 300 * 24 * 3600_000;
    const results = await Promise.all(
      [newPostId(), newPostId()].map((id) =>
        xCapture(env.DB, api, `https://x.com/adalovelace/status/${id}`, { now: day }),
      ),
    );
    expect(results.filter((r) => r === null)).toHaveLength(1);
  });

  it("reads a short post until the day's last few posts of the budget", async () => {
    const id = newPostId();
    const x = fakeX(() => ({ data: [apiPost(id, "Near the limit.")], includes: { users: [ADA] } }));
    const api = new XApi("token", x.fetchImpl);
    const day = Date.now() + 400 * 24 * 3600_000;
    await env.DB.prepare("INSERT INTO x_reads (day, posts) VALUES (?, ?)")
      .bind(new Date(day).toISOString().slice(0, 10), api.dailyPostLimit - 10)
      .run();
    expect(
      await xCapture(env.DB, api, `https://x.com/adalovelace/status/${id}`, { now: day }),
    ).toContain("Near the limit.");
    const row = await env.DB.prepare("SELECT posts FROM x_reads WHERE day = ?")
      .bind(new Date(day).toISOString().slice(0, 10))
      .first<{ posts: number }>();
    // Settled to what the read cost: the post, and the same post from the thread search.
    expect(row?.posts).toBe(api.dailyPostLimit - 10 + 2);
  });

  it("reads nothing from X when the daily limit is 0", async () => {
    const id = newPostId();
    const x = fakeX(() => ({ data: [apiPost(id, "Off.")], includes: { users: [ADA] } }));
    const api = xApiFor({ DB: env.DB, X_API_BEARER_TOKEN: "token", X_DAILY_POST_LIMIT: "0" });
    expect(api?.dailyPostLimit).toBe(0);
    const off = new XApi("token", x.fetchImpl, 0);
    expect(await xCapture(env.DB, off, `https://x.com/adalovelace/status/${id}`)).toBeNull();
    expect(x.calls).toEqual([]);
  });

  it("leaves another save's claim alone, and is retried, when that save is still reading", async () => {
    const id = newPostId();
    await env.DB.prepare(
      "INSERT INTO x_capture_claims (post_id, token, claimed_at) VALUES (?, 'other', ?)",
    )
      .bind(id, Date.now())
      .run();
    const x = fakeX(() => null);
    await expect(
      xCapture(env.DB, x.api, `https://x.com/adalovelace/status/${id}`, { waitMs: 600 }),
    ).rejects.toBeInstanceOf(XReadInProgress);
    expect(x.calls).toEqual([]);
    const claim = await env.DB.prepare("SELECT token FROM x_capture_claims WHERE post_id = ?")
      .bind(id)
      .first<{ token: string }>();
    expect(claim?.token).toBe("other");
  });

  it("falls back to fetching the page when X refuses the read, and keeps nothing", async () => {
    const id = newPostId();
    const x = fakeX(() => new Response("unauthorized", { status: 401 }));
    const fetched: string[] = [];
    const deps = {
      ...noFetch,
      xApi: x.api,
      fetchPage: async (url: string) => {
        fetched.push(url);
        return "<html><body><p>Signed-out shell</p></body></html>";
      },
    };
    const ada = await createUser();
    await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    expect(fetched).toEqual([`https://x.com/adalovelace/status/${id}`]);
    const kept = await env.DB.prepare("SELECT COUNT(*) AS n FROM x_capture_posts WHERE post_id = ?")
      .bind(id)
      .first<{ n: number }>();
    expect(kept?.n).toBe(0);
  });

  it("fails the save of a post X does not show, without reading its page or keeping it (#278)", async () => {
    const id = newPostId();
    // X answers a deleted or protected post with an error and no post.
    const x = fakeX(() => ({
      errors: [
        {
          title: "Not Found Error",
          type: "https://api.twitter.com/2/problems/resource-not-found",
          detail: `Could not find tweet with id: [${id}].`,
          resource_id: id,
        },
      ],
    }));
    const fetched: string[] = [];
    const deps = {
      ...noFetch,
      xApi: x.api,
      fetchPage: async (url: string) => {
        fetched.push(url);
        return "<html><body><h1>HTTP ERROR 403</h1></body></html>";
      },
    };
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    expect(fetched).toEqual([]);
    const snapshot = await env.DB.prepare(
      "SELECT status, error FROM jobs WHERE item_id = ? AND stage = 'snapshot'",
    )
      .bind(saved.id)
      .first<{ status: string; error: string | null }>();
    expect(snapshot).toEqual({ status: "failed", error: X_POST_UNAVAILABLE });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM contents WHERE item_id = ?")
        .bind(saved.id)
        .first<{ n: number }>(),
    ).toEqual({ n: 0 });
    const kept = await env.DB.prepare("SELECT COUNT(*) AS n FROM x_captures WHERE post_id = ?")
      .bind(id)
      .first<{ n: number }>();
    expect(kept?.n).toBe(0);
  });

  it("reads the page when X answers without the post for any other reason (#278)", async () => {
    const id = newPostId();
    const x = fakeX(() => ({
      errors: [
        {
          title: "Client Forbidden",
          type: "https://api.twitter.com/2/problems/client-forbidden",
          resource_id: id,
        },
      ],
    }));
    const fetched: string[] = [];
    const deps = {
      ...noFetch,
      xApi: x.api,
      fetchPage: async (url: string) => {
        fetched.push(url);
        return "<html><body><p>Signed-out shell</p></body></html>";
      },
    };
    const ada = await createUser();
    await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    expect(fetched).toEqual([`https://x.com/adalovelace/status/${id}`]);
  });

  it("keeps the post it already read when the thread search fails", async () => {
    const id = newPostId();
    const post = apiPost(id, "Worth keeping on its own.");
    const fetched: string[] = [];
    const x = fakeX((url) => {
      if (url.pathname === "/2/tweets") return { data: [post], includes: { users: [ADA] } };
      return new Response("rate limited", { status: 429 });
    });
    const deps = {
      ...noFetch,
      xApi: x.api,
      fetchPage: async (url: string) => {
        fetched.push(url);
        return "<html><body><p>Signed-out shell</p></body></html>";
      },
    };
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue(deps);
    expect(await blocksOf(saved.id)).toContain("Worth keeping on its own.");
    expect(fetched).toEqual([]);
    // Recorded for the compliance check, but not offered to later saves.
    const kept = await env.DB.prepare("SELECT COUNT(*) AS n FROM x_capture_posts WHERE post_id = ?")
      .bind(id)
      .first<{ n: number }>();
    expect(kept?.n).toBe(0);
  });

  it("reads a post once when two saves of it come close together", async () => {
    const id = newPostId();
    const post = apiPost(id, "Saved twice at once.");
    const x = fakeX((url) =>
      url.pathname === "/2/tweets"
        ? { data: [post], includes: { users: [ADA] } }
        : { data: [post], includes: { users: [ADA] }, meta: { result_count: 1 } },
    );
    const slow = (async (input: RequestInfo | URL, init?: RequestInit) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return x.fetchImpl(input, init);
    }) as typeof fetch;
    const api = new XApi("token", slow);
    const url = `https://x.com/adalovelace/status/${id}`;
    const [one, two] = await Promise.all([xCapture(env.DB, api, url), xCapture(env.DB, api, url)]);
    expect(one).toContain("Saved twice at once.");
    expect(two).toEqual(one);
    expect(x.calls).toEqual([`/2/tweets?ids=${id}`, "/2/tweets/search/all"]);
    const claims = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM x_capture_claims WHERE post_id = ?",
    )
      .bind(id)
      .first<{ n: number }>();
    expect(claims?.n).toBe(0);
  });

  it("is a plain page fetch without a token", async () => {
    expect(await xCapture(env.DB, null, "https://x.com/adalovelace/status/1")).toBeNull();
  });
});

describe("the X compliance step", () => {
  it("reads X's file: only the delete action removes", () => {
    expect(
      removedIds(
        [
          '{"id":"1","action":"delete","reason":"deleted"}',
          '{"id":"2","action":"scrub_geo","reason":"scrub_geo"}',
          '{"id":"3","action":"delete","reason":"protected"}',
          '{"id":"4","action":"rehydrate","reason":"tweet_edited"}',
          '{"id":"5","action":"delete","reason":"suspended"}',
          '{"id":"6","action":"something_new"}',
          "",
        ].join("\n"),
      ),
    ).toEqual(["1", "3", "5"]);
  });

  it("sends the kept post IDs every six hours and removes the copies X reports", async () => {
    const id = newPostId();
    const post = apiPost(id, "Soon to be deleted.");
    const reader = fakeX((url) =>
      url.pathname.startsWith("/2/tweets") ? { data: [post], includes: { users: [ADA] } } : null,
    );
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: reader.api });
    expect(await blocksOf(saved.id)).toContain("Soon to be deleted.");
    const highlighted = await call(`/items/${saved.id}/highlights`, {
      method: "POST",
      cookie: ada.cookie,
      body: JSON.stringify({ quote: "Soon to be deleted.", prefix: "", suffix: "" }),
    });
    expect(highlighted.ok).toBe(true);
    // Another member saved it too, then moved it to Deleted: its copy goes as well.
    const grace = await createUser();
    const trashed = await saveLink(grace.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: reader.api });
    await testEnv.DB.prepare("UPDATE items SET deleted_at = ? WHERE id = ?")
      .bind(Date.now(), trashed.id)
      .run();

    let uploaded = "";
    let status = "in_progress";
    const jobId = `job-${id}`;
    const x = fakeX((url) => {
      if (url.pathname === "/2/compliance/jobs")
        return {
          data: {
            id: jobId,
            status: "created",
            upload_url: "https://storage.example/upload",
            download_url: "https://storage.example/download",
          },
        };
      if (url.pathname === `/2/compliance/jobs/${jobId}`) return { data: { id: jobId, status } };
      return null;
    });
    const files = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/upload")) {
        uploaded = String(init?.body ?? "");
        return new Response(null, { status: 200 });
      }
      return new Response(`{"id":"${id}","action":"delete","reason":"deleted"}\n`);
    }) as typeof fetch;

    const at = Date.now();
    expect(await runXCompliance(testEnv, x.api, files, true, at)).toMatchObject({ started: 1 });
    expect(uploaded.split("\n")).toContain(id);
    // Not finished at X yet: nothing changes, and no second job starts.
    expect(await runXCompliance(testEnv, x.api, files, false, at + 60_000)).toEqual({ running: 1 });
    status = "complete";
    expect(await runXCompliance(testEnv, x.api, files, false, at + 120_000)).toMatchObject({
      applied: 1,
      captures: 1,
      items: 2,
    });
    expect(JSON.parse(await blocksOf(saved.id))).toEqual(REMOVED_BLOCKS);
    expect(JSON.parse(await blocksOf(trashed.id))).toEqual(REMOVED_BLOCKS);
    // The highlight's passage was the post's words: it is blanked and leaves the search index.
    const highlight = await env.DB.prepare(
      "SELECT id, quote FROM highlights WHERE user_id = ? AND item_id = ?",
    )
      .bind(ada.id, saved.id)
      .first<{ id: string; quote: string }>();
    expect(highlight?.quote).toBe("");
    const indexed = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM search_index WHERE kind = 'highlight' AND target_id = ?",
    )
      .bind(highlight?.id ?? "")
      .first<{ n: number }>();
    expect(indexed?.n).toBe(0);
    const snapshot = await env.DB.prepare("SELECT r2_key FROM snapshots WHERE item_id = ?")
      .bind(saved.id)
      .first<{ r2_key: string }>();
    expect(await (await env.SNAPSHOTS.get(snapshot?.r2_key ?? ""))?.text()).toContain("Removed");
    // This job is done: the next run waits for the next six hours.
    expect(await runXCompliance(testEnv, x.api, files, false, at + 180_000)).toEqual({
      waiting: 1,
    });
  });

  it("gives up a job whose file X refuses, so the next check still starts", async () => {
    const id = newPostId();
    const reader = fakeX((url) =>
      url.pathname.startsWith("/2/tweets")
        ? { data: [apiPost(id, "Kept.")], includes: { users: [ADA] } }
        : null,
    );
    const ada = await createUser();
    await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: reader.api });

    let jobs = 0;
    const x = fakeX((url) => {
      if (url.pathname === "/2/compliance/jobs") {
        jobs++;
        return {
          data: {
            id: `job-403-${id}-${jobs}`,
            status: "created",
            upload_url: "https://storage.example/upload",
            download_url: "https://storage.example/expired",
          },
        };
      }
      if (url.pathname.startsWith("/2/compliance/jobs/")) return { data: { status: "complete" } };
      return null;
    });
    const files = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/upload")
        ? new Response(null, { status: 200 })
        : new Response("Forbidden", { status: 403 })) as typeof fetch;
    // Settle any job an earlier test left, so this one starts its own.
    await testEnv.DB.prepare(
      "UPDATE x_compliance_jobs SET status = 'done' WHERE status = 'uploaded'",
    ).run();
    const at = Date.now() + 10 * 24 * 3600_000;
    expect(await runXCompliance(testEnv, x.api, files, true, at)).toMatchObject({ started: 1 });
    expect(await runXCompliance(testEnv, x.api, files, false, at + 60_000)).toEqual({ failed: 1 });
    const failed = await testEnv.DB.prepare(
      "SELECT status, error FROM x_compliance_jobs WHERE id = ?",
    )
      .bind(`job-403-${id}-1`)
      .first<{ status: string; error: string }>();
    expect(failed).toEqual({ status: "failed", error: "X's compliance download answered 403" });
    // Six hours later a fresh job starts instead of retrying the refused one forever.
    expect(await runXCompliance(testEnv, x.api, files, false, at + 7 * 3600_000)).toMatchObject({
      started: 1,
    });
  });

  it("counts a job whose upload failed, so the cron does not start one every 15 minutes", async () => {
    const id = newPostId();
    const reader = fakeX((url) =>
      url.pathname.startsWith("/2/tweets")
        ? { data: [apiPost(id, "Kept.")], includes: { users: [ADA] } }
        : null,
    );
    const ada = await createUser();
    await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: reader.api });

    let jobs = 0;
    const x = fakeX((url) => {
      if (url.pathname === "/2/compliance/jobs") {
        jobs++;
        return {
          data: {
            id: `job-upload-${id}-${jobs}`,
            status: "created",
            upload_url: "https://storage.example/upload",
            download_url: "https://storage.example/download",
          },
        };
      }
      return null;
    });
    const files = (async () => new Response("down", { status: 503 })) as typeof fetch;
    await testEnv.DB.prepare(
      "UPDATE x_compliance_jobs SET status = 'done' WHERE status = 'uploaded'",
    ).run();
    const at = Date.now() + 30 * 24 * 3600_000;
    await expect(runXCompliance(testEnv, x.api, files, true, at)).rejects.toThrow("503");
    const row = await testEnv.DB.prepare("SELECT status FROM x_compliance_jobs WHERE id = ?")
      .bind(`job-upload-${id}-1`)
      .first<{ status: string }>();
    expect(row?.status).toBe("failed");
    expect(await runXCompliance(testEnv, x.api, files, false, at + 15 * 60_000)).toEqual({
      waiting: 1,
    });
    expect(jobs).toBe(1);
  });

  it("sends the job's token with its file to X's own addresses, and to no other host (#396)", async () => {
    const id = newPostId();
    const reader = fakeX((url) =>
      url.pathname.startsWith("/2/tweets")
        ? { data: [apiPost(id, "Checked by X.")], includes: { users: [ADA] } }
        : null,
    );
    const ada = await createUser();
    await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: reader.api });

    const jobId = `job-auth-${id}`;
    const x = fakeX((url) => {
      if (url.pathname === "/2/compliance/jobs")
        return {
          data: {
            id: jobId,
            status: "created",
            // X now answers with addresses on its own API, which take the bearer token.
            upload_url: `https://api.x.com/2/compliance/jobs/${jobId}/upload?token=up`,
            download_url: `https://api.x.com/2/compliance/jobs/${jobId}/download?token=down`,
          },
        };
      if (url.pathname === `/2/compliance/jobs/${jobId}`)
        return { data: { id: jobId, status: "complete" } };
      return null;
    });
    const sent: { path: string; method: string; authorization: string | null }[] = [];
    const files = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const authorization = new Headers(init?.headers).get("Authorization");
      sent.push({ path: url.pathname, method: init?.method ?? "GET", authorization });
      // X refuses its own addresses without the token, as it did in production.
      if (!authorization) return new Response(null, { status: 401 });
      return url.pathname.endsWith("/upload")
        ? Response.json({ data: { id: jobId } })
        : new Response("");
    }) as typeof fetch;
    await testEnv.DB.prepare(
      "UPDATE x_compliance_jobs SET status = 'done' WHERE status = 'uploaded'",
    ).run();
    const at = Date.now() + 50 * 24 * 3600_000;
    expect(await runXCompliance(testEnv, x.api, files, true, at)).toMatchObject({ started: 1 });
    expect(await runXCompliance(testEnv, x.api, files, false, at + 60_000)).toMatchObject({
      applied: 1,
    });
    expect(sent).toEqual([
      { path: `/2/compliance/jobs/${jobId}/upload`, method: "PUT", authorization: "Bearer token" },
      {
        path: `/2/compliance/jobs/${jobId}/download`,
        method: "GET",
        authorization: "Bearer token",
      },
    ]);
    // A storage address elsewhere is sent no token.
    expect(x.api.fileHeaders("https://storage.example/upload")).toEqual({});
    expect(x.api.fileHeaders("http://api.x.com/upload")).toEqual({});
  });

  it("collects a job again when applying its file fails part way", async () => {
    const id = newPostId();
    const reader = fakeX((url) =>
      url.pathname.startsWith("/2/tweets")
        ? { data: [apiPost(id, "Gone soon.")], includes: { users: [ADA] } }
        : null,
    );
    const ada = await createUser();
    const saved = await saveLink(ada.cookie, `https://x.com/adalovelace/status/${id}`);
    await drainQueue({ ...noFetch, xApi: reader.api });

    const jobId = `job-apply-${id}`;
    const x = fakeX((url) => {
      if (url.pathname === "/2/compliance/jobs")
        return {
          data: {
            id: jobId,
            status: "created",
            upload_url: "https://storage.example/upload",
            download_url: "https://storage.example/download",
          },
        };
      if (url.pathname === `/2/compliance/jobs/${jobId}`)
        return { data: { id: jobId, status: "complete" } };
      return null;
    });
    const files = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/upload")
        ? new Response(null, { status: 200 })
        : new Response(`{"id":"${id}","action":"delete"}\n`)) as typeof fetch;
    await testEnv.DB.prepare(
      "UPDATE x_compliance_jobs SET status = 'done' WHERE status = 'uploaded'",
    ).run();
    const at = Date.now() + 40 * 24 * 3600_000;
    expect(await runXCompliance(testEnv, x.api, files, true, at)).toMatchObject({ started: 1 });
    // R2 fails once while applying: the job stays to be collected again.
    let puts = 0;
    const flaky = {
      ...testEnv,
      SNAPSHOTS: {
        put: (...args: Parameters<R2Bucket["put"]>) => {
          puts++;
          if (puts === 1) throw new Error("R2 unavailable");
          return testEnv.SNAPSHOTS.put(...args);
        },
      } as unknown as R2Bucket,
    };
    await expect(runXCompliance(flaky, x.api, files, false, at + 60_000)).rejects.toThrow(
      "R2 unavailable",
    );
    const row = await testEnv.DB.prepare("SELECT status FROM x_compliance_jobs WHERE id = ?")
      .bind(jobId)
      .first<{ status: string }>();
    expect(row?.status).toBe("uploaded");
    expect(await runXCompliance(flaky, x.api, files, false, at + 120_000)).toMatchObject({
      applied: 1,
      items: 1,
    });
    expect(JSON.parse(await blocksOf(saved.id))).toEqual(REMOVED_BLOCKS);
  });
});
