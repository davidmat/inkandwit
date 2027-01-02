/**
 * The Decisions page as the docs site cuts it (decision 1486): the whole file is there, in parts
 * that open fast, and every decision can be linked to by its number.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { anchors, decisionParts, partsOf, slugify } from "../docs/.vitepress/decisions.ts";

const file = readFileSync(new URL("../docs/decisions.md", import.meta.url), "utf8");

describe("the Decisions on the docs site", () => {
  const { opening, parts } = decisionParts();

  it("holds the whole file, none of it twice", () => {
    expect(opening + parts.map((part) => part.markdown).join("")).toBe(file);
    const numbers = parts.flatMap((part) => part.decisions);
    expect(numbers.length).toBeGreaterThan(800);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("has no part over 212 KB of Markdown, which is under 300 KB as built", () => {
    // A section that grew past this by itself has to be cut in two by a heading.
    for (const part of parts)
      expect(Buffer.byteLength(part.markdown), part.headings[0]).toBeLessThanOrEqual(212_000);
  });

  it("knows where a number and a heading are", () => {
    const where = anchors(parts);
    const open = where.d1254 as number;
    expect(parts[open - 1]?.markdown).toContain("\n| 1254 |");
    expect(where[slugify("The App Store, 31/12/2026")]).toBe(open);
    expect(slugify("The iPhone app's shell, 01/01/2027")).toBe("the-iphone-app-s-shell-01-01-2027");
  });

  it("cuts at headings alone", () => {
    const cut = partsOf("# All\n\n## One\n\n| 1 | a |\n\n## Two\n\n| 2 | b |\n", 20);
    expect(cut.parts.map((part) => [part.headings, part.decisions])).toEqual([
      [["One"], [1]],
      [["Two"], [2]],
    ]);
  });
});
