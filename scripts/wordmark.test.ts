import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { WORDMARK } from "../apps/web/src/wordmark-path.ts";
import { drawWordmark, wordmarkSvg } from "./wordmark.ts";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

describe("the wordmark", () => {
  it("is drawn from the current script (run `pnpm --filter @library/scripts wordmark`)", async () => {
    const drawing = await drawWordmark();
    expect(WORDMARK).toEqual(drawing);
    expect(await read("docs/design/wordmark.svg")).toBe(wordmarkSvg(drawing, "#1f3fb0", "#f7f3ea"));
    expect(await read("docs/design/wordmark-plate.svg")).toBe(
      wordmarkSvg(drawing, "#ffffff", "#2f5ae0"),
    );
  });

  it("names the app for assistive technology", async () => {
    expect(await read("docs/design/wordmark.svg")).toContain('aria-label="Ink &amp; Wit"');
  });
});
