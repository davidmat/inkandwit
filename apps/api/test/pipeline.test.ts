import { env } from "cloudflare:test";
import { visibleText } from "@library/extractor/server";
import { MAX_UPLOAD_BYTES } from "@library/schema";
import { describe, expect, it, vi } from "vitest";
import { gatewayRunner, modelsFor, workloadConfig } from "../src/ai";
import { Library, STAGE_LEASE_MS } from "../src/library";
import { StageSkipped, storeMedia, transcribeStored } from "../src/media";
import {
  BUSY_RETRY_SECONDS,
  fetchFile,
  fetchPage,
  handleBatch,
  MAX_ATTEMPTS,
  messageOf,
  meteredRepair,
  type PipelineMessage,
  recoverStalledJobs,
  repairText,
  STALLED_AFTER_MS,
} from "../src/pipeline";
import recorded from "./fixtures/repair-response.json";
import { ARTICLE, call, createUser, drainQueue, noFetch, queued, testEnv } from "./helpers";
import { article, clearQueue, saveAndProcess } from "./intelligence";

const longPage = `<html><body><article>${"<p>Readable server-rendered text. </p>".repeat(40)}</article></body></html>`;
const wall = `<html><head><title>example-news.com</title></head><body><script src="https://ct.captcha-delivery.com/c.js"></script><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=TEST" title="DataDome CAPTCHA"></iframe></body></html>`;
const shell = `<html><body><div id="root"></div><script>${"x".repeat(5000)}</script></body></html>`;

describe("server fetch", () => {
  it("uses the plain response when it has content", async () => {
    const browser = { quickAction: vi.fn() };
    const { html } = await fetchPage(
      { BROWSER: browser as never, DB: env.DB },
      "https://example.com/",
      async () => new Response(longPage),
    );
    expect(html).toBe(longPage);
    expect(browser.quickAction).not.toHaveBeenCalled();
  });

  it("falls back to Browser Rendering for a script shell", async () => {
    const browser = {
      quickAction: vi.fn(async () => Response.json({ success: true, result: longPage, meta: {} })),
    };
    const { html } = await fetchPage(
      { BROWSER: browser as never, DB: env.DB },
      "https://app.example.com/",
      async () => new Response(shell),
    );
    expect(visibleText(shell)).toBe("");
    expect(html).toBe(longPage);
    expect(browser.quickAction).toHaveBeenCalledWith(
      "content",
      expect.objectContaining({ url: "https://app.example.com/" }),
    );
  });

  it("falls back to Browser Rendering when the plain fetch fails", async () => {
    const browser = {
      quickAction: vi.fn(async () => Response.json({ success: true, result: longPage, meta: {} })),
    };
    const { html } = await fetchPage(
      { BROWSER: browser as never, DB: env.DB },
      "https://example.com/",
      async () => new Response("no", { status: 403 }),
    );
    expect(html).toBe(longPage);
  });

  it("refuses a private address before Browser Rendering sees it (#248)", async () => {
    const browser = { quickAction: vi.fn() };
    const plain = vi.fn(async () => new Response(longPage));
    await expect(
      fetchPage(
        { BROWSER: browser as never, DB: env.DB },
        "http://169.254.169.254/latest/meta-data",
        plain,
      ),
    ).rejects.toBeInstanceOf(StageSkipped);
    expect(plain).not.toHaveBeenCalled();
    expect(browser.quickAction).not.toHaveBeenCalled();
  });

  it("refuses a page that redirects to a private address (#248)", async () => {
    const browser = { quickAction: vi.fn() };
    const redirect = async () =>
      new Response(null, { status: 302, headers: { Location: "http://10.0.0.5/admin" } });
    await expect(
      fetchPage({ BROWSER: browser as never, DB: env.DB }, "https://example.com/", redirect),
    ).rejects.toBeInstanceOf(StageSkipped);
    expect(browser.quickAction).not.toHaveBeenCalled();
  });

  it("refuses a redirect loop and a redirect to a non-web address without rendering", async () => {
    const browser = { quickAction: vi.fn() };
    let hop = 0;
    const loop = async () =>
      new Response(null, { status: 302, headers: { Location: `https://example.com/${++hop}` } });
    await expect(
      fetchPage({ BROWSER: browser as never, DB: env.DB }, "https://example.com/", loop),
    ).rejects.toThrow(/too many times/);
    const scheme = async () =>
      new Response(null, { status: 302, headers: { Location: "javascript:alert(1)" } });
    await expect(
      fetchPage({ BROWSER: browser as never, DB: env.DB }, "https://example.com/", scheme),
    ).rejects.toThrow(/not a web page/);
    expect(browser.quickAction).not.toHaveBeenCalled();
  });

  it("stops reading a page past its size and refuses it, without rendering it (#248)", async () => {
    const browser = {
      quickAction: vi.fn(async () => Response.json({ success: true, result: longPage, meta: {} })),
    };
    let pulled = 0;
    const endless = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled++;
            controller.enqueue(new Uint8Array(1024 * 1024).fill(97));
          },
        }),
      );
    await expect(
      fetchPage({ BROWSER: browser as never, DB: env.DB }, "https://example.com/", endless),
    ).rejects.toThrow(StageSkipped);
    expect(pulled).toBeLessThan(15);
    // Browser Rendering would fetch the same page again, with no limit.
    expect(browser.quickAction).not.toHaveBeenCalled();
  });
});

describe("files fetched by the server (#248)", () => {
  it("skips a file that is not on a public host, without fetching it", async () => {
    await expect(fetchFile("http://10.0.0.7/paper.pdf")).rejects.toBeInstanceOf(StageSkipped);
    await expect(fetchFile("file:///etc/passwd")).rejects.toBeInstanceOf(StageSkipped);
  });

  it("refuses a document over the upload limit by its stated size, before storing it", async () => {
    const put = vi.fn();
    const response = new Response("x", {
      headers: {
        "content-length": String(MAX_UPLOAD_BYTES + 1),
        "content-type": "application/pdf",
      },
    });
    await expect(
      storeMedia({ put } as never, "k", response, MAX_UPLOAD_BYTES),
    ).rejects.toBeInstanceOf(StageSkipped);
    expect(put).not.toHaveBeenCalled();
  });

  it("stops transcribing when the stored file ends before its size", async () => {
    const transcribe = vi.fn(async () => ({ cues: [], language: null, duration: 1 }));
    const bucket = {
      head: async () => ({ size: 1000, httpMetadata: { contentType: "audio/mpeg" } }),
      get: async (key: string) =>
        key.includes("partial") ? null : { arrayBuffer: async () => new ArrayBuffer(0) },
      put: async () => {},
      delete: async () => {},
    };
    await expect(
      transcribeStored(bucket as never, { transcribeChunkBytes: 100, transcribe } as never, {
        key: "media/key",
        partial: "partial",
        priority: "essential",
      }),
    ).rejects.toThrow(/ended before its size/);
    expect(transcribe).not.toHaveBeenCalled();
  });
});

describe("storing a media file sent without its size (#248)", () => {
  it("stops reading past the limit instead of holding the whole file", async () => {
    let pulled = 0;
    const endless = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(1024));
        },
      }),
      { headers: { "Content-Type": "audio/mpeg" } },
    );
    await expect(
      storeMedia(env.SNAPSHOTS, "test/unsized.mp3", endless, 10_000),
    ).rejects.toBeInstanceOf(StageSkipped);
    expect(pulled).toBeLessThan(20);
    expect(await env.SNAPSHOTS.head("test/unsized.mp3")).toBeNull();
  });
});

describe("server fetch behind a bot wall", () => {
  it("renders the page when the plain fetch gets a captcha", async () => {
    const browser = {
      quickAction: vi.fn(async () => Response.json({ success: true, result: longPage, meta: {} })),
    };
    const { html } = await fetchPage(
      { BROWSER: browser as never, DB: env.DB },
      "https://www.example-news.com/a.html",
      async () => new Response(wall, { status: 403 }),
    );
    expect(html).toBe(longPage);
  });

  it("refuses the page, naming the wall and the extension, when rendering gets one too", async () => {
    const browser = {
      quickAction: vi.fn(async () => Response.json({ success: true, result: wall, meta: {} })),
    };
    const fetching = fetchPage(
      { BROWSER: browser as never, DB: env.DB },
      "https://www.example-news.com/a.html",
      async () => new Response(wall, { status: 403 }),
    );
    await expect(fetching).rejects.toBeInstanceOf(StageSkipped);
    await expect(fetching).rejects.toThrow(
      /example-news\.com answered .* bot check \(DataDome\).*Chrome extension/,
    );
  });

  const answered = (status: number, result: string) => ({
    quickAction: vi.fn(async () => Response.json({ success: true, result, meta: { status } })),
  });
  const refusal = "<html><body><h1>Not today</h1><p>This page is not for you.</p></body></html>";
  const refusedFetch = (status: number, result: string) =>
    fetchPage(
      { BROWSER: answered(status, result) as never, DB: env.DB },
      "https://www.example-news.com/a.html",
      async () => new Response(refusal, { status }),
    );

  it("never keeps a refusal in words no wall uses, and says how to save the page (#694)", async () => {
    await expect(refusedFetch(403, refusal)).rejects.toBeInstanceOf(StageSkipped);
    await expect(refusedFetch(403, refusal)).rejects.toThrow(
      /^example-news\.com refused to give .*Chrome extension.*Safari on your iPhone/,
    );
  });

  it("tries again when the site asks to be asked less", async () => {
    await expect(refusedFetch(429, refusal)).rejects.not.toBeInstanceOf(StageSkipped);
    await expect(refusedFetch(429, refusal)).rejects.toThrow(/having trouble, or is too busy/);
  });

  it("keeps a whole page whatever status the site gives it", async () => {
    const { html } = await refusedFetch(
      403,
      longPage.replace("</article>", `${"<p>More of it. </p>".repeat(60)}</article>`),
    );
    expect(html).toContain("More of it");
  });

  it("fails at once when rendering answers that it could not load the page", async () => {
    const browser = {
      quickAction: vi.fn(async () => Response.json({ success: false }, { status: 422 })),
    };
    await expect(
      fetchPage(
        { BROWSER: browser as never, DB: env.DB },
        "https://www.example-news.com/a.html",
        async () => new Response(wall, { status: 403 }),
      ),
    ).rejects.toBeInstanceOf(StageSkipped);
  });

  it("never keeps a captcha served with status 200, and retries when rendering fails", async () => {
    const browser = { quickAction: vi.fn(async () => Promise.reject(new Error("rate limited"))) };
    const fetching = fetchPage(
      { BROWSER: browser as never, DB: env.DB },
      "https://www.example-news.com/a.html",
      async () => new Response(wall),
    );
    // An ordinary error: the queue tries again, since rendering was never tried successfully.
    await expect(fetching).rejects.not.toBeInstanceOf(StageSkipped);
    await expect(fetching).rejects.toThrow(/bot check \(DataDome\)[^(]*$/);
  });
});

describe("server fetch when Browser Rendering is unavailable", () => {
  it("keeps a short plain response when rendering throws", async () => {
    const short = "<html><body><p>A short note.</p></body></html>";
    const browser = { quickAction: vi.fn(async () => Promise.reject(new Error("rate limited"))) };
    const unrendered = vi.fn(async () => {});
    expect(
      await fetchPage(
        { BROWSER: browser as never, DB: env.DB },
        "https://example.com/",
        async () => new Response(short),
        unrendered,
      ),
    ).toEqual({ html: short, address: "https://example.com/" });
    // Whoever asked is told that the page may hold more (decision 1510).
    expect(unrendered).toHaveBeenCalledExactlyOnceWith("failed");
  });

  it("fails when neither works", async () => {
    const browser = { quickAction: vi.fn(async () => new Response("not json", { status: 500 })) };
    await expect(
      fetchPage(
        { BROWSER: browser as never, DB: env.DB },
        "https://example.com/",
        async () => new Response("", { status: 404 }),
      ),
    ).rejects.toThrow(/needs a browser to be read/);
  });
});

describe("model repair through AI Gateway", () => {
  // The whole answer is asked for, to know its status, and given up in time (decision 1802).
  const whole = { returnRawResponse: true, signal: expect.any(AbortSignal) };

  it("calls the repair route by its workload alias on the configured gateway, metered", async () => {
    const run = vi.fn(async () => recorded);
    const user = await createUser();
    const ai = { AI: { run } as never, AI_GATEWAY_ID: "library" as const };
    const repair = meteredRepair(await modelsFor(env, user.id, gatewayRunner(ai, user.id)));
    const markdown = await repair({
      html: "<ul><li>First link</li></ul>",
      url: "https://example.com/",
    });
    expect(markdown).toBe(
      "# Reading list\n\n- First link about extraction\n- Second link about passkeys",
    );
    const [model, input, options] = run.mock.calls[0] as unknown as [
      string,
      { messages: { role: string }[]; system?: string },
      unknown,
    ];
    expect(model).toBe(workloadConfig(env).repair?.model);
    // The default is an Anthropic model, which takes the system prompt apart (decision 179).
    expect(model).toMatch(/^anthropic\//);
    expect(typeof input.system).toBe("string");
    expect(input.messages.map((m) => m.role)).toEqual(["user"]);
    expect(options).toEqual({
      gateway: { id: "library", metadata: { userId: user.id, workload: "repair" } },
      // The gateway keeps the call's figures and none of its text (criterion 15, decision 842).
      extraHeaders: { "cf-aig-collect-log-payload": "false" },
      ...whole,
    });
    const usage = await env.DB.prepare("SELECT workload, priority FROM usage WHERE user_id = ?")
      .bind(user.id)
      .all();
    expect(usage.results).toEqual([{ workload: "repair", priority: "essential" }]);
  });

  it("asks the fallback in its own request shape when the default model fails", async () => {
    const run = vi.fn(async (model: string) => {
      if (model === workloadConfig(env).repair?.model) throw new Error("upstream unavailable");
      return recorded;
    });
    const user = await createUser();
    const ai = { AI: { run } as never, AI_GATEWAY_ID: "library" as const };
    const repair = meteredRepair(await modelsFor(env, user.id, gatewayRunner(ai, user.id)));
    expect(
      await repair({ html: "<ul><li>First link</li></ul>", url: "https://example.com/" }),
    ).toBe("# Reading list\n\n- First link about extraction\n- Second link about passkeys");
    const [model, input] = run.mock.calls[1] as unknown as [
      string,
      { messages: { role: string }[]; system?: string },
    ];
    expect(model).toBe(workloadConfig(env).repair?.fallback);
    // A Workers AI model keeps the system prompt among the messages.
    expect(input.system).toBeUndefined();
    expect(input.messages.map((m) => m.role)).toEqual(["system", "user"]);
  });

  it("sends a pinned provider as the only provider the gateway may use", async () => {
    const run = vi.fn(async () => ({}));
    const runner = gatewayRunner({ AI: { run } as never, AI_GATEWAY_ID: "library" }, "u1");
    await runner("google/model", { contents: [] }, "watch", { provider: "google-ai-studio" });
    await runner("@cf/some/model", { messages: [] }, "summarise", {});
    expect(run.mock.calls.map((c) => (c as unknown[])[2])).toEqual([
      {
        gateway: { id: "library", metadata: { userId: "u1", workload: "watch" } },
        extraHeaders: {
          "cf-aig-collect-log-payload": "false",
          "cf-aig-allowed-providers": "google-ai-studio",
        },
        ...whole,
      },
      {
        gateway: { id: "library", metadata: { userId: "u1", workload: "summarise" } },
        extraHeaders: { "cf-aig-collect-log-payload": "false" },
        ...whole,
      },
    ]);
  });

  it("sends sound as a stream to Workers AI itself, which the gateway does not pass on", async () => {
    const run = vi.fn(async () => ({}));
    const runner = gatewayRunner({ AI: { run } as never, AI_GATEWAY_ID: "library" }, "u1");
    const audio = { body: new Uint8Array([1, 2]), contentType: "audio/mpeg" };
    await runner("@cf/some/speech", { audio, punctuate: true }, "transcribe", {});
    const [, body, options] = run.mock.calls[0] as unknown as [string, never, object];
    expect((body as { audio: { body: unknown } }).audio.body).toBeInstanceOf(ReadableStream);
    expect(options).not.toHaveProperty("gateway");
  });

  it("pins Google models to Google AI Studio, where the gateway holds the key", () => {
    expect(workloadConfig(env).providers).toEqual({ google: "google-ai-studio" });
  });

  it("strips a code fence and rejects empty replies", () => {
    expect(repairText("# Title")).toBe("# Title");
    expect(() => repairText("  ")).toThrow();
  });
});

describe("stalled stages", () => {
  const stalled = Date.now() - STALLED_AFTER_MS - 1000;
  const job = (itemId: string) =>
    env.DB.prepare(
      "SELECT status, attempts, error FROM jobs WHERE item_id = ? AND stage = 'enrich'",
    )
      .bind(itemId)
      .first<{ status: string; attempts: number; error: string | null }>();
  const stall = (itemId: string, status: string, attempts: number) =>
    env.DB.prepare(
      "UPDATE jobs SET status = ?, attempts = ?, updated_at = ? WHERE item_id = ? AND stage = 'enrich'",
    )
      .bind(status, attempts, stalled, itemId)
      .run();

  it("runs a stage again when its consumer died or its message was lost", async () => {
    const user = await createUser();
    const itemId = await saveAndProcess(
      user.cookie,
      "https://example.com/stalled",
      article("Stalled", [
        "A page whose summary never arrived, long enough to be read. ".repeat(8),
      ]),
    );
    // A consumer died holding the stage: it is running, and nothing will deliver it again.
    await stall(itemId, "running", 1);
    clearQueue();
    expect(await recoverStalledJobs(testEnv)).toMatchObject({ requeued: 1, failed: 0 });
    expect(queued).toContainEqual({ stage: "enrich", userId: user.id, itemId });
    expect(await job(itemId)).toMatchObject({ status: "queued", attempts: 2 });
    // It was looked at just now, so the next sweep leaves it alone.
    clearQueue();
    expect(await recoverStalledJobs(testEnv)).toMatchObject({ requeued: 0, failed: 0 });
    expect(queued).toEqual([]);

    // A queued stage whose message never came is sent again too.
    await stall(itemId, "queued", 2);
    expect(await recoverStalledJobs(testEnv)).toMatchObject({ requeued: 1 });
    expect(queued).toContainEqual({ stage: "enrich", userId: user.id, itemId });
    // A requeue counts as an attempt, so a message that never arrives is given up on too.
    expect(await job(itemId)).toMatchObject({ status: "queued", attempts: 3 });
    clearQueue();

    // A queue that refuses one job does not stop the sweep, and the job is tried again later.
    await stall(itemId, "queued", 3);
    const refusing = {
      ...testEnv,
      INGEST: { send: vi.fn().mockRejectedValue(new Error("queue down")) } as unknown as Queue,
    };
    expect(await recoverStalledJobs(refusing)).toMatchObject({ requeued: 0, failed: 0 });
    await env.DB.prepare("UPDATE jobs SET status = 'done' WHERE item_id = ? AND stage = 'enrich'")
      .bind(itemId)
      .run();
  });

  it("fails a stage for good once it has stalled as often as a message is retried", async () => {
    const user = await createUser();
    const itemId = await saveAndProcess(
      user.cookie,
      "https://example.com/never",
      article("Never", [
        "A page whose summary can never be made, long enough to be read. ".repeat(8),
      ]),
    );
    await stall(itemId, "running", MAX_ATTEMPTS);
    clearQueue();
    expect(await recoverStalledJobs(testEnv)).toMatchObject({ requeued: 0, failed: 1 });
    expect(queued).toEqual([]);
    expect(await job(itemId)).toMatchObject({ status: "failed" });
    const item = await new Library(env.DB, user.id).getItem(itemId);
    expect(item?.enrichment).toBe("failed");
  });

  /** A page saved from its address, with nothing of it done yet. */
  const waiting = async (cookie: string) => {
    const url = `https://example.com/waiting-${crypto.randomUUID()}`;
    const answer = await call("/items", { method: "POST", cookie, body: JSON.stringify({ url }) });
    return ((await answer.json()) as { id: string }).id;
  };
  const sweeps = async (itemId: string, times: number) => {
    let sent = 0;
    for (let i = 0; i < times; i++) {
      await env.DB.prepare(
        "UPDATE jobs SET updated_at = ? WHERE item_id = ? AND status IN ('queued', 'running')",
      )
        .bind(stalled, itemId)
        .run();
      clearQueue();
      await recoverStalledJobs(testEnv);
      sent += queued.filter((message) => "itemId" in message && message.itemId === itemId).length;
    }
    clearQueue();
    return sent;
  };
  /** The faults told to the keeper while this runs, by their names. */
  const faults = async (during: () => Promise<void>) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await during();
      return JSON.stringify([log.mock.calls, error.mock.calls]).match(/stage\.failed/g) ?? [];
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  };

  it("leaves an item in Deleted as it is, and runs its stage once it is restored (#822)", async () => {
    const user = await createUser();
    for (const state of ["queued", "running"]) {
      clearQueue();
      const itemId = await waiting(user.cookie);
      await call(`/items/${itemId}`, { method: "DELETE", cookie: user.cookie });
      // Its message arrives, finds nothing to do and is gone.
      await drainQueue(noFetch);
      await env.DB.prepare("UPDATE jobs SET status = ? WHERE item_id = ?")
        .bind(state, itemId)
        .run();
      const told = await faults(async () => {
        expect(await sweeps(itemId, MAX_ATTEMPTS + 2)).toBe(0);
        // A run that was under way when the item went, and failed for good, fails nothing either.
        await new Library(env.DB, user.id).recordFailure(itemId, "snapshot", "it did not answer");
      });
      expect(told).toEqual([]);
      const row = await env.DB.prepare("SELECT status FROM items WHERE id = ?")
        .bind(itemId)
        .first<{ status: string }>();
      expect(row?.status).toBe("queued");

      const restored = await call(`/items/${itemId}/restore`, {
        method: "POST",
        cookie: user.cookie,
      });
      expect(restored.status).toBe(200);
      expect(await sweeps(itemId, 1)).toBe(1);
      queued.push({ stage: "snapshot", userId: user.id, itemId });
      await drainQueue({ ...noFetch, fetchPage: async () => ARTICLE });
      const item = await new Library(env.DB, user.id).getItem(itemId);
      expect(item).toMatchObject({ status: "ready", enrichment: "done" });
    }
  });

  it("tells no fault and starts nothing for an item that went to Deleted while its stage ran (#822)", async () => {
    const user = await createUser();
    for (const stage of ["snapshot", "transcribe"] as const) {
      for (const deleted of [true, false]) {
        clearQueue();
        const itemId = await waiting(user.cookie);
        clearQueue();
        await env.DB.prepare(
          `INSERT OR REPLACE INTO jobs (id, user_id, item_id, stage, target_id, status, attempts, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', 'queued', 0, 1, 1)`,
        )
          .bind(crypto.randomUUID(), user.id, itemId, stage)
          .run();
        // A mistake of ours in the middle of the run, on the message's last try.
        const broken = async (): Promise<never> => {
          if (deleted)
            await env.DB.prepare("UPDATE items SET deleted_at = 1 WHERE id = ?").bind(itemId).run();
          throw new ReferenceError("pages is not defined");
        };
        const claim = vi.spyOn(Library.prototype, "claim").mockImplementation(broken);
        const message = { stage, userId: user.id, itemId } as const;
        let ran: string[] = [];
        const told = await faults(async () => {
          queued.push(message);
          ran = (await drainQueue(noFetch, MAX_ATTEMPTS)).map(({ body }) => body.stage);
        });
        claim.mockRestore();
        expect(told.length > 0, `${stage} ${deleted}`).toBe(!deleted);
        // A failed transcript is followed by the summary, and one that waits by nothing.
        expect(ran).toEqual(stage === "transcribe" && !deleted ? [stage, "enrich"] : [stage]);
      }
    }
  });

  it("ends the summary of an item marked do not process, whatever the sweeps (#822)", async () => {
    const user = await createUser();
    const itemId = await saveAndProcess(
      user.cookie,
      "https://example.com/marked-while-it-waits",
      article("Marked", ["A page marked while its summary waits for its turn. ".repeat(8)]),
    );
    await stall(itemId, "queued", 0);
    await env.DB.prepare("UPDATE items SET enrichment = 'pending' WHERE id = ?").bind(itemId).run();
    await call(`/items/${itemId}`, {
      method: "PATCH",
      cookie: user.cookie,
      body: JSON.stringify({ doNotProcess: true }),
    });
    const told = await faults(async () => {
      clearQueue();
      queued.push({ stage: "enrich", userId: user.id, itemId });
      await drainQueue(noFetch);
      expect(await job(itemId)).toMatchObject({ status: "done" });
      expect(await sweeps(itemId, MAX_ATTEMPTS + 2)).toBe(0);
    });
    expect(told).toEqual([]);
    const item = await new Library(env.DB, user.id).getItem(itemId);
    expect(item?.enrichment).toBe("skipped");

    // One that has its summary already, and was to get another, still has it.
    await stall(itemId, "queued", 0);
    await env.DB.prepare("UPDATE items SET enrichment = 'done' WHERE id = ?").bind(itemId).run();
    queued.push({ stage: "enrich", userId: user.id, itemId });
    await drainQueue(noFetch);
    expect(await job(itemId)).toMatchObject({ status: "done" });
    expect((await new Library(env.DB, user.id).getItem(itemId))?.enrichment).toBe("done");
  });

  it("leaves no stage it claimed running, for an item in Deleted or marked (#822)", async () => {
    const user = await createUser();
    const STAGES = ["snapshot", "extract", "transcribe", "visual", "enrich"] as const;
    const TARGETED = [
      ["transcribe", "https://cdn.example/a.mp3"],
      ["visual", "picture-of-nothing"],
      ["connect", "no-such-highlight"],
    ] as const;
    const jobs = [...STAGES.map((stage) => [stage, ""] as const), ...TARGETED];
    for (const change of ["deleted_at = 1", "do_not_process = 1"]) {
      const itemId = await saveAndProcess(
        user.cookie,
        `https://example.com/every-stage-${change.length}`,
        article("Every stage", ["A page every stage of the queue is asked about. ".repeat(8)]),
      );
      clearQueue();
      await env.DB.batch([
        env.DB.prepare(`UPDATE items SET ${change} WHERE id = ?`).bind(itemId),
        env.DB.prepare("DELETE FROM jobs WHERE item_id = ?").bind(itemId),
        ...jobs.map(([stage, target]) =>
          env.DB.prepare(
            `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, attempts, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'queued', 0, 1, 1)`,
          ).bind(crypto.randomUUID(), user.id, itemId, stage, target),
        ),
      ]);
      for (const [stage, target] of jobs) {
        queued.push(messageOf(user.id, itemId, stage, target));
        await drainQueue({ ...noFetch, fetchPage: async () => ARTICLE });
      }
      const { results } = await env.DB.prepare(
        "SELECT stage, target_id FROM jobs WHERE item_id = ? AND status = 'running'",
      )
        .bind(itemId)
        .all();
      expect(results, change).toEqual([]);
    }
  });

  it("waits out the holder's lease when a stage is busy, instead of using up the retries", async () => {
    const user = await createUser();
    const itemId = await saveAndProcess(
      user.cookie,
      "https://example.com/busy",
      article("Busy", ["A page whose summary is being made by another delivery. ".repeat(8)]),
    );
    await env.DB.prepare(
      "UPDATE jobs SET status = 'running', updated_at = ? WHERE item_id = ? AND stage = 'enrich'",
    )
      .bind(Date.now(), itemId)
      .run();
    const retry = vi.fn();
    await handleBatch(
      {
        queue: "test",
        messages: [
          {
            id: "m1",
            timestamp: new Date(),
            body: { stage: "enrich", userId: user.id, itemId },
            attempts: 2,
            ack: vi.fn(),
            retry,
          },
        ],
        ackAll() {},
        retryAll() {},
      } as unknown as MessageBatch<PipelineMessage>,
      testEnv,
      noFetch,
    );
    expect(retry).toHaveBeenCalledWith({ delaySeconds: BUSY_RETRY_SECONDS });
    // Longer than the lease, so the next delivery can take the stage if its holder died.
    expect(BUSY_RETRY_SECONDS * 1000).toBeGreaterThan(STAGE_LEASE_MS);
    await env.DB.prepare("UPDATE jobs SET status = 'done' WHERE item_id = ? AND stage = 'enrich'")
      .bind(itemId)
      .run();
  });
});
