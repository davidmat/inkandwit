import { env } from "cloudflare:test";
import { contentText, describe as describeSpan } from "@library/reader/text";
import {
  type Block,
  type Highlight,
  Item,
  ItemContent,
  ItemEnrichment,
  ItemHighlights,
  ItemMedia,
  PdfLayout,
  SaveResponse,
  SearchResponse,
} from "@library/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import NYT_EPISODE from "../../../corpus/nytimes-ezra-klein-gates-transcript/source.html?raw";
import { makeEpub, sampleBook } from "../../../packages/extractor/test/make-epub";
import { samplePaper } from "../../../packages/extractor/test/make-pdf";
import { workloadConfig } from "../src/ai";
import { pageTranscript } from "../src/media";
import { recoverStalledJobs, STALLED_AFTER_MS, type StageDeps } from "../src/pipeline";
import {
  call,
  createUser,
  drainQueue,
  noFetch,
  queued,
  resetModels,
  testEnv,
  vectors,
} from "./helpers";
import { clearQueue } from "./intelligence";
import type { FakeGateway } from "./models";

let gateway: FakeGateway;
const originalWorkloads = testEnv.WORKLOADS;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});
afterEach(() => {
  testEnv.WORKLOADS = originalWorkloads;
});

const YOUTUBE = "https://www.youtube.com/watch?v=q1Talk";
const YOUTUBE_PAGE = `<!doctype html><html><head><title>A talk about queues - YouTube</title>
<meta property="og:title" content="A talk about queues"></head><body>
<ytd-watch-metadata><h1>A talk about queues</h1><div id="description">How a personal library keeps saving fast.</div></ytd-watch-metadata>
</body></html>`;

async function save(cookie: string, url: string, html?: string): Promise<string> {
  const response = await call("/items", {
    method: "POST",
    cookie,
    body: JSON.stringify({ url, ...(html ? { html } : {}) }),
  });
  return SaveResponse.parse(await response.json()).id;
}

async function upload(cookie: string, name: string, type: string, bytes: Uint8Array) {
  return call(`/items`.replace("/items", `/uploads?name=${encodeURIComponent(name)}`), {
    method: "POST",
    cookie,
    body: bytes,
    headers: { "Content-Type": type, "Content-Length": String(bytes.byteLength) },
  });
}

const json = async <T>(path: string, cookie: string, parse: { parse(v: unknown): T }) =>
  parse.parse(await (await call(path, { cookie })).json());

/** Highlights the first occurrence of `quote` through the API, as the reader would. */
async function highlight(cookie: string, itemId: string, quote: string): Promise<Highlight> {
  const content = await json(`/items/${itemId}/content`, cookie, ItemContent);
  const text = contentText(content.blocks);
  const start = text.indexOf(quote);
  expect(start, quote).toBeGreaterThanOrEqual(0);
  const response = await call(`/items/${itemId}/highlights`, {
    method: "POST",
    cookie,
    body: JSON.stringify(describeSpan(text, { start, end: start + quote.length })),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { highlight: Highlight }).highlight;
}

function files(map: Record<string, Response | (() => Response)>): StageDeps {
  return {
    ...noFetch,
    fetchFile: async (url) => {
      const found = map[url];
      if (!found) throw new Error(`unexpected fetch of ${url}`);
      return typeof found === "function" ? found() : found.clone();
    },
  };
}

describe("a page whose text is the transcript", () => {
  const para = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
  const heading = (text: string): Block => ({ type: "heading", level: 2, content: [{ text }] });
  const filler = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      para(`${"Speaker: words said in the episode ".repeat(10)}${i}.`),
    );

  it("is one when the page says so at the top", () => {
    expect(pageTranscript([para("This is an edited transcript of the show."), ...filler(20)])).toBe(
      true,
    );
    expect(pageTranscript([para("Below is the full transcript."), ...filler(20)])).toBe(true);
  });

  it("is one when a Transcript heading is followed by most of the page", () => {
    expect(pageTranscript([para("Episode notes."), heading("Transcript"), ...filler(20)])).toBe(
      true,
    );
  });

  it("is not long show notes that link to a transcript", () => {
    const notes = [para("Read the full transcript at example.com/transcripts/12."), ...filler(20)];
    expect(pageTranscript(notes)).toBe(false);
    const linked = [...filler(20), heading("Transcript"), para("Available on our website.")];
    expect(pageTranscript(linked)).toBe(false);
  });

  it("is not a short page that says it is a transcript", () => {
    expect(pageTranscript([para("This is a transcript excerpt."), ...filler(2)])).toBe(false);
  });
});

describe("video and audio", () => {
  it("a YouTube video gets a transcript from the video model, then enrichment reads it", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, YOUTUBE, YOUTUBE_PAGE);
    const outcomes = await drainQueue();
    // Transcript before enrichment, so the summary covers what is said.
    const stages = outcomes.map((o) => o.body.stage);
    expect(stages.indexOf("transcribe")).toBeLessThan(stages.indexOf("enrich"));

    const content = await json(`/items/${id}/content`, cookie, ItemContent);
    const timed = content.blocks.filter((b) => b.type === "paragraph" && b.time);
    expect(content.blocks).toContainEqual({
      type: "heading",
      level: 2,
      content: [{ text: "Transcript" }],
    });
    // A pause of two seconds starts a new passage.
    expect(timed).toEqual([
      {
        type: "paragraph",
        content: [
          {
            text: "Welcome to a talk about queues. Saving should never wait for extraction to finish.",
          },
        ],
        time: { start: 0, end: 14 },
      },
      {
        type: "paragraph",
        content: [{ text: "Each stage can be retried without losing earlier work." }],
        time: { start: 16, end: 25 },
      },
    ]);
    // The video model got the public address, at low resolution, as essential work.
    const watch = gateway.callsFor("watch")[0];
    expect(JSON.stringify(watch?.body)).toContain(YOUTUBE);
    expect(gateway.callsFor("summarise")[0]?.body.messages).toBeDefined();
    expect(JSON.stringify(gateway.callsFor("summarise")[0]?.body)).toContain(
      "retried without losing earlier work",
    );

    const media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.player).toEqual({ kind: "youtube", videoId: "q1Talk" });
    expect(media.transcript).toEqual({
      status: "done",
      source: "watch",
      partial: false,
      error: null,
      possible: true,
    });

    // A highlight on the transcript carries the time it is spoken at.
    const made = await highlight(cookie, id, "retried without losing");
    expect(made.time?.start).toBeGreaterThanOrEqual(16);
    expect(made.time?.end).toBeLessThanOrEqual(25);
    expect(made.time?.end ?? 0).toBeGreaterThan(made.time?.start ?? 0);
    expect(made.rects).toBeNull();
    // ...and keeps it when read back, as the player needs to seek to it.
    const listed = await json(`/items/${id}/highlights`, cookie, ItemHighlights);
    expect(listed.highlights[0]?.time).toEqual(made.time);
    // A highlight on the description has no time.
    expect((await highlight(cookie, id, "talk about queues")).time).toBeNull();
  });

  it("says a transcript whose answer broke is partial, and makes it again on request (#215)", async () => {
    const { cookie } = await createUser();
    gateway.transcriptBreaks = true;
    const id = await save(cookie, YOUTUBE, YOUTUBE_PAGE);
    await drainQueue();
    let media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.transcript).toEqual({
      status: "done",
      source: "watch",
      partial: true,
      error: null,
      possible: true,
    });
    // One made before the flag was on the rendition (it was only in R2) reads it from there once,
    // and keeps it on the rendition from then on.
    await env.DB.prepare(
      "UPDATE renditions SET data = json_remove(data, '$.partial') WHERE item_id = ? AND kind = 'transcript'",
    )
      .bind(id)
      .run();
    media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.transcript.partial).toBe(true);
    const healed = await env.DB.prepare(
      "SELECT json_extract(data, '$.partial') AS partial FROM renditions WHERE item_id = ? AND kind = 'transcript'",
    )
      .bind(id)
      .first<{ partial: number }>();
    expect(healed?.partial).toBe(1);
    // What came before the break is kept.
    let content = await json(`/items/${id}/content`, cookie, ItemContent);
    expect(JSON.stringify(content.blocks)).toContain("Welcome to a talk about queues.");
    expect(JSON.stringify(content.blocks)).not.toContain("retried without losing");
    // A highlight made on the partial transcript...
    const marked = await highlight(cookie, id, "Welcome to a talk about queues");
    expect(marked.time).not.toBeNull();

    // A redo that failed keeps the partial transcript and says why beside it.
    await env.DB.prepare(
      "UPDATE jobs SET status = 'failed', error = 'The video could not be read.' WHERE item_id = ? AND stage = 'transcribe'",
    )
      .bind(id)
      .run();
    media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.transcript).toEqual({
      status: "done",
      source: "watch",
      partial: true,
      error: "The video could not be read.",
      possible: true,
    });

    gateway.transcriptBreaks = false;
    const again = await call(`/items/${id}/transcript`, { method: "POST", cookie });
    expect(again.status).toBe(202);
    // Being made again, it says so, and offers nothing more meanwhile.
    media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.transcript).toMatchObject({ status: "pending", partial: true });
    await drainQueue();
    media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.transcript).toEqual({
      status: "done",
      source: "watch",
      partial: false,
      error: null,
      possible: true,
    });
    content = await json(`/items/${id}/content`, cookie, ItemContent);
    expect(JSON.stringify(content.blocks)).toContain("retried without losing earlier work");
    // ...moves onto the new transcript, with its place and time.
    const kept = (await json(`/items/${id}/highlights`, cookie, ItemHighlights)).highlights;
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ id: marked.id, quote: marked.quote });
    expect(kept[0]?.position).not.toBeNull();
    expect(kept[0]?.time).not.toBeNull();
  });

  it("uses the platform's captions when the page has them, without a model", async () => {
    const { cookie } = await createUser();
    const page = `<!doctype html><html><head><title>Conference talk</title>
      <meta property="og:type" content="video.other"></head><body><article>
      <h1>Conference talk</h1><p>The recording of the keynote, with captions written by people.</p>
      <video src="/media/keynote.mp4"><track kind="captions" srclang="en" src="/media/keynote.vtt"></video>
      </article></body></html>`;
    const id = await save(cookie, "https://talks.example/keynote", page);
    await drainQueue(
      files({
        "https://talks.example/media/keynote.vtt": new Response(
          "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nGood morning.\n\n00:00:04.000 --> 00:00:09.000\nToday: queues.",
        ),
      }),
    );
    expect((await json(`/items/${id}`, cookie, Item)).type).toBe("video");
    const media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.transcript.source).toBe("captions");
    expect(media.player).toEqual({ kind: "video", src: "https://talks.example/media/keynote.mp4" });
    expect(gateway.callsFor("watch")).toHaveLength(0);
    expect(gateway.callsFor("transcribe")).toHaveLength(0);
    const content = await json(`/items/${id}/content`, cookie, ItemContent);
    expect(contentText(content.blocks)).toContain("Good morning. Today: queues.");
  });

  it("an address that looks like a file but answers with a page is saved as a page", async () => {
    const { cookie } = await createUser();
    const page = `<!doctype html><html><head><title>Sign in</title></head><body><article><h1>Sign in</h1>
      <p>You need to sign in to download this recording of the keynote talk from the conference.</p></article></body></html>`;
    const id = await save(cookie, "https://talks.example/keynote.mp4");
    await drainQueue({
      ...files({
        "https://talks.example/keynote.mp4": () =>
          new Response(page, { headers: { "Content-Type": "text/html" } }),
      }),
      fetchPage: async () => page,
    });
    const item = await json(`/items/${id}`, cookie, Item);
    expect(item.status).toBe("ready");
    expect(item.title).toBe("Sign in");
  });

  it("an audio file is stored, transcribed in pieces with continuous times, and playable", async () => {
    const { id: userId, cookie } = await createUser();
    // Pieces of three sentences (90 bytes): the fake speech model hears the bytes as text.
    const config = JSON.parse(JSON.stringify(workloadConfig(env)));
    config.transcribe.chunkBytes = 90;
    testEnv.WORKLOADS = config;
    const sentences = Array.from(
      { length: 7 },
      (_, i) => `Sentence number ${String(i + 1).padStart(2, "0")} is spoken. `,
    );
    const audio = new TextEncoder().encode(sentences.join(""));
    expect(sentences[0]).toHaveLength(30);
    const url = "https://pod.example/episodes/42.mp3";
    const id = await save(cookie, url);
    const item = await json(`/items/${id}`, cookie, Item);
    expect(item.type).toBe("audio");
    await drainQueue(
      files({
        [url]: () =>
          new Response(audio, {
            headers: { "Content-Type": "audio/mpeg", "Content-Length": String(audio.byteLength) },
          }),
      }),
    );
    expect(gateway.callsFor("transcribe")).toHaveLength(3);
    const content = await json(`/items/${id}/content`, cookie, ItemContent);
    const timed = content.blocks.filter(
      (b): b is Extract<Block, { type: "paragraph" }> => b.type === "paragraph" && !!b.time,
    );
    const text = timed.map((b) => (b.content[0] as { text: string }).text).join(" ");
    expect(text).toContain("Sentence number 07 is spoken.");
    // The third piece starts 30 seconds in (two pieces of three sentences, five seconds each).
    const made = await highlight(cookie, id, "Sentence number 07");
    expect(made.time?.start).toBeGreaterThanOrEqual(30);
    expect(made.time?.start).toBeLessThan(35);

    const media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.player).toEqual({ kind: "audio", src: `https://api.test/items/${id}/file` });
    expect(media.transcript.source).toBe("transcribe");
    // The stored file is served with range support, so the player can seek.
    const part = await call(`/items/${id}/file`, { cookie, headers: { Range: "bytes=30-59" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Range")).toBe(`bytes 30-59/${audio.byteLength}`);
    expect(await part.text()).toBe(sentences[1]);
    // Transcription is metered in seconds of audio.
    const usage = await env.DB.prepare(
      "SELECT SUM(input_units) AS seconds FROM usage WHERE workload = 'transcribe' AND user_id = ?",
    )
      .bind(userId)
      .first<{ seconds: number }>();
    expect(usage?.seconds).toBe(35);
  });

  it("a resting account's transcript waits, with no try counted, and is made once the month has turned", async () => {
    // Past twice its allowance an account rests (fair use, decision 840): the file is kept and
    // plays, and the transcript, an essential model call, waits like a new save's summary.
    const { id: userId, cookie } = await createUser();
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 10000000 WHERE id = ?").bind(
        userId,
      ),
      env.DB.prepare(
        "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'agent', 'standard', 0, 0, 20000000, ?)",
      ).bind(crypto.randomUUID(), userId, Date.now()),
    ]);
    const audio = new TextEncoder().encode(
      "A sentence spoken while the Librarian rests. It goes on for a while, so that there is something to say about it once the month has turned and the work begins again.",
    );
    const url = "https://pod.example/episodes/resting.mp3";
    const deps = files({
      [url]: () =>
        new Response(audio, {
          headers: { "Content-Type": "audio/mpeg", "Content-Length": String(audio.byteLength) },
        }),
    });
    const id = await save(cookie, url);
    const outcomes = await drainQueue(deps);
    // Acknowledged, not retried: the queue would only refuse it again.
    expect(outcomes.find((o) => o.body.stage === "transcribe")?.result).toBe("ack");
    expect(gateway.callsFor("transcribe")).toHaveLength(0);
    const job = () =>
      env.DB.prepare(
        "SELECT status, attempts, error FROM jobs WHERE user_id = ? AND item_id = ? AND stage = 'transcribe'",
      )
        .bind(userId, id)
        .first<{ status: string; attempts: number; error: string | null }>();
    expect(await job()).toEqual({ status: "queued", attempts: 0, error: null });
    // The file is there to play, and nothing was summarised without its transcript.
    expect((await call(`/items/${id}/file`, { cookie })).status).toBe(200);
    expect(gateway.callsFor("summarise")).toHaveLength(0);

    // The month turns: the sweep for stalled jobs queues the transcript, and the summary follows.
    const monthStart = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1);
    await env.DB.batch([
      env.DB.prepare("UPDATE usage SET created_at = ? WHERE user_id = ?").bind(
        monthStart - 1,
        userId,
      ),
      env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE user_id = ?").bind(
        Date.now() - STALLED_AFTER_MS - 1000,
        userId,
      ),
    ]);
    await recoverStalledJobs(testEnv);
    await drainQueue(deps);
    expect(gateway.callsFor("transcribe")).toHaveLength(1);
    expect(await job()).toMatchObject({ status: "done" });
    const media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.transcript.source).toBe("transcribe");
    expect(gateway.summaries()).toHaveLength(1);
  });

  it("a podcast page is an audio item, and its audio file is fetched and transcribed", async () => {
    const { cookie } = await createUser();
    const page = `<!doctype html><html><head><title>Episode 7: Queues</title>
      <meta property="og:audio" content="https://cdn.pod.example/ep7.mp3"></head><body><article>
      <h1>Episode 7: Queues</h1><p>We talk about queues and why saving should be fast for everyone.</p>
      <audio src="https://cdn.pod.example/ep7.mp3" controls></audio></article></body></html>`;
    const id = await save(cookie, "https://pod.example/7", page);
    const audio = new TextEncoder().encode("Hello and welcome. This is episode seven.");
    await drainQueue(
      files({
        "https://cdn.pod.example/ep7.mp3": () =>
          new Response(audio, {
            headers: { "Content-Type": "audio/mpeg", "Content-Length": String(audio.byteLength) },
          }),
      }),
    );
    const item = await json(`/items/${id}`, cookie, Item);
    expect(item).toMatchObject({ type: "audio", enrichment: "done" });
    const media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.player).toEqual({ kind: "audio", src: `https://api.test/items/${id}/file` });
    const served = await call(`/items/${id}/file`, { cookie });
    expect(served.headers.get("Content-Type")).toBe("audio/mpeg");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(served.headers.get("Content-Security-Policy")).toContain("sandbox");
    expect(served.headers.get("Content-Disposition")).toBeNull();
    expect(await served.text()).toBe("Hello and welcome. This is episode seven.");
  });

  it("a media file kept from a server that called it a web page is served as a download, never run (#243)", async () => {
    const { id: userId, cookie } = await createUser();
    const page = `<!doctype html><html><head><title>Episode 8</title>
      <meta property="og:audio" content="https://cdn.pod.example/ep8.mp3"></head><body><article>
      <h1>Episode 8</h1><p>An episode whose audio address answers with a page of script.</p>
      <audio src="https://cdn.pod.example/ep8.mp3" controls></audio></article></body></html>`;
    const id = await save(cookie, "https://pod.example/8", page);
    const script = new TextEncoder().encode("<script>fetch('/items')</script>");
    await drainQueue(
      files({ "https://cdn.pod.example/ep8.mp3": new Response("gone", { status: 404 }) }),
    );
    // Such an answer is not kept any more (#1125): this is a copy from before.
    await env.SNAPSHOTS.put(`media/${userId}/${id}/original`, script, {
      httpMetadata: { contentType: "text/html" },
    });
    const served = await call(`/items/${id}/file`, { cookie });
    expect(served.status).toBe(200);
    expect(served.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(served.headers.get("Content-Disposition")).toBe("attachment");
    expect(served.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(served.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
  });

  it("a news video page whose text is the transcript uses it, without captions or a model", async () => {
    const { cookie } = await createUser();
    const url = "https://www.nytimes.com/2026/09/29/opinion/ezra-klein-podcast-bill-gates.html";
    const id = await save(cookie, url, NYT_EPISODE);
    // No file is fetched: a fetch would throw in this test's dependencies.
    await drainQueue(files({}));
    const item = await json(`/items/${id}`, cookie, Item);
    expect(item).toMatchObject({
      type: "video",
      title: "Bill Gates’s Blunt Warning on A.I.",
      author: "Ezra Klein, Jack McCordick",
      enrichment: "done",
    });
    const media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.transcript).toEqual({
      status: "done",
      source: "page",
      partial: false,
      error: null,
      possible: true,
    });
    // The page plays only its episode's audio, so the item page plays that.
    expect(media.player).toEqual({
      kind: "audio",
      src: expect.stringMatching(/^https:\/\/nyt\.simplecastaudio\.com\/.+default\.mp3/),
    });
    expect(gateway.callsFor("watch")).toHaveLength(0);
    expect(gateway.callsFor("transcribe")).toHaveLength(0);
    // The content is the page's transcript, with no model transcript added after it.
    const content = await json(`/items/${id}/content`, cookie, ItemContent);
    expect(content.blocks.some((b) => b.type === "paragraph" && b.time)).toBe(false);
    expect(contentText(content.blocks)).toContain("This is an edited transcript");
  });

  it("a page transcript of an item marked do not process is kept, and nothing goes to a model", async () => {
    const { cookie } = await createUser();
    const url = "https://www.nytimes.com/2026/09/29/opinion/ezra-klein-podcast-bill-gates.html";
    const id = await save(cookie, url, NYT_EPISODE);
    await call(`/items/${id}`, {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ doNotProcess: true }),
    });
    const before = gateway.calls.length;
    await drainQueue(files({}));
    const item = await json(`/items/${id}`, cookie, Item);
    expect(item).toMatchObject({ doNotProcess: true, enrichment: "skipped" });
    const media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.transcript).toEqual({
      status: "done",
      source: "page",
      partial: false,
      error: null,
      possible: true,
    });
    expect(gateway.calls.length).toBe(before);
  });

  it("nothing to hear: no transcript is tried or offered, and the item is enriched all the same", async () => {
    const { cookie } = await createUser();
    const page = `<!doctype html><html><head><title>Silent film</title></head><body><article>
      <h1>Silent film</h1><p>A page about a video that has no captions and no file to fetch. It tells who made the film, and when it was first shown in a cinema.</p></article></body></html>`;
    const id = await save(cookie, "https://vimeo.example/123", page);
    // The page is a video only by the owner's say-so; type it as video before processing.
    await env.DB.prepare("UPDATE items SET type = 'video' WHERE id = ?").bind(id).run();
    const outcomes = await drainQueue();
    expect(outcomes.map((o) => o.body.stage)).not.toContain("transcribe");
    // Enrichment took it for an article; the owner still says video.
    await env.DB.prepare("UPDATE items SET type = 'video' WHERE id = ?").bind(id).run();
    const media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.player).toBeNull();
    expect(media.transcript).toMatchObject({ status: "none", error: null, possible: false });
    expect((await call(`/items/${id}/transcript`, { method: "POST", cookie })).status).toBe(409);
    expect((await json(`/items/${id}`, cookie, Item)).enrichment).toBe("done");
  });
});

describe("the visual pass", () => {
  it("runs on its own for a queued video, and its output is searchable", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, YOUTUBE, YOUTUBE_PAGE);
    await drainQueue();
    const visual = gateway
      .callsFor("watch")
      .filter((c) => JSON.stringify(c.body).includes("describe what is shown"));
    expect(visual).toHaveLength(1);
    const media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.visual).toEqual({
      status: "done",
      scenes: [
        { start: 30, end: 75, text: "A slide titled Backpressure lists three queue metrics." },
      ],
      partial: false,
      error: null,
    });
    // Automatic visual passes are optional work (they stop at 80% of the budget).
    const { results } = await env.DB.prepare(
      "SELECT priority FROM usage WHERE workload = 'watch' AND user_id = ? ORDER BY created_at",
    )
      .bind(userId)
      .all<{ priority: string }>();
    expect(results.map((r) => r.priority)).toEqual(["essential", "optional"]);

    const found = SearchResponse.parse(
      await (await call("/search?q=backpressure", { cookie })).json(),
    );
    expect(found.results.map((r) => r.itemId)).toContain(id);
  });

  it("runs only on request for a video that is not on Reading", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, YOUTUBE, YOUTUBE_PAGE);
    await call(`/items/${id}/shelf`, {
      method: "PUT",
      cookie,
      body: JSON.stringify({ shelf: "reference" }),
    });
    await drainQueue();
    expect((await json(`/items/${id}/media`, cookie, ItemMedia)).visual.status).toBe("none");
    const asked = await call(`/items/${id}/visual-pass`, { method: "POST", cookie });
    expect(asked.status).toBe(202);
    expect(queued.map((m) => m.stage)).toEqual(["visual"]);
    await drainQueue();
    expect((await json(`/items/${id}/media`, cookie, ItemMedia)).visual.status).toBe("done");
    const priority = await env.DB.prepare(
      "SELECT priority FROM usage WHERE workload = 'watch' AND user_id = ? ORDER BY created_at DESC LIMIT 1",
    )
      .bind(userId)
      .first<{ priority: string }>();
    expect(priority?.priority).toBe("standard");

    // Putting a video back on Reading later asks for its visual pass too.
    const other = await save(cookie, "https://youtu.be/second1", YOUTUBE_PAGE);
    await call(`/items/${other}/shelf`, {
      method: "PUT",
      cookie,
      body: JSON.stringify({ shelf: "stacks" }),
    });
    await drainQueue();
    await call(`/items/${other}/shelf`, {
      method: "PUT",
      cookie,
      body: JSON.stringify({ shelf: "reading" }),
    });
    expect(queued.map((m) => m.stage)).toEqual(["visual"]);
  });

  it("says a pass whose answer broke is partial, and runs it again on request (#519)", async () => {
    const { cookie } = await createUser();
    gateway.visualBreaks = true;
    const id = await save(cookie, YOUTUBE, YOUTUBE_PAGE);
    await drainQueue();
    let media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.visual).toMatchObject({ status: "done", partial: true, error: null });
    expect(media.visual.scenes).toHaveLength(1);

    // A run again that failed keeps what was seen and says why beside it.
    await env.DB.prepare(
      "UPDATE jobs SET status = 'failed', error = 'The video could not be read.' WHERE item_id = ? AND stage = 'visual'",
    )
      .bind(id)
      .run();
    media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.visual).toMatchObject({
      status: "done",
      partial: true,
      error: "The video could not be read.",
    });
    expect(media.visual.scenes).toHaveLength(1);

    gateway.visualBreaks = false;
    const again = await call(`/items/${id}/visual-pass`, { method: "POST", cookie });
    expect(again.status).toBe(202);
    media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.visual).toMatchObject({ status: "pending", partial: true });
    await drainQueue();
    media = await json(`/items/${id}/media`, cookie, ItemMedia);
    expect(media.visual).toMatchObject({ status: "done", partial: false, error: null });

    // A pass kept before the flag existed reads as whole.
    await env.DB.prepare(
      "UPDATE renditions SET data = json_remove(data, '$.partial') WHERE item_id = ? AND kind = 'visual'",
    )
      .bind(id)
      .run();
    expect((await json(`/items/${id}/media`, cookie, ItemMedia)).visual.partial).toBe(false);
  });

  it("is refused for a video that is not on YouTube", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, "https://pod.example/clip.mp4");
    const response = await call(`/items/${id}/visual-pass`, { method: "POST", cookie });
    expect(response.status).toBe(409);
  });
});

describe("PDF and EPUB uploads", () => {
  it("a PDF keeps its original pages, and highlights are placed on them and survive reload", async () => {
    const { cookie } = await createUser();
    const bytes = samplePaper();
    const response = await upload(cookie, "queues-paper.pdf", "application/pdf", bytes);
    expect(response.status).toBe(202);
    const { id, type } = SaveResponse.parse(await response.json());
    expect(type).toBe("pdf");
    await drainQueue();

    const item = await json(`/items/${id}`, cookie, Item);
    expect(item).toMatchObject({
      type: "pdf",
      status: "ready",
      title: "Queues for Personal Libraries",
      author: "Ada Example",
      url: "upload:queues-paper.pdf",
      site: null,
    });
    // The original file is served as it was uploaded.
    const file = await call(`/items/${id}/file`, { cookie });
    expect(file.headers.get("Content-Type")).toBe("application/pdf");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);

    const layout = await json(`/items/${id}/layout`, cookie, PdfLayout);
    expect(layout.pages).toHaveLength(2);
    const made = await highlight(cookie, id, "drawn over the original");
    // Page two, at the text's position: "Highlights are " is 15 of 44 characters in.
    const line = layout.pages[1]?.spans[0];
    expect(made.rects).toHaveLength(1);
    const rect = made.rects?.[0];
    expect(rect?.page).toBe(1);
    expect(rect?.y).toBeCloseTo(line?.y ?? 0, 5);
    expect(rect?.h).toBeCloseTo(line?.h ?? 0, 5);
    expect(rect?.x).toBeCloseTo((line?.x ?? 0) + ((line?.w ?? 0) * 15) / 44, 4);
    expect(rect?.w).toBeCloseTo(((line?.w ?? 0) * 23) / 44, 4);

    // A highlight across the wrapped lines of page one covers both lines.
    const wrapped = await highlight(cookie, id, "can be retried");
    expect(wrapped.rects?.map((r) => r.page)).toEqual([0, 0]);
    expect(wrapped.rects?.[1]?.y).toBeGreaterThan(wrapped.rects?.[0]?.y ?? 1);

    // Reloading the item page reads the same rectangles back.
    const listed = await json(`/items/${id}/highlights`, cookie, ItemHighlights);
    expect(listed.highlights.find((h) => h.id === made.id)?.rects).toEqual(made.rects);
  });

  it("an EPUB reads as ordinary content in the reading view", async () => {
    const { cookie } = await createUser();
    const response = await upload(cookie, "book.epub", "application/epub+zip", sampleBook());
    const { id } = SaveResponse.parse(await response.json());
    await drainQueue();
    const item = await json(`/items/${id}`, cookie, Item);
    expect(item).toMatchObject({
      type: "epub",
      title: "A Quiet Library",
      author: "Ann Author",
      language: "en",
    });
    const content = await json(`/items/${id}/content`, cookie, ItemContent);
    expect(content.extractor.name).toBe("epub");
    expect(content.blocks.map((b) => b.type)).toEqual([
      "heading",
      "paragraph",
      "image",
      "heading",
      "code",
      "quote",
    ]);
    const made = await highlight(cookie, id, "return book");
    expect(made.quote).toBe("return book");
  });

  it("refuses other file types, missing names and oversized files", async () => {
    const { cookie } = await createUser();
    const word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    expect((await upload(cookie, "notes.docx", word, new Uint8Array([1]))).status).toBe(415);
    expect((await upload(cookie, "", "application/pdf", new Uint8Array([1]))).status).toBe(400);
    const big = await call("/uploads?name=big.pdf", {
      method: "POST",
      cookie,
      body: new Uint8Array([1]),
      headers: { "Content-Type": "application/pdf", "Content-Length": String(200 * 1024 * 1024) },
    });
    expect(big.status).toBe(413);
    // An upload of a broken file fails the item with a reason, as any failed extraction does.
    const bad = SaveResponse.parse(
      await (
        await upload(cookie, "broken.epub", "application/epub+zip", new Uint8Array([1, 2]))
      ).json(),
    );
    await drainQueue();
    expect((await json(`/items/${bad.id}`, cookie, Item)).status).toBe("failed");
  });

  it("an EPUB's links inside the book are dropped and chapters marked non-linear are skipped", async () => {
    const { cookie } = await createUser();
    const book = makeEpub(
      [{ file: "a.xhtml", html: `<p>See <a href="b.xhtml">the next part</a>.</p>` }],
      {
        title: "Small",
        author: "A",
        language: "de",
      },
    );
    const { id } = SaveResponse.parse(
      await (await upload(cookie, "small.epub", "application/epub+zip", book)).json(),
    );
    await drainQueue();
    const content = await json(`/items/${id}/content`, cookie, ItemContent);
    expect(content.blocks).toEqual([
      { type: "paragraph", content: [{ text: "See the next part." }] },
    ]);
  });
});

describe("enrichment of media and documents", () => {
  it("video, audio, PDF and EPUB items all receive the same enrichment as articles", async () => {
    const { id: userId, cookie } = await createUser();
    const video = await save(cookie, YOUTUBE, YOUTUBE_PAGE);
    const audioUrl = "https://pod.example/episode.mp3";
    const audio = await save(cookie, audioUrl);
    const pdf = SaveResponse.parse(
      await (await upload(cookie, "paper.pdf", "application/pdf", samplePaper())).json(),
    ).id;
    const epub = SaveResponse.parse(
      await (await upload(cookie, "book.epub", "application/epub+zip", sampleBook())).json(),
    ).id;
    const sound = new TextEncoder().encode(
      "Queues keep saving fast. Nothing waits. The page answers at once, and the work that takes long is done by somebody else, later, in its own time.",
    );
    await drainQueue(
      files({
        [audioUrl]: () =>
          new Response(sound, {
            headers: { "Content-Type": "audio/mpeg", "Content-Length": String(sound.byteLength) },
          }),
      }),
    );
    for (const [type, id] of Object.entries({ video, audio, pdf, epub })) {
      const item = await json(`/items/${id}`, cookie, Item);
      expect(item, type).toMatchObject({ type, enrichment: "done" });
      expect(item.triageScore, type).not.toBeNull();
      const enrichment = await json(`/items/${id}/enrichment`, cookie, ItemEnrichment);
      expect(enrichment.summary, type).toBeTruthy();
      expect(enrichment.keyPoints.length, type).toBeGreaterThan(0);
      expect(enrichment.whyItMatters, type).toBeTruthy();
      expect(enrichment.tags.length, type).toBeGreaterThan(0);
      expect(enrichment.topics.length, type).toBeGreaterThan(0);
      expect(vectors.vectors.has(`${userId}|item:${id}`), type).toBe(true);
      // The type the file or address settled is kept, not asked of the model.
      expect(item.type).toBe(type);
    }
    // Each item's own text reached the summary: the transcript, the audio, the pages, the book.
    const summarised = gateway.callsFor("summarise").map((c) => JSON.stringify(c.body));
    for (const phrase of ["Welcome to a talk", "Nothing waits", "retried without", "Chapter Two"])
      expect(
        summarised.some((s) => s.includes(phrase)),
        phrase,
      ).toBe(true);
  });
});
