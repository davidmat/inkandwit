/**
 * Recordings and videos after the review of January 2027 (#1124 to #1134): which captions are
 * read, what is fetched and kept of a recording, what is offered where nothing can be heard, and
 * long videos in stretches (decisions 1890 to 1898).
 */
import { env } from "cloudflare:test";
import { CallFailed, CallTimedOut, Models, type Runner } from "@library/ai";
import { contentText } from "@library/reader/text";
import { ItemContent, ItemMedia, SaveResponse } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { workloadConfig } from "../src/ai";
import { Library } from "../src/library";
import { captionsInOrder } from "../src/page-media";
import type { StageDeps } from "../src/pipeline";
import { fetchRecording } from "../src/recording";
import { mostCalls, NeverHeard, stretches, WATCH_FOR_MS, watchWhole } from "../src/watched";
import { call, createUser, drainQueue, noFetch, resetModels, testEnv } from "./helpers";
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

async function save(cookie: string, url: string, html: string): Promise<string> {
  const response = await call("/items", {
    method: "POST",
    cookie,
    body: JSON.stringify({ url, html }),
  });
  return SaveResponse.parse(await response.json()).id;
}
const media = async (id: string, cookie: string) =>
  ItemMedia.parse(await (await call(`/items/${id}/media`, { cookie })).json());
const text = async (id: string, cookie: string) =>
  contentText(
    ItemContent.parse(await (await call(`/items/${id}/content`, { cookie })).json()).blocks,
  );
const again = (id: string, cookie: string) =>
  call(`/items/${id}/transcript`, { method: "POST", cookie });
const transcript = async (userId: string, id: string) =>
  (await env.SNAPSHOTS.get(`renditions/${userId}/${id}/transcript.json`))?.json();

/** Answers addresses, and writes down which were asked. */
function files(map: Record<string, () => Response>, asked: string[] = []): StageDeps {
  return {
    ...noFetch,
    fetchFile: async (url) => {
      asked.push(url);
      const found = map[url];
      if (!found) throw new Error(`unexpected fetch of ${url}`);
      return found();
    },
  };
}
const body = (data: string | Uint8Array, type: string) => () =>
  new Response(data, {
    headers: {
      "Content-Type": type,
      "Content-Length": String(typeof data === "string" ? data.length : data.byteLength),
    },
  });

const youtube = (id: string, player: object, lang = "en") =>
  `<!doctype html><html lang="${lang}"><head><title>A talk - YouTube</title><meta property="og:title" content="A talk"></head><body>
   <ytd-watch-metadata><h1>A talk</h1><div id="description">How a personal library keeps saving fast.</div></ytd-watch-metadata>
   <script>var ytInitialPlayerResponse = ${JSON.stringify({
     videoDetails: { videoId: id, title: "A talk", shortDescription: "About queues." },
     ...player,
   })};</script></body></html>`;
const track = (id: string, languageCode: string, kind?: string) => ({
  baseUrl: `https://www.youtube.com/api/timedtext?v=${id}&lang=${languageCode}${kind ? `&kind=${kind}` : ""}`,
  languageCode,
  ...(kind ? { kind } : {}),
});
const episode = (name: string, file: string) =>
  `<!doctype html><html lang="en"><head><title>${name}</title><meta property="og:audio" content="${file}"></head><body><article>
   <h1>${name}</h1><p>We talk about queues and why saving should be fast for everyone who keeps things.</p>
   <audio src="${file}" controls></audio></article></body></html>`;

describe("which captions are read (#1124)", () => {
  const order = (
    tracks: { language: string | null; automatic?: boolean }[],
    language: string | null,
  ) => captionsInOrder(tracks, language).map((t) => `${t.language}${t.automatic ? " auto" : ""}`);

  it("those in the language spoken, and of those a person's first", () => {
    const [ar, en, auto] = [
      { language: "ar" },
      { language: "en-GB" },
      { language: "en", automatic: true },
    ];
    expect(order([ar, en, auto], "en")).toEqual(["en-GB", "en auto", "ar"]);
    // A translation alone is not what is said: the platform's own hearing of it is.
    expect(order([ar, auto], "ar")).toEqual(["en auto", "ar"]);
    // Nothing heard by the platform: the item's language says it.
    expect(order([ar, en], "en")).toEqual(["en-GB", "ar"]);
    expect(order([ar, { language: "fr" }], null)).toEqual(["ar", "fr"]);
  });

  it("an item's own transcript is the English one, and says its language", async () => {
    const { id: userId, cookie } = await createUser();
    const id = "capsInThree";
    const page = youtube(id, {
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [track(id, "ar"), track(id, "en"), track(id, "en", "asr")],
        },
      },
    });
    const item = await save(cookie, `https://www.youtube.com/watch?v=${id}`, page);
    const asked: string[] = [];
    await drainQueue(
      files(
        {
          [`${track(id, "en").baseUrl}&fmt=vtt`]: body(
            "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nWelcome to this talk.",
            "text/vtt",
          ),
        },
        asked,
      ),
    );
    expect(asked).toHaveLength(1);
    expect(await text(item, cookie)).toContain("Welcome to this talk.");
    expect(await transcript(userId, item)).toMatchObject({ source: "captions", language: "en" });
    expect(
      gateway.callsFor("watch").filter((c) => JSON.stringify(c).includes("Transcribe")),
    ).toEqual([]);
  });
});

describe("what is fetched and kept of a recording", () => {
  const FILE = "https://cdn.pod.example/one.mp3";
  const NOT_GIVEN = "its site does not give the file to the app";
  const copy = (userId: string, id: string) => env.SNAPSHOTS.head(`media/${userId}/${id}/original`);

  it.each([
    ["a page", body("<html><body>Sign in to listen</body></html>", "text/html")],
    ["a refusal", () => new Response("Forbidden", { status: 403 })],
    ["a page that says it is bytes", body("<!doctype html><p>No.</p>", "application/octet-stream")],
  ])("%s in its place fails once, in the app's words, and is asked anew (#1125)", async (_, no) => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, "https://pod.example/one", episode("Episode 1", FILE));
    const asked: string[] = [];
    const outcomes = await drainQueue(files({ [FILE]: no }, asked));
    expect(outcomes.find((o) => o.body.stage === "transcribe")?.result).toBe("ack");
    expect((await media(id, cookie)).transcript).toMatchObject({
      status: "failed",
      error: NOT_GIVEN,
      possible: true,
    });
    expect(await copy(userId, id)).toBeNull();
    expect(gateway.callsFor("transcribe")).toEqual([]);

    expect((await again(id, cookie)).status).toBe(202);
    const said = body("The site gives the episode now. It is heard at last.", "audio/mpeg");
    await drainQueue(files({ [FILE]: said }, asked));
    expect(asked).toEqual([FILE, FILE]);
    expect((await media(id, cookie)).transcript).toMatchObject({ status: "done", error: null });
    expect(await text(id, cookie)).toContain("It is heard at last.");
  });

  it("is asked again for one of two who ask at once, so no run loses its copy", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, "https://pod.example/two", episode("Episode 2", FILE));
    await drainQueue(files({ [FILE]: () => new Response("Forbidden", { status: 403 }) }));
    // A copy from before, of which no transcript came.
    await env.SNAPSHOTS.put(`media/${userId}/${id}/original`, "<html>Sign in</html>");
    const library = new Library(env.DB, userId);
    const both = [1, 2].map(() => library.takeFailed(id, "transcribe"));
    expect((await Promise.all(both)).sort()).toEqual([false, true]);
    // Who comes second finds it asked for, and leaves the copy to the run.
    expect((await again(id, cookie)).status).toBe(202);
    expect(await copy(userId, id)).not.toBeNull();
  });

  it("an answer that passes is tried again, without its number", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, "https://pod.example/busy", episode("Episode 2", FILE));
    const outcomes = await drainQueue(
      files({ [FILE]: () => new Response("busy", { status: 503 }) }),
    );
    expect(outcomes.find((o) => o.body.stage === "transcribe")?.result).toBe("retry");
    const job = await env.DB.prepare(
      "SELECT status, error FROM jobs WHERE item_id = ? AND stage = 'transcribe'",
    )
      .bind(id)
      .first<{ status: string; error: string }>();
    expect(job?.status).toBe("queued");
    expect(job?.error).not.toMatch(/\d/);
  });

  /** A file of this many megabytes, and how many of its bytes were read. */
  function large(megabytes: number, type: string, sized = true) {
    const size = megabytes * 1024 * 1024;
    const seen = { read: 0 };
    const answer = () =>
      new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (seen.read >= size) return controller.close();
              seen.read += 1024 * 1024;
              controller.enqueue(new Uint8Array(1024 * 1024));
            },
          },
          { highWaterMark: 0 },
        ),
        {
          headers: { "Content-Type": type, ...(sized ? { "Content-Length": String(size) } : {}) },
        },
      );
    return { answer, seen };
  }

  it("one too large to be heard is refused by its headers, and takes no room (#1126)", async () => {
    const { id: userId, cookie } = await createUser();
    const file = "https://cdn.pod.example/long.m4a";
    const id = await save(cookie, "https://pod.example/long", episode("Episode 3", file));
    const { answer, seen } = large(30, "audio/mp4");
    await drainQueue(files({ [file]: answer }));
    expect(seen.read).toBe(0);
    expect(await copy(userId, id)).toBeNull();
    const { error } = (await media(id, cookie)).transcript;
    expect(error).toBe("this recording is too long to be transcribed here");
    // It still plays, from its own address.
    expect((await media(id, cookie)).player).toEqual({ kind: "audio", src: file });
  });

  it("so is a video in a body, and one that says no size is read up to what can be heard", async () => {
    const { id: userId, cookie } = await createUser();
    const words = "has words enough to be read as a part of an ordinary article about a walk.";
    const id = await save(
      cookie,
      "https://walks.example/one",
      `<!doctype html><html lang="en"><head><title>A walk</title></head><body><article><h1>A walk</h1>
       <p>Before the players, this ${words}</p><video controls src="https://cdn.example/a.mp4"></video>
       <p>Between the players, this ${words}</p><video controls src="https://cdn.example/b.mp4"></video>
       <p>After the players, this ${words}</p></article></body></html>`,
    );
    const a = large(30, "video/mp4");
    const b = large(30, "video/mp4", false);
    await drainQueue(
      files({ "https://cdn.example/a.mp4": a.answer, "https://cdn.example/b.mp4": b.answer }),
    );
    expect(a.seen.read).toBe(0);
    expect(b.seen.read).toBeGreaterThan(24 * 1024 * 1024);
    expect(b.seen.read).toBeLessThan(30 * 1024 * 1024);
    expect((await media(id, cookie)).body?.map(({ status, error }) => [status, error])).toEqual(
      Array(2).fill(["failed", "this recording is too long to be transcribed here"]),
    );
    expect((await env.SNAPSHOTS.list({ prefix: `passing/${userId}/` })).objects).toEqual([]);
  });

  it("an MP3 sent as bytes is cut, and later pieces are heard in the first one's language (#1133)", async () => {
    const { cookie } = await createUser();
    const config = JSON.parse(JSON.stringify(workloadConfig(env)));
    // Six sentences of thirty characters in a piece: words enough to tell the language.
    config.transcribe.chunkBytes = 180;
    testEnv.WORKLOADS = config;
    const sentences = Array.from(
      { length: 13 },
      (_, i) => `Sentence number ${String(i + 1).padStart(2, "0")} is spoken. `,
    );
    const file = "https://cdn.pod.example/play?id=7";
    const id = await save(cookie, "https://pod.example/seven", episode("Episode 7", file));
    await drainQueue(
      files({ [file]: body(`ID3${sentences.join("").slice(3)}`, "application/octet-stream") }),
    );
    const heard = gateway.callsFor("transcribe").map((c) => c.body.language);
    expect(heard).toEqual([undefined, "en", "en"]);
    expect(await text(id, cookie)).toContain("Sentence number 13 is spoken.");
  });

  it("what a file is, is read from it only when its server does not say", async () => {
    const type = async (data: Uint8Array | string, says: string, name = "play") => {
      const { response } = await fetchRecording(`https://cdn.example/${name}`, async () =>
        body(data, says)(),
      );
      expect((await response.arrayBuffer()).byteLength).toBe(data.length);
      return response.headers.get("content-type");
    };
    expect(await type(new Uint8Array([0xff, 0xfb, 0x90, 0]), "application/octet-stream")).toBe(
      "audio/mpeg",
    );
    expect(await type(new Uint8Array([0xff, 0xf1, 0x50, 0]), "binary/octet-stream")).toBe(
      "audio/aac",
    );
    expect(await type("anything", "application/octet-stream", "talk.m4a")).toBe("audio/mp4");
    expect(await type("anything", "audio/ogg", "talk.mp3")).toBe("audio/ogg");
  });
});

describe("a video on another site (#1127, #1132)", () => {
  const VIMEO = `<!doctype html><html lang="en"><head><title>A film on Vimeo</title>
    <meta property="og:type" content="video.other"><meta property="og:title" content="A film"></head><body><main><h1>A film</h1>
    <p>${"A film about bees and the people who keep them, twelve minutes long. ".repeat(10)}</p></main></body></html>`;

  it("on Vimeo it plays, and no transcript is tried or offered", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, "https://vimeo.com/123456789", VIMEO);
    const outcomes = await drainQueue();
    expect(outcomes.map((o) => o.body.stage)).toEqual(["snapshot", "extract", "enrich"]);
    expect(await media(id, cookie)).toMatchObject({
      player: { kind: "vimeo", src: "https://vimeo.com/123456789" },
      transcript: { status: "none", possible: false },
    });
    expect((await again(id, cookie)).status).toBe(409);
  });

  it("what a page plays is looked for once, however often its page asks", async () => {
    const { id: userId, cookie } = await createUser();
    const file = "https://cdn.pod.example/kept.mp3";
    const id = await save(cookie, "https://pod.example/kept", episode("Episode 9", file));
    await drainQueue(files({ [file]: () => new Response("no", { status: 404 }) }));
    // An item from before this was kept: found in its page once, then kept.
    await env.SNAPSHOTS.delete(`renditions/${userId}/${id}/page-media.json`);
    expect((await media(id, cookie)).player).toEqual({ kind: "audio", src: file });
    const row = await env.DB.prepare("SELECT r2_key FROM snapshots WHERE item_id = ?")
      .bind(id)
      .first<{ r2_key: string }>();
    await env.SNAPSHOTS.delete(row?.r2_key ?? "");
    expect((await media(id, cookie)).player).toEqual({ kind: "audio", src: file });
  });
});

describe("the search entry (#1128)", () => {
  const entries = async (id: string) =>
    (
      await env.DB.prepare("SELECT body FROM search_index WHERE kind = 'item' AND target_id = ?")
        .bind(id)
        .all<{ body: string }>()
    ).results.map((row) => row.body);
  const times = (words: string, word: string) => words.split(word).length - 1;

  it("keeps what a video shows, once, through a new transcript, pass or save", async () => {
    const { id: userId, cookie } = await createUser();
    const id = "showsSlides";
    const url = `https://www.youtube.com/watch?v=${id}`;
    const item = await save(cookie, url, youtube(id, {}));
    await drainQueue();
    const check = async () => {
      const [entry = "", ...more] = await entries(item);
      expect(more).toEqual([]);
      expect(times(entry, "titled Backpressure")).toBe(1);
      expect(times(entry, "An article about saving things to a library.")).toBe(1);
      expect(times(entry, "Welcome to a talk about queues.")).toBe(1);
    };
    await check();
    expect((await again(item, cookie)).status).toBe(202);
    await drainQueue();
    await check();
    await call(`/items/${item}/visual-pass`, { method: "POST", cookie });
    await drainQueue();
    await check();
    // The page is read again, as after a new save of it.
    await env.DB.prepare(
      "UPDATE jobs SET status = 'queued' WHERE item_id = ? AND stage = 'extract'",
    )
      .bind(item)
      .run();
    await testEnv.INGEST.send({ stage: "extract", userId, itemId: item });
    await drainQueue();
    const [entry = ""] = await entries(item);
    expect(times(entry, "titled Backpressure")).toBe(1);
  });
});

describe("a long video (#1134)", () => {
  const HOUR = 3600;
  const details = (id: string, lengthSeconds: number, more: object = {}) =>
    youtube(id, { videoDetails: { videoId: id, lengthSeconds: String(lengthSeconds), ...more } });

  /** The video model, which says one sentence for each stretch, and breaks off where it is told. */
  function watching(breaksAt: string[] = [], onAsked = () => {}) {
    const asked: string[] = [];
    const deps: StageDeps = {
      ...noFetch,
      runner: () => async (model, request, workload) => {
        const sent = JSON.stringify(request);
        if (workload !== "watch" || !sent.includes("Transcribe everything"))
          return gateway.runner(model, request, workload);
        const from = /"startOffset":"(\d+)s"/.exec(sent)?.[1] ?? "0";
        const to = /"endOffset":"(\d+)s"/.exec(sent)?.[1] ?? "";
        const clip = `${from}-${to}`;
        asked.push(clip);
        onAsked();
        const segment = JSON.stringify({ start: 5, end: 9, text: `Said after ${from} seconds.` });
        const length = Number(to) - Number(from);
        const last = JSON.stringify({ start: length - 9, end: length - 1, text: `And to ${to}.` });
        const broken = breaksAt.includes(clip);
        return {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: `{"language":"en","segments":[${segment},${broken ? '{"start":16,"end"' : `${last}]}`}`,
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 20_000, candidatesTokenCount: 800 },
        };
      },
    };
    return { asked, deps };
  }

  it("is watched in stretches to its end, each with the video's own times", async () => {
    const { cookie } = await createUser();
    const id = "hoursOnEnd1";
    const item = await save(
      cookie,
      `https://www.youtube.com/watch?v=${id}`,
      details(id, 1.5 * HOUR),
    );
    const { asked, deps } = watching();
    await drainQueue(deps);
    expect(asked).toEqual(["0-1800", "1800-3600", "3600-5400"]);
    const { blocks } = ItemContent.parse(
      await (await call(`/items/${item}/content`, { cookie })).json(),
    );
    const last = blocks.at(-1);
    expect(last?.type === "paragraph" && last.time?.start).toBe(5391);
    expect((await media(item, cookie)).transcript).toMatchObject({
      status: "done",
      partial: false,
    });
  });

  it("goes on in a new message when a run has watched long enough, and counts no try", async () => {
    const { id: userId, cookie } = await createUser();
    const id = "moreThanRun";
    const item = await save(
      cookie,
      `https://www.youtube.com/watch?v=${id}`,
      details(id, 2.5 * HOUR),
    );
    // Every call takes more than half of a run's time, so a run watches two stretches.
    let later = 0;
    const clock = Date.now.bind(Date);
    const time = vi.spyOn(Date, "now").mockImplementation(() => clock() + later);
    onTestFinished(() => time.mockRestore());
    const { asked, deps } = watching([], () => {
      later += WATCH_FOR_MS * 0.6;
    });
    const outcomes = await drainQueue(deps);
    const runs = outcomes.filter((o) => o.body.stage === "transcribe");
    expect(runs.map((run) => run.result)).toEqual(["ack", "ack", "ack"]);
    expect(asked).toHaveLength(5);
    expect(new Set(asked).size).toBe(5);
    expect((await media(item, cookie)).transcript).toMatchObject({ status: "done", error: null });
    const job = await env.DB.prepare(
      "SELECT attempts FROM jobs WHERE user_id = ? AND item_id = ? AND stage = 'transcribe'",
    )
      .bind(userId, item)
      .first("attempts");
    expect(job).toBe(1);
  });

  it("goes on from the last line when the time of an answer was up (#1271)", async () => {
    const { cookie } = await createUser();
    const id = "cutForTime1";
    const url = `https://www.youtube.com/watch?v=${id}`;
    const item = await save(cookie, url, details(id, HOUR));
    const asked: string[] = [];
    const deps: StageDeps = {
      ...noFetch,
      runner: () => async (model, request, workload, route) => {
        const sent = JSON.stringify(request);
        if (workload !== "watch" || !sent.includes("Transcribe everything"))
          return gateway.runner(model, request, workload);
        const from = Number(/"startOffset":"(\d+)s"/.exec(sent)?.[1]);
        const to = Number(/"endOffset":"(\d+)s"/.exec(sent)?.[1]);
        asked.push(`${from}-${to}`);
        expect(route?.listening?.enough(`{"start":${to}`)).toBe(true);
        const cut = asked.length === 1;
        const lines = [from, from + 600, ...(cut ? [] : [to - 10])].map((start) =>
          JSON.stringify({ start, end: start + 5, text: `Said at second ${start} of the talk.` }),
        );
        const text = `{"language":"en","segments":[${lines.join()}${cut ? ',{"start":12' : "]}"}`;
        return {
          candidates: [{ content: { parts: [{ text }] } }],
          usageMetadata: { promptTokenCount: 20_000, candidatesTokenCount: 800 },
          ...(cut ? { stopped: "time" } : {}),
        };
      },
    };
    await drainQueue(deps);
    expect(asked).toEqual(["0-1800", "605-1800", "1800-3600"]);
    expect((await media(item, cookie)).transcript).toMatchObject({
      status: "done",
      partial: false,
    });
    const { blocks } = ItemContent.parse(
      await (await call(`/items/${item}/content`, { cookie })).json(),
    );
    const said = JSON.stringify(blocks).match(/Said at second \d+/g);
    expect(said).toEqual(
      [0, 600, 605, 1205, 1790, 1800, 2400, 3590].map((second) => `Said at second ${second}`),
    );
  });

  it("is asked for only so often, and then left with what was heard", async () => {
    const url = "https://www.youtube.com/watch?v=neverAnEnd1";
    const once = <T>(_: string[], work: () => Promise<T>) => work();
    let asked = 0;
    const tries = async (key: string, hears: boolean) => {
      asked = 0;
      const { deps } = watching();
      const runner: Runner = async (model, request, workload) => {
        asked++;
        if (hears && JSON.stringify(request).includes('"startOffset":"0s"'))
          return deps.runner?.("nobody")(model, request, workload);
        throw new CallTimedOut("the watch call");
      };
      const gate = { admit: async () => true, record: async () => {} };
      const models = new Models(workloadConfig(env), runner, gate);
      for (;;)
        try {
          return await watchWhole(env.SNAPSHOTS, key, models, url, HOUR, once);
        } catch (error) {
          if (!(error instanceof CallTimedOut)) throw error;
        }
    };
    expect(await tries("test/never-an-end", true)).toMatchObject({
      partial: true,
      cues: [{ start: 5 }, { start: 1791 }],
    });
    expect(asked).toBe(mostCalls(HOUR));
    await expect(tries("test/never-heard", false)).rejects.toBeInstanceOf(NeverHeard);
    expect(asked).toBe(mostCalls(HOUR));
  });

  it("counts an answer only for as far as it got (#1271)", async () => {
    const once = <T>(_: string[], work: () => Promise<T>) => work();
    // `says` gives the lines of an answer, by the second each begins at.
    const watch = async (key: string, says: (from: number, to: number) => number[]) => {
      const asked: string[] = [];
      const runner: Runner = async (_model, request) => {
        const sent = JSON.stringify(request);
        const from = Number(/"startOffset":"(\d+)s"/.exec(sent)?.[1] ?? 0);
        const to = Number(/"endOffset":"(\d+)s"/.exec(sent)?.[1]);
        asked.push(`${from}-${to}`);
        const segments = says(from, to).map((start) => ({
          start,
          end: start + 5,
          text: `Said at second ${start} of the talk.`,
        }));
        return {
          candidates: [
            { content: { parts: [{ text: JSON.stringify({ language: "en", segments }) }] } },
          ],
          usageMetadata: { promptTokenCount: 20_000, candidatesTokenCount: 800 },
        };
      };
      const gate = { admit: async () => true, record: async () => {} };
      const models = new Models(workloadConfig(env), runner, gate);
      const url = "https://www.youtube.com/watch?v=endsEarly11";
      return { asked, ...(await watchWhole(env.SNAPSHOTS, key, models, url, HOUR, once)) };
    };
    // Two minutes of the first half hour, as on staging, and then all of the rest.
    let first = true;
    const early = await watch("test/ends-early", (from, to) => {
      const lines = first ? [from, from + 115] : [from, to - 10];
      first = false;
      return lines;
    });
    expect(early.asked).toEqual(["0-1800", "120-1800", "1800-3600"]);
    expect(early.partial).toBe(false);
    // Nothing of the second half hour, twice: the transcript says that parts are missing.
    const hole = await watch("test/a-hole", (from, to) => (from < 1800 ? [from, to - 10] : []));
    expect(hole.asked).toEqual(["0-1800", "1800-3600", "1800-3600"]);
    expect(hole.partial).toBe(true);
    // Five minutes of music at the end are no hole.
    const music = await watch("test/ends-in-music", (from, to) =>
      from < 3300 ? [from, to === 3600 ? 3295 : to - 10] : [],
    );
    expect(music.asked).toEqual(["0-1800", "1800-3600", "3300-3600", "3300-3600"]);
    expect(music.partial).toBe(false);
  });

  it("is not done with lines that were said elsewhere, when the model begins again", async () => {
    const { cookie } = await createUser();
    const id = "beginsAgain";
    const url = `https://www.youtube.com/watch?v=${id}`;
    const item = await save(cookie, url, details(id, HOUR));
    const lines = [0, 10, 20, 30].map((start) => ({
      start,
      end: start + 9,
      text: `The same opening words, line ${start}.`,
    }));
    await drainQueue({
      ...noFetch,
      runner: () => async (model, request, workload) =>
        workload === "watch" && JSON.stringify(request).includes("Transcribe everything")
          ? {
              candidates: [
                {
                  content: {
                    parts: [{ text: JSON.stringify({ language: "en", segments: lines }) }],
                  },
                },
              ],
              usageMetadata: { promptTokenCount: 20_000, candidatesTokenCount: 800 },
            }
          : gateway.runner(model, request, workload),
    });
    expect((await media(item, cookie)).transcript.status).not.toBe("done");
  });

  it("made again after one stretch broke off, asks only for that one, in shorter ones", async () => {
    const { cookie } = await createUser();
    const id = "breaksInTwo";
    const item = await save(cookie, `https://www.youtube.com/watch?v=${id}`, details(id, HOUR));
    await drainQueue(watching(["1800-3600"]).deps);
    expect((await media(item, cookie)).transcript.partial).toBe(true);
    expect((await again(item, cookie)).status).toBe(202);
    const { asked, deps } = watching();
    await drainQueue(deps);
    expect(asked).toEqual(["1800-2400", "2400-3000", "3000-3600"]);
    expect((await media(item, cookie)).transcript.partial).toBe(false);
    const words = await text(item, cookie);
    for (const from of [0, 1800, 2400, 3000])
      expect(words).toContain(`Said after ${from} seconds.`);
  });

  it("of up to half an hour, or of no known length, is watched whole", () => {
    expect(stretches(1800, null)).toEqual([{ start: 0, end: 1800 }]);
    expect(stretches(null, null)).toEqual([{ start: 0, end: null }]);
  });

  it("that waits in longer stretches from before is cut shorter, and keeps what was heard", () => {
    const heard = { cues: [], language: "en", partial: false };
    expect(
      stretches(5400, [
        { start: 0, end: 2700, heard },
        { start: 2700, end: 5400 },
      ]),
    ).toEqual([
      { start: 0, end: 2700, heard },
      { start: 2700, end: 4050 },
      { start: 4050, end: 5400 },
    ]);
  });

  it("that the model answers nothing about fails on the first try, and says so", async () => {
    const { cookie } = await createUser();
    const id = "moderated11";
    const item = await save(cookie, `https://www.youtube.com/watch?v=${id}`, youtube(id, {}));
    const outcomes = await drainQueue({
      ...noFetch,
      runner: () => async (model, request, workload) => {
        if (workload === "watch") throw new CallFailed(model, 422, "Content moderation error");
        return gateway.runner(model, request, workload);
      },
    });
    expect(outcomes.filter((o) => o.body.stage === "transcribe").map((o) => o.result)).toEqual([
      "ack",
    ]);
    expect((await media(item, cookie)).transcript).toMatchObject({
      status: "failed",
      error: "The model that watches videos gives no answer about this one",
    });
  });

  it.each([
    ["gone by its page", { playabilityStatus: { status: "ERROR" }, videoDetails: undefined }],
    ["private by the model's answer", {}],
  ])("%s fails on the first try, in the app's words", async (_, player) => {
    const { cookie } = await createUser();
    const id = "nobodySees1";
    const item = await save(cookie, `https://www.youtube.com/watch?v=${id}`, youtube(id, player));
    const outcomes = await drainQueue({
      ...noFetch,
      runner: () => async (model, request, workload) => {
        if (workload === "watch") throw new Error("2054: Permission denied error");
        return gateway.runner(model, request, workload);
      },
    });
    expect(outcomes.find((o) => o.body.stage === "transcribe")?.result).toBe("ack");
    expect((await media(item, cookie)).transcript).toMatchObject({
      status: "failed",
      error: "YouTube does not show this video to the app: it is private, restricted or gone",
    });
  });

  it("on air says when its transcript can be made", async () => {
    const { cookie } = await createUser();
    const id = "onAirToday1";
    const item = await save(
      cookie,
      `https://www.youtube.com/watch?v=${id}`,
      details(id, 0, { isLive: true }),
    );
    await drainQueue();
    expect((await media(item, cookie)).transcript.error).toBe(
      "the video is live: its transcript can be made once it has ended",
    );
  });
});
