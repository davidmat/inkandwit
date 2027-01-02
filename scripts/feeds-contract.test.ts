import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The feeds Worker is never told who asked (decision 1012): no method of its contract takes a
 * member or an account. Read from the source, as the shared work's is (`shared-work.test.ts`),
 * since a type leaves no trace to look at.
 */
describe("the feeds contract", () => {
  const source = readFileSync(new URL("../packages/schema/src/feeds.ts", import.meta.url), "utf8")
    .replace(/\/\*\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  const contract = /export interface FeedsApi \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
  const METHOD = /^ {2}(\w+)\(([\s\S]*?)\): Promise<.*?>;$/gms;
  const methods = [...contract.matchAll(METHOD)];

  it("is read whole", () => {
    expect(methods.map(([, name]) => name)).toEqual([
      "known",
      "open",
      "make",
      "ailing",
      "list",
      "feed",
      "page",
      "preview",
      "change",
      "setPaused",
      "run",
      "remove",
      "size",
    ]);
    expect(contract.replace(METHOD, "").trim()).toBe("");
  });

  it("takes a page, a feed and what is in it, and nothing else", () => {
    const ALLOWED = new Set([
      "address: string",
      "id: string",
      "recipe: FeedRecipe",
      "paused: boolean",
      "pageUrl: string",
      "title: string",
      "entries: FeedPageEntry[]",
      "repairs?: string",
    ]);
    for (const [, name, parameters = ""] of methods)
      for (const parameter of parameters.replace(/\binput: \{|\}/g, "").split(/[,;]/)) {
        const given = parameter.trim();
        if (given) expect(ALLOWED, `${name}(${given})`).toContain(given);
      }
  });

  it("names no member, account or person anywhere in its types", () => {
    expect(source).not.toMatch(/user|member|account|owner|library|email|asked/i);
  });
});
