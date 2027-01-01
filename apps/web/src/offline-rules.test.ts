import { CONTRACT } from "@library/schema/contract";
import { describe, expect, it } from "vitest";
import {
  classified,
  isFileRoute,
  isUserCache,
  KEPT,
  keptRoute,
  NOT_KEPT,
  userCaches,
} from "./offline-rules";

describe("what is kept for reading offline", () => {
  it("keeps only the reads on the kept list", () => {
    for (const path of ["/items", "/items/a1/content", "/me", "/shelves", "/bulletin", "/pages/p1"])
      expect(keptRoute(path), path).toBe(true);
    for (const path of [
      "/auth/me",
      "/webmcp/items",
      "/search",
      "/chat",
      "/chat/m1/stream",
      "/membership",
      "/connectors",
      "/memories",
      "/items/a1/media",
      "/sources/export",
      "/searches",
      "/something-new",
    ])
      expect(keptRoute(path), path).toBe(false);
  });

  it("keeps the list of pages, and not what was found in it by name", () => {
    expect(keptRoute("/pages", new URLSearchParams("kind=concept"))).toBe(true);
    expect(keptRoute("/pages", new URLSearchParams("q=rot"))).toBe(false);
  });

  it("has decided for every read in the contract", () => {
    const reads = CONTRACT.filter((op) => op.method === "get").map((op) => op.path);
    expect(reads.filter((path) => !classified(path))).toEqual([]);
    const both = KEPT.filter((path) => (NOT_KEPT as readonly string[]).includes(path));
    expect(both).toEqual([]);
  });

  it("tells an item's files from its answers", () => {
    expect(isFileRoute("/items/a1/file")).toBe(true);
    expect(isFileRoute("/items/a1/assets/cover.png")).toBe(true);
    expect(isFileRoute("/items/a1/content")).toBe(false);
    expect(isFileRoute("/highlights/h1/media")).toBe(true);
    expect(isFileRoute("/highlights/h1/links")).toBe(false);
  });

  it("names one user's caches, and never the app's own", () => {
    expect(userCaches("u1")).toEqual(["library-api-u1", "library-files-u1", "library-images-u1"]);
    expect(userCaches("u1").every(isUserCache)).toBe(true);
    expect(isUserCache("library-shell-abc")).toBe(false);
    expect(isUserCache("library-meta")).toBe(false);
  });
});
