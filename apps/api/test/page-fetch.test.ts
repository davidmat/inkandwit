/**
 * What the page fetch gives (parser review, part 1): the address a link ended at, the charset a
 * page is written in, what a failure says, and how long a file may take.
 */
import { env } from "cloudflare:test";
import { visibleText } from "@library/extractor/server";
import { type ItemContent, SaveResponse } from "@library/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchFile } from "../src/file-fetch";
import { XApi } from "../src/integrations/x-api";
import { LibrarianActions } from "../src/librarian";
import { Library } from "../src/library";
import { storeMedia } from "../src/media";
import { fetchPage, movedTo, sentOn } from "../src/page-fetch";
import { handleBatch, type PipelineMessage, type StageDeps } from "../src/pipeline";
import { StageSkipped, TryLater } from "../src/reasons";
import { useSharedWork } from "../src/shared-work";
import { unfetched } from "../src/what-came";
import { call, createUser, drainQueue, noFetch, queued, testEnv } from "./helpers";
import { clearQueue } from "./intelligence";
import { StandInShared } from "./shared";

beforeEach(() => clearQueue());

const prose = "<p>The river rose in the night and the town moved its boats to the square.</p>";
const STORY = `<!doctype html><html lang="en"><head><title>The story of the river</title></head><body><article><h1>The story of the river</h1>${prose.repeat(12)}<figure><img src="photo.jpg" alt="The square under water"></figure><p>Read <a href="../other-story/">the other story</a> or <a href="/about">about us</a>, as the town did that winter.</p>${prose.repeat(4)}</article></body></html>`;

/** A web of fixed answers: an address leads to a page, or to another address. */
const web = (pages: Record<string, string | { to: string } | Response>) => {
  const asked: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    asked.push(url);
    const page = pages[url];
    if (page === undefined) return new Response("no", { status: 404 });
    if (page instanceof Response) return page.clone();
    return typeof page === "string"
      ? new Response(page, { headers: { "Content-Type": "text/html" } })
      : new Response(null, { status: 302, headers: { Location: page.to } });
  }) as typeof fetch;
  return { asked, fetchImpl };
};
const noBrowser = {
  quickAction: vi.fn(async () => Response.json({ success: false }, { status: 422 })),
};
const environment = { BROWSER: noBrowser as never, DB: env.DB };
const reading = (fetchImpl: typeof fetch): StageDeps => ({
  ...noFetch,
  fetchPage: (url, unrendered) => fetchPage(environment, url, fetchImpl, unrendered),
});

const save = async (cookie: string, url: string) =>
  SaveResponse.parse(
    await (await call("/items", { method: "POST", cookie, body: JSON.stringify({ url }) })).json(),
  ).id;
const itemOf = async (cookie: string, id: string) =>
  (await (await call(`/items/${id}`, { cookie })).json()) as Record<string, unknown>;
const contentOf = async (cookie: string, id: string) =>
  JSON.stringify(
    ((await (await call(`/items/${id}/content`, { cookie })).json()) as ItemContent).blocks,
  );

describe("a link that leads to another address (#1081)", () => {
  const short = "https://sho.rt/river";
  const long = "https://news.example.com/2026/the-story/";

  it("reads the page's links and pictures against the address that answered, and keeps that one", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, short);
    await drainQueue(reading(web({ [short]: { to: long }, [long]: STORY }).fetchImpl));
    expect(await itemOf(cookie, id)).toMatchObject({
      status: "ready",
      url: long,
      site: "news.example.com",
    });
    const blocks = await contentOf(cookie, id);
    expect(blocks).toContain("https://news.example.com/2026/the-story/photo.jpg");
    expect(blocks).toContain("https://news.example.com/2026/other-story/");
    expect(blocks).toContain("https://news.example.com/about");
  });

  it("is the item of the page's own address, whichever was saved first", async () => {
    const { id: userId, cookie } = await createUser();
    const pages = web({ [short]: { to: long }, [long]: STORY });
    const first = await save(cookie, short);
    await drainQueue(reading(pages.fetchImpl));
    expect(await save(cookie, long)).toBe(first);
    // The short link again: it is known for the same page once it was followed.
    const again = await save(cookie, short);
    expect(again).not.toBe(first);
    await drainQueue(reading(pages.fetchImpl));
    const { items } = (await (await call("/items", { cookie })).json()) as {
      items: { id: string }[];
    };
    expect(items.map((item) => item.id)).toEqual([first]);
    const { activities } = (await (await call("/activity", { cookie })).json()) as {
      activities: { id: string; reason: string }[];
    };
    expect(activities[0]?.reason).toContain(short);
    // Undone, it is an item that says why it was not read, and can be tried again.
    await call(`/activity/${activities[0]?.id}/undo`, { method: "POST", cookie });
    expect(await new Library(env.DB, userId).getItem(again)).toMatchObject({
      status: "failed",
      error: "This link leads to a page that is in your library already.",
    });
  });

  it("is tried again when the two items could not be merged for a moment", async () => {
    const { id: userId, cookie } = await createUser();
    const pages = web({ [short]: { to: long }, [long]: STORY });
    const first = await save(cookie, long);
    await drainQueue(reading(pages.fetchImpl));
    const again = await save(cookie, short);
    const merge = vi
      .spyOn(LibrarianActions.prototype, "mergeItems")
      .mockRejectedValueOnce(new Error("Network connection lost."));
    try {
      const library = new Library(env.DB, userId);
      await drainQueue(reading(pages.fetchImpl), 1);
      expect(await library.jobStatus(again, "snapshot")).toBe("queued");
      expect(await library.getItem(again)).toMatchObject({ status: "queued", error: null });
      queued.push({ stage: "snapshot", userId, itemId: again });
      await drainQueue(reading(pages.fetchImpl));
      expect(merge).toHaveBeenCalledTimes(2);
    } finally {
      merge.mockRestore();
    }
    const { items } = (await (await call("/items", { cookie })).json()) as {
      items: { id: string }[];
    };
    expect(items.map((item) => item.id)).toEqual([first]);
  });

  it("gives the second member the same links from the shared copy", async () => {
    const shared = new StandInShared();
    useSharedWork(shared);
    try {
      const pages = web({ [short]: { to: long }, [long]: STORY });
      for (let member = 0; member < 2; member++) {
        const { cookie } = await createUser();
        const id = await save(cookie, short);
        await drainQueue(reading(pages.fetchImpl));
        expect(await itemOf(cookie, id)).toMatchObject({ url: long });
        expect(await contentOf(cookie, id)).toContain(
          "https://news.example.com/2026/the-story/photo.jpg",
        );
      }
      expect(pages.asked).toEqual([short, long]);
    } finally {
      useSharedWork(undefined);
    }
  });

  it("shares nothing of a link that led to an address made for one visitor, and keeps the link", async () => {
    const shared = new StandInShared();
    useSharedWork(shared);
    try {
      const { id: userId, cookie } = await createUser();
      const mine = `${long}?token=abc123`;
      const id = await save(cookie, short);
      await drainQueue(reading(web({ [short]: { to: mine }, [mine]: STORY }).fetchImpl));
      expect(await itemOf(cookie, id)).toMatchObject({ status: "ready", url: short });
      expect(await contentOf(cookie, id)).toContain(
        "https://news.example.com/2026/the-story/photo.jpg",
      );
      expect(shared.kept.size).toBe(0);
      expect(await new Library(env.DB, userId).origin(id)).toBe("private");
    } finally {
      useSharedWork(undefined);
    }
  });

  it("is a video when it leads to one", async () => {
    const { cookie } = await createUser();
    const watch = "https://www.youtube.com/watch?v=abcDEF12345";
    const page = `<!doctype html><html><head><title>A talk - YouTube</title><meta property="og:title" content="A talk"></head><body>${prose.repeat(10)}</body></html>`;
    const id = await save(cookie, short);
    await drainQueue(reading(web({ [short]: { to: watch }, [watch]: page }).fetchImpl));
    expect(await itemOf(cookie, id)).toMatchObject({ type: "video", url: watch });
  });

  it("is read through X when it leads to a post", async () => {
    const { cookie } = await createUser();
    const post = "https://x.com/i/web/status/1900000000000000001";
    const asked: string[] = [];
    const xApi = new XApi("token", async (input) => {
      asked.push(String(input));
      return Response.json({
        data: [
          {
            id: "1900000000000000001",
            text: "A short note on rivers, for the record.",
            author_id: "1",
            conversation_id: "1900000000000000001",
            created_at: "2026-12-01T10:00:00.000Z",
          },
        ],
        includes: { users: [{ id: "1", name: "Ada", username: "adalovelace" }] },
      });
    });
    const id = await save(cookie, short);
    await drainQueue({
      ...reading(web({ [short]: { to: post }, [post]: "<p>shell</p>" }).fetchImpl),
      xApi,
    });
    expect(asked.length).toBeGreaterThan(0);
    expect(await itemOf(cookie, id)).toMatchObject({
      type: "tweet",
      url: "https://x.com/i/status/1900000000000000001",
    });
  });

  it("refuses a page where one signs in, and not one that was asked for", async () => {
    const login = "https://news.example.com/login";
    const pages = web({ [short]: { to: login }, [login]: STORY });
    await expect(fetchPage(environment, short, pages.fetchImpl)).rejects.toThrow(
      /refused to give .*Chrome extension/,
    );
    expect(await fetchPage(environment, login, pages.fetchImpl)).toMatchObject({ address: login });
  });

  it("follows a page that only sends the reader on, twice at most", async () => {
    const on = (to: string) =>
      `<html><head><noscript><meta http-equiv="refresh" content="0; url=/no-script"></noscript><meta http-equiv="refresh" content="0; url=${to}"></head><body>Wait.</body></html>`;
    const mid = "https://count.example.com/1";
    const pages = web({ [short]: on(mid), [mid]: on(long), [long]: STORY });
    expect(await fetchPage(environment, short, pages.fetchImpl)).toEqual({
      html: STORY,
      address: long,
    });
    const round = web({ [short]: on(mid), [mid]: on(short) });
    await fetchPage(environment, short, round.fetchImpl);
    expect(round.asked).toHaveLength(3);
    // Never to an address that is not public.
    const inside = web({ [short]: on("http://127.0.0.1/admin") });
    await expect(fetchPage(environment, short, inside.fetchImpl)).rejects.toBeInstanceOf(
      StageSkipped,
    );
    expect(inside.asked).toEqual([short]);
  });

  it("reads where a page sends its reader", () => {
    const meta = (content: string) => `<meta content="${content}" http-equiv=refresh>`;
    expect(sentOn(meta("0;URL='/a?b=1&amp;c=2'"), "https://e.com/x")).toBe(
      "https://e.com/a?b=1&c=2",
    );
    expect(sentOn(meta("300; url=/a"), "https://e.com/x")).toBeNull();
    expect(sentOn(meta("5"), "https://e.com/x")).toBeNull();
    expect(sentOn(meta("0; url=/x"), "https://e.com/x")).toBeNull();
  });

  it("keeps a page behind a captcha under its own address, as YouTube's (#1273)", async () => {
    const video = "https://www.youtube.com/watch?v=UF8uR6Z6KLc";
    const shortened = "https://youtu.be/UF8uR6Z6KLc";
    const check = `https://www.google.com/sorry/index?continue=${encodeURIComponent(video)}&q=EgSsRs5UGJPK49kG`;
    const { fetchImpl } = web({
      [video]: { to: check },
      [shortened]: { to: video },
      "https://evil.example.com/x": { to: check },
      [check]: new Response("<html><body>Unusual traffic</body></html>", { status: 429 }),
    });
    const browser = { quickAction: async () => Response.json({ success: true, result: STORY }) };
    const rendering = { BROWSER: browser as never, DB: env.DB };
    // Another site's link that is sent to the captcha is never taken for the page it names.
    for (const url of [video, shortened, "https://evil.example.com/x"])
      expect(await fetchPage(rendering, url, fetchImpl)).toMatchObject({ address: url });
    const { cookie } = await createUser();
    const id = await save(cookie, shortened);
    await drainQueue({
      ...noFetch,
      fetchPage: (url, unrendered) => fetchPage(rendering, url, fetchImpl, unrendered),
    });
    expect(await itemOf(cookie, id)).toMatchObject({ type: "video", status: "ready" });
    const media = (await (await call(`/items/${id}/media`, { cookie })).json()) as {
      player: unknown;
    };
    expect(media.player).toEqual({ kind: "youtube", videoId: "UF8uR6Z6KLc" });
  });

  it("opens in the browser the address the page is kept under", async () => {
    const opened: string[] = [];
    const browser = {
      quickAction: async (_: string, options: { url: string }) => {
        opened.push(options.url);
        return Response.json({ success: true, result: STORY });
      },
    };
    const rendering = { BROWSER: browser as never, DB: env.DB };
    const made = `${long}?token=abc`;
    const { fetchImpl } = web({
      [short]: { to: long },
      "https://sho.rt/made": { to: made },
      [long]: new Response("Forbidden", { status: 403 }),
      [made]: new Response("Forbidden", { status: 403 }),
    });
    expect(await fetchPage(rendering, short, fetchImpl)).toMatchObject({ address: long });
    // One made for our visit is not where the item goes, so the link itself is opened.
    await fetchPage(rendering, "https://sho.rt/made", fetchImpl);
    expect(opened).toEqual([long, "https://sho.rt/made"]);
  });

  it("keeps the address that was saved when the other says less", () => {
    const saved = "https://a.com/old-post";
    for (const [address, kept] of [
      ["https://a.com/old-post/", null],
      ["https://www.a.com/old-post", null],
      ["https://a.com/", null],
      ["https://cdn.a.com/p?X-Amz-Signature=1", null],
      ["https://a.com/p?session_id=1", null],
      ["https://a.com/new-post?utm_source=x", "https://a.com/new-post"],
      ["https://b.com/p?id=7", "https://b.com/p?id=7"],
    ] as const)
      expect(movedTo(saved, address), address).toBe(kept);
  });
});

describe("a page that is not in UTF-8 (#1080)", () => {
  const title = "Café déjà vu";
  const latin = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  const page = (head: string, words: string) =>
    `<html><head>${head}<title>${words}</title></head><body>${`<p>${words}, ${words}.</p>`.repeat(60)}</body></html>`;
  const read = async (bytes: Uint8Array, type: string) =>
    (
      await fetchPage(
        environment,
        "https://old.example.com/",
        async () => new Response(bytes, { headers: { "Content-Type": type } }),
      )
    ).html;

  it("is read in the charset of its header, its own `<meta>`, or the mark at its start", async () => {
    expect(await read(latin(page("", title)), "text/html; charset=windows-1252")).toContain(title);
    const declared = '<meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS">';
    const [before, after] = page(declared, "#").split("<title>#</title>") as [string, string];
    // 日本 in Shift_JIS.
    const japanese = new Uint8Array([0x93, 0xfa, 0x96, 0x7b]);
    const bytes = new Uint8Array([
      ...latin(`${before}<title>`),
      ...japanese,
      ...latin(`</title>${after}`),
    ]);
    expect(await read(bytes, "text/html")).toContain("<title>日本</title>");
    const wide = `\ufeff${page("", title)}`;
    const utf16 = new Uint8Array(new Uint16Array([...wide].map((c) => c.charCodeAt(0))).buffer);
    expect(await read(utf16, "text/html")).toContain(title);
  });
});

describe("what a failed fetch says (#1083)", () => {
  const failing = (error: Error | Response) =>
    fetchPage(environment, "https://no-such-host.example.com/post", async () => {
      if (error instanceof Error) throw error;
      return error.clone();
    });

  it("says what happened and what to do, and never whose fault it was by name", async () => {
    const unreachable = failing(new Error("getaddrinfo ENOTFOUND"));
    await expect(unreachable).rejects.toBeInstanceOf(TryLater);
    await expect(unreachable).rejects.toThrow(
      "no-such-host.example.com could not be reached. Check the address, or open it yourself to see if it works. It is tried again by itself.",
    );
    await expect(failing(new Response("down", { status: 503 }))).rejects.toThrow(
      /^no-such-host\.example\.com is having trouble/,
    );
  });
});

describe("how much a page's text is measured in (one pass)", () => {
  it("takes no longer for a page of many openings than for any other", async () => {
    const many = [
      "<script>".repeat(150_000),
      "<".repeat(1_000_000),
      "<style><noscript>".repeat(60_000),
      "<meta http-equiv=refresh ".repeat(40_000),
    ];
    for (const html of many) {
      const started = performance.now();
      visibleText(html);
      await fetchPage(environment, "https://example.com/", async () => new Response(html)).catch(
        () => {},
      );
      sentOn(html, "https://example.com/");
      expect(performance.now() - started, html.slice(0, 20)).toBeLessThan(3000);
    }
  });
});

describe("a file that comes slowly (#1086)", () => {
  const trickle = async () => {
    let left = 200;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await new Promise((done) => setTimeout(done, 10));
        if (left-- > 0) controller.enqueue(new Uint8Array(10));
        else controller.close();
      },
    });
    return new Response(body, {
      headers: { "Content-Type": "application/pdf", "Content-Length": "2000" },
    });
  };
  const slowly = (url: string) => fetchFile(url, { totalMs: 60, fetch: trickle });

  it("ends by itself, says so, and lets the other saves of its batch through", async () => {
    await expect(
      storeMedia(env.SNAPSHOTS, "media/slow", await slowly("https://files.example.com/a.mp3")),
    ).rejects.toMatchObject({ failure: "slow" });
    const { id: userId, cookie } = await createUser();
    const slow = await save(cookie, "https://files.example.com/slow.pdf");
    const other = await save(cookie, "https://example.com/beside");
    const acked: string[] = [];
    const message = (itemId: string) => ({
      id: itemId,
      timestamp: new Date(),
      body: { stage: "snapshot", userId, itemId } satisfies PipelineMessage,
      attempts: 1,
      ack: () => acked.push(itemId),
      retry: () => {},
    });
    await handleBatch(
      { queue: "ingest", messages: [message(slow), message(other)] } as never,
      testEnv,
      { ...noFetch, fetchFile: slowly, fetchPage: async () => STORY },
    );
    expect(acked).toEqual([slow, other]);
    expect(await itemOf(cookie, slow)).toMatchObject({
      status: "failed",
      error: "The file came too slowly to be kept. Download it yourself and add the file.",
    });
  });

  it("has a sentence for every way a fetch can fail", async () => {
    const { FetchError } = await import("@library/schema/fetch");
    for (const kind of ["host", "address", "redirects", "size", "slow", "timeout", "unreachable"])
      expect(unfetched("", new FetchError("words", kind as never)).message).not.toContain("words");
  });
});
