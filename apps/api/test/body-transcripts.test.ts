/**
 * The transcripts of videos and recordings in an item's body (docs/mixed-media.md, step 2). The
 * numbers in the tests' names are that step's acceptance criteria.
 */
import { env } from "cloudflare:test";
import { contentText, describe as describeSpan } from "@library/reader/text";
import {
  type Block,
  type Highlight,
  Item,
  ItemContent,
  ItemHighlights,
  ItemMedia,
  SaveResponse,
  SearchResponse,
} from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { canHaveTranscript, keepTranscripts, mediaOf } from "../src/body-media";
import { switchKey } from "../src/integrations/gateway";
import { Library } from "../src/library";
import {
  MAX_ATTEMPTS,
  recoverStalledJobs,
  STALLED_AFTER_MS,
  type StageDeps,
} from "../src/pipeline";
import {
  call,
  createUser,
  drainQueue,
  noFetch,
  queued,
  resetModels,
  settleBackground,
  testEnv,
  withPortalSetting,
} from "./helpers";
import { clearQueue } from "./intelligence";
import type { FakeGateway } from "./models";

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});

const YOUTUBE = "https://www.youtube.com/watch?v=q1Talk";
const audioAt = (name: string) => `https://cdn.example/${name}.mp3`;
const recording = (name: string) =>
  `<audio controls src="${audioAt(name)}" title="${name}"></audio>`;
const para = (words: string) =>
  `<p>${words} This paragraph has words enough to be read as a part of an ordinary article.</p>`;
const page = (body: string) =>
  `<!doctype html><html lang="en"><head><title>A walk</title></head><body><article><h1>A walk</h1>
   ${para("Before the player.")}${body}${para("After the player.")}${para("The end of it.")}</article></body></html>`;

let saves = 0;
async function save(cookie: string, html: string): Promise<string> {
  const response = await call("/items", {
    method: "POST",
    cookie,
    body: JSON.stringify({ url: `https://walks.example/${++saves}`, html }),
  });
  return SaveResponse.parse(await response.json()).id;
}

/** Files that say these words, by address; what was fetched is in `asked`. */
function speaking(
  says: Record<string, string | (() => Response)>,
  asked: string[] = [],
): StageDeps {
  return {
    ...noFetch,
    fetchFile: async (url) => {
      asked.push(url);
      const said = says[url];
      if (said === undefined) throw new Error(`unexpected fetch of ${url}`);
      if (typeof said === "function") return said();
      const bytes = new TextEncoder().encode(said);
      return new Response(bytes, {
        headers: { "Content-Type": "audio/mpeg", "Content-Length": String(bytes.byteLength) },
      });
    },
  };
}

const json = async <T>(path: string, cookie: string, parse: { parse(v: unknown): T }) =>
  parse.parse(await (await call(path, { cookie })).json());
const contentOf = (id: string, cookie: string) => json(`/items/${id}/content`, cookie, ItemContent);
const bodyOf = async (id: string, cookie: string) =>
  (await json(`/items/${id}/media`, cookie, ItemMedia)).body;
const ask = (id: string, cookie: string, src: string) =>
  call(`/items/${id}/media/transcript`, { method: "POST", cookie, body: JSON.stringify({ src }) });

async function highlight(cookie: string, id: string, quote: string): Promise<Highlight> {
  const text = contentText((await contentOf(id, cookie)).blocks);
  const start = text.indexOf(quote);
  expect(start, quote).toBeGreaterThanOrEqual(0);
  const response = await call(`/items/${id}/highlights`, {
    method: "POST",
    cookie,
    body: JSON.stringify(describeSpan(text, { start, end: start + quote.length })),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { highlight: Highlight }).highlight;
}

const passing = async (userId: string) =>
  (await env.SNAPSHOTS.list({ prefix: `passing/${userId}/` })).objects.map((o) => o.key);

const usageOf = async (userId: string, workload: string) =>
  (
    await env.DB.prepare(
      "SELECT priority FROM usage WHERE user_id = ? AND workload = ? ORDER BY created_at",
    )
      .bind(userId, workload)
      .all<{ priority: string }>()
  ).results.map((row) => row.priority);

/** The account has spent this share of its allowance. */
const spent = (userId: string, share: number) =>
  env.DB.batch([
    env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 10000000 WHERE id = ?").bind(
      userId,
    ),
    env.DB.prepare(
      "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'agent', 'standard', 0, 0, ?, ?)",
    ).bind(crypto.randomUUID(), userId, share * 10_000_000, Date.now()),
  ]);

const stall = (userId: string) =>
  env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE user_id = ?")
    .bind(Date.now() - STALLED_AFTER_MS - 1000, userId)
    .run();

/** Queues what stalled, and keeps only this item's messages: other tests' stages stall too. */
async function sweep(id: string) {
  await recoverStalledJobs(testEnv);
  const mine = queued.filter((message) => "itemId" in message && message.itemId === id);
  queued.length = 0;
  queued.push(...mine);
}

describe("a transcript in the body", () => {
  it("1: is made from the file, before the summary, and search knows its words", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, page(recording("walk")));
    const asked: string[] = [];
    const outcomes = await drainQueue(
      speaking({ [audioAt("walk")]: "We heard a capercaillie. It flew off." }, asked),
    );
    expect(asked).toEqual([audioAt("walk")]);
    const block = mediaOf((await contentOf(id, cookie)).blocks)[0];
    expect(block).toEqual({
      type: "audio",
      src: audioAt("walk"),
      title: "walk",
      transcript: [
        {
          type: "paragraph",
          content: [{ text: "We heard a capercaillie. It flew off." }],
          time: { start: 0, end: 10 },
        },
      ],
    });
    // One summary, which knows what the recording says.
    expect(outcomes.map((o) => o.body.stage)).toEqual(["snapshot", "extract", "media", "enrich"]);
    expect(gateway.callsFor("summarise")).toHaveLength(1);
    expect(JSON.stringify(gateway.callsFor("summarise")[0]?.body)).toContain("capercaillie");
    const found = await json("/search?q=capercaillie", cookie, SearchResponse);
    expect(found.results.map((r) => r.itemId)).toEqual([id]);
    expect(await bodyOf(id, cookie)).toEqual([
      { src: audioAt("walk"), status: "done", error: null },
    ]);
    // 8: booked to the member, as optional work.
    expect(await usageOf(userId, "transcribe")).toEqual(["optional"]);
    // 5: nothing of the file is left.
    expect(await passing(userId)).toEqual([]);
  });

  it("comes from the page's captions when it gives them, in the item's language, without a model", async () => {
    const { cookie } = await createUser();
    const captions = `<track kind="subtitles" srclang="nl" src="/nl.vtt"><track kind="captions" srclang="en" src="/en.vtt"><track kind="chapters" src="/chapters.vtt">`;
    const id = await save(
      cookie,
      page(`<video src="https://cdn.example/walk.mp4">${captions}</video>`),
    );
    const asked: string[] = [];
    const vtt = () => new Response("WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nMind the bog.");
    await drainQueue(speaking({ "https://walks.example/en.vtt": vtt }, asked));
    expect(asked).toEqual(["https://walks.example/en.vtt"]);
    expect(contentText((await contentOf(id, cookie)).blocks)).toContain("Mind the bog.");
    expect(gateway.callsFor("transcribe")).toHaveLength(0);
  });

  it("2: comes from the watch workload for YouTube, and Vimeo gets none and offers none", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(
      cookie,
      page(`<iframe src="https://www.youtube.com/embed/q1Talk"></iframe>${para("Between them.")}
        <iframe src="https://player.vimeo.com/video/123"></iframe>`),
    );
    await drainQueue();
    const media = mediaOf((await contentOf(id, cookie)).blocks);
    expect(media.map((block) => block.src)).toEqual([YOUTUBE, "https://vimeo.com/123"]);
    expect(contentText(media[0]?.transcript ?? [])).toContain("retried without losing");
    expect(media[1]?.transcript).toBeUndefined();
    expect(JSON.stringify(gateway.callsFor("watch")[0]?.body)).toContain(YOUTUBE);
    expect(await usageOf(userId, "watch")).toEqual(["optional"]);
    expect(await bodyOf(id, cookie)).toEqual([{ src: YOUTUBE, status: "done", error: null }]);
    expect((await ask(id, cookie, "https://vimeo.com/123")).status).toBe(409);
    expect(queued).toEqual([]);
  });

  it("3: is made by itself for the first three only, and for the fourth when it is asked for", async () => {
    const { id: userId, cookie } = await createUser();
    const names = ["one", "two", "three", "four"];
    const says = Object.fromEntries(names.map((n) => [audioAt(n), `The recording says ${n}.`]));
    const id = await save(cookie, page(names.map((n) => recording(n) + para(n)).join("")));
    await drainQueue(speaking(says));
    const states = async () => (await bodyOf(id, cookie)).map((b) => b.status);
    expect(await states()).toEqual(["done", "done", "done", "none"]);
    // One summary for the three.
    expect(gateway.callsFor("summarise")).toHaveLength(1);

    expect((await ask(id, cookie, audioAt("four"))).status).toBe(202);
    expect(await states()).toEqual(["done", "done", "done", "pending"]);
    // Pressed twice, it is made once.
    expect((await ask(id, cookie, audioAt("four"))).status).toBe(202);
    expect(queued).toHaveLength(1);
    await drainQueue(speaking(says));
    expect(await states()).toEqual(["done", "done", "done", "done"]);
    expect(await usageOf(userId, "transcribe")).toEqual([
      "optional",
      "optional",
      "optional",
      "standard",
    ]);
    // The summary is written again, and knows the fourth too.
    expect(gateway.callsFor("summarise")).toHaveLength(2);
    expect(JSON.stringify(gateway.callsFor("summarise")[1]?.body)).toContain("says four");
    expect((await json(`/items/${id}`, cookie, Item)).enrichment).toBe("done");
  });

  it("3: is not made by itself for an item off the Reading shelf, and is once it is moved there", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, page(recording("shelf")));
    const move = (shelf: string) =>
      call(`/items/${id}/shelf`, { method: "PUT", cookie, body: JSON.stringify({ shelf }) });
    await move("reference");
    await drainQueue();
    expect((await bodyOf(id, cookie))[0]?.status).toBe("none");
    expect((await json(`/items/${id}`, cookie, Item)).enrichment).toBe("done");
    await move("reading");
    await settleBackground();
    expect(queued.map((m) => m.stage)).toEqual(["media"]);
    await drainQueue(speaking({ [audioAt("shelf")]: "From the shelf." }));
    expect((await bodyOf(id, cookie))[0]?.status).toBe("done");
  });

  it("4: is never made for an item marked do not process, but for the page's own captions", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(
      cookie,
      page(
        `${recording("private")}${para("Between.")}<video src="https://cdn.example/v.mp4"><track src="/v.vtt"></video>`,
      ),
    );
    await call(`/items/${id}`, {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ doNotProcess: true }),
    });
    const asked: string[] = [];
    const vtt = () => new Response("WEBVTT\n\n00:01.000 --> 00:04.000\nWritten by a person.");
    await drainQueue(speaking({ "https://walks.example/v.vtt": vtt }, asked));
    expect(asked).toEqual(["https://walks.example/v.vtt"]);
    expect(gateway.calls).toEqual([]);
    // Only the one that can be made is named, so the reader offers nothing for the other.
    expect(await bodyOf(id, cookie)).toEqual([
      { src: "https://cdn.example/v.mp4", status: "done", error: null },
    ]);
    expect((await ask(id, cookie, audioAt("private"))).status).toBe(409);
    // Marked after it was asked for: the stage looks again.
    const src = audioAt("private");
    await new Library(env.DB, userId).jobRow(id, "transcribe", "queued", Date.now(), src).run();
    queued.push({ stage: "media", userId, itemId: id, src, requested: true });
    const [outcome] = await drainQueue();
    expect(outcome?.result).toBe("ack");
    expect(gateway.calls).toEqual([]);
  });

  it("4: is not made by itself from 80% of the allowance, and is when it is asked for", async () => {
    const { id: userId, cookie } = await createUser();
    await spent(userId, 0.85);
    const id = await save(cookie, page(recording("dear")));
    await drainQueue();
    expect(gateway.callsFor("transcribe")).toHaveLength(0);
    // The summary does not wait for it, and the reader offers it.
    expect(gateway.callsFor("summarise")).toHaveLength(1);
    expect((await bodyOf(id, cookie))[0]?.status).toBe("none");
    await ask(id, cookie, audioAt("dear"));
    await drainQueue(speaking({ [audioAt("dear")]: "Asked for." }));
    expect((await bodyOf(id, cookie))[0]?.status).toBe("done");
  });

  it("4: one queued before the allowance ran low is let go, and nothing is fetched for it", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, page(recording("late")));
    await drainQueue(speaking({}), 1); // The fetch fails once: the job waits for its retry.
    expect((await bodyOf(id, cookie))[0]?.status).toBe("pending");
    await spent(userId, 0.85);
    const asked: string[] = [];
    await stall(userId);
    await sweep(id);
    await drainQueue(speaking({}, asked));
    expect(asked).toEqual([]);
    expect((await bodyOf(id, cookie))[0]?.status).toBe("none");
    expect((await json(`/items/${id}`, cookie, Item)).enrichment).toBe("done");
  });

  it("says why when the account rests, without a figure and without waiting", async () => {
    const { id: userId, cookie } = await createUser();
    await spent(userId, 0.85);
    const id = await save(cookie, page(recording("rest")));
    await drainQueue();
    await spent(userId, 1.5);
    await ask(id, cookie, audioAt("rest"));
    await drainQueue(speaking({}));
    const [state] = await bodyOf(id, cookie);
    expect(state?.status).toBe("failed");
    expect(state?.error).toMatch(/^The Librarian is resting until \d+ \w+\./);
  });

  it("5: the file is there while it is read, and gone when the stage fails for good", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, page(recording("broken")));
    let during: string[] = [];
    const deps: StageDeps = {
      ...speaking({ [audioAt("broken")]: "Never heard." }),
      runner: () => async (model, body, workload) => {
        if (workload !== "transcribe") return gateway.runner(model, body, workload);
        during = await passing(userId);
        throw new Error("the speech model is down");
      },
    };
    const outcomes = await drainQueue(deps, MAX_ATTEMPTS);
    expect(outcomes.find((o) => o.body.stage === "media")?.result).toBe("ack");
    expect(during).toHaveLength(1);
    expect(await passing(userId)).toEqual([]);
    expect(await bodyOf(id, cookie)).toEqual([
      { src: audioAt("broken"), status: "failed", error: "the speech model is down" },
    ]);
    // The item has its summary all the same.
    expect((await json(`/items/${id}`, cookie, Item)).enrichment).toBe("done");
    // The member's storage never knew of it.
    const kept = await env.SNAPSHOTS.list({ prefix: `media/${userId}/` });
    expect(kept.objects).toEqual([]);
    // Try again.
    expect((await ask(id, cookie, audioAt("broken"))).status).toBe(202);
    await drainQueue(speaking({ [audioAt("broken")]: "Heard at last." }));
    expect((await bodyOf(id, cookie))[0]?.status).toBe("done");
    expect(await passing(userId)).toEqual([]);
  });

  it("5: what a run that died left behind goes when its stage is given up, and with its item", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, page(recording("died")));
    await drainQueue(speaking({}));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(audioAt("died")));
    const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const leave = () => env.SNAPSHOTS.put(`passing/${userId}/${id}/${hash}`, "half a file");
    await leave();
    await env.DB.prepare(
      "UPDATE jobs SET status = 'running', attempts = ? WHERE user_id = ? AND target_id <> ''",
    )
      .bind(MAX_ATTEMPTS, userId)
      .run();
    await stall(userId);
    await sweep(id);
    expect(await passing(userId)).toEqual([]);
    expect((await bodyOf(id, cookie))[0]).toMatchObject({ status: "failed" });

    await leave();
    await call(`/items/${id}`, { method: "DELETE", cookie });
    await call(`/items/${id}?permanently=true`, { method: "DELETE", cookie });
    expect(await passing(userId)).toEqual([]);
  });

  it("does not try again for a file its site does not give", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, page(recording("gone")));
    const outcomes = await drainQueue(
      speaking({ [audioAt("gone")]: () => new Response("no", { status: 403 }) }),
    );
    expect(outcomes.find((o) => o.body.stage === "media")?.result).toBe("ack");
    expect(await bodyOf(id, cookie)).toEqual([
      {
        src: audioAt("gone"),
        status: "failed",
        error: "its site does not give the file to the app",
      },
    ]);
  });

  it("6: a highlight after the player, and the reading place, keep their words; one inside has its time", async () => {
    const { cookie } = await createUser();
    const names = ["a", "b", "c", "walk"];
    const says = Object.fromEntries(names.map((n) => [audioAt(n), "First words. Second words."]));
    const id = await save(cookie, page(names.map((n) => recording(n)).join(para("Between."))));
    await drainQueue(speaking(says));
    const before = await highlight(cookie, id, "Before the player");
    const after = await highlight(cookie, id, "After the player");
    const place = after.position?.start ?? 0;
    await call(`/items/${id}/progress`, {
      method: "PUT",
      cookie,
      body: JSON.stringify({ offset: place, fraction: 0.5 }),
    });
    await ask(id, cookie, audioAt("walk"));
    await drainQueue(speaking(says));

    const text = contentText((await contentOf(id, cookie)).blocks);
    const { highlights } = await json(`/items/${id}/highlights`, cookie, ItemHighlights);
    const now = (made: Highlight) => highlights.find((h) => h.id === made.id)?.position;
    expect(now(before)).toEqual(before.position);
    const at = text.indexOf("After the player");
    expect(at).toBe(place + "First words. Second words.".length);
    expect(now(after)).toEqual({ start: at, end: at + "After the player".length });
    expect((await json(`/items/${id}`, cookie, Item)).readingOffset).toBe(at);

    const inside = await highlight(cookie, id, "Second words");
    expect(inside.time).toEqual({ start: 5, end: 9.6 });
  });

  it("7: stays when the content is written again without it", async () => {
    const { id: userId, cookie } = await createUser();
    const html = page(recording("kept"));
    const id = await save(cookie, html);
    await drainQueue(speaking({ [audioAt("kept")]: "Kept words." }));
    const library = new Library(env.DB, userId);
    expect(await library.restartCapture(id)).toBe(true);
    await env.SNAPSHOTS.put(`incoming/${userId}/${id}.html`, html);
    queued.push({ stage: "snapshot", userId, itemId: id });
    // Nothing is fetched or transcribed again.
    await drainQueue();
    expect(contentText((await contentOf(id, cookie)).blocks)).toContain("Kept words.");
    expect(gateway.callsFor("transcribe")).toHaveLength(1);
    expect(await bodyOf(id, cookie)).toEqual([
      { src: audioAt("kept"), status: "done", error: null },
    ]);
  });

  it("two that arrive at once are both kept", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, page(recording("left") + para("Between.") + recording("right")));
    await drainQueue(speaking({}));
    const library = new Library(env.DB, userId);
    const said = (text: string): Block[] => [
      { type: "paragraph", content: [{ text }], time: { start: 0, end: 1 } },
    ];
    const content = await library.getContent(id);
    if (!content) throw new Error("no content");
    await Promise.all([
      library.recordTranscript(id, audioAt("left"), said("Said on the left.")),
      library.recordTranscript(id, audioAt("right"), said("Said on the right.")),
      library.recordContent(id, {
        ...content,
        trace: null,
        title: "A walk",
        author: null,
        language: "en",
      }),
    ]);
    const text = contentText((await contentOf(id, cookie)).blocks);
    expect(text).toContain("Said on the left.");
    expect(text).toContain("Said on the right.");
  });

  it("8: another member can neither ask for it nor read it", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const id = await save(alice.cookie, page(recording("hers")));
    await spent(alice.id, 0.85);
    await drainQueue();
    expect((await ask(id, bob.cookie, audioAt("hers"))).status).toBe(404);
    expect((await call(`/items/${id}/media`, { cookie: bob.cookie })).status).toBe(404);
    expect(queued).toEqual([]);
    // A message that names her item under his account does nothing.
    queued.push({
      stage: "media",
      userId: bob.id,
      itemId: id,
      src: audioAt("hers"),
      requested: true,
    });
    const asked: string[] = [];
    await drainQueue(speaking({}, asked));
    expect(asked).toEqual([]);
    expect((await bodyOf(id, alice.cookie))[0]?.status).toBe("none");
    // An address that is not in the item is no block of hers either.
    expect((await ask(id, alice.cookie, audioAt("another"))).status).toBe(404);
  });

  it("waits while transcripts are switched off, and the summary does not wait with it", async () => {
    const { id: userId, cookie } = await createUser();
    const says = { [audioAt("off")]: "Said once it is on." };
    let id = "";
    await withPortalSetting(switchKey("transcripts"), "0", async () => {
      id = await save(cookie, page(recording("off")));
      const asked: string[] = [];
      const outcomes = await drainQueue(speaking(says, asked));
      expect(outcomes.find((o) => o.body.stage === "media")?.result).toBe("ack");
      expect(asked).toEqual([]);
      expect((await bodyOf(id, cookie))[0]?.status).toBe("pending");
      expect(gateway.callsFor("summarise")).toHaveLength(1);
      // Never counted, so never given up.
      for (let i = 0; i < MAX_ATTEMPTS + 1; i++) {
        await stall(userId);
        await sweep(id);
        await drainQueue(speaking(says));
      }
      expect((await bodyOf(id, cookie))[0]?.status).toBe("pending");
    });
    await stall(userId);
    await sweep(id);
    await drainQueue(speaking(says));
    expect((await bodyOf(id, cookie))[0]?.status).toBe("done");
    expect(JSON.stringify(gateway.callsFor("summarise").at(-1)?.body)).toContain("once it is on");
  });
});

describe("what a body plays", () => {
  const audio = (src: string, more: object = {}): Block => ({ type: "audio", src, ...more });
  const said: Block[] = [{ type: "paragraph", content: [{ text: "Said." }] }];

  it("is found and keeps its transcript inside lists and quotes", () => {
    const old: Block[] = [{ type: "quote", blocks: [audio("https://a/1", { transcript: said })] }];
    const fresh: Block[] = [
      { type: "list", ordered: false, items: [[audio("https://a/1")], [audio("https://a/2")]] },
    ];
    expect(mediaOf(keepTranscripts(fresh, old)).map((b) => b.transcript)).toEqual([
      said,
      undefined,
    ]);
  });

  it("can have a transcript unless it is silent, a playlist or on Vimeo", () => {
    const can = (block: object, doNotProcess = false) =>
      canHaveTranscript({ type: "video", src: "https://a/1.mp4", ...block } as never, doNotProcess);
    expect(can({})).toBe(true);
    expect(can({}, true)).toBe(false);
    expect(can({ captions: [{ src: "https://a/1.vtt" }] }, true)).toBe(true);
    expect(can({ loop: true })).toBe(false);
    expect(can({ src: "https://a/1.m3u8?x=1" })).toBe(false);
    expect(can({ src: "https://vimeo.com/1" })).toBe(false);
    expect(can({ src: YOUTUBE })).toBe(true);
  });
});
