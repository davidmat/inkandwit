import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findMedia } from "../src/media";

describe("media in saved pages", () => {
  it("finds a podcast episode's audio and its caption tracks", () => {
    const html = `<html><head><meta property="og:audio" content="/files/ep1.mp3"></head><body>
      <audio controls><source src="/files/ep1.mp3" type="audio/mpeg">
      <track kind="captions" srclang="en" src="ep1.vtt"><track kind="chapters" src="ch.vtt"></audio></body></html>`;
    expect(findMedia(html, "https://pod.example/episodes/1")).toEqual({
      kind: "audio",
      audio: "https://pod.example/files/ep1.mp3",
      video: null,
      captions: [
        {
          url: "https://pod.example/episodes/ep1.vtt",
          language: "en",
          automatic: false,
          format: "vtt",
        },
      ],
    });
  });

  it("finds an episode on a podcast app's page from its player card (#451)", () => {
    const html = readFileSync(
      new URL("../../../corpus/overcast-episode/source.html", import.meta.url),
      "utf8",
    );
    const found = findMedia(html, "https://overcast.fm/+ABGreAgKK6A");
    expect(found.kind).toBe("audio");
    expect(found.audio).toBe(
      "https://sphinx.acast.com/p/open/s/65bac3af03341c00164bf93b/e/68a52f41352b565deb713d4a/media.mp3#t=0",
    );
  });

  it("finds an episode's recording in its structured data (#515)", () => {
    const corpus = new URL("../../../corpus/", import.meta.url);
    const page = (slug: string) => readFileSync(new URL(`${slug}/source.html`, corpus), "utf8");
    // Acquired names its recording only as the `audio` of its PodcastEpisode, without a name.
    const found = findMedia(
      page("acquired-nvidia-part-1"),
      "https://www.acquired.fm/episodes/nvidia-the-gpu-company-1993-2006",
    );
    expect(found.kind).toBe("audio");
    expect(found.audio).toBe("https://media.transistor.fm/7ae32087/df85fec1.mp3");

    const ld = (data: unknown) =>
      `<html><head><title>How the press works</title><script type="application/ld+json">${JSON.stringify(data)}</script></head><body><h1>How the press works</h1><p>Text.</p></body></html>`;
    const recording = { "@type": "AudioObject", contentUrl: "https://cdn.example/e1.mp3" };
    // The page of the episode: by `associatedMedia` too, alone or in a list.
    const own = findMedia(
      ld({ "@type": "PodcastEpisode", name: "How the press works", associatedMedia: [recording] }),
      "https://example.org/e1",
    );
    expect(own).toMatchObject({ kind: "audio", audio: "https://cdn.example/e1.mp3" });
    // A recording with a name of its own (often its file's) goes by its episode's.
    const named = findMedia(
      ld({
        "@type": "PodcastEpisode",
        name: "How the press works",
        audio: { ...recording, name: "episode-12.mp3" },
      }),
      "https://example.org/e1",
    );
    expect(named).toMatchObject({ kind: "audio", audio: "https://cdn.example/e1.mp3" });
    // One that names no file makes no episode of the page: there would be nothing to play.
    const noFile = findMedia(
      ld({
        "@type": "PodcastEpisode",
        name: "How the press works",
        audio: { "@type": "AudioObject", url: "https://example.org/e1" },
      }),
      "https://example.org/e1",
    );
    expect(noFile).toMatchObject({ kind: null, audio: null });
    // An article that names another episode is not that episode.
    const other = findMedia(
      ld({ "@type": "PodcastEpisode", name: "Episode 12: Something else", audio: recording }),
      "https://example.org/article",
    );
    expect(other).toMatchObject({ kind: null, audio: null });
    // And an `audio` on something that is no episode is left alone.
    const article = findMedia(
      ld({ "@type": "Article", name: "How the press works", audio: recording }),
      "https://example.org/article",
    );
    expect(article).toMatchObject({ kind: null, audio: null });
  });

  it("takes a player card for audio only when its stream is audio", () => {
    const card = (type: string) =>
      `<html><head><meta name="twitter:player:stream" content="https://cdn.example/a"><meta name="twitter:player:stream:content_type" content="${type}"></head><body><p>Text</p></body></html>`;
    expect(findMedia(card("audio/mpeg"), "https://app.example/ep").kind).toBe("audio");
    expect(findMedia(card("video/mp4"), "https://app.example/ep")).toMatchObject({
      kind: null,
      audio: null,
    });
  });

  it("reads YouTube caption tracks only when the player data names the video in the URL", () => {
    const player = (id: string) =>
      `<script>var ytInitialPlayerResponse = {"videoDetails":{"videoId":"${id}","title":"a } b"},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"/api/timedtext?v=${id}&lang=en&kind=asr","languageCode":"en","kind":"asr"},{"baseUrl":"https://www.youtube.com/api/timedtext?v=${id}&lang=de","languageCode":"de"}]}}};</script>`;
    const found = findMedia(player("abc123"), "https://www.youtube.com/watch?v=abc123");
    expect(found.video).toBeNull();
    expect(found.captions.map((c) => [c.language, c.automatic])).toEqual([
      ["de", false],
      ["en", true],
    ]);
    expect(found.captions[0]?.url).toBe(
      "https://www.youtube.com/api/timedtext?v=abc123&lang=de&fmt=vtt",
    );
    expect(findMedia(player("other"), "https://www.youtube.com/watch?v=abc123").captions).toEqual(
      [],
    );
  });

  it("finds the player data after a script that names it first, or after another video's (#296)", () => {
    const player = (id: string) =>
      `{"videoDetails":{"videoId":"${id}"},"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"/api/timedtext?v=${id}&lang=en","languageCode":"en"}]}}}`;
    const html = `<script>if (window.ytInitialPlayerResponse) { ytInitialPlayerResponse = null; }</script>
      <script>window["ytInitialPlayerResponse"] = ${player("previous")};</script>
      <script>var ytInitialPlayerResponse = ${player("abc123")};</script>`;
    const found = findMedia(html, "https://www.youtube.com/watch?v=abc123");
    expect(found.captions.map((c) => c.url)).toEqual([
      "https://www.youtube.com/api/timedtext?v=abc123&lang=en&fmt=vtt",
    ]);
  });
});
