import { describe, expect, it } from "vitest";
import {
  blueskyPost,
  captureOrigin,
  itemTypeForUrl,
  mayBeShared,
  pageKey,
  platformVideo,
  platformVideoPage,
  platformVideoStart,
  serverPost,
  sharedAddress,
  surelyServerPost,
  withoutFragment,
  xPost,
  youtubePlaylistPage,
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

  it("tells a site's pages apart by a route in the fragment and by a port, and not by a place", () => {
    const page = pageKey("https://notes.example/");
    for (const same of ["#", "#/", "#!", "#!/", "#section", "#page=3", "#:~:text=some/words"])
      expect(pageKey(`https://notes.example/${same}`), same).toBe(page);
    const routes = ["#/a", "#/b", "#!/a", "#!a", "#/a?tab=1"].map((hash) =>
      pageKey(`https://notes.example/${hash}`),
    );
    expect(new Set([page, ...routes]).size).toBe(routes.length + 1);
    expect(pageKey("https://notes.example:443/a")).toBe("notes.example/a");
    expect(pageKey("http://notes.example:80/a")).toBe("notes.example/a");
    expect(pageKey("https://notes.example:8443/a")).toBe("notes.example:8443/a");
    expect(pageKey("https://www.youtube.com/watch?v=dQw4w9WgXcQ#/a")).toBe("youtube:dQw4w9WgXcQ");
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

describe("what an address on GitHub is (#1120)", () => {
  it("files only a repository's own page as one", () => {
    for (const path of ["honojs/hono", "honojs/hono/", "Orgs-of-old/topics"])
      expect(itemTypeForUrl(`https://github.com/${path}`), path).toBe("repo");
    for (const path of [
      "topics/sqlite",
      "orgs/honojs",
      "sponsors/yusukebe",
      "features/actions",
      "marketplace/actions",
      "trending/typescript",
      "collections/learn-to-code",
      "settings/profile",
      "honojs/hono/pull/2000",
      "honojs",
    ])
      expect(itemTypeForUrl(`https://github.com/${path}`), path).toBe("article");
  });
});

describe("a platform's video", () => {
  it("starts where its address says, and a playlist's player is its playlist", () => {
    expect(platformVideoStart("https://www.youtube.com/embed/dQw4w9WgXcQ?start=90")).toBe(90);
    expect(platformVideoStart("https://youtu.be/dQw4w9WgXcQ?t=1m30s")).toBe(90);
    expect(platformVideoStart("https://youtu.be/dQw4w9WgXcQ")).toBeUndefined();
    expect(platformVideoStart("https://video.example/x?t=9")).toBeUndefined();
    expect(youtubePlaylistPage("https://www.youtube.com/embed/videoseries?list=PL123abc")).toBe(
      "https://www.youtube.com/playlist?list=PL123abc",
    );
    expect(youtubePlaylistPage("https://www.youtube.com/embed/dQw4w9WgXcQ?list=PL1")).toBeNull();
  });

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

describe("where content came from (decision 999)", () => {
  it("shares a fetch only for an address that cannot itself be a secret", () => {
    expect(sharedAddress("https://www.example.com/post/")).toBe("example.com/post");
    // Tracking parameters are the only thing taken off, as for "already saved".
    expect(sharedAddress("https://example.com/post?utm_source=mail&fbclid=1")).toBe(
      "example.com/post",
    );
    expect(sharedAddress("https://example.com/doc?token=abc")).toBeNull();
    expect(sharedAddress("https://example.com/search?q=bees")).toBeNull();
    expect(sharedAddress("https://name:word@example.com/post")).toBeNull();
    expect(sharedAddress("https://name@example.com/post")).toBeNull();
    // The key names no scheme and no port, so an address with others is never shared.
    expect(sharedAddress("https://example.com:443/post")).toBe("example.com/post");
    expect(sharedAddress("https://example.com:8443/post")).toBeNull();
    expect(sharedAddress("http://example.com/post")).toBeNull();
    expect(sharedAddress("http://example.com:8081/post")).toBeNull();
    expect(sharedAddress("https://youtube.com:8443/watch?v=dQw4w9WgXcQ")).toBeNull();
    // A fragment that can choose or unlock what is shown: a route, a setting, a key.
    for (const hash of [
      "#/x",
      "#!/x",
      "#!x",
      "#k=v",
      "#a&b",
      "#a%2Fb",
      "#%E0",
      "#1aB3xZ9kQ7mN2pL5vT8wY4cR6",
    ])
      expect(sharedAddress(`https://example.com/post${hash}`), hash).toBeNull();
    // A place on the page is left out of the key, and of what is read for everybody.
    for (const hash of ["#", "#section", "#what-we-learned-in-a-year", "#:~:text=a%20word"]) {
      expect(sharedAddress(`https://example.com/post${hash}`), hash).toBe("example.com/post");
      expect(withoutFragment(`https://example.com/post${hash}`)).toBe("https://example.com/post");
    }
    expect(sharedAddress("https://www.youtube.com/watch?v=dQw4w9WgXcQ#t=30")).toBe(
      "youtube:dQw4w9WgXcQ",
    );
    // The key names no scheme and no port, so an address with others is never shared.
    expect(sharedAddress("https://example.com:443/post")).toBe("example.com/post");
    expect(sharedAddress("https://example.com:8443/post")).toBeNull();
    expect(sharedAddress("http://example.com/post")).toBeNull();
    expect(sharedAddress("http://example.com:8081/post")).toBeNull();
    expect(sharedAddress("https://youtube.com:8443/watch?v=dQw4w9WgXcQ")).toBeNull();
    // A made-up id in the path is as good as a token: an unlisted document, a share link.
    expect(sharedAddress("https://docs.example.com/d/1aB3xZ9kQ7mN2pL5vT8wY4cR6/view")).toBeNull();
    expect(sharedAddress("https://example.com/s/550e8400-e29b-41d4-a716-446655440000")).toBeNull();
    // Nor is one excused by a file's extension, or by the dashes a token happens to hold.
    expect(sharedAddress("https://example.com/d/1aB3xZ9kQ7mN2pL5vT8wY4cR6.html")).toBeNull();
    expect(sharedAddress("https://example.com/f/1aB3xZ9kQ7mN2pL5vT8wY4cR6.pdf")).toBeNull();
    expect(sharedAddress("https://example.com/t/Xk9-_aQ2mZ7-pL0vT_wY4cR6bN1")).toBeNull();
    expect(sharedAddress("https://example.com/t/AbCdEfGhIjKlMnOpQrStUvWx")).toBeNull();
    // A page's name stays a name: words, numbers, capitals, brackets, another alphabet.
    expect(
      sharedAddress(
        "https://en.wikipedia.org/wiki/List_of_countries_by_population_(United_Nations)",
      ),
    ).not.toBeNull();
    expect(
      sharedAddress(
        "https://fr.wikipedia.org/wiki/%C3%89lections_l%C3%A9gislatives_fran%C3%A7aises",
      ),
    ).not.toBeNull();
    expect(sharedAddress("https://example.com/files/annual-report-2026-final.pdf")).not.toBeNull();
    expect(sharedAddress("https://example.com/2026/12/how-to-keep-bees-in-a-city-2026")).toBe(
      "example.com/2026/12/how-to-keep-bees-in-a-city-2026",
    );
    expect(sharedAddress("https://example.com/posts/1234567890123456789012")).toBe(
      "example.com/posts/1234567890123456789012",
    );
    expect(sharedAddress("upload:file.pdf")).toBeNull();
    expect(sharedAddress("not an address")).toBeNull();
  });

  it("calls private whatever the member's own browser or an upload gave", () => {
    expect(captureOrigin({ url: "https://example.com/post", by: "client" })).toBe("private");
    expect(captureOrigin({ url: "upload:book.epub", by: "client" })).toBe("private");
    expect(
      captureOrigin({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", by: "client" }),
    ).toBe("private");
  });

  it("calls a server's read fetched, by a public id, or private when the address may be a secret", () => {
    expect(captureOrigin({ url: "https://example.com/post", by: "server" })).toBe("fetched");
    expect(captureOrigin({ url: "https://example.com/paper.pdf", by: "server" })).toBe("fetched");
    expect(captureOrigin({ url: "https://example.com/doc?share=abc", by: "server" })).toBe(
      "private",
    );
    // A video is keyed by its id whatever the address around it looked like.
    expect(
      captureOrigin({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10", by: "server" }),
    ).toBe("public-id");
    expect(captureOrigin({ url: "https://x.com/someone/status/1234567890", by: "server" })).toBe(
      "public-id",
    );
    expect(
      captureOrigin({
        url: "https://podcasts.apple.com/us/podcast/a/id1?i=2",
        by: "server",
        directory: true,
      }),
    ).toBe("public-id");
  });

  it("lets only public origins near shared work", () => {
    expect(mayBeShared("fetched")).toBe(true);
    expect(mayBeShared("public-id")).toBe(true);
    expect(mayBeShared("private")).toBe(false);
  });
});

describe("posts of other services (issue #1123)", () => {
  const at = (path: string, host = "bsky.app") => new URL(`https://${host}${path}`);

  it("knows a Bluesky post by its author and key", () => {
    expect(blueskyPost(at("/profile/ada.example/post/3l6oveex3ii2l"))).toEqual({
      author: "ada.example",
      key: "3l6oveex3ii2l",
    });
    expect(blueskyPost(at("/profile/did:plc:z72i7/post/3l6/"))?.author).toBe("did:plc:z72i7");
    for (const path of [
      "/profile/ada.example",
      "/profile/a/post/b/liked-by",
      "/profile/a%2Fb/post/c",
    ])
      expect(blueskyPost(at(path)), path).toBeNull();
    expect(blueskyPost(at("/profile/a/post/b", "bsky.app.example"))).toBeNull();
  });

  it("knows the address the open servers share, whatever the host", () => {
    expect(serverPost(at("/@ada/123", "social.example"))).toBe("123");
    expect(serverPost(at("/@ada@other.example/123/", "social.example"))).toBe("123");
    for (const path of [
      "/@ada",
      "/@ada/a-story-123",
      "/@ada/123/embed",
      "/@ada/post/1",
      "/ada/123",
    ])
      expect(serverPost(at(path, "social.example")), path).toBeNull();
    expect(surelyServerPost(at("/@ada/113320000000000001", "social.example"))).toBe(true);
    expect(surelyServerPost(at("/@ada/2024", "social.example"))).toBe(false);
  });
});
