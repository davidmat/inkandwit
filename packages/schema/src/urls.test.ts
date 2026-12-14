import { describe, expect, it } from "vitest";
import { itemTypeForUrl, pageKey, xPost, youtubeVideoId } from "./urls";
import { WebMcpSave } from "./webmcp";

describe("URL rules (#250)", () => {
  it("takes a YouTube video ID only when it is one", () => {
    expect(youtubeVideoId(new URL("https://youtu.be/dQw4w9WgXcQ"))).toBe("dQw4w9WgXcQ");
    expect(youtubeVideoId(new URL("https://www.youtube.com/watch?v=dQw4w9WgXcQ"))).toBe(
      "dQw4w9WgXcQ",
    );
    expect(youtubeVideoId(new URL("https://www.youtube.com/watch?v="))).toBeNull();
    expect(youtubeVideoId(new URL("https://www.youtube.com/watch?v=a"))).toBeNull();
    expect(youtubeVideoId(new URL("https://www.youtube.com/watch?v=../../x?y"))).toBeNull();
    expect(youtubeVideoId(new URL("https://youtu.be/..%2F..%2Fsecret"))).toBeNull();
  });

  it("reads videos and posts from web addresses only", () => {
    expect(youtubeVideoId(new URL("javascript://youtu.be/dQw4w9WgXcQ"))).toBeNull();
    expect(xPost(new URL("file://x.com/jack/status/20"))).toBeNull();
    expect(itemTypeForUrl("ftp://youtu.be/dQw4w9WgXcQ")).toBe("article");
  });

  it("keys a page whose path is a long run of slashes, quickly", () => {
    const started = performance.now();
    expect(pageKey(`https://example.com/a${"/".repeat(50_000)}`)).toBe("example.com/a");
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("lets WebMCP save web pages only", () => {
    expect(WebMcpSave.safeParse({ url: "https://example.com/a" }).success).toBe(true);
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,hi",
      "file:///etc/passwd",
      "upload:x.pdf",
    ])
      expect(WebMcpSave.safeParse({ url }).success, url).toBe(false);
  });
});
