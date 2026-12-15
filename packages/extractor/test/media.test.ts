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
