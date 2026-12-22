import { describe, expect, it } from "vitest";
import {
  itemTypeForUrl,
  pageKey,
  platformVideo,
  platformVideoPage,
  xPost,
  youtubeVideoId,
} from "./urls";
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

describe("a platform's video", () => {
  it("is read from its page and from its player, and written as its page", () => {
    const page = (url: string) => {
      const video = platformVideo(url);
      return video && platformVideoPage(video);
    };
    const youtube = "https://www.youtube.com/watch?v=Pa_e9EeCdy8";
    for (const url of [
      youtube,
      "https://youtu.be/Pa_e9EeCdy8?t=3",
      "https://www.youtube.com/embed/Pa_e9EeCdy8?rel=0",
      "https://www.youtube-nocookie.com/embed/Pa_e9EeCdy8",
    ])
      expect(page(url), url).toBe(youtube);
    expect(page("https://player.vimeo.com/video/123?dnt=1")).toBe("https://vimeo.com/123");
    expect(page("https://player.vimeo.com/video/123?h=ab12")).toBe("https://vimeo.com/123/ab12");
    expect(platformVideo("https://vimeo.com/123/ab12")).toEqual({
      platform: "vimeo",
      id: "123",
      key: "ab12",
    });
    for (const url of [
      "https://www.youtube.com/embed/videoseries?list=PL1",
      "https://www.youtube.com/embed/live_stream?channel=x",
      "https://www.youtube.com/@golang",
      "https://vimeo.com/blog",
      "https://player.vimeo.com/video/123?h=%22onload",
      "https://notvimeo.com/123",
      "javascript:alert(1)",
      "not an address",
    ])
      expect(
        url.includes("onload") ? platformVideo(url)?.key : platformVideo(url),
        url,
      ).toBeFalsy();
  });
});
