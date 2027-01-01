/**
 * Issue #251: a PDF cut at the extraction limits keeps the pages read, and its trace and its page
 * layout's data say how many pages the file had.
 */
import { env } from "cloudflare:test";
import { extractPdf } from "@library/extractor/documents";
import { SaveResponse } from "@library/schema";
import { describe, expect, it } from "vitest";
import { samplePaper } from "../../../packages/extractor/test/make-pdf";
import { extractFile } from "../src/documents";
import { Library } from "../src/library";
import { StageSkipped } from "../src/reasons";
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
    // Whatever a reader throws on a damaged file, the file is what is wrong (decision 1872).
    for (const error of [new RangeError("Offset is outside the bounds"), new SyntaxError("x")])
      await expect(
        extractFile(env, library, id, "upload:long.pdf", snapshot, async () => {
          throw error;
        }),
      ).rejects.toThrow(StageSkipped);
  });
});
