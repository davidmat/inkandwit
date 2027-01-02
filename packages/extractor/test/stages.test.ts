/**
 * The extraction chain from docs/architecture.md: a site-specific extractor, then Defuddle, then
 * Readability when the result is thin, then model repair when both generic extractors fail the
 * quality check. Each test uses a page built so that a particular stage is the first to succeed,
 * and checks the trace to prove the earlier stages ran first and the later ones did not.
 */
import { readFileSync } from "node:fs";
import { inlineText } from "@library/schema";
import { describe, expect, it, vi } from "vitest";
import { DEFUDDLE_VERSION, extract, READABILITY_VERSION, STAGES } from "../src/index";

const paragraphs = (n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<p>Paragraph ${i} explains how the library stores every saved article, keeps its snapshot and indexes the canonical text for search.</p>`,
  ).join("");
const page = (body: string, title = "Saving articles") =>
  `<html lang="en"><head><title>${title}</title></head><body>${body}</body></html>`;

// Recorded output of the `repair` workload for the link-list page below.
const recordedRepair = readFileSync(
  new URL("./fixtures/repair-link-list.md", import.meta.url),
  "utf8",
);

const outcomes = (trace: { stage: string; outcome: string }[]) =>
  trace.map((t) => `${t.stage}:${t.outcome}`);

describe("extraction chain", () => {
  it("runs the stages in the documented order", () => {
    expect(STAGES).toEqual(["site", "defuddle", "readability", "repair"]);
  });

  it("1. uses a site-specific extractor when one matches, and stops there", async () => {
    const repair = vi.fn();
    const html = page(
      `<h1 id="firstHeading">Bloom filter</h1><div id="mw-content-text"><div class="mw-parser-output">${paragraphs(6)}</div></div>`,
      "Bloom filter - Wikipedia",
    );
    const result = await extract({
      html,
      url: "https://en.wikipedia.org/wiki/Bloom_filter",
      repair,
    });
    expect(result.extractor).toEqual({ name: "site-wikipedia", version: "2" });
    expect(outcomes(result.trace)).toEqual(["site:accepted"]);
    expect(repair).not.toHaveBeenCalled();
  });

  it("2. uses Defuddle when no site extractor matches", async () => {
    const repair = vi.fn();
    const html = page(
      `<nav><a href="/">Home</a> <a href="/about">About</a></nav><article><h1>Saving articles</h1>${paragraphs(6)}</article><footer>© Example</footer>`,
    );
    const result = await extract({ html, url: "https://example.com/saving", repair });
    expect(result.extractor).toEqual({ name: "defuddle", version: DEFUDDLE_VERSION });
    expect(outcomes(result.trace)).toEqual(["site:no-match", "defuddle:accepted"]);
    expect(result.blocks[0]).toMatchObject({ type: "heading", level: 1 });
    expect(
      result.blocks.some(
        (b) => b.type === "paragraph" && inlineText(b.content).includes("Paragraph 5"),
      ),
    ).toBe(true);
    expect(JSON.stringify(result.blocks)).not.toContain("About");
    expect(repair).not.toHaveBeenCalled();
  });

  it("3. falls back to Readability when Defuddle's result is thin", async () => {
    // Defuddle discards a container classed as a sidebar; Readability scores its paragraphs.
    const repair = vi.fn();
    const html = page(`<div class="sidebar">${paragraphs(8)}</div>`);
    const result = await extract({ html, url: "https://example.com/sidebar", repair });
    expect(result.extractor).toEqual({ name: "readability", version: READABILITY_VERSION });
    expect(outcomes(result.trace)).toEqual([
      "site:no-match",
      "defuddle:thin",
      "readability:accepted",
    ]);
    expect(repair).not.toHaveBeenCalled();
  });

  it("4. asks the model to repair the page when both generic extractors are thin", async () => {
    const links = Array.from(
      { length: 10 },
      (_, i) => `<li><a href="/x${i}">Link item number ${i} about various topics</a></li>`,
    );
    const html = page(`<nav><ul>${links.join("")}</ul></nav>`, "Reading list");
    const repair = vi.fn(async (_input: { html: string; url: string }) => recordedRepair);
    const result = await extract({ html, url: "https://example.com/links", repair });
    expect(outcomes(result.trace)).toEqual([
      "site:no-match",
      "defuddle:thin",
      "readability:thin",
      "repair:accepted",
    ]);
    expect(result.extractor).toEqual({ name: "model-repair", version: "1" });
    expect(repair).toHaveBeenCalledOnce();
    expect(repair.mock.calls[0]?.[0]).toMatchObject({ url: "https://example.com/links" });
    expect(result.blocks).toContainEqual(expect.objectContaining({ type: "list", ordered: false }));
  });

  it("keeps the best thin result when repair is unavailable", async () => {
    const html = page(`<nav><ul><li><a href="/a">Only a link</a></li></ul></nav>`);
    const result = await extract({ html, url: "https://example.com/empty" });
    expect(outcomes(result.trace)).toEqual([
      "site:no-match",
      "defuddle:thin",
      "readability:thin",
      "repair:skipped",
    ]);
  });

  it("records a failed repair and still returns a result", async () => {
    const html = page(`<nav><ul><li><a href="/a">Only a link</a></li></ul></nav>`);
    const result = await extract({
      html,
      url: "https://example.com/empty",
      repair: async () => {
        throw new Error("gateway unavailable");
      },
    });
    expect(result.trace.at(-1)).toMatchObject({ stage: "repair", outcome: "failed" });
  });
});

describe("extractor versions", () => {
  // The stored extractor version must name the library that produced the content.
  const installed = (name: string) =>
    (
      JSON.parse(
        readFileSync(new URL(`../node_modules/${name}/package.json`, import.meta.url), "utf8"),
      ) as {
        version: string;
      }
    ).version;

  it("match the installed packages", () => {
    expect(DEFUDDLE_VERSION).toBe(installed("defuddle"));
    expect(READABILITY_VERSION).toBe(installed("@mozilla/readability"));
  });
});

describe("what is no page (#1077)", () => {
  const url = "https://arxiv.org/pdf/1706.03762";
  it("reads nothing from a file's bytes and asks no model", async () => {
    const repair = vi.fn(async () => "# Made up");
    const png = new TextDecoder("latin1").decode(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]),
    );
    for (const html of ["%PDF-1.5\n1 0 obj\n<< /Length 3 >>", png]) {
      const result = await extract({ html, url, repair });
      expect(result).toMatchObject({ blocks: [], title: null, quality: 0 });
    }
    expect(repair).not.toHaveBeenCalled();
  });

  it("reads a page that has no <html> element, and throws on nothing", async () => {
    const words = "A paragraph of a page somebody wrote by hand, with no element around it. ";
    const html = `<h1>By hand</h1>${`<p>${words.repeat(4)}</p>`.repeat(4)}`;
    const result = await extract({ html, url });
    expect(result.blocks.filter((block) => block.type === "paragraph")).toHaveLength(4);
    for (const nothing of ["", "{}", "only words"])
      await expect(extract({ html: nothing, url })).resolves.toBeDefined();
  });
});
