/**
 * What a change of the contract needs before it has work to do on the member's own library
 * (`door.test.ts`, which makes each in a store and in the database, and the load rig, which
 * measures each in a small library and in a large one).
 */
import { env } from "cloudflare:test";
import { samplePaper } from "../../../packages/extractor/test/make-pdf";
import { useFeeds } from "../src/made-feeds";
import type { StageDeps } from "../src/pipeline";
import { StandInFeeds } from "./feeds";
import { call, drainQueue, noFetch, resetModels, settleBackground } from "./helpers";
import { article } from "./intelligence";
import { CANARY, type Library as Seeded } from "./isolation-seed";

const YOUTUBE = "https://www.youtube.com/watch?v=q1Talk";
const RECORDING = "https://cdn.example/a-walk.mp3";
/** A picture of one pixel, as a client sends the one it drew. */
const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const OPML = `<?xml version="1.0" encoding="UTF-8"?><opml version="1.0"><head><title>A list</title></head>
<body><outline text="Field notes" type="rss" xmlUrl="https://fieldnotes.example.org/feed/"/></body></opml>`;

/**
 * What a change needs before it has work to do on the member's own library, where the seeded
 * library gives it none: a thing made ready first (which may take the place of the seeded one in
 * the address), and what is sent where the body shared with the isolation test names nothing of
 * the member's own.
 */
export interface AtWork {
  ready?: (alice: { id: string; cookie: string }, library: Seeded) => Promise<Partial<Seeded>>;
  body?: (library: Seeded) => unknown;
  text?: string | Uint8Array;
  query?: string;
  headers?: Record<string, string>;
  /** Before the change is made a second time, in the database. */
  again?: () => void | Promise<void>;
  /** When both are made. */
  after?: () => void | Promise<void>;
}
const inDeleted: AtWork["ready"] = async (alice, library) => {
  await call(`/items/${library.item}`, { method: "DELETE", cookie: alice.cookie });
  return {};
};
/** The seeded item as a video on YouTube. */
const aVideo: AtWork["ready"] = async (alice, library) => {
  await env.DB.prepare("UPDATE items SET type = 'video', url = ? WHERE user_id = ? AND id = ?")
    .bind(YOUTUBE, alice.id, library.item)
    .run();
  return {};
};
/** An item of the member's with a recording in its body. */
const withRecording: AtWork["ready"] = async (alice) => {
  const html = `<!doctype html><html lang="en"><head><title>A walk</title></head><body><article><h1>A walk</h1>
    ${"<p>This paragraph has words enough to be read as a part of an ordinary article.</p>".repeat(3)}
    <audio controls src="${RECORDING}"></audio>
    ${"<p>And this one follows the player, with words enough of its own to be kept.</p>".repeat(3)}</article></body></html>`;
  const saved = await call("/items", {
    method: "POST",
    cookie: alice.cookie,
    body: JSON.stringify({ url: `https://walks.example/${alice.id}`, html }),
  });
  const { id } = (await saved.json()) as { id: string };
  await drainQueue(PAGES);
  await settleBackground();
  return { item: id };
};
const LISTING = "https://quiet.example.com/writing";
/** A page with a list and no feed, and a model that writes the recipe to read it. */
const aListing = () => {
  const feeds = new StandInFeeds();
  feeds.pages[LISTING] = `<!doctype html><html><head><title>Writing</title></head><body><ul>
<li class="post"><a href="/a">First essay</a><time>December 3, 2026</time></li>
<li class="post"><a href="/b">Second essay</a></li></ul></body></html>`;
  useFeeds(feeds);
  const gateway = resetModels();
  const runner = gateway.runner;
  gateway.runner = async (model, body, workload, route) =>
    workload === "recipe"
      ? {
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  entry: "li.post",
                  link: "a",
                  title: null,
                  date: "time",
                  summary: null,
                }),
              },
            },
          ],
          usage: { prompt_tokens: 3000, completion_tokens: 60 },
        }
      : runner(model, body, workload, route);
};
const PAPER = samplePaper();
/**
 * The stand-in for the Librarian's model, asked for when it is used: each test file sets one up
 * anew, and this module is kept from one file to the next, so what it imports at its start can be
 * the one of an earlier file, which nothing asks any more.
 */
const model = () => import("./agent");
export const AT_WORK: Record<string, AtWork> = {
  // A question whose run fails is an error, so the model has an answer to give.
  webmcpAsk: {
    ready: async () => {
      (await model()).answersPlainly();
      return {};
    },
    again: async () => (await model()).answersPlainly(),
    after: async () => (await model()).faux.setResponses([]),
  },
  makeSource: {
    ready: async () => {
      aListing();
      return {};
    },
    body: () => ({ kind: "feed", settings: { address: LISTING } }),
    again: aListing,
    after: () => {
      useFeeds(new StandInFeeds());
      resetModels();
    },
  },
  updateFolder: {
    ready: async (alice, library) => {
      await env.DB.prepare("UPDATE sources SET folder = 'Blogs' WHERE user_id = ? AND id = ?")
        .bind(alice.id, library.source)
        .run();
      return {};
    },
    body: () => ({ folder: "Blogs", name: "Reading" }),
  },
  deleteItem: { ready: inDeleted },
  restoreItem: { ready: inDeleted },
  emptyDeleted: { ready: inDeleted },
  restoreCollection: {
    ready: async (alice, library) => {
      await call(`/collections/${library.collection}`, { method: "DELETE", cookie: alice.cookie });
      return {};
    },
  },
  savePlace: {
    ready: withRecording,
    body: () => ({ src: RECORDING, at: 300, duration: 1200 }),
  },
  requestBlockTranscript: { ready: withRecording, body: () => ({ src: RECORDING }) },
  requestTranscript: { ready: aVideo },
  requestVisualPass: { ready: aVideo },
  createCapture: {
    body: () => ({
      kind: "image",
      source: "https://example.com/picture.png",
      image: { mediaType: "image/png", data: PIXEL },
    }),
  },
  describeCapture: {
    ready: async (alice, library) => {
      await env.DB.prepare(
        "UPDATE highlights SET kind = 'image', source = 'https://example.com/picture.png', description = NULL, description_status = 'failed' WHERE user_id = ? AND id = ?",
      )
        .bind(alice.id, library.highlight)
        .run();
      return {};
    },
  },
  actOnCard: {
    ready: async (alice, library) => {
      await env.DB.prepare(
        "UPDATE cards SET kind = 'recommendation', data = ? WHERE user_id = ? AND id = ?",
      )
        .bind(JSON.stringify({ itemId: library.item }), alice.id, library.card)
        .run();
      return {};
    },
    body: () => ({ action: "read" }),
  },
  saveChatAnswer: {
    ready: async (alice, library) => {
      await env.DB.prepare("UPDATE chat_messages SET body = ? WHERE user_id = ? AND id = ?")
        .bind(`What is kept is found again [item:${library.item}].`, alice.id, library.chat)
        .run();
      return {};
    },
  },
  subscribe: {
    body: () => ({ kind: "feed", settings: { address: "https://fieldnotes.example.org/feed/" } }),
  },
  upload: {
    query: "?name=paper.pdf",
    text: PAPER,
    headers: { "Content-Type": "application/pdf", "Content-Length": String(PAPER.byteLength) },
  },
  importSources: { query: "?kind=feed", text: OPML, headers: { "Content-Type": "text/x-opml" } },
};

/** A stage that reads a page is given one, and a file it asks for is gone. */
export const PAGES: StageDeps = {
  ...noFetch,
  fetchPage: async () =>
    article("A page for a stage", [`${CANARY} is read by a stage. `.repeat(30), "Second part."]),
  fetchFile: async () => new Response("gone", { status: 404 }),
};
