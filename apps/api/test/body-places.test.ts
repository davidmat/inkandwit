/**
 * Moments of videos in an item's body, and the places kept in long ones (docs/mixed-media.md,
 * step 3). The numbers in the tests' names are that step's acceptance criteria.
 */
import { env } from "cloudflare:test";
import {
  ChangePage,
  type ExportPlan,
  HighlightCreated,
  Item,
  ItemContent,
  ItemHighlights,
  MAX_MEDIA_PLACES,
  type MediaPlace,
  SaveResponse,
  withPlace,
} from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { Library } from "../src/library";
import { call, createUser, drainQueue, queued, resetModels } from "./helpers";
import { clearQueue } from "./intelligence";
import type { FakeGateway } from "./models";
import { unzip } from "./unzip";

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});

const YOUTUBE = "https://www.youtube.com/watch?v=q1Talk";
const FILE = "https://cdn.example/drum.mp4";
const HOUR = 3600;
const audioAt = (name: string) => `https://cdn.example/${name}.mp3`;
const recording = (name: string) => `<audio controls src="${audioAt(name)}"></audio>`;
const para = (words: string) =>
  `<p>${words} This paragraph has words enough to be read as a part of an ordinary article.</p>`;
const page = (body: string) =>
  `<!doctype html><html lang="en"><head><title>A walk</title></head><body><article><h1>A walk</h1>
   ${para("Before the player.")}${body}${para("After the player.")}${para("The end of it.")}</article></body></html>`;

let saves = 0;
/** An item with this body. Nothing makes its transcripts: no file here answers. */
async function save(cookie: string, body: string): Promise<string> {
  const response = await call("/items", {
    method: "POST",
    cookie,
    body: JSON.stringify({ url: `https://moments.example/${++saves}`, html: page(body) }),
  });
  const { id } = SaveResponse.parse(await response.json());
  await drainQueue();
  return id;
}

const json = async <T>(path: string, cookie: string, parse: { parse(v: unknown): T }) =>
  parse.parse(await (await call(path, { cookie })).json());
const capture = (cookie: string, id: string, body: unknown) =>
  call(`/items/${id}/captures`, { method: "POST", cookie, body: JSON.stringify(body) });
const place = (cookie: string, id: string, body: unknown, age = 0) =>
  call(`/items/${id}/media/place`, {
    method: "PUT",
    cookie,
    headers: { "Change-Age": String(age) },
    body: JSON.stringify(body),
  });
/** The places without when each was noted. */
const placed = (item: Item) => item.mediaPlaces.map(({ src, at }) => ({ src, at }));
const placesOf = async (cookie: string, id: string) =>
  placed(await json(`/items/${id}`, cookie, Item));
const usageOf = async (userId: string, workload: string) =>
  (
    await env.DB.prepare("SELECT priority FROM usage WHERE user_id = ? AND workload = ?")
      .bind(userId, workload)
      .all<{ priority: string }>()
  ).results.map((row) => row.priority);

describe("a moment of a video in the body", () => {
  it("1: names the video and its second, and keeps the words its transcript says around it", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, `<video src="${FILE}"></video>`);
    const said = (start: number, text: string) => ({
      type: "paragraph" as const,
      content: [{ text }],
      time: { start, end: start + 9 },
    });
    await new Library(env.DB, userId).recordTranscript(id, FILE, [
      said(0, "This is the drum."),
      said(60, "Every sheet touches it once."),
    ]);
    const made = await capture(cookie, id, { kind: "video_moment", src: FILE, at: 65.04 });
    expect(made.status).toBe(201);
    const { highlight } = HighlightCreated.parse(await made.json());
    expect(highlight).toMatchObject({
      kind: "video_moment",
      quote: "Every sheet touches it once.",
      time: { start: 60, end: 69 },
      capture: { source: FILE, at: 65, mediaType: null },
    });
    // Its other devices read the same from the change log.
    const { changes } = await json("/changes?cursor=0&limit=500", cookie, ChangePage);
    expect(changes.find((change) => change.id === highlight.id)?.fields).toMatchObject({
      capture: { source: FILE, at: 65 },
    });
  });

  it("1: keeps its second alone without a transcript, and never a picture", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, `<video src="${FILE}"></video>${recording("walk")}`);
    const image = { mediaType: "image/png", data: "iVBORw0KGgo=" };
    const made = await capture(cookie, id, { kind: "video_moment", src: FILE, at: 5, image });
    const { highlight } = HighlightCreated.parse(await made.json());
    expect(highlight).toMatchObject({ quote: "", time: null, capture: { mediaType: null } });
    expect((await env.SNAPSHOTS.list({ prefix: `captures/${userId}/` })).objects).toEqual([]);
    // A video the text does not hold, and a recording, which has a transcript to highlight.
    for (const src of ["https://cdn.example/other.mp4", audioAt("walk")])
      expect((await capture(cookie, id, { kind: "video_moment", src, at: 5 })).status).toBe(404);
    // Without a video named, an article still has no moments.
    expect((await capture(cookie, id, { kind: "video_moment", at: 5 })).status).toBe(409);
  });

  it("1: of an item that is a video itself is of the video named, not of its own", async () => {
    const { id: userId, cookie } = await createUser();
    const library = new Library(env.DB, userId);
    const item = await library.createItem("https://www.youtube.com/watch?v=itsOwn1");
    await library.recordContent(item.id, {
      blocks: [
        {
          type: "paragraph",
          content: [{ text: "Its own words." }],
          time: { start: 0, end: 9 },
        },
        { type: "quote", blocks: [{ type: "video", src: YOUTUBE }] },
      ],
      extractor: { name: "test", version: "1" },
      quality: 1,
      trace: [],
      title: "A talk",
      author: null,
      language: "en",
      type: "video",
    });
    await capture(cookie, item.id, { kind: "video_moment", src: YOUTUBE, at: 5 });
    await drainQueue();
    const { highlights } = await json(`/items/${item.id}/highlights`, cookie, ItemHighlights);
    expect(highlights[0]).toMatchObject({ quote: "", capture: { source: YOUTUBE } });
    const watched = gateway.callsFor("watch").map((asked) => JSON.stringify(asked.body));
    expect(watched).toHaveLength(1);
    expect(watched[0]).toContain(YOUTUBE);
    expect(watched[0]).not.toContain("itsOwn1");
  });

  it("2: of a YouTube video is described by the watch workload, booked; one of a file is not", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(
      cookie,
      `<iframe src="https://www.youtube.com/embed/q1Talk"></iframe>${para("Between them.")}<video src="${FILE}"></video>`,
    );
    // Its transcript was made with the item.
    expect(await usageOf(userId, "watch")).toEqual(["optional"]);
    const asked = gateway.callsFor("watch").length;
    await capture(cookie, id, { kind: "video_moment", src: YOUTUBE, at: 20 });
    await drainQueue();
    const [watch, ...more] = gateway.callsFor("watch").slice(asked);
    expect(more).toEqual([]);
    expect(JSON.stringify(watch?.body)).toContain(YOUTUBE);
    expect(JSON.stringify(watch?.body)).toContain('"startOffset":"15s"');
    expect(await usageOf(userId, "watch")).toEqual(["optional", "standard"]);

    await new Library(env.DB, userId).recordTranscript(id, FILE, [
      { type: "paragraph", content: [{ text: "Mind the bog." }], time: { start: 0, end: 9 } },
    ]);
    await capture(cookie, id, { kind: "video_moment", src: FILE, at: 5 });
    await drainQueue();
    expect(gateway.callsFor("watch")).toHaveLength(asked + 1);
    expect(gateway.callsFor("describe")).toEqual([]);
    const { highlights } = await json(`/items/${id}/highlights`, cookie, ItemHighlights);
    const of = (src: string) => highlights.find((h) => h.capture?.source === src);
    expect(of(YOUTUBE)).toMatchObject({
      quote: expect.stringContaining("retried without losing"),
      capture: { description: gateway.moment, descriptionStatus: "done" },
    });
    expect(of(FILE)).toMatchObject({
      quote: "Mind the bog.",
      capture: { description: null, descriptionStatus: "skipped" },
    });
  });

  it("2: of an item marked do not process is described by nothing", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, `<video src="${FILE}"></video>`);
    await call(`/items/${id}`, {
      method: "PATCH",
      cookie,
      body: JSON.stringify({ doNotProcess: true }),
    });
    const calls = gateway.calls.length;
    await capture(cookie, id, { kind: "video_moment", src: FILE, at: 5 });
    expect(queued).toEqual([]);
    expect(gateway.calls).toHaveLength(calls);
  });
});

describe("the place in what a body plays", () => {
  it("4: is kept for ten minutes or more, is in the item and its change row, and moves nothing else", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, recording("long") + para("Between.") + recording("short"));
    const before = await json(`/items/${id}`, cookie, Item);
    expect(before.mediaPlaces).toEqual([]);
    const saved = await place(cookie, id, { src: audioAt("long"), at: 754.52, duration: HOUR });
    expect(saved.status).toBe(200);
    expect(placed(Item.parse(await saved.json()))).toEqual([{ src: audioAt("long"), at: 754.5 }]);
    const now = await json(`/items/${id}`, cookie, Item);
    expect(placed(now)).toEqual([{ src: audioAt("long"), at: 754.5 }]);
    for (const field of ["progress", "readingFraction", "mediaPosition", "shelf"] as const)
      expect(now[field], field).toEqual(before[field]);
    const { changes } = await json("/changes?cursor=0&limit=500", cookie, ChangePage);
    expect(
      changes.filter((change) => change.id === id && change.fields?.mediaPlaces).at(-1)?.fields,
    ).toMatchObject({ mediaPlaces: now.mediaPlaces });

    // One of nine minutes keeps none, and neither does one whose length nobody knows.
    const short = { src: audioAt("short"), at: 60 };
    expect((await place(cookie, id, { ...short, duration: 599 })).status).toBe(409);
    expect((await place(cookie, id, short)).status).toBe(409);
    expect((await place(cookie, id, { src: audioAt("other"), at: 1, duration: HOUR })).status).toBe(
      404,
    );
    expect((await place(cookie, id, { src: audioAt("long"), at: -1 })).status).toBe(400);
    // One that was kept on a phone and comes late does not undo it (decision 1106).
    const late = await place(cookie, id, { src: audioAt("long"), at: 9, duration: HOUR }, 60_000);
    expect(placed(Item.parse(await late.json()))).toEqual(placed(now));
    // Played to its end, it starts over.
    await place(cookie, id, { src: audioAt("long"), at: 0, duration: HOUR });
    const over = [{ src: audioAt("long"), at: 0 }];
    expect(await placesOf(cookie, id)).toEqual(over);
    // An older place that comes late does not undo that either.
    await place(cookie, id, { src: audioAt("long"), at: 9, duration: HOUR }, 60_000);
    expect(await placesOf(cookie, id)).toEqual(over);
  });

  it("4: is known to be long by the block, and two saved at once are both kept", async () => {
    const { id: userId, cookie } = await createUser();
    const library = new Library(env.DB, userId);
    const item = await library.createItem("https://moments.example/two");
    await library.recordContent(item.id, {
      blocks: [
        { type: "audio", src: audioAt("left"), duration: 600 },
        { type: "video", src: YOUTUBE, duration: HOUR },
      ],
      extractor: { name: "test", version: "1" },
      quality: 1,
      trace: [],
      title: "Two",
      author: null,
      language: "en",
    });
    const answers = await Promise.all([
      place(cookie, item.id, { src: audioAt("left"), at: 100 }),
      place(cookie, item.id, { src: YOUTUBE, at: 200 }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    const kept = await placesOf(cookie, item.id);
    expect(kept).toHaveLength(2);
    expect(kept).toEqual(
      expect.arrayContaining([
        { src: audioAt("left"), at: 100 },
        { src: YOUTUBE, at: 200 },
      ]),
    );
  });

  it("5: is one of twenty at most, and the one set longest ago goes first", async () => {
    let places: MediaPlace[] = [];
    for (let i = 0; i < MAX_MEDIA_PLACES; i++) places = withPlace(places, { src: `${i}`, at: 1 });
    // Set again, the oldest is the newest.
    places = withPlace(places, { src: "0", at: 2 });
    places = withPlace(places, { src: "new", at: 1 });
    expect(places).toHaveLength(20);
    expect(places.map((p) => p.src)).not.toContain("1");
    expect(places.slice(-2)).toEqual([
      { src: "0", at: 2 },
      { src: "new", at: 1 },
    ]);
    // One played to its end makes room before a place somebody is still at.
    const ended = withPlace(places, { src: "5", at: 0, setAt: 1 });
    expect(ended).toHaveLength(20);
    const more = withPlace(ended, { src: "newer", at: 1 }).map((p) => p.src);
    expect(more).toEqual([...places.map((p) => p.src).filter((src) => src !== "5"), "newer"]);

    const { id: userId, cookie } = await createUser();
    const names = Array.from({ length: 21 }, (_, i) => `part-${i}`);
    const library = new Library(env.DB, userId);
    const item = await library.createItem("https://moments.example/many");
    await library.recordContent(item.id, {
      blocks: names.map((name) => ({ type: "audio", src: audioAt(name), duration: HOUR })),
      extractor: { name: "test", version: "1" },
      quality: 1,
      trace: [],
      title: "Many",
      author: null,
      language: "en",
    });
    for (const name of names) await place(cookie, item.id, { src: audioAt(name), at: 60 });
    expect((await placesOf(cookie, item.id)).map((p) => p.src)).toEqual(
      names.slice(1).map(audioAt),
    );
  });

  it("5: goes when the content is written again without its address, and stays with it", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, recording("stays") + para("Between.") + recording("goes"));
    for (const name of ["stays", "goes"])
      await place(cookie, id, { src: audioAt(name), at: 90, duration: HOUR });
    // The page is read again, and holds one of them.
    const library = new Library(env.DB, userId);
    expect(await library.restartCapture(id)).toBe(true);
    await env.SNAPSHOTS.put(`incoming/${userId}/${id}.html`, page(recording("stays")));
    queued.push({ stage: "snapshot", userId, itemId: id });
    await drainQueue();
    const { blocks } = await json(`/items/${id}/content`, cookie, ItemContent);
    expect(JSON.stringify(blocks)).not.toContain(audioAt("goes"));
    expect(await placesOf(cookie, id)).toEqual([{ src: audioAt("stays"), at: 90 }]);
    // A transcript that arrives writes the content too, and takes no place.
    await library.recordTranscript(id, audioAt("stays"), [
      { type: "paragraph", content: [{ text: "Said." }], time: { start: 0, end: 9 } },
    ]);
    expect(await placesOf(cookie, id)).toEqual([{ src: audioAt("stays"), at: 90 }]);
  });

  it("7: another member can neither read nor set it, and it is in the member's export", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const id = await save(alice.cookie, `${recording("hers")}<video src="${FILE}"></video>`);
    const hers = { src: audioAt("hers"), at: 90, duration: HOUR };
    await place(alice.cookie, id, hers);
    expect((await place(bob.cookie, id, { ...hers, at: 5 })).status).toBe(404);
    expect((await call(`/items/${id}`, { cookie: bob.cookie })).status).toBe(404);
    expect((await capture(bob.cookie, id, { kind: "video_moment", src: FILE, at: 5 })).status).toBe(
      404,
    );
    expect(await placesOf(alice.cookie, id)).toEqual([{ src: hers.src, at: 90 }]);

    const plan = (await (
      await call("/membership/export", { cookie: alice.cookie })
    ).json()) as ExportPlan;
    const data = plan.parts.find((part) => part.kind === "data");
    const archive = await call(
      `/membership/export/archive?part=${encodeURIComponent(data?.id ?? "")}`,
      { cookie: alice.cookie },
    );
    const items = (await unzip(await archive.arrayBuffer())).get("data/items.json");
    expect(JSON.parse(new TextDecoder().decode(items))).toMatchObject([
      { id, media_places: [{ src: hers.src, at: 90 }] },
    ]);
  });
});
