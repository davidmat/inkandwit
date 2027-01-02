/** What an address answers with decides what an item is (#1077), and whether it is one (#1079). */
import { env } from "cloudflare:test";
import { Item, ItemContent, SaveResponse } from "@library/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makePdf, samplePaper } from "../../../packages/extractor/test/make-pdf";
import { titleFromName } from "../src/documents";
import { fetchPage, handleBatch, type PipelineMessage, type StageDeps } from "../src/pipeline";
import { useSharedWork } from "../src/shared-work";
import { fileName, retryAfter, whatCame, withHead } from "../src/what-came";
import { ARTICLE, call, createUser, drainQueue, noFetch, queued, testEnv } from "./helpers";
import { StandInShared } from "./shared";

const LONG = ARTICLE.replace(
  "</article>",
  `${"<p>More words of the page, so that it is long enough to be kept as it is.</p>".repeat(20)}</article>`,
);
const SHELL = `<html><body><div id="root"></div><script>${"x".repeat(900)}</script></body></html>`;
const SHORT = "<html><body><h1>Oh no</h1><p>We could not do that for you.</p></body></html>";

interface Answer {
  status?: number;
  type?: string | null;
  headers?: Record<string, string>;
  body: string | Uint8Array;
}
const respond = ({ status = 200, type = "text/html", headers = {}, body }: Answer) => {
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
  return new Response(bytes, {
    status,
    headers: { ...(type === null ? {} : { "content-type": type }), ...headers },
  });
};

let shared: StandInShared;
beforeEach(() => {
  queued.length = 0;
  shared = new StandInShared();
  useSharedWork(shared);
});
afterEach(() => {
  useSharedWork(null);
  queued.length = 0;
});

/** A site that gives `answer` to our server and `browser` (a status and a page) to a browser. */
function site(answer: Answer, browser?: () => Response | Promise<Response>) {
  const quickAction = vi.fn(
    browser ?? (async () => Response.json({ success: false }, { status: 422 })),
  );
  const models: string[] = [];
  const deps: StageDeps = {
    ...noFetch,
    fetchPage: (url, unrendered) =>
      fetchPage(
        { BROWSER: { quickAction } as never, DB: env.DB },
        url,
        async () => respond(answer),
        unrendered,
      ),
    fetchFile: async () => respond(answer),
    runner: (userId) => {
      const run = noFetch.runner?.(userId);
      return (model, body, workload) => {
        models.push(workload);
        // biome-ignore lint/style/noNonNullAssertion: the helpers' runner is always there
        return run!(model, body, workload);
      };
    },
  };
  return { deps, quickAction, models };
}
const shows = (status: number, result: string) => async () =>
  Response.json({ success: true, result, meta: { status } });

async function save(url: string) {
  const { cookie } = await createUser();
  const response = await call("/items", { method: "POST", cookie, body: JSON.stringify({ url }) });
  const { id } = SaveResponse.parse(await response.json());
  const look = async () => {
    const item = Item.parse(await (await call(`/items/${id}`, { cookie })).json());
    const answer = await call(`/items/${id}/content`, { cookie });
    return { item, content: answer.ok ? ItemContent.parse(await answer.json()) : null };
  };
  return { cookie, id, look };
}

describe("an item is what its address answers with (#1077)", () => {
  it("keeps a paper whose address has no ending as a PDF with its pages", async () => {
    const paper = await save("https://arxiv.org/pdf/1706.03762");
    const { deps, quickAction, models } = site({
      type: "application/pdf",
      body: makePdf([
        {
          texts: Array.from({ length: 30 }, (_, i) => ({
            text: `Line ${i}: attention is all a quiet library needs to read.`,
            x: 72,
            y: 80 + i * 14,
            size: 11,
          })),
        },
      ]),
    });
    await drainQueue(deps);
    const { item, content } = await paper.look();
    expect(item).toMatchObject({ type: "pdf", status: "ready", title: "1706.03762" });
    expect(JSON.stringify(content?.blocks)).toContain("quiet library");
    expect((await call(`/items/${paper.id}/layout`, { cookie: paper.cookie })).status).toBe(200);
    expect((await call(`/items/${paper.id}/file`, { cookie: paper.cookie })).status).toBe(200);
    expect(quickAction).not.toHaveBeenCalled();
    expect(models).not.toContain("repair");
    expect(shared.calls.filter(([name, kind]) => name === "keep" && kind === "fetch")).toEqual([]);
  });

  it.each([null, "text/plain", "application/x-pdf", "application/force-download"])(
    "knows a PDF served as %s by its first bytes",
    async (type) => {
      const file = await save(`https://files.example.com/${crypto.randomUUID()}.pdf`);
      await drainQueue(site({ type, body: samplePaper() }).deps);
      expect((await file.look()).item).toMatchObject({ type: "pdf", status: "ready", error: null });
    },
  );

  it("takes the first title from the name the server gives the file", async () => {
    const file = await save("https://files.example.com/download?id=12");
    const body = makePdf([{ texts: [{ text: "Hello", x: 72, y: 72, size: 12 }] }]);
    const headers = { "content-disposition": 'attachment; filename="Quiet_rooms.pdf"' };
    await drainQueue(site({ type: "application/octet-stream", headers, body }).deps);
    expect((await file.look()).item).toMatchObject({ type: "pdf", title: "Quiet rooms" });
  });

  it("takes a name the server gives a text file as it is, and decodes its address", async () => {
    const named = await save("https://files.example.com/download?id=13");
    const headers = { "content-disposition": 'attachment; filename="A%20B is 100%25.txt"' };
    await drainQueue(site({ type: "text/plain", headers, body: "One line.\n" }).deps);
    expect((await named.look()).item).toMatchObject({ status: "ready", title: "A%20B is 100%25" });

    const bare = await save("https://files.example.com/quiet%20rooms.txt");
    await drainQueue(site({ type: "text/plain", body: "One line.\n" }).deps);
    expect((await bare.look()).item).toMatchObject({ status: "ready", title: "quiet rooms" });
  });

  it("takes an ending off a title, and never a number", () => {
    expect(titleFromName("/pdf/1706.03762")).toBe("1706.03762");
    // An upload's name too: a year at its end says which one it is.
    expect(titleFromName("minutes.2024", false)).toBe("minutes.2024");
    expect(titleFromName("minutes.2024.pdf", false)).toBe("minutes.2024");
    expect(titleFromName("talk.mp3", false)).toBe("talk");
  });

  it("keeps a page behind a .pdf address as an article", async () => {
    const page = await save("https://github.com/example/papers/blob/main/attention.pdf");
    await drainQueue(site({ body: LONG }).deps);
    const { item, content } = await page.look();
    expect(item).toMatchObject({ type: "article", status: "ready" });
    expect(content?.blocks.length).toBeGreaterThan(3);
  });

  it("keeps a text and a Markdown file without a model reading them", async () => {
    const text = await save("https://www.example.com/rfc/rfc9110.txt");
    const first = site({
      type: "text/plain",
      body: "HTTP Semantics\r\n\r\nA family of\r\nprotocols.\r\n",
    });
    await drainQueue(first.deps);
    const txt = await text.look();
    expect(txt.item).toMatchObject({ type: "article", status: "ready", title: "rfc9110" });
    expect(txt.content?.blocks).toHaveLength(2);

    const markdown = await save("https://raw.example.com/quiet/main/README.md");
    const second = site({
      type: "text/plain",
      body: "# Quiet\n\nA small <b>library</b>.\n\n- one\n- two\n",
    });
    await drainQueue(second.deps);
    const md = await markdown.look();
    expect(md.item).toMatchObject({ status: "ready", title: "Quiet" });
    expect(md.content?.blocks.map((block) => block.type)).toEqual(["heading", "paragraph", "list"]);
    for (const { models, quickAction } of [first, second]) {
      expect(models).not.toContain("repair");
      expect(quickAction).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["photo", "image/png", "\x89PNG\r\n\x1a\n\0\0", /is a picture/],
    [
      "letter.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "PK\x03\x04\0\0",
      /does not read/,
    ],
    ["data", "application/json", '{"a":1}', /a JSON file/],
    ["feed", "application/rss+xml", "<?xml version='1.0'?><rss></rss>", /is a feed/],
    ["blob", "application/octet-stream", "\0\x01\x02\x03", /does not read/],
  ])("says at once that %s is nothing it reads", async (name, type, body, says) => {
    const item = await save(`https://files.example.com/${crypto.randomUUID()}/${name}`);
    const { deps, models, quickAction } = site({ type, body });
    expect((await drainQueue(deps)).map(({ result }) => result)).toEqual(["ack"]);
    const seen = await item.look();
    expect(seen.item.status).toBe("failed");
    expect(seen.item.error).toMatch(says);
    expect(seen.content).toBeNull();
    expect(models).toEqual([]);
    expect(quickAction).not.toHaveBeenCalled();
  });
});

describe("an address that says there is nothing to read (#1079)", () => {
  it.each([404, 410])("fails a page that answers %i both times, after one try", async (status) => {
    const page = await save(`https://news.example.com/${crypto.randomUUID()}`);
    const { deps } = site({ status, body: SHORT }, shows(status, LONG));
    expect((await drainQueue(deps)).map(({ result }) => result)).toEqual(["ack"]);
    const { item, content } = await page.look();
    expect(item.status).toBe("failed");
    expect(item.error).toMatch(/^news\.example\.com says there is no page .*Chrome extension/);
    expect(content).toBeNull();
    expect([...shared.kept.keys()]).toEqual([]);
  });

  it.each([500, 502, 504])(
    "tries a short page under %i again and never keeps it",
    async (status) => {
      const page = await save(`https://news.example.com/${crypto.randomUUID()}`);
      const { deps } = site({ status, body: SHORT }, shows(status, SHORT));
      expect((await drainQueue(deps)).map(({ result }) => result)).toEqual(["retry"]);
      expect((await page.look()).content).toBeNull();
      expect([...shared.kept.keys()]).toEqual([]);
    },
  );

  it("fails a file's address that answers 404, and tries one that answers 503 again", async () => {
    const gone = await save("https://papers.example.com/old/paper.pdf");
    const { deps, quickAction } = site({ status: 404, body: SHORT });
    expect((await drainQueue(deps)).map(({ result }) => result)).toEqual(["ack"]);
    const { item, content } = await gone.look();
    expect(item.status).toBe("failed");
    expect(item.error).toMatch(/there is no file at this address/);
    expect(content).toBeNull();
    expect(quickAction).not.toHaveBeenCalled();

    await save("https://papers.example.com/busy/paper.pdf");
    const busy = site({ status: 503, body: SHORT });
    expect((await drainQueue(busy.deps)).map(({ result }) => result)).toEqual(["retry"]);
  });

  it("waits for a browser that is busy, and keeps the shell only on the last try", async () => {
    const url = `https://app.example.com/${crypto.randomUUID()}`;
    const page = await save(url);
    const [message] = queued;
    let busy = true;
    const { deps } = site({ body: SHELL }, async () =>
      busy ? new Response("slow down", { status: 429 }) : shows(200, LONG)(),
    );
    expect((await drainQueue(deps)).map(({ result }) => result)).toEqual(["retry"]);
    expect((await page.look()).content).toBeNull();
    busy = false;
    queued.push(message as PipelineMessage);
    await drainQueue(deps, 2);
    const { item, content } = await page.look();
    expect(item.status).toBe("ready");
    expect(JSON.stringify(content?.blocks)).toContain("More words of the page");

    busy = true;
    const other = await save(`https://app.example.com/${crypto.randomUUID()}`);
    await drainQueue(deps, 6);
    expect((await other.look()).item.status).toBe("ready");
  });

  it("leaves a site alone for as long as it asks, and no longer than a stage may wait", async () => {
    const waits: (number | undefined)[] = [];
    for (const asked of ["120", "86400"]) {
      await save(`https://papers.example.com/${crypto.randomUUID()}.pdf`);
      const { deps } = site({ status: 429, headers: { "retry-after": asked }, body: "later" });
      const message = {
        body: queued.shift(),
        attempts: 1,
        ack() {},
        retry: (options?: QueueRetryOptions) => waits.push(options?.delaySeconds),
      };
      await handleBatch({ queue: "test", messages: [message] } as never, testEnv, deps);
    }
    expect(waits[0]).toBe(120);
    expect(waits[1]).toBeGreaterThan(600);
    expect(waits[1]).toBeLessThanOrEqual(16 * 60);
  });
});

describe("telling what came", () => {
  const tell = async (answer: Answer, address = "https://example.com/a") => {
    const { head, response } = await withHead(respond(answer));
    return whatCame(response, head, address);
  };

  it("reads the whole answer after looking at its start", async () => {
    const body = "word ".repeat(1000);
    const parts = [body.slice(0, 7), body.slice(7, 3000), body.slice(3000)];
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const part = parts.shift();
        if (part === undefined) controller.close();
        else controller.enqueue(new TextEncoder().encode(part));
      },
    });
    const { head, response } = await withHead(new Response(stream));
    expect(head.byteLength).toBe(1024);
    expect(await response.text()).toBe(body);
  });

  it("goes by the bytes, then the type, then the ending", async () => {
    expect(await tell({ type: "application/pdf", body: LONG })).toEqual({ kind: "page" });
    // A page or a text about PDFs is none, and a PDF may have other bytes in front of its mark.
    const about =
      '<!doctype html><html><head><meta name="description" content="What %PDF-1.7 means">';
    expect(await tell({ body: about })).toEqual({ kind: "page" });
    expect(await tell({ body: "<title>About</title><p>A file starts with %PDF-1.7" })).toEqual({
      kind: "page",
    });
    expect(await tell({ type: "text/plain", body: "A file starts with %PDF-1.7" })).toEqual({
      kind: "text",
      markdown: false,
    });
    expect(await tell({ type: null, body: "junk\n%PDF-1.7\n" })).toMatchObject({ type: "pdf" });
    expect(await tell({ type: "text/plain", body: LONG })).toEqual({ kind: "page" });
    expect(await tell({ type: null, body: "<title>Hi</title><p>There" })).toEqual({ kind: "page" });
    expect(await tell({ type: "text/markdown", body: "<p align=center>Hi</p>" })).toEqual({
      kind: "text",
      markdown: true,
    });
    expect(
      await tell({
        type: "application/zip",
        body: "PK\x03\x04\n\0\0\0\0\0\0\0\0\0\0mimetypeapplication/epub+zip",
      }),
    ).toMatchObject({ kind: "file", type: "epub", mediaType: "application/epub+zip" });
    expect(
      await tell({ type: null, body: "ID3\0\0" }, "https://example.com/talk.mp3"),
    ).toMatchObject({ kind: "file", type: "audio" });
    // As Wikimedia sends its recordings.
    expect(await tell({ type: "application/ogg", body: "OggS\0\x02" })).toEqual({
      kind: "file",
      type: "audio",
      mediaType: "audio/ogg",
    });
    expect(await tell({ type: "application/xhtml+xml", body: "<?xml version='1.0'?>" })).toEqual({
      kind: "page",
    });
  });

  it("reads a file's name and how long to wait", () => {
    const named = (value: string) =>
      fileName(new Response("", { headers: { "content-disposition": value } }));
    expect(named("attachment; filename*=UTF-8''Stille%20Zimmer.pdf; filename=x.pdf")).toBe(
      "Stille Zimmer.pdf",
    );
    expect(named('inline; filename="../../etc/a.pdf"')).toBe("a.pdf");
    expect(named("inline")).toBeNull();
    const seconds = (value: string) =>
      retryAfter(new Response("", { headers: { "retry-after": value } }), 0);
    expect(seconds("30")).toBe(30);
    expect(seconds("Thu, 01 Jan 1970 00:01:00 GMT")).toBe(60);
    expect(seconds("soon")).toBe(0);
  });
});
