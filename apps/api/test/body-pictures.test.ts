/**
 * What the figures in an item's body show (docs/mixed-media.md, step 5). The numbers in the tests'
 * names are that step's acceptance criteria.
 */
import { env } from "cloudflare:test";
import { contentText, describedText, describe as describeSpan } from "@library/reader/text";
import {
  type Block,
  type ExportPlan,
  type Highlight,
  type ImageBlock,
  Item,
  ItemContent,
  ItemHighlights,
  MAX_CAPTURE_BYTES,
  SaveResponse,
  SearchResponse,
} from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { makeEpub } from "../../../packages/extractor/test/make-epub";
import { AssistantService } from "../src/assistant-service";
import { isFigure, keepDescriptions, picturesOf } from "../src/body-media";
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
} from "./helpers";
import { clearQueue } from "./intelligence";
import type { FakeGateway } from "./models";
import { unzip } from "./unzip";

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  gateway.description = "A line falls from ninety to twelve, labelled ptarmigan.";
  clearQueue();
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const at = (name: string) => `https://cdn.example/${name}.png`;
const figure = (name: string, caption = `Figure ${name}`, alt = "") =>
  `<figure><img src="${at(name)}" alt="${alt}"><figcaption>${caption}</figcaption></figure>`;
const drawing = `<figure><svg width="300" height="200" viewBox="0 0 300 200"><rect width="50" height="90"/>
  <rect x="80" width="50" height="40"/><text x="5" y="20">Snow depth</text></svg><figcaption>Figure S</figcaption></figure>`;
const para = (words: string) =>
  `<p>${words} This paragraph has words enough to be read as a part of an ordinary article.</p>`;
const page = (body: string) =>
  `<!doctype html><html lang="en"><head><title>A count</title></head><body><article><h1>A count</h1>
   ${para("Before the figure.")}${body}${para("After the figure.")}${para("The end of it.")}</article></body></html>`;

let saves = 0;
async function save(cookie: string, html: string): Promise<string> {
  const response = await call("/items", {
    method: "POST",
    cookie,
    body: JSON.stringify({ url: `https://counts.example/${++saves}`, html }),
  });
  return SaveResponse.parse(await response.json()).id;
}

const png = () => new Response(PNG, { headers: { "Content-Type": "image/png" } });
/** Sites that give every picture, or this answer; what was asked for is in `asked`. */
const giving = (asked: string[] = [], answer: (url: string) => Response = png): StageDeps => ({
  ...noFetch,
  fetchFile: async (url) => {
    asked.push(url);
    return answer(url);
  },
});

const json = async <T>(path: string, cookie: string, parse: { parse(v: unknown): T }) =>
  parse.parse(await (await call(path, { cookie })).json());
const contentOf = (id: string, cookie: string) => json(`/items/${id}/content`, cookie, ItemContent);
const shown = async (id: string, cookie: string) =>
  picturesOf((await contentOf(id, cookie)).blocks).map((block) => block.description);
const itemOf = (id: string, cookie: string) => json(`/items/${id}`, cookie, Item);

const usageOf = async (userId: string) =>
  (
    await env.DB.prepare(
      "SELECT priority FROM usage WHERE user_id = ? AND workload = 'describe' ORDER BY created_at",
    )
      .bind(userId)
      .all<{ priority: string }>()
  ).results.map((row) => row.priority);

const jobsOf = async (id: string) =>
  (
    await env.DB.prepare(
      "SELECT status FROM jobs WHERE item_id = ? AND stage = 'visual' AND target_id <> ''",
    )
      .bind(id)
      .all<{ status: string }>()
  ).results.map((row) => row.status);

/** Every file kept for this account, whatever its kind. */
async function filesOf(userId: string): Promise<string[]> {
  const keys: string[] = [];
  for (let cursor: string | undefined; ; ) {
    const list = await env.SNAPSHOTS.list(cursor ? { cursor } : {});
    keys.push(...list.objects.map((o) => o.key).filter((key) => key.includes(userId)));
    if (!list.truncated) return keys;
    cursor = list.cursor;
  }
}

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

/** Has this item's jobs stall and queues them again; other tests' stages stall too. */
async function sweep(userId: string, id: string) {
  await env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE user_id = ?")
    .bind(Date.now() - STALLED_AFTER_MS - 1000, userId)
    .run();
  await recoverStalledJobs(testEnv);
  const mine = queued.filter((message) => "itemId" in message && message.itemId === id);
  queued.length = 0;
  queued.push(...mine);
}

const move = (id: string, cookie: string, shelf: string) =>
  call(`/items/${id}/shelf`, { method: "PUT", cookie, body: JSON.stringify({ shelf }) });

describe("what a figure in the body shows", () => {
  it("1, 7, 8: is described before the summary, which knows it, and search finds it by those words", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, page(figure("3", "Figure 3", "a chart")));
    const asked: string[] = [];
    const outcomes = await drainQueue(giving(asked));
    expect(asked).toEqual([at("3")]);
    expect(await shown(id, cookie)).toEqual([gateway.description]);
    expect(outcomes.map((o) => o.body.stage)).toEqual(["snapshot", "extract", "picture", "enrich"]);

    // The picture, its caption, its alt text and the item's title went to the model.
    const [asking, ...more] = gateway.callsFor("describe");
    expect(more).toEqual([]);
    const sent = JSON.stringify(asking?.body);
    expect(sent).toContain(btoa(String.fromCharCode(...PNG)));
    for (const words of ["Figure 3", "a chart", "A count"]) expect(sent).toContain(words);
    // It is a figure of the page, which nobody captured (#546).
    expect(sent).toContain("A figure in: A count");
    expect(sent).not.toMatch(/captur/i);

    // One summary, which knows what the picture shows.
    expect(gateway.callsFor("summarise")).toHaveLength(1);
    expect(JSON.stringify(gateway.callsFor("summarise")[0]?.body)).toContain("ptarmigan");
    const found = await json("/search?q=ptarmigan", cookie, SearchResponse);
    expect(found.results.map((r) => r.itemId)).toEqual([id]);
    // 8: booked to the member, as optional work.
    expect(await usageOf(userId)).toEqual(["optional"]);
  });

  it("2: only figures are described", async () => {
    const { cookie } = await createUser();
    const long =
      "A chart of the number of birds counted on the hill in each winter since the war ended";
    const id = await save(
      cookie,
      page(
        `<img src="${at("bare")}" alt="A hill">${para("Between.")}${figure("told", "Figure 1", long)}${para("Between.")}${figure("worth", "Figure 2")}`,
      ),
    );
    const asked: string[] = [];
    await drainQueue(giving(asked));
    expect(asked).toEqual([at("worth")]);
    expect(await shown(id, cookie)).toEqual([undefined, undefined, gateway.description]);
  });

  it("3: only the first four are, each address once", async () => {
    const { id: userId, cookie } = await createUser();
    const names = ["1", "1", "2", "3", "4", "5"];
    const id = await save(cookie, page(names.map((n) => figure(n) + para(n)).join("")));
    const asked: string[] = [];
    await drainQueue(giving(asked));
    expect(asked).toEqual(["1", "2", "3", "4"].map(at));
    expect((await shown(id, cookie)).map(Boolean)).toEqual([true, true, true, true, true, false]);
    expect(gateway.callsFor("summarise")).toHaveLength(1);
    expect(await usageOf(userId)).toHaveLength(4);
    // Nor is the fifth when the item comes back to the shelf.
    await move(id, cookie, "done");
    await move(id, cookie, "reading");
    await settleBackground();
    expect(queued).toEqual([]);
  });

  it("3: only on the Reading shelf, and once it is moved there", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, page(figure("shelf")));
    await move(id, cookie, "reference");
    await drainQueue();
    expect(await shown(id, cookie)).toEqual([undefined]);
    expect((await itemOf(id, cookie)).enrichment).toBe("done");
    await move(id, cookie, "reading");
    await settleBackground();
    expect(queued.map((m) => m.stage)).toEqual(["picture"]);
    // Moved away again before the stage ran: nothing is asked for.
    await move(id, cookie, "stacks");
    await drainQueue();
    expect(await jobsOf(id)).toEqual([]);
    await move(id, cookie, "reading");
    await settleBackground();
    await drainQueue(giving());
    expect(await shown(id, cookie)).toEqual([gateway.description]);
    // The summary is written again, and knows it.
    expect(JSON.stringify(gateway.callsFor("summarise").at(-1)?.body)).toContain("ptarmigan");
  });

  it("3: never for an item marked do not process, before or after it was queued", async () => {
    const { cookie } = await createUser();
    const mark = (id: string) =>
      call(`/items/${id}`, {
        method: "PATCH",
        cookie,
        body: JSON.stringify({ doNotProcess: true }),
      });
    const id = await save(cookie, page(figure("private") + para("Between.") + drawing));
    await mark(id);
    await drainQueue();
    expect(await jobsOf(id)).toEqual([]);

    const late = await save(cookie, page(figure("late")));
    await move(late, cookie, "reference");
    await drainQueue();
    gateway.calls.length = 0;
    await move(late, cookie, "reading");
    await settleBackground();
    expect(queued.map((m) => m.stage)).toEqual(["picture"]);
    await mark(late);
    await drainQueue();
    expect(gateway.calls).toEqual([]);
    expect(await shown(late, cookie)).toEqual([undefined]);
  });

  it("3: none from 80% of the allowance, before or after it was queued", async () => {
    const { id: userId, cookie } = await createUser();
    const early = await save(cookie, page(figure("early")));
    // Its site is down once, so the job waits for its next try.
    await drainQueue(giving([], () => new Response("down", { status: 503 })));
    expect(await jobsOf(early)).toEqual(["queued"]);
    await spent(userId, 0.85);
    await sweep(userId, early);
    await drainQueue();
    expect(await jobsOf(early)).toEqual([]);
    expect((await itemOf(early, cookie)).enrichment).toBe("done");

    const id = await save(cookie, page(figure("dear")));
    await drainQueue();
    expect(gateway.callsFor("describe")).toEqual([]);
    expect((await itemOf(id, cookie)).enrichment).toBe("done");
  });

  it("4: a drawing is described from its markup, without a fetch", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, page(drawing));
    await drainQueue(); // `noFetch` throws on any.
    expect(await shown(id, cookie)).toEqual([gateway.description]);
    const sent = JSON.stringify(gateway.callsFor("describe")[0]?.body);
    expect(sent).toContain("<rect");
    expect(sent).toContain("Snow depth");
    expect(sent).not.toMatch(/image_url|"type":"image"/);
  });

  it("4: a book's figure is read from the library, without a fetch", async () => {
    const { cookie } = await createUser();
    const book = makeEpub(
      [
        {
          file: "one.xhtml",
          html: `<h1>One</h1>${para("A chapter.")}<figure><img src="../images/cover.jpg" alt=""/><figcaption>Plate 1</figcaption></figure>`,
        },
      ],
      { title: "Plates", author: "Ann Author", language: "en" },
    );
    const upload = await call("/uploads?name=plates.epub", {
      method: "POST",
      cookie,
      body: book,
      headers: {
        "Content-Type": "application/epub+zip",
        "Content-Length": String(book.byteLength),
      },
    });
    const { id } = SaveResponse.parse(await upload.json());
    const outcomes = await drainQueue();
    expect(outcomes.map((o) => o.body.stage)).toEqual(["snapshot", "extract", "picture", "enrich"]);
    expect(await shown(id, cookie)).toEqual([gateway.description]);
  });

  it("4, 5: a picture too large, of another type or refused gets none, fails nothing and leaves nothing", async () => {
    const { id: userId, cookie } = await createUser();
    const answers: Record<string, () => Response> = {
      [at("large")]: () =>
        new Response(
          new ReadableStream({
            pull: (controller) => controller.enqueue(new Uint8Array(1024 * 1024).fill(1)),
          }),
          { headers: { "Content-Type": "image/png" } },
        ),
      [at("declared")]: () =>
        new Response(PNG, {
          headers: { "Content-Type": "image/png", "Content-Length": String(MAX_CAPTURE_BYTES + 1) },
        }),
      [at("avif")]: () =>
        new Response(new TextEncoder().encode("    ftypavif"), {
          headers: { "Content-Type": "image/avif" },
        }),
      [at("refused")]: () => new Response("no", { status: 403 }),
    };
    const names = ["large", "declared", "avif", "refused"];
    const id = await save(cookie, page(names.map((n) => figure(n) + para(n)).join("")));
    const asked: string[] = [];
    const outcomes = await drainQueue(giving(asked, (url) => (answers[url] as () => Response)()));
    expect(asked).toEqual(names.map(at));
    expect(outcomes.every((o) => o.result === "ack")).toBe(true);
    expect(await jobsOf(id)).toEqual(["done", "done", "done", "done"]);
    expect(await shown(id, cookie)).toEqual([undefined, undefined, undefined, undefined]);
    expect(gateway.callsFor("describe")).toEqual([]);
    expect(await itemOf(id, cookie)).toMatchObject({ status: "ready", enrichment: "done" });
    expect((await filesOf(userId)).filter((key) => !key.startsWith("snapshots/"))).toEqual([]);
  });

  it("5: nothing of it is kept, whether the model answers or not, and the summary comes all the same", async () => {
    const { id: userId, cookie } = await createUser();
    const good = await save(cookie, page(figure("good")));
    await drainQueue(giving());
    expect(await shown(good, cookie)).toEqual([gateway.description]);
    const id = await save(cookie, page(figure("broken")));
    let during: string[] = [];
    await drainQueue(
      {
        ...giving(),
        runner: () => async (model, body, workload) => {
          if (workload !== "describe") return gateway.runner(model, body, workload);
          during = await filesOf(userId);
          throw new Error("the image model is down");
        },
      },
      MAX_ATTEMPTS,
    );
    expect(await jobsOf(id)).toEqual(["failed"]);
    expect(await itemOf(id, cookie)).toMatchObject({ status: "ready", enrichment: "done" });
    for (const files of [during, await filesOf(userId)])
      expect(files.map((key) => key.split("/")[0])).toEqual(["snapshots", "snapshots"]);
  });

  it("6: no highlight and no reading place moves when it arrives", async () => {
    const { cookie } = await createUser();
    const id = await save(cookie, page(figure("place")));
    await move(id, cookie, "reference");
    await drainQueue();
    const text = contentText((await contentOf(id, cookie)).blocks);
    const quote = "After the figure";
    const start = text.indexOf(quote);
    const made = await call(`/items/${id}/highlights`, {
      method: "POST",
      cookie,
      body: JSON.stringify(describeSpan(text, { start, end: start + quote.length })),
    });
    const { highlight } = (await made.json()) as { highlight: Highlight };
    await call(`/items/${id}/progress`, {
      method: "PUT",
      cookie,
      body: JSON.stringify({ offset: start, fraction: 0.5 }),
    });
    await move(id, cookie, "reading");
    await settleBackground();
    await drainQueue(giving());

    const { blocks } = await contentOf(id, cookie);
    expect(picturesOf(blocks)[0]?.description).toBe(gateway.description);
    expect(contentText(blocks)).toBe(text);
    const { highlights } = await json(`/items/${id}/highlights`, cookie, ItemHighlights);
    expect(highlights.map((h) => [h.id, h.position])).toEqual([[highlight.id, highlight.position]]);
    expect((await itemOf(id, cookie)).readingOffset).toBe(start);
  });

  it("6: a page read again keeps it, in the search entry too, without another call", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, page(figure("kept")));
    await drainQueue(giving());
    expect(await new Library(env.DB, userId).restartCapture(id)).toBe(true);
    await env.SNAPSHOTS.put(
      `incoming/${userId}/${id}.html`,
      page(para("A new opening.") + figure("kept", "Figure K, corrected")),
    );
    queued.push({ stage: "snapshot", userId, itemId: id });
    await drainQueue();
    const { blocks } = await contentOf(id, cookie);
    expect(contentText(blocks)).toContain("Figure K, corrected");
    expect(await shown(id, cookie)).toEqual([gateway.description]);
    expect(gateway.callsFor("describe")).toHaveLength(1);
    const found = await json("/search?q=ptarmigan", cookie, SearchResponse);
    expect(found.results.map((r) => r.itemId)).toEqual([id]);
  });

  it("6: two that arrive at once, beside a new extraction, are both kept", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, page(figure("l") + para("Between.") + figure("r")));
    await move(id, cookie, "reference");
    await drainQueue();
    const library = new Library(env.DB, userId);
    const content = await library.getContent(id);
    if (!content) throw new Error("no content");
    await Promise.all([
      library.recordDescription(id, at("l"), "l", "Left."),
      library.recordDescription(id, at("r"), "r", "Right."),
      library.recordContent(id, {
        ...content,
        trace: null,
        title: "A count",
        author: null,
        language: "en",
      }),
    ]);
    expect(await shown(id, cookie)).toEqual(["Left.", "Right."]);
  });

  it("7, 8: read_item and the export carry it, and another member reads it nowhere", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const id = await save(alice.cookie, page(figure("hers")));
    await drainQueue(giving());
    const service = new AssistantService(
      { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext,
      testEnv,
    );
    expect(await service.readItem(alice.id, { itemId: id })).toMatchObject({
      text: expect.stringContaining(`Figure hers\n[Picture: ${gateway.description}]`),
    });
    expect(await service.readItem(bob.id, { itemId: id })).toEqual({ error: "No such item." });
    expect((await call(`/items/${id}/content`, { cookie: bob.cookie })).status).toBe(404);
    const found = await json("/search?q=ptarmigan", bob.cookie, SearchResponse);
    expect(found.results).toEqual([]);

    const archive = async (cookie: string) => {
      const plan = (await (await call("/membership/export", { cookie })).json()) as ExportPlan;
      const files: [string, string][] = [];
      for (const part of plan.parts) {
        const path = `/membership/export/archive?part=${encodeURIComponent(part.id)}`;
        const response = await call(path, { cookie });
        expect(response.status).toBe(200);
        for (const [name, body] of await unzip(await response.arrayBuffer()))
          files.push([name, new TextDecoder().decode(body)]);
      }
      return files;
    };
    const hers = (await archive(alice.cookie)).filter(([, body]) => body.includes("ptarmigan"));
    expect(hers.some(([name]) => name.endsWith(".md"))).toBe(true);
    expect(hers.some(([name]) => name.endsWith(".json"))).toBe(true);
    expect((await archive(bob.cookie)).some(([, body]) => body.includes("ptarmigan"))).toBe(false);
  });

  it("8: a message that names another member's picture does nothing", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const id = await save(alice.cookie, page(figure("theirs")));
    await move(id, alice.cookie, "reference");
    await drainQueue();
    await move(id, alice.cookie, "reading");
    await settleBackground();
    const [message] = queued.splice(0);
    expect(message?.stage).toBe("picture");
    queued.push({ ...message, userId: bob.id } as never);
    await drainQueue();
    expect(gateway.callsFor("describe")).toEqual([]);
    expect(await jobsOf(id)).toEqual(["queued"]);
    expect(await usageOf(bob.id)).toEqual([]);
  });

  it("is given up with its item's summary written when it never finishes", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await save(cookie, page(figure("stuck")));
    const down = giving([], () => new Response("down", { status: 503 }));
    await drainQueue(down);
    for (let i = 0; i <= MAX_ATTEMPTS && (await jobsOf(id))[0] === "queued"; i++) {
      await sweep(userId, id);
      await drainQueue(down);
    }
    expect(await jobsOf(id)).toEqual(["failed"]);
    expect((await itemOf(id, cookie)).enrichment).toBe("done");
  });
});

describe("which pictures are figures", () => {
  const image = (more: Partial<ImageBlock> = {}): ImageBlock => ({
    type: "image",
    src: "https://a/1.png",
    alt: "",
    caption: [{ text: "Figure 1" }],
    ...more,
  });

  it("are those with a caption of their author's, and drawings", () => {
    expect(isFigure(image())).toBe(true);
    expect(isFigure(image({ caption: [{ text: " " }] }))).toBe(false);
    expect(isFigure(image({ alt: "x".repeat(79) }))).toBe(true);
    expect(isFigure(image({ alt: "x".repeat(80) }))).toBe(false);
    expect(isFigure(image({ src: "data:image/png;base64,iVBORw0K" }))).toBe(false);
    const svg = `data:image/svg+xml;base64,${btoa("<svg/>")}`;
    const drawn: ImageBlock = { type: "image", src: svg, alt: "" };
    expect(isFigure(drawn)).toBe(true);
    expect(isFigure({ ...drawn, alt: "x".repeat(80) })).toBe(false);
    // The still of a video, under the app's own words.
    const href = "https://www.youtube.com/watch?v=1";
    expect(isFigure(image({ caption: [{ text: "Watch on YouTube", href }] }))).toBe(false);
    expect(isFigure(image({ caption: [{ text: "Video", href }] }))).toBe(false);
  });

  it("keep their descriptions inside lists and quotes", () => {
    const old: Block[] = [{ type: "quote", blocks: [image({ description: "Birds." })] }];
    const fresh: Block[] = [
      { type: "list", ordered: false, items: [[image()], [image({ src: "https://a/2.png" })]] },
    ];
    const kept = keepDescriptions(fresh, old);
    expect(picturesOf(kept).map((b) => b.description)).toEqual(["Birds.", undefined]);
    expect(describedText(kept)).toBe("Figure 1\n[Picture: Birds.]\nFigure 1");
  });
});
