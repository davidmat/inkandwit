import { env } from "cloudflare:test";
import { ItemContent, ItemHighlights, ItemList, SaveResponse } from "@library/schema";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Library } from "../src/library";
import { StageSkipped } from "../src/media";
import { incomingKey, runStage, StageBusy, snapshotKey } from "../src/pipeline";
import { TryLater } from "../src/reasons";
import { sha256Hex } from "../src/util";
import { ARTICLE, call, createUser, drainQueue, queued, testEnv } from "./helpers";

const save = (cookie: string, body: unknown) =>
  call("/items", { method: "POST", cookie, body: JSON.stringify(body) });

beforeEach(() => {
  queued.length = 0;
});

describe("saving", () => {
  it("returns an item identifier in under 300 ms, before any pipeline work", async () => {
    const { cookie } = await createUser();
    // The fastest of three: one alone also times what a busy runner was doing (#1222).
    const times: number[] = [];
    let body = {} as SaveResponse;
    for (const path of ["one", "two", "post"]) {
      queued.length = 0;
      const started = performance.now();
      const response = await save(cookie, { url: `https://example.com/${path}`, html: ARTICLE });
      times.push(performance.now() - started);
      expect(response.status).toBe(202);
      body = SaveResponse.parse(await response.json());
      expect(body.status).toBe("queued");
    }
    expect(Math.min(...times)).toBeLessThan(300);
    // Nothing was snapshotted or extracted yet: that happens when the queued message is consumed.
    expect(queued).toEqual([{ stage: "snapshot", userId: expect.any(String), itemId: body.id }]);
    const item = await (await call(`/items/${body.id}`, { cookie })).json();
    expect(item).toMatchObject({
      id: body.id,
      status: "queued",
      url: "https://example.com/post",
      site: "example.com",
    });
    expect((await call(`/items/${body.id}/content`, { cookie })).status).toBe(404);
  });

  it("uses client-supplied content and never fetches the page", async () => {
    const { id: userId, cookie } = await createUser();
    const fetchPage = vi.fn();
    const globalFetch = vi.spyOn(globalThis, "fetch");
    const { id } = SaveResponse.parse(
      await (await save(cookie, { url: "https://example.com/post", html: ARTICLE })).json(),
    );

    const outcomes = await drainQueue({ fetchPage });
    expect(outcomes.map((o) => [o.body.stage, o.result])).toEqual([
      ["snapshot", "ack"],
      ["extract", "ack"],
      ["enrich", "ack"],
    ]);
    expect(fetchPage).not.toHaveBeenCalled();
    expect(globalFetch).not.toHaveBeenCalled();
    globalFetch.mockRestore();

    // The snapshot in R2 is exactly what the client sent, stored under its hash.
    const hash = await sha256Hex(ARTICLE);
    const object = await env.SNAPSHOTS.get(snapshotKey(userId, id, hash));
    expect(await object?.text()).toBe(ARTICLE);
    const snapshot = await env.DB.prepare(
      "SELECT capture_method, content_hash, size FROM snapshots WHERE item_id = ?",
    )
      .bind(id)
      .first();
    expect(snapshot).toEqual({
      capture_method: "client",
      content_hash: hash,
      size: new TextEncoder().encode(ARTICLE).length,
    });
    // The temporary upload is gone once the snapshot is stored.
    expect((await env.SNAPSHOTS.list({ prefix: `incoming/${userId}/` })).objects).toEqual([]);

    // Canonical content: structured blocks, with the extractor's name and version.
    const content = ItemContent.parse(
      await (await call(`/items/${id}/content`, { cookie })).json(),
    );
    expect(content.extractor).toEqual({
      name: "defuddle",
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    });
    expect(content.blocks[0]).toEqual({
      type: "heading",
      level: 1,
      content: [{ text: "On saving things" }],
    });
    expect(content.blocks).toContainEqual({
      type: "code",
      language: "ts",
      text: "const saved = await library.save(url);\nconsole.log(saved.id);",
    });
    const item = await (await call(`/items/${id}`, { cookie })).json();
    expect(item).toMatchObject({ status: "ready", title: "On saving things", language: "en" });
  });

  it("records where each capture came from, and calls private whatever is in doubt (decision 999)", async () => {
    const { id: userId, cookie } = await createUser();
    const fetchPage = vi.fn(async () => ARTICLE);
    const saved = async (body: unknown) =>
      SaveResponse.parse(await (await save(cookie, body)).json()).id;
    // The member's browser sent the page; our servers read the next two, one of them at an
    // address that may itself be the secret.
    const fromBrowser = await saved({ url: "https://example.com/origin-browser", html: ARTICLE });
    const fromServer = await saved({ url: "https://example.com/origin-server?utm_source=mail" });
    const withToken = await saved({ url: "https://example.com/origin-doc?token=abc" });
    await drainQueue({ fetchPage });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    queued.length = 0;
    const library = new Library(env.DB, userId);
    expect(await library.origin(fromBrowser)).toBe("private");
    expect(await library.origin(fromServer)).toBe("fetched");
    expect(await library.origin(withToken)).toBe("private");
    // An item with no snapshot yet has nothing public about it.
    expect(await library.origin("no-such-item")).toBe("private");
    // A page the member's browser gave makes the item private, and a later read of ours does
    // not make it public again, even one recorded in the same millisecond.
    const snapshot = (origin: "private" | "fetched", key: string) =>
      library.recordSnapshot(fromServer, {
        key,
        captureMethod: origin === "private" ? "client" : "server",
        origin,
        contentHash: "0".repeat(64),
        contentType: "text/html",
        size: 1,
      });
    await snapshot("private", "snapshots/test/browser");
    expect(await library.origin(fromServer)).toBe("private");
    await snapshot("fetched", "snapshots/test/ours-again");
    expect(await library.origin(fromServer)).toBe("private");
    // With only reads of ours, the last one recorded is the one read, whatever the clock says.
    const other = await saved({ url: "https://example.com/origin-twice" });
    await drainQueue({ fetchPage });
    await env.DB.prepare("UPDATE snapshots SET created_at = 1 WHERE item_id = ?").bind(other).run();
    await library.recordSnapshot(other, {
      key: "snapshots/test/public-id",
      captureMethod: "server",
      origin: "public-id",
      contentHash: "1".repeat(64),
      contentType: "text/html",
      size: 1,
    });
    await env.DB.prepare("UPDATE snapshots SET created_at = 1 WHERE item_id = ?").bind(other).run();
    expect(await library.origin(other)).toBe("public-id");
  });

  it("fetches the page on the server when the client sent only a URL", async () => {
    const { id: userId, cookie } = await createUser();
    const fetchPage = vi.fn(async () => ARTICLE);
    const { id } = SaveResponse.parse(
      await (await save(cookie, { url: "https://example.com/only-url" })).json(),
    );
    await drainQueue({ fetchPage });
    expect(fetchPage).toHaveBeenCalledExactlyOnceWith(
      "https://example.com/only-url",
      expect.any(Function),
    );
    const snapshot = await env.DB.prepare(
      "SELECT capture_method, r2_key FROM snapshots WHERE item_id = ?",
    )
      .bind(id)
      .first<{ capture_method: string; r2_key: string }>();
    expect(snapshot?.capture_method).toBe("server");
    expect(snapshot?.r2_key.startsWith(`snapshots/${userId}/${id}/`)).toBe(true);
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "ready",
    });
  });

  it("fails a page behind a bot wall, then takes the browser's page for the same item", async () => {
    const { cookie } = await createUser();
    const url = "https://www.example-news.com/2026/opinion/walled.html";
    const { id } = SaveResponse.parse(await (await save(cookie, { url })).json());
    const blocked = vi.fn(async () => {
      throw new StageSkipped("example-news.com answered the Library's server with a bot check");
    });
    const outcomes = await drainQueue({ fetchPage: blocked });
    expect(outcomes.map((o) => [o.body.stage, o.result])).toEqual([["snapshot", "ack"]]);
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "failed",
      error: expect.stringContaining("bot check"),
    });

    // The extension saves the same page (another address form): the item is captured again.
    const again = SaveResponse.parse(
      await (
        await save(cookie, {
          url: "https://example-news.com/2026/opinion/walled.html/?utm_source=x",
          html: ARTICLE,
        })
      ).json(),
    );
    expect(again).toEqual({
      id,
      type: "article",
      status: "queued",
      shelf: "reading",
      keptBefore: true,
    });
    await drainQueue({ fetchPage: blocked });
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "ready",
      error: null,
      title: "On saving things",
    });
    const list = ItemList.parse(await (await call("/items", { cookie })).json());
    expect(list.items.filter((item) => item.site === "example-news.com")).toHaveLength(1);
  });

  it("replaces a server capture with the browser's page, and keeps a browser capture", async () => {
    const { cookie } = await createUser();
    const url = "https://example.com/paywalled";
    const { id } = SaveResponse.parse(await (await save(cookie, { url })).json());
    await drainQueue({ fetchPage: async () => ARTICLE.replace("On saving things", "Teaser") });
    // A highlight made on the server's capture.
    const made = await call(`/items/${id}/highlights`, {
      method: "POST",
      cookie,
      body: JSON.stringify({ quote: "Paragraph 4 of an article" }),
    });
    expect(made.status).toBe(201);
    const replaced = SaveResponse.parse(await (await save(cookie, { url, html: ARTICLE })).json());
    expect(replaced.id).toBe(id);
    // The claim wrote the snapshot job with it, so a lost message is recovered like any other.
    const job = await env.DB.prepare(
      "SELECT status FROM jobs WHERE item_id = ? AND stage = 'snapshot' AND target_id = ''",
    )
      .bind(id)
      .first<{ status: string }>();
    expect(job?.status).toBe("queued");
    await drainQueue();
    // The highlight is kept, anchored in the browser's page (which has a different title).
    const { highlights } = ItemHighlights.parse(
      await (await call(`/items/${id}/highlights`, { cookie })).json(),
    );
    expect(highlights).toHaveLength(1);
    expect(highlights[0]).toMatchObject({ quote: "Paragraph 4 of an article" });
    expect(highlights[0]?.position).not.toBeNull();
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      title: "On saving things",
    });
    const snapshots = await env.DB.prepare(
      "SELECT capture_method FROM snapshots WHERE item_id = ? ORDER BY created_at",
    )
      .bind(id)
      .all<{ capture_method: string }>();
    expect(snapshots.results.map((r) => r.capture_method)).toEqual(["server", "client"]);
    // Now the item has the browser's page: a further save from the browser is the same item,
    // left as it is, never a copy without its highlights and Collections (#266).
    const third = SaveResponse.parse(await (await save(cookie, { url, html: ARTICLE })).json());
    expect(third.id).toBe(id);
    await drainQueue();
  });

  it("answers a second save of a page with the item it has, whatever sends it (#340)", async () => {
    const { cookie } = await createUser();
    const url = "https://www.example.com/twice?utm_source=feed";
    const { id } = SaveResponse.parse(await (await save(cookie, { url, html: ARTICLE })).json());
    // A second click while the first save is still in the pipeline, and a link to the same page.
    const clicked = SaveResponse.parse(await (await save(cookie, { url, html: ARTICLE })).json());
    expect(clicked).toEqual({
      id,
      type: "article",
      status: "queued",
      shelf: "reading",
      keptBefore: true,
    });
    const linked = SaveResponse.parse(
      await (await save(cookie, { url: "https://example.com/twice/" })).json(),
    );
    expect(linked.id).toBe(id);
    const fetchPage = vi.fn(async () => ARTICLE);
    await drainQueue({ fetchPage });
    // Once it is ready, a link to it is still the same item, and nothing is fetched or re-read.
    const later = SaveResponse.parse(await (await save(cookie, { url })).json());
    expect(later).toEqual({
      id,
      type: "article",
      status: "ready",
      shelf: "reading",
      keptBefore: true,
    });
    await drainQueue({ fetchPage });
    expect(fetchPage).not.toHaveBeenCalled();
    const snapshots = await env.DB.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE item_id = ?")
      .bind(id)
      .first<{ n: number }>();
    expect(snapshots?.n).toBe(1);
    const list = ItemList.parse(await (await call("/items", { cookie })).json());
    expect(list.items).toHaveLength(1);
  });

  it("knows one thing by all its addresses, and keeps it under a clean one (decision 1873)", async () => {
    const { cookie } = await createUser();
    const first = async (urls: string[]) => {
      const ids = new Set<string>();
      for (const url of urls)
        ids.add(SaveResponse.parse(await (await save(cookie, { url })).json()).id);
      expect([...ids], urls.join(" ")).toHaveLength(1);
      const item = await env.DB.prepare("SELECT url FROM items WHERE id = ?")
        .bind([...ids][0])
        .first<{ url: string }>();
      return item?.url;
    };
    await first([
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://youtu.be/dQw4w9WgXcQ?si=abc",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
    ]);
    await first(["https://en.wikipedia.org/wiki/Otter", "https://en.m.wikipedia.org/wiki/Otter"]);
    const post = await first([
      "https://x.com/i/web/status/1790000000000000001?s=20",
      "https://twitter.com/ada/status/1790000000000000001",
    ]);
    // The steps that look for kept posts go by this form (`x-compliance.ts`).
    expect(post).toBe("https://x.com/i/status/1790000000000000001");
  });

  it("tries a failed link again when it is saved again, as the same item (#340)", async () => {
    const { cookie } = await createUser();
    const url = "https://example.com/was-down";
    const { id } = SaveResponse.parse(await (await save(cookie, { url })).json());
    await drainQueue({
      fetchPage: async () => {
        throw new StageSkipped("example.com did not answer");
      },
    });
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "failed",
    });
    const again = SaveResponse.parse(await (await save(cookie, { url })).json());
    expect(again).toEqual({
      id,
      type: "article",
      status: "queued",
      shelf: "reading",
      keptBefore: true,
    });
    await drainQueue({ fetchPage: async () => ARTICLE });
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "ready",
      error: null,
    });
    const list = ItemList.parse(await (await call("/items", { cookie })).json());
    expect(list.items).toHaveLength(1);
  });

  it("leaves a ready item as it was when the browser's page cannot be queued", async () => {
    const { cookie } = await createUser();
    const url = "https://example.com/kept";
    const { id } = SaveResponse.parse(await (await save(cookie, { url })).json());
    await drainQueue({ fetchPage: async () => ARTICLE });
    const send = vi.spyOn(testEnv.INGEST, "send").mockRejectedValueOnce(new Error("queue down"));
    const response = await save(cookie, { url, html: ARTICLE });
    send.mockRestore();
    expect(response.status).toBe(503);
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "ready",
      error: null,
    });
    const job = await env.DB.prepare(
      "SELECT status FROM jobs WHERE item_id = ? AND stage = 'snapshot'",
    )
      .bind(id)
      .first<{ status: string }>();
    expect(job?.status).toBe("done");
  });

  it("never answers a browser save with a deleted item or another member's (#266)", async () => {
    const owner = await createUser();
    const other = await createUser();
    const url = "https://example.com/shared-page";
    const theirs = SaveResponse.parse(
      await (await save(other.cookie, { url, html: ARTICLE })).json(),
    );
    await drainQueue();
    const first = SaveResponse.parse(
      await (await save(owner.cookie, { url, html: ARTICLE })).json(),
    );
    expect(first.id).not.toBe(theirs.id);
    // Nor does the answer tell that somebody else keeps it (#881).
    expect(first).not.toHaveProperty("keptBefore");
    await drainQueue();
    await env.DB.prepare("UPDATE items SET deleted_at = ? WHERE id = ?")
      .bind(Date.now(), first.id)
      .run();
    const again = SaveResponse.parse(
      await (await save(owner.cookie, { url, html: ARTICLE })).json(),
    );
    expect(again.id).not.toBe(first.id);
    expect(again).not.toHaveProperty("keptBefore");
    await drainQueue();
  });

  it("answers with the item while the server's capture is still being processed, and takes the browser's page on a later save", async () => {
    const { id: userId, cookie } = await createUser();
    const url = "https://example.com/in-flight";
    const first = SaveResponse.parse(await (await save(cookie, { url })).json());
    // Only the snapshot stage runs: the server's page is stored and extraction is still to come.
    queued.length = 0;
    await runStage(
      testEnv,
      { stage: "snapshot", userId, itemId: first.id },
      { fetchPage: async () => ARTICLE.replace("On saving things", "Teaser") },
    );
    expect(await (await call(`/items/${first.id}`, { cookie })).json()).toMatchObject({
      status: "extracting",
    });
    // No second item (decision 752): the run under way finishes with the server's page.
    const second = SaveResponse.parse(await (await save(cookie, { url, html: ARTICLE })).json());
    expect(second).toEqual({
      id: first.id,
      type: "article",
      status: "extracting",
      shelf: "reading",
      keptBefore: true,
    });
    await drainQueue();
    expect(await (await call(`/items/${first.id}`, { cookie })).json()).toMatchObject({
      status: "ready",
      title: "Teaser",
    });
    // The next save from the browser replaces the server's page, as decision 466 has it.
    const third = SaveResponse.parse(await (await save(cookie, { url, html: ARTICLE })).json());
    expect(third).toEqual({
      id: first.id,
      type: "article",
      status: "queued",
      shelf: "reading",
      keptBefore: true,
    });
    await drainQueue();
    expect(await (await call(`/items/${first.id}`, { cookie })).json()).toMatchObject({
      title: "On saving things",
    });
  });

  it("keeps a file the server stored when the browser saves a page at the same address", async () => {
    const { cookie } = await createUser();
    const url = "https://example.com/report";
    const { id } = SaveResponse.parse(await (await save(cookie, { url })).json());
    // Stands for a fetched PDF: a finished item whose server capture is a file, not a page.
    await env.DB.batch([
      env.DB.prepare("UPDATE items SET status = 'ready' WHERE id = ?").bind(id),
      env.DB.prepare(
        "INSERT INTO snapshots (id, user_id, item_id, r2_key, capture_method, content_hash, content_type, size, created_at, updated_at) SELECT ?, user_id, id, 'k', 'server', 'h', 'application/pdf', 1, 1, 1 FROM items WHERE id = ?",
      ).bind(crypto.randomUUID(), id),
    ]);
    queued.length = 0;
    const page = SaveResponse.parse(await (await save(cookie, { url, html: ARTICLE })).json());
    expect(page.id).toBe(id);
    const kept = await env.DB.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE item_id = ?")
      .bind(id)
      .first<{ n: number }>();
    expect(kept?.n).toBe(1);
    await drainQueue();
  });

  it("refuses a page the browser sent while it showed a bot wall", async () => {
    const { cookie } = await createUser();
    const wall = `<html><head><title>example-news.com</title></head><body><script src="https://ct.captcha-delivery.com/c.js"></script><iframe title="DataDome CAPTCHA" src="https://geo.captcha-delivery.com/captcha/"></iframe></body></html>`;
    const response = await save(cookie, { url: "https://example-news.com/b", html: wall });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: expect.stringMatching(/bot check \(DataDome\).*save again/),
    });
    expect(queued).toEqual([]);
  });

  it("fails a browser page that reached extraction as a bot wall, and the next save takes it", async () => {
    const { id: userId, cookie } = await createUser();
    const url = "https://example-news.com/c";
    const wall = `<html><head><title>example-news.com</title></head><body><iframe title="DataDome CAPTCHA" src="https://geo.captcha-delivery.com/captcha/"></iframe></body></html>`;
    // A wall that reached the pipeline another way than the save route (a stored client page).
    const { id } = SaveResponse.parse(await (await save(cookie, { url, html: ARTICLE })).json());
    await env.SNAPSHOTS.put(incomingKey(userId, id), wall);
    await drainQueue();
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/bot check \(DataDome\).*save it again/),
    });
    const again = SaveResponse.parse(await (await save(cookie, { url, html: ARTICLE })).json());
    expect(again.id).toBe(id);
    await drainQueue();
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "ready",
    });
  });

  it("fails a block page set in the site's menus, and the member's own page then fills the item (#694)", async () => {
    const { cookie } = await createUser();
    const url = "https://example-news.com/blocked-in-menus";
    const blocked = `<html><head><title>Your access has been blocked</title></head><body><nav>${"<a href='/x'>Politics</a> ".repeat(200)}</nav><main><article><h1>Your access has been blocked</h1><p>Our site's security protections triggered a block. If you think this was in error, email us. Please include how you got to this webpage and the Cloudflare Ray ID located at the bottom of the page.</p><p>If you would like to inquire about permission to access our content, email us as well.</p><p>Cloudflare Ray ID: a73045cafb6e5e16</p></article></main></body></html>`;
    const { id } = SaveResponse.parse(await (await save(cookie, { url })).json());
    await drainQueue({ fetchPage: async () => blocked });
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "failed",
      error: expect.stringMatching(/bot check \(Cloudflare\).*Safari on your iPhone/),
    });
    const again = SaveResponse.parse(await (await save(cookie, { url, html: ARTICLE })).json());
    expect(again.id).toBe(id);
    await drainQueue();
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "ready",
      title: "On saving things",
    });
  });

  it("is idempotent when a stage message is delivered twice", async () => {
    const { cookie } = await createUser();
    const { id } = SaveResponse.parse(
      await (await save(cookie, { url: "https://example.com/twice", html: ARTICLE })).json(),
    );
    queued.push({ ...(queued[0] as (typeof queued)[number]) });
    await drainQueue();
    const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE item_id = ?")
      .bind(id)
      .first<{ n: number }>()) ?? { n: 0 };
    expect(n).toBe(1);
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "ready",
    });
  });

  it("runs a stage once when its message is delivered to two consumers at the same time", async () => {
    const { id: userId, cookie } = await createUser();
    const { id } = SaveResponse.parse(
      await (await save(cookie, { url: "https://example.com/race", html: ARTICLE })).json(),
    );
    queued.length = 0;
    const fetchPage = vi.fn(async () => ARTICLE);
    const message = { stage: "snapshot" as const, userId, itemId: id };
    const results = await Promise.allSettled([
      runStage(testEnv, message, { fetchPage }),
      runStage(testEnv, message, { fetchPage }),
    ]);
    // One delivery took the stage; the other found it running and will be retried.
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(
      (results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason,
    ).toBeInstanceOf(StageBusy);
    expect(fetchPage).not.toHaveBeenCalled();
    const snapshots = await env.DB.prepare("SELECT capture_method FROM snapshots WHERE item_id = ?")
      .bind(id)
      .all();
    expect(snapshots.results.map((r) => r.capture_method)).toEqual(["client"]);
    // The retried delivery then finds the stage done and does nothing more.
    queued.length = 0;
    await runStage(testEnv, message, { fetchPage });
    await drainQueue();
    expect(fetchPage).not.toHaveBeenCalled();
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "ready",
    });
  });

  it("logs the content identifier that is stored", async () => {
    const { cookie } = await createUser();
    const { id } = SaveResponse.parse(
      await (await save(cookie, { url: "https://example.com/content-id", html: ARTICLE })).json(),
    );
    await drainQueue();
    const stored = await env.DB.prepare("SELECT id FROM contents WHERE item_id = ?")
      .bind(id)
      .first<{ id: string }>();
    const logged = await env.DB.prepare(
      "SELECT DISTINCT entity_id FROM changes WHERE entity = 'content' AND fields LIKE ?",
    )
      .bind(`%${id}%`)
      .all<{ entity_id: string }>();
    expect(logged.results.map((r) => r.entity_id)).toEqual([stored?.id]);
  });

  it("does not extract again once content is stored", async () => {
    const { id: userId, cookie } = await createUser();
    const { id } = SaveResponse.parse(
      await (await save(cookie, { url: "https://example.com/once", html: ARTICLE })).json(),
    );
    await drainQueue();
    const before = await env.DB.prepare("SELECT updated_at FROM contents WHERE item_id = ?")
      .bind(id)
      .first();
    queued.push({ stage: "extract", userId, itemId: id });
    await drainQueue();
    expect(
      await env.DB.prepare("SELECT updated_at FROM contents WHERE item_id = ?").bind(id).first(),
    ).toEqual(before);
  });

  it("retries later, without counting a failure, while another consumer holds the stage", async () => {
    const { id: userId, cookie } = await createUser();
    const { id } = SaveResponse.parse(
      await (await save(cookie, { url: "https://example.com/busy", html: ARTICLE })).json(),
    );
    await env.DB.prepare(
      "UPDATE jobs SET status = 'running', updated_at = ? WHERE item_id = ? AND stage = 'snapshot'",
    )
      .bind(Date.now(), id)
      .run();
    expect((await drainQueue(undefined, 6))[0]?.result).toBe("retry");
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "queued",
    });
    // A claim older than the lease belongs to a consumer that died, so it can be taken over.
    await env.DB.prepare("UPDATE jobs SET updated_at = 0 WHERE item_id = ? AND stage = 'snapshot'")
      .bind(id)
      .run();
    queued.push({ stage: "snapshot", userId, itemId: id });
    await drainQueue();
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "ready",
    });
  });

  it("marks the item failed when the pipeline cannot be started", async () => {
    const { cookie } = await createUser();
    const send = testEnv.INGEST.send;
    testEnv.INGEST.send = async () => {
      throw new Error("queue unavailable");
    };
    try {
      const response = await save(cookie, { url: "https://example.com/no-queue", html: ARTICLE });
      expect(response.status).toBe(503);
      const { id } = (await response.json()) as { id: string };
      expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
        status: "failed",
      });
    } finally {
      testEnv.INGEST.send = send;
    }
  });

  it("retries a failing stage, then marks the item failed on the last attempt", async () => {
    const { cookie } = await createUser();
    const failing = {
      fetchPage: async () => Promise.reject(new TryLater("The site could not be reached.")),
    };
    const { id } = SaveResponse.parse(
      await (await save(cookie, { url: "https://example.com/down" })).json(),
    );
    const message = queued[0];
    expect((await drainQueue(failing, 1))[0]?.result).toBe("retry");
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "queued",
    });
    queued.push(message as (typeof queued)[number]);
    expect((await drainQueue(failing, 6))[0]?.result).toBe("ack");
    expect(await (await call(`/items/${id}`, { cookie })).json()).toMatchObject({
      status: "failed",
      error: "The site could not be reached.",
    });
  });

  it("rejects what is not a web address", async () => {
    const { cookie } = await createUser();
    expect((await save(cookie, { url: "javascript:alert(1)" })).status).toBe(400);
    expect((await save(cookie, { url: "not a url" })).status).toBe(400);
    expect((await save(cookie, {})).status).toBe(400);
  });

  it("lists saved items with their processing state, newest first", async () => {
    const { cookie } = await createUser();
    await save(cookie, { url: "https://example.com/one", html: ARTICLE });
    await drainQueue();
    await save(cookie, { url: "https://example.com/two" });
    const { items } = (await (await call("/items", { cookie })).json()) as {
      items: { url: string; status: string }[];
    };
    expect(items.map((i) => [i.url, i.status])).toEqual([
      ["https://example.com/two", "queued"],
      ["https://example.com/one", "ready"],
    ]);
  });

  it("pages through the whole library", async () => {
    const { cookie } = await createUser();
    for (let i = 0; i < 5; i++) await save(cookie, { url: `https://example.com/p${i}` });
    const seen: string[] = [];
    let before: string | null = null;
    do {
      const query: string = before ? `&before=${encodeURIComponent(before)}` : "";
      const page = ItemList.parse(await (await call(`/items?limit=2${query}`, { cookie })).json());
      seen.push(...page.items.map((i) => i.url));
      before = page.next;
    } while (before);
    // Every item exactly once (saves in the same millisecond may come in either order).
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4].map((i) => `https://example.com/p${i}`));
    expect((await call("/items?before=nonsense", { cookie })).status).toBe(400);
  });

  it("records a 'saved' behaviour event", async () => {
    const { id: userId, cookie } = await createUser();
    const { id } = SaveResponse.parse(
      await (await save(cookie, { url: "https://example.com/event" })).json(),
    );
    const event = await env.DB.prepare(
      "SELECT kind, target_type, target_id FROM events WHERE user_id = ?",
    )
      .bind(userId)
      .first();
    expect(event).toEqual({ kind: "saved", target_type: "item", target_id: id });
  });
});
