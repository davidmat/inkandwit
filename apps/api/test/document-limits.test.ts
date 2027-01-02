/**
 * Issue #251: a PDF cut at the extraction limits keeps the pages read, and its trace and its page
 * layout's data say how many pages the file had.
 */
import { env } from "cloudflare:test";
import { extractPdf } from "@library/extractor/documents";
import { SaveResponse } from "@library/schema";
import { describe, expect, it } from "vitest";
import { samplePaper } from "../../../packages/extractor/test/make-pdf";
import { extractFile, pageLayout } from "../src/documents";
import { Library } from "../src/library";
import { call, createUser, drainQueue } from "./helpers";

describe("a PDF past the extraction limits (#251)", () => {
  it("keeps the pages read and records how many the file has", async () => {
    const { id: userId, cookie } = await createUser();
    const bytes = samplePaper();
    const response = await call("/uploads?name=long.pdf", {
      method: "POST",
      cookie,
      body: bytes,
      headers: { "Content-Type": "application/pdf", "Content-Length": String(bytes.byteLength) },
    });
    const { id } = SaveResponse.parse(await response.json());
    await drainQueue();
    const library = new Library(env.DB, userId);
    const snapshot = await library.getSnapshot(id);
    if (!snapshot) throw new Error("no snapshot");
    // As if the file had more pages than the limit: the real extraction, cut at 2 of 2,500.
    await extractFile(env, library, id, "upload:long.pdf", snapshot, async (data) => ({
      ...(await extractPdf(data)),
      pageCount: 2_500,
      truncated: true,
    }));
    const content = await env.DB.prepare(
      "SELECT trace FROM contents WHERE user_id = ? AND item_id = ?",
    )
      .bind(userId, id)
      .first<{ trace: string }>();
    expect(JSON.parse(content?.trace ?? "null")).toMatchObject({
      pages: 2,
      pageCount: 2_500,
      truncated: true,
    });
    const layout = await env.DB.prepare(
      "SELECT data FROM renditions WHERE user_id = ? AND item_id = ? AND kind = 'page_layout'",
    )
      .bind(userId, id)
      .first<{ data: string }>();
    expect(JSON.parse(layout?.data ?? "null")).toEqual({
      pages: 2,
      pageCount: 2_500,
      truncated: true,
    });
  });

  it("keeps the pages after the words a row holds without theirs (#1110)", async () => {
    const { id: userId, cookie } = await createUser();
    const bytes = samplePaper();
    const response = await call("/uploads?name=dense.pdf", {
      method: "POST",
      cookie,
      body: bytes,
      headers: { "Content-Type": "application/pdf", "Content-Length": String(bytes.byteLength) },
    });
    const { id } = SaveResponse.parse(await response.json());
    await drainQueue();
    const library = new Library(env.DB, userId);
    const snapshot = await library.getSnapshot(id);
    if (!snapshot) throw new Error("no snapshot");
    // Three pages of a million letters each, a span for each page.
    const length = 1_000_000;
    await extractFile(env, library, id, "upload:dense.pdf", snapshot, async (data) => ({
      ...(await extractPdf(data)),
      blocks: [1, 2, 3].map(() => ({ type: "paragraph", content: [{ text: "x".repeat(length) }] })),
      pageCount: 3,
      pagesRead: 3,
      layout: {
        pages: [0, 1, 2].map((i) => ({
          width: 600,
          height: 800,
          spans: [{ o: i * (length + 1), l: length, x: 0, y: 0, w: 1, h: 1 }],
        })),
      },
    }));
    const content = await library.getContent(id);
    expect(content?.missing).toMatch(/^The words of pages 2 to 3 cannot be searched/);
    const layout = await pageLayout(env.SNAPSHOTS, userId, id);
    expect(layout?.pages.map((page) => page.spans.length)).toEqual([1, 0, 0]);
  });
});
