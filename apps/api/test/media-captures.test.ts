/**
 * Milestone 14: media captures (decision 217). Images, PDF regions and video moments are captured,
 * stored in R2 with their source and place, described, found by search, noted, synced, kept across
 * re-extraction, and never sent to a model for an item marked "do not process".
 */
import { env } from "cloudflare:test";
import {
  type Block,
  ChangePage,
  type Highlight,
  HighlightCreated,
  ItemContent,
  ItemHighlights,
  MAX_CAPTURE_BYTES,
  Page,
  SaveResponse,
  SearchResponse,
} from "@library/schema";
import { isPublicHost } from "@library/schema/fetch";
import { beforeEach, describe, expect, it } from "vitest";
import { sampleBook } from "../../../packages/extractor/test/make-epub";
import { samplePaper } from "../../../packages/extractor/test/make-pdf";
import { EncyclopediaActions } from "../src/encyclopedia/actions";
import { citationsIn, figuresIn, sentencesOf, withoutSources } from "../src/encyclopedia/text";
import { switchKey } from "../src/integrations/gateway";
import { Library } from "../src/library";
import { fetchImage, regionText, transcriptAround } from "../src/media-captures";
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
  resetModels,
  testEnv,
  withPortalSetting,
} from "./helpers";
import { clearQueue, saveAndProcess } from "./intelligence";
import type { FakeGateway } from "./models";

let gateway: FakeGateway;
beforeEach(() => {
  gateway = resetModels();
  clearQueue();
});

/** A tiny PNG: the bytes do not matter to the fake model, only that they are stored as sent. */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const pngData = () => btoa(String.fromCharCode(...PNG));

const DIAGRAM = "https://example.com/img/pipeline.png";
const ARTICLE = `<!doctype html><html lang="en"><head><title>Pipelines</title></head><body>
<article><h1>Pipelines</h1>
<p>Every saved page passes through a queue of stages, and each stage can be retried on its own.</p>
<figure><img src="${DIAGRAM}" alt="The pipeline"><figcaption>The three stages of the pipeline</figcaption></figure>
<p>The snapshot is kept, so extraction can run again later with a better extractor.</p>
</article></body></html>`;

async function capture(cookie: string, itemId: string, body: unknown) {
  const response = await call(`/items/${itemId}/captures`, {
    method: "POST",
    cookie,
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** The same capture with a key, as a phone sends it again when it heard no answer. */
const again = (cookie: string, itemId: string, body: unknown) =>
  call(`/items/${itemId}/captures`, {
    method: "POST",
    cookie,
    headers: { "Idempotency-Key": "capture-once" },
    body: JSON.stringify(body),
  });

async function listed(cookie: string, itemId: string) {
  return ItemHighlights.parse(await (await call(`/items/${itemId}/highlights`, { cookie })).json());
}

async function search(cookie: string, q: string) {
  return SearchResponse.parse(
    await (await call(`/search?${new URLSearchParams({ q })}`, { cookie })).json(),
  );
}

const describes = () => gateway.callsFor("describe");

describe("capturing an image in the reading view", () => {
  it("makes one capture of one that is sent twice", async () => {
    const { cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pipelines-twice", ARTICLE);
    const body = {
      kind: "image",
      source: DIAGRAM,
      image: { mediaType: "image/png", data: pngData() },
    };
    const first = await again(cookie, itemId, body);
    expect(first.status).toBe(201);
    expect(await (await again(cookie, itemId, body)).json()).toEqual(await first.json());
    expect((await listed(cookie, itemId)).highlights).toHaveLength(1);
  });

  it("stores it in R2 with its source, describes it, finds it by search and syncs it", async () => {
    const { cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pipelines", ARTICLE);
    const content = ItemContent.parse(
      await (await call(`/items/${itemId}/content`, { cookie })).json(),
    );
    expect(content.blocks.some((b) => b.type === "image" && b.src === DIAGRAM)).toBe(true);

    const made = await capture(cookie, itemId, {
      kind: "image",
      source: DIAGRAM,
      alt: "The pipeline",
      image: { mediaType: "image/png", data: pngData() },
      note: "Use this diagram in the architecture page.",
    });
    expect(made.status).toBe(201);
    const { highlight, note } = HighlightCreated.parse(made.body);
    expect(highlight).toMatchObject({
      kind: "image",
      itemId,
      quote: "The three stages of the pipeline",
      position: null,
      capture: {
        source: DIAGRAM,
        mediaType: "image/png",
        description: null,
        descriptionStatus: "pending",
      },
    });
    expect(note).toMatchObject({ targetType: "highlight", targetId: highlight.id });

    // The image is stored as it was sent, under its item.
    const media = await call(`/highlights/${highlight.id}/media`, { cookie });
    expect(media.status).toBe(200);
    expect(media.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(PNG);

    // The connect stage describes it with the image model, then embeds the description.
    await drainQueue();
    const [request] = describes();
    expect(request).toBeDefined();
    expect(JSON.stringify(request?.body)).toContain(pngData());
    const [described] = (await listed(cookie, itemId)).highlights;
    expect(described?.capture).toMatchObject({
      descriptionStatus: "done",
      description: gateway.description,
    });

    // Found by search, by words that are only in its description.
    const found = await search(cookie, "enrich stages diagram");
    expect(found.results.some((r) => r.kind === "highlight" && r.id === highlight.id)).toBe(true);

    // A synced entity: the change log carries its kind, place and capture.
    const changes = ChangePage.parse(
      await (await call("/changes?cursor=0&limit=500", { cookie })).json(),
    );
    const rows = changes.changes.filter((c) => c.entity === "highlight" && c.id === highlight.id);
    expect(rows[0]?.fields).toMatchObject({ kind: "image", capture: { source: DIAGRAM } });
    expect(rows.at(-1)?.fields).toMatchObject({
      capture: { description: gateway.description, descriptionStatus: "done" },
    });
  });

  it("fetches the image itself when the client sends only its address", async () => {
    const { cookie } = await createUser();
    const upload = await call("/uploads?name=book.epub", {
      method: "POST",
      cookie,
      body: sampleBook(),
      headers: {
        "Content-Type": "application/epub+zip",
        "Content-Length": String(sampleBook().byteLength),
      },
    });
    const { id } = SaveResponse.parse(await upload.json());
    await drainQueue();
    const content = ItemContent.parse(
      await (await call(`/items/${id}/content`, { cookie })).json(),
    );
    const image = content.blocks.find(
      (b): b is Extract<Block, { type: "image" }> => b.type === "image",
    );
    expect(image?.src).toBe(`https://api.test/items/${id}/assets/1-cover.jpg`);

    const made = await capture(cookie, id, { kind: "image", source: image?.src, alt: "cover" });
    expect(made.status).toBe(201);
    const { highlight } = HighlightCreated.parse(made.body);
    expect(highlight.capture).toMatchObject({
      source: `/items/${id}/assets/1-cover.jpg`,
      mediaType: "image/jpeg",
    });
    const media = await call(`/highlights/${highlight.id}/media`, { cookie });
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
  });

  it("fetches only from public hosts, checks every redirect and stops at the size limit", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const seen: string[] = [];
    const web = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seen.push(url);
      expect(init?.redirect).toBe("manual");
      if (url === "https://cdn.example.com/hop")
        return new Response(null, { status: 302, headers: { Location: "/chart.png" } });
      if (url === "https://cdn.example.com/inside")
        return new Response(null, {
          status: 302,
          headers: { Location: "http://169.254.169.254/x" },
        });
      if (url === "https://cdn.example.com/huge")
        return new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(1024 * 1024));
            },
          }),
          { headers: { "Content-Type": "image/png" } },
        );
      if (url === "https://cdn.example.com/declared")
        return new Response(png, {
          headers: { "Content-Type": "image/png", "Content-Length": String(MAX_CAPTURE_BYTES + 1) },
        });
      return new Response(png, { headers: { "Content-Type": "image/png" } });
    }) as typeof fetch;
    const get = (source: string) => fetchImage({} as never, "u", "i", source, web);

    expect((await get("https://cdn.example.com/hop")).bytes).toEqual(png);
    expect(seen).toEqual(["https://cdn.example.com/hop", "https://cdn.example.com/chart.png"]);
    for (const source of [
      "http://localhost/x.png",
      "http://127.0.0.1/x.png",
      "http://10.0.0.8/x.png",
      "http://[::1]/x.png",
      "http://printer/x.png",
      "https://cdn.example.com/inside",
    ])
      await expect(get(source)).rejects.toMatchObject({ status: 422 });
    await expect(get("https://cdn.example.com/huge")).rejects.toMatchObject({ status: 413 });
    await expect(get("https://cdn.example.com/declared")).rejects.toMatchObject({ status: 413 });
    expect(isPublicHost("images.example.org")).toBe(true);
    expect(isPublicHost("192.168.1.4")).toBe(false);
    expect(isPublicHost("::ffff:10.0.0.1")).toBe(false);
  });

  it("describes an SVG from its markup, never sending it to a model as an image", async () => {
    const { cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pipelines-svg", ARTICLE);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><text>Backlog per stage</text></svg>`;
    const made = await capture(cookie, itemId, {
      kind: "image",
      source: "https://example.com/img/stages.svg",
      image: { mediaType: "image/svg+xml", data: btoa(svg) },
    });
    expect(made.status).toBe(201);
    const { highlight } = HighlightCreated.parse(made.body);
    await drainQueue();
    const request = describes().find((c) => JSON.stringify(c.body).includes("Backlog per stage"));
    expect(request).toBeDefined();
    expect(JSON.stringify(request?.body)).not.toContain(btoa(svg));
    expect(JSON.stringify(request?.body)).not.toMatch(/image_url|"type":"image"/);
    const described = (await listed(cookie, itemId)).highlights.find((h) => h.id === highlight.id);
    expect(described?.capture?.descriptionStatus).toBe("done");
  });

  it("refuses what it cannot store", async () => {
    const { cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pipelines-2", ARTICLE);
    expect(
      (await capture(cookie, itemId, { kind: "image", source: "data:image/png;base64,AA" })).status,
    ).toBe(422);
    expect(
      (
        await capture(cookie, itemId, {
          kind: "pdf_region",
          rect: { page: 0, x: 0, y: 0, w: 1, h: 1 },
          image: { mediaType: "image/png", data: pngData() },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await capture(cookie, itemId, {
          kind: "image",
          source: DIAGRAM,
          image: { mediaType: "image/png", data: "not*base64" },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await capture(cookie, itemId, {
          kind: "image",
          source: DIAGRAM,
          image: { mediaType: "image/png", data: "PGgxPmhpPC9oMT4=" },
        })
      ).status,
    ).toBe(422);
    expect((await capture(cookie, itemId, { kind: "video_moment", at: 3 })).status).toBe(409);
    expect((await capture(cookie, "nope", { kind: "video_moment", at: 3 })).status).toBe(404);
    expect(
      (
        await capture(cookie, itemId, {
          kind: "image",
          source: DIAGRAM,
          image: { mediaType: "text/html", data: "PGgxPg==" },
        })
      ).status,
    ).toBe(400);
  });
});

describe("EPUB images", () => {
  it("are kept in R2 and served to the reading view", async () => {
    const { cookie } = await createUser();
    const bytes = sampleBook();
    const upload = await call("/uploads?name=book.epub", {
      method: "POST",
      cookie,
      body: bytes,
      headers: {
        "Content-Type": "application/epub+zip",
        "Content-Length": String(bytes.byteLength),
      },
    });
    const { id } = SaveResponse.parse(await upload.json());
    await drainQueue();
    const asset = await call(`/items/${id}/assets/1-cover.jpg`, { cookie });
    expect(asset.status).toBe(200);
    expect(asset.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await asset.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
    // Another user cannot read it.
    const other = await createUser("Other");
    expect((await call(`/items/${id}/assets/1-cover.jpg`, { cookie: other.cookie })).status).toBe(
      404,
    );
  });
});

describe("capturing a region of a PDF page", () => {
  it("keeps the region, the text inside it and the drawn image", async () => {
    const { cookie } = await createUser();
    const bytes = samplePaper();
    const upload = await call("/uploads?name=paper.pdf", {
      method: "POST",
      cookie,
      body: bytes,
      headers: { "Content-Type": "application/pdf", "Content-Length": String(bytes.byteLength) },
    });
    const { id } = SaveResponse.parse(await upload.json());
    await drainQueue();
    // Page two holds one line of text; the region covers the whole page.
    const rect = { page: 1, x: 0, y: 0, w: 1, h: 1 };
    const made = await capture(cookie, id, {
      kind: "pdf_region",
      rect,
      image: { mediaType: "image/png", data: pngData() },
    });
    expect(made.status).toBe(201);
    const { highlight } = HighlightCreated.parse(made.body);
    expect(highlight).toMatchObject({
      kind: "pdf_region",
      rects: [rect],
      quote: "Highlights are drawn over the original page.",
      capture: { mediaType: "image/png" },
    });
    await drainQueue();
    expect(describes()).toHaveLength(1);
    expect(JSON.stringify(describes()[0]?.body)).toContain("page 2 of the PDF");
  });

  it("finds the text a region covers from the page layout", () => {
    const layout = {
      pages: [
        {
          width: 100,
          height: 100,
          spans: [
            { o: 0, l: 5, x: 0.1, y: 0.1, w: 0.2, h: 0.05 },
            { o: 6, l: 5, x: 0.1, y: 0.8, w: 0.2, h: 0.05 },
          ],
        },
      ],
    };
    expect(regionText("Alpha Omega", layout, { page: 0, x: 0, y: 0, w: 1, h: 0.5 })).toBe("Alpha");
    expect(regionText("Alpha Omega", layout, { page: 3, x: 0, y: 0, w: 1, h: 1 })).toBe("");
  });
});

const TRANSCRIPT: Block[] = [
  {
    type: "paragraph",
    content: [{ text: "Welcome to a talk about queues." }],
    time: { start: 0, end: 6 },
  },
  {
    type: "paragraph",
    content: [{ text: "Here is the slide on backpressure." }],
    time: { start: 40, end: 52 },
  },
  {
    type: "paragraph",
    content: [{ text: "Thanks for watching." }],
    time: { start: 300, end: 305 },
  },
];

async function videoItem(userId: string, url = "https://www.youtube.com/watch?v=q1Talk") {
  const library = new Library(env.DB, userId);
  const item = await library.createItem(url);
  await library.recordContent(item.id, {
    blocks: TRANSCRIPT,
    extractor: { name: "test", version: "1" },
    quality: 1,
    trace: [],
    title: "A talk about queues",
    author: null,
    language: "en",
    type: "video",
  });
  return item.id;
}

describe("capturing a moment in a video", () => {
  it("keeps the time and the transcript around it, and the video model says what is on screen", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await videoItem(userId, "https://www.youtube.com/watch?v=q2Talk");
    const made = await capture(cookie, itemId, { kind: "video_moment", at: 45.04 });
    expect(made.status).toBe(201);
    const { highlight } = HighlightCreated.parse(made.body);
    expect(highlight).toMatchObject({
      kind: "video_moment",
      quote: "Here is the slide on backpressure.",
      time: { start: 40, end: 52 },
      capture: { at: 45, mediaType: null },
    });

    const asked = describes().length;
    await drainQueue();
    // A YouTube moment has no picture on any surface (decision 421): the video model watches the
    // seconds around it.
    const watch = gateway.callsFor("watch");
    expect(watch).toHaveLength(1);
    expect(JSON.stringify(watch[0]?.body)).toContain('"startOffset":"40s"');
    expect(JSON.stringify(watch[0]?.body)).toContain('"endOffset":"50s"');
    expect(describes().length).toBe(asked);
    const [moment] = (await listed(cookie, itemId)).highlights;
    expect(moment?.capture).toMatchObject({
      description: gateway.moment,
      descriptionStatus: "done",
      mediaType: null,
    });
    expect((await call(`/highlights/${highlight.id}/media`, { cookie })).status).toBe(404);
    // The description is searched like the transcript.
    const found = await search(cookie, "backpressure");
    expect(found.results.some((r) => r.id === highlight.id)).toBe(true);
  });

  it("waits while the account rests, and is described once it does not (#1129)", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await videoItem(userId);
    await env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 0 WHERE id = ?")
      .bind(userId)
      .run();
    await capture(cookie, itemId, { kind: "video_moment", at: 45 });
    await drainQueue();
    const state = async () =>
      (await listed(cookie, itemId)).highlights[0]?.capture?.descriptionStatus;
    const old = () =>
      env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE user_id = ?")
        .bind(Date.now() - STALLED_AFTER_MS - 1000, userId)
        .run();
    expect(await state()).toBe("pending");
    // However many sweeps find it waiting, none of them counts.
    for (let i = 0; i < MAX_ATTEMPTS + 1; i++) {
      await old();
      await recoverStalledJobs(testEnv);
      await drainQueue();
    }
    expect(gateway.callsFor("watch")).toEqual([]);
    const job = await env.DB.prepare(
      "SELECT status, attempts FROM jobs WHERE user_id = ? AND stage = 'connect'",
    )
      .bind(userId)
      .first();
    expect(job).toEqual({ status: "queued", attempts: 0 });
    await env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 10000000 WHERE id = ?")
      .bind(userId)
      .run();
    await old();
    await recoverStalledJobs(testEnv);
    await drainQueue();
    expect(await state()).toBe("done");
  });

  it("holds back no other highlight while the account rests", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await videoItem(userId);
    await env.DB.prepare("UPDATE users SET monthly_budget_micro_eur = 0 WHERE id = ?")
      .bind(userId)
      .run();
    await capture(cookie, itemId, { kind: "video_moment", at: 45 });
    await call(`/items/${itemId}/highlights`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ quote: "the slide on backpressure" }),
    });
    clearQueue();
    await env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE user_id = ?")
      .bind(Date.now() - STALLED_AFTER_MS - 1000, userId)
      .run();
    await recoverStalledJobs(testEnv);
    await drainQueue();
    const { results } = await env.DB.prepare(
      `SELECT h.kind, j.status FROM jobs j JOIN highlights h ON h.id = j.target_id
       WHERE j.user_id = ? AND j.stage = 'connect' ORDER BY h.kind`,
    )
      .bind(userId)
      .all();
    expect(results).toEqual([
      { kind: "text", status: "done" },
      { kind: "video_moment", status: "queued" },
    ]);
  });

  it("is not counted while transcripts are switched off, as no other highlight's stage is", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await videoItem(userId);
    await withPortalSetting(switchKey("transcripts"), "0", async () => {
      const moment = (await capture(cookie, itemId, { kind: "video_moment", at: 45 })).body;
      const passage = await (
        await call(`/items/${itemId}/highlights`, {
          method: "POST",
          cookie,
          body: JSON.stringify({ quote: "the slide on backpressure" }),
        })
      ).json();
      // Their messages never arrive.
      clearQueue();
      await env.DB.prepare("UPDATE jobs SET updated_at = ? WHERE user_id = ?")
        .bind(Date.now() - STALLED_AFTER_MS - 1000, userId)
        .run();
      await recoverStalledJobs(testEnv);
      const tries = async (made: unknown) =>
        (
          await env.DB.prepare(
            "SELECT attempts FROM jobs WHERE user_id = ? AND stage = 'connect' AND target_id = ?",
          )
            .bind(userId, HighlightCreated.parse(made).highlight.id)
            .first<{ attempts: number }>()
        )?.attempts;
      expect(await tries(moment)).toBe(0);
      expect(await tries(passage)).toBe(1);
    });
  });

  it("is tried again after a failed call, and can be asked for again (#1129)", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await videoItem(userId);
    const { highlight } = HighlightCreated.parse(
      (await capture(cookie, itemId, { kind: "video_moment", at: 45 })).body,
    );
    const down: StageDeps = {
      ...noFetch,
      runner: () => async (model, body, workload) => {
        if (workload === "watch") throw new Error("the video model is down");
        return gateway.runner(model, body, workload);
      },
    };
    const now = async () => (await listed(cookie, itemId)).highlights[0]?.capture;
    const ask = (who = cookie) =>
      call(`/highlights/${highlight.id}/describe`, { method: "POST", cookie: who });
    expect((await drainQueue(down)).map((o) => o.result)).toEqual(["retry"]);
    expect((await now())?.descriptionStatus).toBe("pending");
    await testEnv.INGEST.send({ stage: "connect", userId, itemId, highlightId: highlight.id });
    expect((await drainQueue(down, MAX_ATTEMPTS)).map((o) => o.result)).toEqual(["ack"]);
    expect((await now())?.descriptionStatus).toBe("failed");

    expect((await ask((await createUser()).cookie)).status).toBe(404);
    expect((await ask()).status).toBe(202);
    expect((await now())?.descriptionStatus).toBe("pending");
    await drainQueue();
    expect(await now()).toMatchObject({ descriptionStatus: "done", description: gateway.moment });
    expect((await ask()).status).toBe(409);
    const found = await search(cookie, "backpressure");
    expect(found.results.some((r) => r.id === highlight.id)).toBe(true);
  });

  it("writes nothing back for a capture deleted while it was being described", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await videoItem(userId);
    const { highlight } = HighlightCreated.parse(
      (await capture(cookie, itemId, { kind: "video_moment", at: 45 })).body,
    );
    const deps: StageDeps = {
      ...noFetch,
      // The owner deletes the capture while the video model watches the moment.
      runner: () => async (model, body, workload) => {
        if (workload === "watch")
          await call(`/highlights/${highlight.id}`, { method: "DELETE", cookie });
        return gateway.runner(model, body, workload);
      },
    };
    await drainQueue(deps);
    expect(gateway.callsFor("watch")).toHaveLength(1);
    expect(await env.SNAPSHOTS.head(`captures/${userId}/${itemId}/${highlight.id}`)).toBeNull();
    // The delete is the capture's last change, so sync never brings it back.
    const changes = ChangePage.parse(
      await (await call("/changes?cursor=0&limit=500", { cookie })).json(),
    ).changes.filter((c) => c.id === highlight.id);
    expect(changes.at(-1)?.op).toBe("delete");
    const found = await search(cookie, "backpressure");
    expect(found.results.some((r) => r.id === highlight.id)).toBe(false);
  });

  it("takes the frame the client drew from a video file", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await videoItem(userId, "https://videos.example/q3-talk");
    const made = await capture(cookie, itemId, {
      kind: "video_moment",
      at: 2,
      image: { mediaType: "image/png", data: pngData() },
    });
    const { highlight } = HighlightCreated.parse(made.body);
    expect(highlight.capture?.mediaType).toBe("image/png");
    await drainQueue();
    // The picture is described; the video model is not asked.
    expect(describes()).toHaveLength(1);
    expect(gateway.callsFor("watch")).toHaveLength(0);
    const media = await call(`/highlights/${highlight.id}/media`, { cookie });
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(PNG);
  });

  it("finds the transcript around a moment", () => {
    expect(transcriptAround(TRANSCRIPT, 3)).toEqual({
      text: "Welcome to a talk about queues.",
      time: { start: 0, end: 6 },
    });
    expect(transcriptAround(TRANSCRIPT, 200)).toEqual({ text: "", time: null });
  });
});

describe("captures and the item they are on", () => {
  it("survive re-extraction of their item", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pipelines-3", ARTICLE);
    const { highlight } = HighlightCreated.parse(
      (
        await capture(cookie, itemId, {
          kind: "image",
          source: DIAGRAM,
          image: { mediaType: "image/png", data: pngData() },
          note: "Keep this one.",
        })
      ).body,
    );
    await drainQueue();
    const before = (await listed(cookie, itemId)).highlights.find((h) => h.id === highlight.id);

    // Extraction runs again and produces different content, without the image.
    await new Library(env.DB, userId).recordContent(itemId, {
      blocks: [{ type: "paragraph", content: [{ text: "A rewritten page without the figure." }] }],
      extractor: { name: "test", version: "2" },
      quality: 1,
      trace: [],
      title: "Pipelines",
      author: null,
      language: "en",
    });
    const after = await listed(cookie, itemId);
    const kept = after.highlights.find((h) => h.id === highlight.id) as Highlight;
    expect(kept).toEqual(before);
    expect(
      after.notes.some((n) => n.targetId === highlight.id && n.body === "Keep this one."),
    ).toBe(true);
    const media = await call(`/highlights/${highlight.id}/media`, { cookie });
    expect(new Uint8Array(await media.arrayBuffer())).toEqual(PNG);
  });

  it("an item marked do not process sends no capture to a model provider", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/private", ARTICLE);
    const videoId = await videoItem(userId, "https://www.youtube.com/watch?v=q4Private");
    for (const id of [itemId, videoId])
      expect(
        (
          await call(`/items/${id}`, {
            method: "PATCH",
            cookie,
            body: JSON.stringify({ doNotProcess: true }),
          })
        ).status,
      ).toBe(200);
    gateway.calls = [];

    const image = HighlightCreated.parse(
      (
        await capture(cookie, itemId, {
          kind: "image",
          source: DIAGRAM,
          image: { mediaType: "image/png", data: pngData() },
          note: "private thoughts",
        })
      ).body,
    );
    const moment = HighlightCreated.parse(
      (await capture(cookie, videoId, { kind: "video_moment", at: 45 })).body,
    );
    await drainQueue();

    // Nothing went to any model: no description, no video model, no embedding.
    expect(gateway.calls).toEqual([]);
    for (const made of [image, moment])
      expect(made.highlight.capture).toMatchObject({
        description: null,
        descriptionStatus: "skipped",
      });
    const [kept] = (await listed(cookie, itemId)).highlights;
    expect(kept?.capture?.descriptionStatus).toBe("skipped");
    // Still stored, and still found by its own text.
    expect((await call(`/highlights/${image.highlight.id}/media`, { cookie })).status).toBe(200);
    const found = await search(cookie, "three stages pipeline");
    expect(found.results.some((r) => r.id === image.highlight.id)).toBe(true);
  });

  it("deleting a capture removes it, its note and its media", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pipelines-4", ARTICLE);
    const { highlight } = HighlightCreated.parse(
      (
        await capture(cookie, itemId, {
          kind: "image",
          source: DIAGRAM,
          image: { mediaType: "image/png", data: pngData() },
        })
      ).body,
    );
    const key = `captures/${userId}/${itemId}/${highlight.id}`;
    expect(await env.SNAPSHOTS.head(key)).not.toBeNull();
    expect((await call(`/highlights/${highlight.id}`, { method: "DELETE", cookie })).status).toBe(
      204,
    );
    expect(await env.SNAPSHOTS.head(key)).toBeNull();
    expect((await listed(cookie, itemId)).highlights).toEqual([]);
    expect((await call(`/highlights/${highlight.id}/media`, { cookie })).status).toBe(404);
  });
});

describe("captures as figures on Encyclopedia pages", () => {
  it("a page embeds a capture as a figure with its citation; a video moment carries its time", async () => {
    const { id: userId, cookie } = await createUser();
    const itemId = await saveAndProcess(cookie, "https://example.com/pipelines-5", ARTICLE);
    const videoId = await videoItem(userId, "https://www.youtube.com/watch?v=q5Figure");
    const image = HighlightCreated.parse(
      (
        await capture(cookie, itemId, {
          kind: "image",
          source: DIAGRAM,
          image: { mediaType: "image/png", data: pngData() },
        })
      ).body,
    ).highlight;
    const moment = HighlightCreated.parse(
      (await capture(cookie, videoId, { kind: "video_moment", at: 45 })).body,
    ).highlight;
    const text = HighlightCreated.parse(
      await (
        await call(`/items/${itemId}/highlights`, {
          method: "POST",
          cookie,
          body: JSON.stringify({ quote: "each stage can be retried on its own" }),
        })
      ).json(),
    ).highlight;
    await drainQueue();

    const actions = new EncyclopediaActions(env.DB, userId);
    // A figure must show one of the owner's captures, not a text highlight.
    const refused = await actions.createPage({
      kind: "concept",
      title: "Pipelines",
      summary: "An overview of pipelines.",
      body: `A pipeline runs saved pages through stages [highlight:${image.id}].\n\n[figure:${text.id}]`,
      reason: "test",
    });
    expect("error" in refused && refused.error).toContain(`figure:${text.id}`);

    const created = await actions.createPage({
      kind: "concept",
      title: "Pipelines",
      summary: "An overview of pipelines.",
      body: `A pipeline runs saved pages through three stages [highlight:${image.id}].\n\n[figure:${image.id}]\n\n## In the talk\n\nThe talk shows a slide on backpressure [highlight:${moment.id}].\n\n[figure:${moment.id}]`,
      reason: "test",
    });
    if ("error" in created) throw new Error(created.error);
    const page = Page.parse(await (await call(`/pages/${created.pageId}`, { cookie })).json());
    expect(page.body).toContain(`[figure:${image.id}]`);
    const figure = page.citations.find((c) => c.id === image.id);
    expect(figure).toMatchObject({
      type: "highlight",
      itemId,
      title: "Pipelines",
      capture: { kind: "image", hasMedia: true, description: gateway.description },
    });
    const clip = page.citations.find((c) => c.id === moment.id);
    expect(clip).toMatchObject({
      itemId: videoId,
      capture: { kind: "video_moment", at: 45, hasMedia: false, description: gateway.moment },
    });
  });

  it("figure lines are citations, not sentences", () => {
    expect(
      figuresIn("Text [item:a].\n[figure:h1]\n  [figure:h2]  \nNot [figure:h3] inline."),
    ).toEqual(["h1", "h2"]);
    expect(citationsIn("[figure:h1]")).toEqual([{ type: "highlight", id: "h1" }]);
    expect(sentencesOf("[figure:h1]\nA sentence that cites [item:a].")).toHaveLength(1);
    expect(withoutSources("Kept [item:a].\n\n[figure:h1]", new Set(["highlight:h1"]))).toBe(
      "Kept [item:a].",
    );
  });
});
