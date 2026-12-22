/**
 * Proves the connector boundary (docs/roadmap.md, milestone 7): code outside this package talks to
 * connectors only through the framework, so it never names a connector's kind or reaches into a
 * connector's files. A new kind of source is then a change to this package alone.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ContentOrigin, SourceContent } from "@library/schema";
import { describe, expect, it } from "vitest";
import { connectorList } from "../src";
import { counterConnector } from "../src/testing";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OUTSIDE = [
  "apps/api/src",
  "apps/mcp/src",
  "apps/web/src",
  "apps/extension/src",
  "packages/schema/src",
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("connector boundary", () => {
  const sources = OUTSIDE.flatMap((dir) => files(join(ROOT, dir))).map((path) => ({
    path: path.slice(ROOT.length),
    text: readFileSync(path, "utf8"),
  }));

  it("reads the application's sources", () => {
    expect(sources.length).toBeGreaterThan(20);
  });

  it("imports only the package root, never a connector's files", () => {
    // The recipe engine (decision 1012) is an entry of the package beside the root: it reads pages
    // and knows no connector.
    const deep = sources.filter((s) =>
      /from "@library\/sources\/(?!testing"|recipe")/.test(s.text),
    );
    expect(deep.map((s) => s.path)).toEqual([]);
    const testing = sources.filter((s) => s.text.includes('"@library/sources/testing"'));
    expect(testing.map((s) => s.path)).toEqual([]);
  });

  it("never names a connector's kind", () => {
    const kinds = [...connectorList().map((c) => c.kind), counterConnector.kind];
    // "feed" is also a word of the reader's vocabulary (an entry's feed version, decision 432):
    // for such a word only a use as a kind counts.
    const vocabulary = new Set<string>([...ContentOrigin.options, ...SourceContent.options]);
    for (const kind of kinds) {
      const asKind = new RegExp(
        `\\bkind\\s*(?:===|!==|:)\\s*"${kind}"|connectorFor\\("${kind}"\\)|case "${kind}"`,
      );
      const naming = sources.filter((s) =>
        vocabulary.has(kind) ? asKind.test(s.text) : s.text.includes(`"${kind}"`),
      );
      expect(
        naming.map((s) => s.path),
        `files naming "${kind}"`,
      ).toEqual([]);
    }
  });
});
