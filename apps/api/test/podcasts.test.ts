/**
 * Podcast episodes are saved as audio (decision 852): an episode linked from Apple Podcasts is
 * looked up in Apple's directory, and a feed entry that attaches its audio is kept with it.
 */
import { env } from "cloudflare:test";
import { type Entry, EntryList, type Item, ItemMedia, SaveResponse, Source } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { switchKey } from "../src/integrations/gateway";
import { appleEpisode, DIRECTORY, podcastCapture } from "../src/integrations/podcasts";
import type { StageDeps } from "../src/pipeline";
import { call, createUser, drainQueue, noFetch, queued, withPortalSetting } from "./helpers";

const FEED_XML = import.meta.glob("../../../packages/sources/test/fixtures/media-rss.xml", {
  query: "?raw",
  import: "default",
  eager: true,
});
const MEDIA_RSS = Object.values(FEED_XML)[0] as string;

const CORPUS_XML = import.meta.glob("../../../feed-corpus/podcast-oxide/source.xml", {
  query: "?raw",
  import: "default",
  eager: true,
});
const OXIDE = Object.values(CORPUS_XML)[0] as string;

const EPISODE_LINK = "https://podcasts.apple.com/gb/podcast/the-show/id1200361736?i=1000651234567";
const MP3 = "https://traffic.example.com/show/ep-42.mp3";

const DIRECTORY_ANSWER = {
  resultCount: 2,
  results: [
    { wrapperType: "track", kind: "podcast", collectionId: 1200361736, collectionName: "The Show" },
    {
      wrapperType: "podcastEpisode",
      kind: "podcast-episode",
      trackId: 1000651234567,
      trackName: "Episode 42: Local-first software",
      collectionName: "The Show",
      artistName: "Sam Ortiz",
      episodeUrl: MP3,
      description: "We talk about sync engines.\nAnd about CRDTs.",
      releaseDate: "2026-12-01T06:00:00Z",
      artworkUrl600: "https://is1.example.com/art600.jpg",
    },
  ],
};

/** Apple's directory, as it answers a lookup; records what was asked. */
function directory(answer: unknown = DIRECTORY_ANSWER) {
  const asked: string[] = [];
  const fetchDirectory = vi.fn(async (input: string) => {
    asked.push(input);
    return new Response(JSON.stringify(answer), {
      headers: { "Content-Type": "application/json" },
    });
  });
  return { asked, fetchDirectory };
}

/** Transcripts wait while switched off, so a test sees the item as extraction left it. */
const quietly = (during: () => Promise<void>) =>
  withPortalSetting(switchKey("transcripts"), "0", during);

beforeEach(() => {
  queued.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function media(cookie: string, id: string) {
  return ItemMedia.parse(await (await call(`/items/${id}/media`, { cookie })).json());
}

describe("an Apple Podcasts episode (decision 852)", () => {
  it("knows an episode's address, and nothing else", () => {
    expect(appleEpisode(EPISODE_LINK)).toEqual({ show: "1200361736", episode: "1000651234567" });
    expect(appleEpisode("https://podcasts.apple.com/gb/podcast/the-show/id1200361736")).toBeNull();
    expect(appleEpisode("https://example.com/id12?i=34")).toBeNull();
  });

  it("is saved as audio that plays the episode's file, even when the extension sent the page", async () => {
    await quietly(async () => {
      const { cookie } = await createUser();
      const { asked, fetchDirectory } = directory();
      const response = await call("/items", {
        method: "POST",
        cookie,
        body: JSON.stringify({
          url: EPISODE_LINK,
          html: "<!doctype html><html><head><title>Apple Podcasts</title></head><body>Listen in the app.</body></html>",
        }),
      });
      const { id } = SaveResponse.parse(await response.json());
      await drainQueue({ ...noFetch, fetchDirectory } satisfies StageDeps);
      expect(asked[0]).toBe(`${DIRECTORY}?id=1000651234567&entity=podcastEpisode`);
      const item = await (await call(`/items/${id}`, { cookie })).json();
      expect(item).toMatchObject({
        type: "audio",
        title: "Episode 42: Local-first software",
        url: EPISODE_LINK,
      });
      // It plays at once, before its transcript.
      expect((await media(cookie, id)).player).toEqual({ kind: "audio", src: MP3 });
      // The notes are the item's text.
      const content = await (await call(`/items/${id}/content`, { cookie })).text();
      expect(content).toContain("We talk about sync engines.");
    });
  });

  it("is read as a page while the directory is switched off", async () => {
    const { fetchDirectory } = directory();
    await withPortalSetting(switchKey("podcasts"), "0", async () => {
      expect(await podcastCapture(env.DB, EPISODE_LINK, fetchDirectory)).toBeNull();
    });
    expect(fetchDirectory).not.toHaveBeenCalled();
  });

  it("looks among the show's episodes when the episode's own id finds nothing", async () => {
    let n = 0;
    const fetchDirectory = vi.fn(async (_input: string) => {
      n++;
      return new Response(
        JSON.stringify(n === 1 ? { resultCount: 0, results: [] } : DIRECTORY_ANSWER),
      );
    });
    const page = await podcastCapture(env.DB, EPISODE_LINK, fetchDirectory);
    expect(fetchDirectory).toHaveBeenCalledTimes(2);
    expect(fetchDirectory.mock.calls[1]?.[0]).toBe(
      `${DIRECTORY}?id=1200361736&entity=podcastEpisode&limit=200`,
    );
    expect(page).toContain(`<meta property="og:audio" content="${MP3}">`);
  });

  it("is a page as before when the directory does not know the episode or fails", async () => {
    const unknown = directory({ resultCount: 0, results: [] });
    expect(await podcastCapture(env.DB, EPISODE_LINK, unknown.fetchDirectory)).toBeNull();
    const down = vi.fn(async () => new Response("no", { status: 503 }));
    expect(await podcastCapture(env.DB, EPISODE_LINK, down)).toBeNull();
  });
});

describe("a feed's episode with its audio attached (decision 852)", () => {
  it("is saved as audio with the feed's file, whatever its page plays", async () => {
    await quietly(async () => {
      const FEED = "https://cast.example.com/feed.xml";
      const serve = async (input: RequestInfo | URL) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        return url === FEED
          ? new Response(MEDIA_RSS, { headers: { "Content-Type": "application/rss+xml" } })
          : new Response("not found", { status: 404 });
      };
      vi.spyOn(globalThis, "fetch").mockImplementation(serve);
      const deps = { ...noFetch, fetchSource: (i: string) => serve(i) };
      const { cookie } = await createUser();
      const subscribed = await call("/sources", {
        method: "POST",
        cookie,
        body: JSON.stringify({ kind: "feed", settings: { address: FEED } }),
      });
      Source.parse(await subscribed.json());
      await drainQueue(deps);
      const list = EntryList.parse(await (await call("/entries", { cookie })).json());
      const episode = list.entries.find((e: Entry) => e.title === "Episode 1");
      const saved = await call(`/entries/${episode?.id}/save`, { method: "POST", cookie });
      const { entry } = (await saved.json()) as { entry: Entry };
      // The episode's page is never fetched: the feed's text and file are its page.
      await drainQueue(deps);
      const item = await (await call(`/items/${entry.itemId}`, { cookie })).json();
      expect(item).toMatchObject({ type: "audio", title: "Episode 1" });
      expect((await media(cookie, entry.itemId ?? "")).player).toEqual({
        kind: "audio",
        src: "https://cdn.example.com/1.mp3",
      });
      const content = await (await call(`/items/${entry.itemId}/content`, { cookie })).text();
      expect(content).toContain("Notes for the first episode.");
    });
  });
});

describe("what a save takes from Feeds (#1155)", () => {
  const FEED = "https://notes.example.net/feed.xml";

  /** A member subscribed to one feed, its entries, and a save that runs the pipeline to its end. */
  async function reader(xml: string, deps: Partial<StageDeps> = {}) {
    const all: StageDeps = {
      ...noFetch,
      ...deps,
      fetchSource: async () =>
        new Response(xml, { headers: { "Content-Type": "application/rss+xml" } }),
    };
    const { cookie } = await createUser();
    await call("/sources", {
      method: "POST",
      cookie,
      body: JSON.stringify({ kind: "feed", settings: { address: FEED } }),
    });
    await drainQueue(all);
    const { entries } = EntryList.parse(await (await call("/entries", { cookie })).json());
    const save = async (entry: Entry | undefined) => {
      const answer = await call(`/entries/${entry?.id}/save`, { method: "POST", cookie });
      const id = ((await answer.json()) as { entry: Entry }).entry.itemId ?? "";
      // Every message is at its last try, so what fails has failed for good.
      await drainQueue(all, 4);
      const item = (await (await call(`/items/${id}`, { cookie })).json()) as Item;
      const content = await (await call(`/items/${id}/content`, { cookie })).text();
      return { id, item, content };
    };
    return { cookie, entries, save };
  }

  const article = (title: string, link: string, body: string) =>
    `<item><title>${title}</title>${link}<guid isPermaLink="false">${title}</guid><content:encoded><![CDATA[${body}]]></content:encoded></item>`;
  const feed = (items: string) =>
    `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Notes</title><link>https://notes.example.net/</link>${items}</channel></rss>`;
  const LONG = `<h2>How it began</h2>${"<p>The harbour froze in the winter of that year, and nobody could say when the boats would leave again.</p>".repeat(8)}<ul><li>See <a href="https://elsewhere.example.org/ice">the ice record</a></li></ul>`;

  const WALL =
    "<html><head><title>Just a moment...</title></head><body><script src='/cdn-cgi/challenge-platform/x.js'></script>Checking your browser</body></html>";

  it("keeps an episode's links, picture and named transcript, without a model's", async () => {
    const asked: string[] = [];
    const { cookie, entries, save } = await reader(OXIDE, {
      fetchFile: async (url) => {
        asked.push(url);
        return new Response(
          "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nWelcome to the show about racks.\n",
          { headers: { "Content-Type": "text/vtt" } },
        );
      },
    });
    const { id, item, content } = await save(entries[0]);
    expect(item).toMatchObject({ type: "audio", status: "ready" });
    const notes = JSON.parse(content) as { blocks: unknown[] };
    const links = JSON.stringify(notes.blocks).match(/"href":"https?:/g) ?? [];
    expect(links.length).toBeGreaterThanOrEqual(5);
    expect(asked.filter((url) => url.endsWith("transcription.vtt"))).toHaveLength(1);
    expect(asked.filter((url) => /\.mp3/.test(url))).toEqual([]);
    expect(content).toContain("Welcome to the show about racks.");
    expect((await media(cookie, id)).transcript).toMatchObject({ source: "captions" });
    const { html } = (await env.DB.prepare("SELECT r2_key AS html FROM snapshots WHERE item_id = ?")
      .bind(id)
      .first<{ html: string }>()) ?? { html: "" };
    expect(await (await env.SNAPSHOTS.get(html))?.text()).toMatch(
      /property="og:image" content="https:\/\/img\.transistorcdn\.com/,
    );
  });

  it("keeps the feed's text when the page answers with a bot check, and says so", async () => {
    const { save, entries } = await reader(
      feed(article("Ice", "<link>https://notes.example.net/ice</link>", LONG)),
      { fetchPage: async () => WALL },
    );
    const { id, item, content } = await save(entries[0]);
    expect(item).toMatchObject({ status: "ready", title: "Ice", error: null });
    expect(content).toContain("The page itself could not be read");
    expect(content).toContain("The harbour froze");
    expect(content).toContain("https://elsewhere.example.org/ice");
    // The feed may be the member's own: its text is never shared work.
    const kept = await env.DB.prepare(
      "SELECT origin FROM snapshots WHERE item_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
    )
      .bind(id)
      .first();
    expect(kept).toEqual({ origin: "private" });
  });

  it("leaves a page that failed as it is when its feed sent only a taste of it", async () => {
    const { save, entries } = await reader(
      feed(
        "<item><title>Ice</title><link>https://notes.example.net/ice</link><description>A short taste.</description></item>",
      ),
      { fetchPage: async () => WALL },
    );
    expect((await save(entries[0])).item.status).toBe("failed");
  });

  it("saves two entries without an address as two items, each with its own text", async () => {
    const { save, entries } = await reader(
      feed(article("First", "", LONG) + article("Second", "", LONG.replace("harbour", "river"))),
    );
    const first = await save(entries.find((e) => e.title === "First"));
    const second = await save(entries.find((e) => e.title === "Second"));
    expect(second.id).not.toBe(first.id);
    expect(first.item).toMatchObject({ status: "ready", title: "First" });
    expect(first.content).toContain("The harbour froze");
    expect(second.content).toContain("The river froze");
  });
});
