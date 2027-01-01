// @vitest-environment node
/**
 * How the stylesheet is kept (#852): a file for each area, one rule for each selector, and a layer
 * of the page known by its name. What the rules draw is measured in `test/design/`.
 */
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { styleFiles, stylesheet } from "./stylesheet.ts";

/** The selector of each rule that stands outside every `@` block, in the order they are written. */
function selectors(css: string): string[] {
  const found: string[] = [];
  let depth = 0;
  let head = "";
  for (const char of css) {
    if (char === "{") {
      if (depth === 0 && !head.trim().startsWith("@")) found.push(head.trim().replace(/\s+/g, " "));
      depth += 1;
      head = "";
    } else if (char === "}") {
      depth -= 1;
      head = "";
    } else if (char === ";" && depth === 0) head = "";
    else head += char;
  }
  return found;
}

describe("the stylesheet's files (#852)", () => {
  it("are each imported, once", () => {
    const kept = readdirSync(new URL("../src/styles/", import.meta.url)).map(
      (f) => `./styles/${f}`,
    );
    expect([...styleFiles()].sort()).toEqual(kept.sort());
  });

  it("write a selector once outside a media query, so that what it draws is read in one place", () => {
    const seen = new Set<string>();
    const all = selectors(stylesheet());
    expect(all.length).toBeGreaterThan(500);
    expect(all.filter((selector) => seen.has(selector) || !seen.add(selector))).toEqual([]);
  });

  it("name every layer, as a token of tokens.css", () => {
    const layers = [...stylesheet().matchAll(/z-index\s*:\s*([^;]+);/g)].map(([, value]) =>
      (value as string).trim(),
    );
    expect(layers.length).toBeGreaterThan(20);
    const named = new Set([...stylesheet().matchAll(/(--z-[a-z-]+)\s*:/g)].map(([, name]) => name));
    expect(
      layers.filter((value) => !named.has(value.match(/^var\((--z-[a-z-]+)\)$/)?.[1])),
    ).toEqual([]);
    // And none is kept that nothing uses.
    expect([...named].filter((name) => !layers.includes(`var(${name})`))).toEqual([]);
  });
});
