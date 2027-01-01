import { CONTRACT } from "@library/schema/contract";
import { describe, expect, it } from "vitest";
import {
  classified,
  FILES_LIMIT,
  isAbout,
  isFileRoute,
  isUserCache,
  KEPT,
  keptRoute,
  makeRoom,
  NOT_KEPT,
  notAnAsset,
  userCaches,
} from "./offline-rules";

describe("what is kept for reading offline", () => {
  it("keeps only the reads on the kept list", () => {
    for (const path of [
      "/items",
      "/items/a1/content",
      "/me",
      "/shelves",
      "/bulletin",
      "/pages/p1",
      "/connectors",
    ])
      expect(keptRoute(path), path).toBe(true);
    for (const path of [
      "/auth/me",
      "/webmcp/items",
      "/search",
      "/chat",
      "/chat/m1/stream",
      "/membership",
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

  it("tells what belongs to an item on Reading", () => {
    const reading = new Set(["a1"]);
    expect(isAbout("/items/a1", reading)).toBe(true);
    expect(isAbout("/items/a1/content", reading)).toBe(true);
    expect(isAbout("/items/a12/content", reading)).toBe(false);
    expect(isAbout("/items", reading)).toBe(false);
    expect(isAbout("/highlights/a1/media", reading)).toBe(false);
  });

  it("takes the app's page under a file's name for no file (#949)", () => {
    const page = () =>
      new Response("", { headers: { "content-type": "text/html; charset=utf-8" } });
    const script = new Response("", { headers: { "content-type": "text/javascript" } });
    expect(notAnAsset("/assets/reader-abc.js", page())).toBe(true);
    expect(notAnAsset("/assets/reader-abc.js", script)).toBe(false);
    expect(notAnAsset("/", page())).toBe(false);
  });
});

describe("room for a file (#951)", () => {
  const file = (id: string, bytes: number) => ({
    url: `https://api.test/items/${id}/file`,
    bytes,
  });
  const reading = new Set(["r1", "r2"]);

  it("takes nothing away while there is room", () => {
    expect(makeRoom([file("a", 40), file("r1", 40)], 20, reading, 100)).toEqual([]);
  });

  it("takes the files kept the longest ago, and none of what is on Reading", () => {
    const held = [file("r1", 30), file("a", 20), file("b", 20), file("c", 20)];
    expect(makeRoom(held, 40, reading, 100)).toEqual([file("a", 20).url, file("b", 20).url]);
  });

  it("takes nothing at all when even that would not be enough", () => {
    expect(makeRoom([file("r1", 90), file("a", 5)], 20, reading, 100)).toBeNull();
    expect(makeRoom([file("r1", FILES_LIMIT)], 1, reading)).toBeNull();
  });
});
