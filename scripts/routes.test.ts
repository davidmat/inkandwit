/**
 * The keeper writes down where an error happened as the route, built from words it knows, and
 * every other part of a path as `:value` (decision 1079). A route it does not know would read as
 * `/:value`, so this reads the routes from the Workers' sources.
 */
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { ROUTE_WORDS } from "../apps/keeper/src/routes.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ROUTE =
  /\.(?:get|post|put|patch|delete|all|use|on|route)\(\s*(?:"[A-Z]+",\s*)?["`](\/[^"`]*)["`]/g;

it("knows every word of every Worker's routes", () => {
  const words = new Set<string>();
  for (const file of globSync("apps/{admin,api,bench,feeds,keeper,mcp,shared}/src/**/*.{ts,tsx}", {
    cwd: ROOT,
  }))
    for (const [, path] of readFileSync(`${ROOT}/${file}`, "utf8").matchAll(ROUTE))
      for (const part of path?.split("/") ?? [])
        if (/^[a-z][A-Za-z-]*$/.test(part)) words.add(part);
  expect(words.size).toBeGreaterThan(100);
  expect([...words].filter((word) => !ROUTE_WORDS.has(word))).toEqual([]);
});
