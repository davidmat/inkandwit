import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The shared work Worker is never told who asked (decision 999): no method of its contract takes
 * a member, an account or an item, or anything but a kind, two hashes and the work itself. Read
 * from the source, since a type leaves no trace to look at.
 */
describe("the shared work contract", () => {
  const source = readFileSync(
    new URL("../packages/schema/src/shared-work.ts", import.meta.url),
    "utf8",
  );
  const contract = /export interface SharedWorkApi \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
  const methods = [...contract.matchAll(/^ {2}(\w+)\(([^)]*)\): Promise<([^;]+)>;$/gm)].map(
    ([, name = "", parameters = "", answer = ""]) => ({
      name,
      parameters: parameters
        .split(",")
        .map((parameter) => parameter.trim())
        .filter(Boolean),
      answer,
    }),
  );

  it("is read whole", () => {
    expect(methods.map(({ name }) => name)).toEqual([
      "find",
      "keep",
      "drop",
      "remove",
      "removeAll",
      "allow",
      "removed",
      "figures",
    ]);
    // Nothing in the interface but those methods and their comments.
    const rest = contract
      .replace(/^ {2}\/\*\*.*\*\/$/gm, "")
      .replace(/^ {2}\w+\([^)]*\): Promise<[^;]+>;$/gm, "")
      .trim();
    expect(rest).toBe("");
  });

  it("takes a kind, two hashes and the work, and nothing else", () => {
    const ALLOWED = [
      "kind: SharedKind",
      "key: string",
      "source: string",
      "sources: string[]",
      "value: string",
    ];
    for (const { name, parameters } of methods)
      for (const parameter of parameters) expect(ALLOWED, name).toContain(parameter);
  });

  it("names no member, account, item or address anywhere in its types", () => {
    const types = source.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(types).not.toMatch(/user|member|account|owner|item|url|address/i);
  });

  it("answers with the work, a count or a yes, never a list of what is kept", () => {
    expect(methods.map(({ answer }) => answer)).toEqual([
      "string | null",
      "boolean",
      "void",
      "number",
      "number",
      "void",
      "boolean",
      "SharedFigures[]",
    ]);
  });
});
