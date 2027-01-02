/**
 * Files the library is given (part 4 of the parser's review, #1108 to #1117): what can never be
 * read fails once with a sentence, a long text is kept to what a row holds, what is missing is
 * said, and a file added twice is one item.
 */
import { env } from "cloudflare:test";
import { contentText } from "@library/reader/text";
import { type Block, Item, ItemContent, MAX_PDF_BYTES, SaveResponse } from "@library/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { makeEpub } from "../../../packages/extractor/test/make-epub";
import { makePdf, samplePaper } from "../../../packages/extractor/test/make-pdf";
import { fileSnapshotKey, pageLayout, uploadMediaType } from "../src/documents";
import { storageLimitBytes } from "../src/fair-use";
import { Library } from "../src/library";
import { asLaidOut, textOf } from "../src/stages/extract";
import { fitBlocks, storedBytes, whatIsMissing } from "../src/stored-content";
import { call, createUser, drainQueue, noFetch, resetModels } from "./helpers";
import { clearQueue } from "./intelligence";

beforeEach(() => {
  resetModels();
  clearQueue();
});

const bytesOf = (text: string) => new TextEncoder().encode(text);

async function upload(cookie: string, name: string, type: string, bytes: Uint8Array) {
  return call(`/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    cookie,
    body: bytes,
    headers: { "Content-Type": type, "Content-Length": String(bytes.byteLength) },
  });
}
async function added(cookie: string, name: string, type: string, bytes: Uint8Array) {
  const response = await upload(cookie, name, type, bytes);
  expect(response.status).toBe(202);
  const { id } = SaveResponse.parse(await response.json());
  await drainQueue();
  return id;
}
const itemOf = async (cookie: string, id: string) =>
  Item.parse(await (await call(`/items/${id}`, { cookie })).json());
const contentOf = async (cookie: string, id: string) =>
  ItemContent.parse(await (await call(`/items/${id}/content`, { cookie })).json());
const extractJob = (id: string) =>
  env.DB.prepare(
    "SELECT status, attempts, again_at FROM jobs WHERE item_id = ? AND stage = 'extract'",
  )
    .bind(id)
    .first<{ status: string; attempts: number; again_at: number | null }>();

const PDF = "application/pdf";
const EPUB = "application/epub+zip";
const HEX = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const lockedPdf = () =>
  bytesOf(
    new TextDecoder()
      .decode(samplePaper())
      .replace(
        /trailer\n<< /,
        `trailer\n<< /Encrypt << /Filter /Standard /V 1 /R 2 /O <${HEX}> /U <${HEX}> /P -4 >> /ID [<${HEX.slice(0, 32)}> <${HEX.slice(0, 32)}>] `,
      ),
  );
const book = (chapters: string[]) =>
  makeEpub(
    chapters.map((html, i) => ({ file: `c${i}.xhtml`, html })),
    { title: "A book", author: "A", language: "en" },
  );

describe("a file that can never be read (#1109)", () => {
  it.each([
    ["a locked PDF", "bank.pdf", PDF, lockedPdf, /asks for a password/],
    ["half a PDF", "half.pdf", PDF, () => samplePaper().slice(0, 600), /damaged/],
    ["a page named as a book", "b.epub", EPUB, () => bytesOf("<html>Hi</html>"), /not an EPUB/],
    ["bytes named as a text", "b.txt", "text/plain", () => new Uint8Array([0, 1, 2]), /not a text/],
  ])("fails on its first run with a sentence: %s", async (_, name, type, bytes, says) => {
    const { cookie } = await createUser();
    const id = await added(cookie, name, type, bytes());
    const item = await itemOf(cookie, id);
    expect(item.status).toBe("failed");
    expect(item.error).toMatch(says);
    expect(item.error).toMatch(/^[A-Z].*\.$/);
    expect(await extractJob(id)).toMatchObject({ status: "failed", again_at: null });
  });

  it("reads a linked file's address again on Retry, and tells a PDF that is too large", async () => {
    const { id: userId, cookie } = await createUser();
    const url = "https://files.example/statement.pdf";
    const save = async () => {
      const response = await call("/items", {
        method: "POST",
        cookie,
        body: JSON.stringify({ url }),
      });
      return SaveResponse.parse(await response.json()).id;
    };
    let asked = 0;
    const answering = (bytes: Uint8Array, length = bytes.byteLength) => ({
      ...noFetch,
      fetchFile: async () => {
        asked++;
        return new Response(bytes, {
          headers: { "content-type": PDF, "content-length": String(length) },
        });
      },
    });
    const id = await save();
    await drainQueue(answering(samplePaper().slice(0, 600)));
    expect((await itemOf(cookie, id)).error).toMatch(/damaged/);

    // The same bytes, brought by the member, are an item of their own: the link's are read again.
    expect(await added(cookie, "statement.pdf", PDF, samplePaper().slice(0, 600))).not.toBe(id);

    expect(await save()).toBe(id);
    expect(await env.SNAPSHOTS.head(fileSnapshotKey(userId, id))).toBeNull();
    await drainQueue(answering(samplePaper(), MAX_PDF_BYTES + 1));
    expect((await itemOf(cookie, id)).error).toBe(
      "This PDF is larger than the Library keeps, which is 80 MB.",
    );

    expect(await save()).toBe(id);
    await drainQueue(answering(samplePaper()));
    expect(await itemOf(cookie, id)).toMatchObject({ status: "ready", error: null });
    expect(asked).toBe(3);
  });
});

describe("a text longer than a row holds (#1110)", () => {
  it("keeps what fits of a book, says so, and finds its last words", async () => {
    const { id: userId, cookie } = await createUser();
    const chapter = (n: number) =>
      Array.from(
        { length: 100 },
        (_, i) => `<p>${`Chapter ${n} line ${i} of words. `.repeat(40)}</p>`,
      ).join("");
    const id = await added(
      cookie,
      "long.epub",
      EPUB,
      book(Array.from({ length: 30 }, (_, n) => chapter(n))),
    );
    expect(await itemOf(cookie, id)).toMatchObject({ status: "ready", error: null });
    const row = await env.DB.prepare(
      "SELECT length(CAST(blocks AS BLOB)) + length(CAST(trace AS BLOB)) AS size, trace FROM contents WHERE item_id = ?",
    )
      .bind(id)
      .first<{ size: number; trace: string }>();
    expect(row?.size).toBeLessThan(1_900_000);
    expect(row?.size).toBeGreaterThan(1_700_000);
    expect(JSON.parse(row?.trace ?? "{}")).toMatchObject({ cut: true });
    const content = await contentOf(cookie, id);
    expect(content.missing).toMatch(/its end was left out/);
    // A word near the end of what was kept is in the index, far past the old limit.
    const entry = await env.DB.prepare(
      "SELECT body FROM search_index WHERE user_id = ? AND kind = 'item' AND target_id = ?",
    )
      .bind(userId, id)
      .first<{ body: string }>();
    expect(entry?.body).toContain(contentText(content.blocks).slice(-40));
  });

  it("cuts inside a paragraph, a quote and a list that are all there is", () => {
    const text = '\u00e9\ud83d\ude00"'.repeat(1_000);
    const paragraph: Block = { type: "paragraph", content: [{ text }] };
    for (const block of [
      paragraph,
      { type: "code", language: null, text } as Block,
      { type: "quote", blocks: [paragraph] } as Block,
    ]) {
      const { blocks, cut } = fitBlocks([block], 2_000);
      expect(cut).toBe(true);
      expect(blocks).toHaveLength(1);
      expect(storedBytes(blocks)).toBeLessThanOrEqual(2_000);
      expect(storedBytes(blocks)).toBeGreaterThan(1_900);
    }
    const item: Block[] = [{ type: "paragraph", content: [{ text: "x".repeat(100) }] }];
    const list = fitBlocks([{ type: "list", ordered: false, items: Array(50).fill(item) }], 1_000);
    expect(list.blocks[0]).toMatchObject({ type: "list" });
    expect(storedBytes(list.blocks)).toBeLessThanOrEqual(1_000);
    expect(fitBlocks([paragraph])).toEqual({ blocks: [paragraph], cut: false });
  });
});

describe("what a text lacks of its file (#1112)", () => {
  it("is said for a scan, and for nothing that is whole", async () => {
    const { cookie } = await createUser();
    const scan = await added(cookie, "scan.pdf", PDF, makePdf([{ texts: [] }, { texts: [] }]));
    expect(await itemOf(cookie, scan)).toMatchObject({ error: null, status: "ready" });
    expect((await contentOf(cookie, scan)).missing).toMatch(/pictures of pages/);
    const paper = await added(cookie, "paper.pdf", PDF, samplePaper());
    expect((await contentOf(cookie, paper)).missing).toBeUndefined();
  });

  it("names the pages and chapters that were left out", () => {
    const words: Block[] = [{ type: "paragraph", content: [{ text: "Words" }] }];
    const pdf = { pages: 2_000, pageCount: 2_500, truncated: true };
    expect(whatIsMissing("pdf", words, pdf)).toBe(
      "Pages 2,001 to 2,500 of this PDF were left out: it is too long.",
    );
    expect(whatIsMissing("pdf", words, { pages: 900, pagesRead: 700 })).toMatch(
      /^The words of pages 701 to 900 cannot be searched/,
    );
    expect(whatIsMissing("pdf", words, { pages: 3, pagesRead: 0 })).toMatch(
      /^The words of pages 1 to 3 cannot be searched/,
    );
    expect(whatIsMissing("pdf", words, { pages: 2_000, pageCount: 2_001 })).toMatch(
      /^Page 2,001 of this PDF was left out/,
    );
    expect(whatIsMissing("epub", words, { chaptersLeftOut: 1 })).toMatch(/^One chapter/);
    expect(whatIsMissing("epub", words, { chaptersLeftOut: 3 })).toMatch(/^3 chapters/);
    expect(whatIsMissing("article", words, null)).toBeNull();
  });
});

describe("a PDF's layout (#1116)", () => {
  it("is answered as it was stored, and not again to one who has it", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await added(cookie, "paper.pdf", PDF, samplePaper());
    const first = await call(`/items/${id}/layout`, { cookie });
    expect(first.headers.get("Content-Type")).toBe("application/json");
    expect(await first.json()).toEqual(await pageLayout(env.SNAPSHOTS, userId, id));
    const etag = first.headers.get("ETag") ?? "";
    const again = await call(`/items/${id}/layout`, { cookie, headers: { "If-None-Match": etag } });
    expect(again.status).toBe(304);
  });
});

describe("texts, and a file added twice (#1117)", () => {
  it("reads an uploaded Markdown and a text file", async () => {
    const { cookie } = await createUser();
    const md = await added(
      cookie,
      "README.md",
      "application/octet-stream",
      bytesOf("# A tool\n\nIt *works*.\n"),
    );
    expect(await itemOf(cookie, md)).toMatchObject({
      type: "article",
      status: "ready",
      title: "A tool",
      url: "upload:README.md",
    });
    expect((await contentOf(cookie, md)).blocks.map((b) => b.type)).toEqual([
      "heading",
      "paragraph",
    ]);
    const txt = await added(
      cookie,
      "my_notes.txt",
      "text/plain",
      bytesOf("First.\n\nname   size\nread   12\nsave   3\n"),
    );
    expect(await itemOf(cookie, txt)).toMatchObject({ status: "ready", title: "my notes" });
    expect((await contentOf(cookie, txt)).blocks.map((b) => b.type)).toEqual(["paragraph", "code"]);
  });

  it("reads a text in the encoding it is in", () => {
    expect(textOf(bytesOf("caf\u00e9"))).toBe("caf\u00e9");
    expect(textOf(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe("caf\u00e9");
    expect(textOf(new Uint8Array([0xff, 0xfe, 0xe9, 0x00]))).toBe("\u00e9");
    const prose: Block = { type: "paragraph", content: [{ text: "One line\nand another." }] };
    expect(asLaidOut(prose)).toBe(prose);
  });

  it("answers a file the library has with its item, and gives the room back", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await added(cookie, "paper.pdf", PDF, samplePaper());
    const room = () =>
      env.DB.prepare("SELECT delta_bytes FROM member_storage WHERE user_id = ?")
        .bind(userId)
        .first<number>("delta_bytes");
    const before = await room();
    expect(await added(cookie, "the same paper.pdf", PDF, samplePaper())).toBe(id);
    expect(await room()).toBe(before);
    const files = await env.SNAPSHOTS.list({ prefix: `snapshots/${userId}/` });
    expect(files.objects.map((o) => o.key)).toEqual([fileSnapshotKey(userId, id)]);
    // Another member's file is their own, and one in Deleted does not count.
    const other = await createUser();
    expect(await added(other.cookie, "paper.pdf", PDF, samplePaper())).not.toBe(id);
    expect((await call(`/items/${id}`, { method: "DELETE", cookie })).ok).toBe(true);
    expect(await added(cookie, "paper.pdf", PDF, samplePaper())).not.toBe(id);
    expect(await new Library(env.DB, userId).itemOfFile("no such hash")).toBeNull();
  });

  it("knows the same file before the queue came to the first", async () => {
    const { id: userId, cookie } = await createUser();
    const send = async () =>
      SaveResponse.parse(await (await upload(cookie, "paper.pdf", PDF, samplePaper())).json());
    const first = await send();
    expect(first.status).toBe("queued");
    expect(await send()).toMatchObject({ id: first.id, keptBefore: true });
    await drainQueue();
    expect(await itemOf(cookie, first.id)).toMatchObject({ status: "ready" });
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE user_id = ?")
      .bind(userId)
      .first<number>("n");
    expect(rows).toBe(1);
  });

  it("answers it in a library that is full too, which takes no new file", async () => {
    const { id: userId, cookie } = await createUser();
    const id = await added(cookie, "paper.pdf", PDF, samplePaper());
    const full = await storageLimitBytes(env.DB);
    await env.DB.prepare(
      `INSERT INTO member_storage (user_id, measured_bytes, measured_at, updated_at)
       VALUES (?1, ?2, ?3, ?3)
       ON CONFLICT(user_id) DO UPDATE SET measured_bytes = excluded.measured_bytes, delta_bytes = 0`,
    )
      .bind(userId, full, Date.now())
      .run();
    const again = await upload(cookie, "the same paper.pdf", PDF, samplePaper());
    expect(again.status).toBe(202);
    expect(SaveResponse.parse(await again.json())).toMatchObject({ id, keptBefore: true });
    const another = await upload(cookie, "notes.md", "text/markdown", bytesOf("# Something new"));
    expect(another.status).toBe(403);
    const files = await env.SNAPSHOTS.list({ prefix: `snapshots/${userId}/` });
    expect(files.objects.map((o) => o.key)).toEqual([fileSnapshotKey(userId, id)]);
  });

  it("takes a text by its name's ending, and by its sender's word where it has none", () => {
    expect(uploadMediaType(undefined, "Notes.MD")).toBe("text/markdown");
    expect(uploadMediaType("text/markdown; charset=utf-8", "notes")).toBe("text/markdown");
    expect(uploadMediaType("text/plain", "README")).toBe("text/plain");
    // A browser calls these a text as well.
    expect(uploadMediaType("text/plain", "server.log")).toBeNull();
    expect(uploadMediaType("text/plain", "settings.conf")).toBeNull();
    expect(uploadMediaType(undefined, "README")).toBeNull();
    // Names every object of the language has are no endings and no types.
    expect(uploadMediaType("constructor", "a.constructor")).toBeNull();
  });
});
