import type { Block } from "@library/schema";
import { describe, expect, it } from "vitest";
import { extractEpub } from "../src/documents";
import { extract, feedBlocks, htmlToBlocks, parseFragment } from "../src/index";
import { makeEpub } from "./make-epub";

const BASE = "https://blog.example/post";
const para = (name: string) =>
  `<p>${`${name} is a paragraph of an ordinary article, with words enough to be read as one. `.repeat(4)}</p>`;
const page = async (body: string, head = "", html = "article") => {
  const result = await extract({
    url: BASE,
    html: `<html><head><title>A post</title>${head}</head><body><nav>Home</nav><${html}><h1>A post</h1>${body}</${html}></body></html>`,
  });
  // The paragraphs stand for where the media are.
  return result.blocks.slice(1).map((b) => (b.type === "paragraph" ? "p" : b));
};
const blocks = (html: string) => htmlToBlocks(parseFragment(html), { baseUrl: BASE });

describe("videos, recordings and embeds of a page", () => {
  it("stand in the text where the author put them", async () => {
    expect(
      await page(
        `${para("One")}<figure><video controls src="/a.mp4" poster="/a.jpg"><p>Your browser cannot play this.</p></video><figcaption>The <a href="/x">film</a></figcaption></figure>
         ${para("Two")}<div class="video-wrapper"><div style="position:relative"><iframe src="https://www.youtube.com/embed/Pa_e9EeCdy8?si=x&start=3" title="YouTube video player"></iframe></div></div>
         ${para("Three")}<div class="audio-card"><audio controls title="Episode 1"><source src="/a.m3u8" type="application/x-mpegURL"><source src="/a.mp3" type="audio/mpeg"></audio></div>
         ${para("Four")}<iframe data-src="//w.soundcloud.com/player/?url=x" title="A song"></iframe>
         ${para("Five")}<iframe src="https://ads.example/slot"></iframe>${para("Six")}`,
      ),
    ).toEqual([
      "p",
      {
        type: "video",
        src: "https://blog.example/a.mp4",
        poster: "https://blog.example/a.jpg",
        caption: [{ text: "The " }, { text: "film", href: "https://blog.example/x" }],
      },
      "p",
      { type: "video", src: "https://www.youtube.com/watch?v=Pa_e9EeCdy8" },
      "p",
      { type: "audio", src: "https://blog.example/a.mp3", title: "Episode 1" },
      "p",
      { type: "embed", url: "https://w.soundcloud.com/player/?url=x", title: "A song" },
      "p",
      "p",
    ]);
  });

  it("keep the captions the page gives with a file, those it turns on first", async () => {
    const tracks = `<track kind="captions" srclang="nl" src="/nl.vtt"><track default src="/en.vtt" srclang="en">
      <track kind="chapters" src="/chapters.vtt"><track kind="subtitles" src="javascript:x">`;
    expect(
      await page(
        `${para("One")}<video src="/a.mp4">${tracks}</video>${para("Two")}<audio src="/a.mp3"><track src="https://cdn.example/a.vtt"></audio>${para("Three")}`,
      ),
    ).toEqual([
      "p",
      {
        type: "video",
        src: "https://blog.example/a.mp4",
        captions: [
          { src: "https://blog.example/en.vtt", language: "en" },
          { src: "https://blog.example/nl.vtt", language: "nl" },
        ],
      },
      "p",
      {
        type: "audio",
        src: "https://blog.example/a.mp3",
        captions: [{ src: "https://cdn.example/a.vtt" }],
      },
      "p",
    ]);
  });

  it("stay when Readability reads the page", async () => {
    const result = await extract({
      url: BASE,
      stages: ["readability"],
      html: `<html><head><title>A post</title></head><body><article><h1>A post</h1>${para("One")}<div class="embed"><iframe src="https://player.vimeo.com/video/123"></iframe></div>${para("Two")}<video src="/a.mp4"></video>${para("Three")}</article></body></html>`,
    });
    expect(result.blocks.map((b) => (b.type === "video" ? b.src : b.type))).toEqual([
      "heading",
      "paragraph",
      "https://vimeo.com/123",
      "paragraph",
      "https://blog.example/a.mp4",
      "paragraph",
    ]);
  });

  it("are read from the ways blogs and platforms write them", () => {
    const src = (html: string) => blocks(html).map((b) => ("src" in b ? b.src : b.type));
    const youtube = "https://www.youtube.com/watch?v=Pa_e9EeCdy8";
    expect(src('<lite-youtube videoid="Pa_e9EeCdy8">Play</lite-youtube>')).toEqual([youtube]);
    expect(
      src('<iframe src="//www.youtube-nocookie.com/embed/Pa_e9EeCdy8?rel=0"></iframe>'),
    ).toEqual([youtube]);
    expect(
      src('<iframe src="about:blank" data-src="https://youtube.com/embed/Pa_e9EeCdy8"></iframe>'),
    ).toEqual([youtube]);
    // An unlisted Vimeo video plays only with its key, which its own page's address holds.
    expect(
      src('<iframe src="https://player.vimeo.com/video/99?h=ab12&amp;dnt=1"></iframe>'),
    ).toEqual(["https://vimeo.com/99/ab12"]);
    // A playlist and a channel's stream are no video.
    expect(
      src('<iframe src="https://www.youtube.com/embed/videoseries?list=PL1"></iframe>'),
    ).toEqual([]);
  });

  it("keep a clip's silence and repetition, and a length the page gives", () => {
    expect(
      blocks('<video autoplay loop playsinline src="/clip.webm" data-durationhint="7"></video>'),
    ).toEqual([{ type: "video", src: "https://blog.example/clip.webm", duration: 7, loop: true }]);
    // One that repeats with sound is an ordinary video.
    expect(blocks('<video controls loop src="/song.mp4"></video>')).toEqual([
      { type: "video", src: "https://blog.example/song.mp4" },
    ]);
  });

  it("take a file before a playlist, and a playlist before nothing", () => {
    const src = (html: string) => blocks(html).map((b) => ("src" in b ? b.src : b.type));
    const playlist = '<source src="/a.m3u8" type="application/x-mpegURL">';
    expect(src(`<video>${playlist}<source src="/a.mp4" type="video/mp4"></video>`)).toEqual([
      "https://blog.example/a.mp4",
    ]);
    expect(src(`<video>${playlist}</video>`)).toEqual(["https://blog.example/a.m3u8"]);
    expect(src('<video src="/a.mpd"></video>')).toEqual([]);
  });

  it("leave a player that feeds itself from script its poster, as a picture", async () => {
    const poster = { type: "image", src: "https://blog.example/p.jpg", alt: "Video" };
    expect(
      await page(
        `${para("One")}<video src="blob:https://x/1" poster="/p.jpg"></video>${para("Two")}`,
      ),
    ).toEqual(["p", poster, "p"]);
    expect(
      blocks(
        '<figure><video src="blob:https://x/1" poster="/p.jpg"></video><figcaption>Film</figcaption></figure>',
      ),
    ).toEqual([{ ...poster, caption: [{ text: "Film" }] }]);
    expect(blocks('<video src="blob:https://x/1"></video>')).toEqual([]);
  });

  it("leave out what is not shown, not known or not safe", () => {
    expect(
      blocks(
        `<iframe src="https://www.youtube.com/embed/Pa_e9EeCdy8" style="display: none"></iframe>
         <iframe src="https://open.spotify.com/embed/track/1" width="1" height="1"></iframe>
         <iframe src="https://notspotify.com/embed"></iframe>
         <iframe src="https://open.spotify.com.evil.example/embed"></iframe>
         <iframe src="javascript:alert(1)"></iframe><iframe></iframe>
         <video src="javascript:alert(1)"></video><audio src="data:audio/mpeg;base64,AAAA"></audio>
         <noscript><iframe src="https://www.youtube.com/embed/Pa_e9EeCdy8"></iframe></noscript>`,
      ),
    ).toEqual([]);
  });

  it("give a page that writes the extractor's own stand-in no more than its own elements", () => {
    const standIn = (data: object) =>
      `<img src="https://media.invalid/embedded?is=${encodeURIComponent(JSON.stringify(data))}">`;
    expect(
      blocks(
        standIn({ kind: "video", src: "javascript:alert(1)" }) +
          standIn({ kind: "frame", src: "https://ads.example/" }) +
          '<img src="https://media.invalid/embedded?is=%7B">',
      ),
    ).toEqual([]);
  });

  it("keep every player of a figure that has several, with its caption on the last", () => {
    expect(
      blocks(
        '<figure><video src="/a.mp4"></video><video src="/b.mp4"></video><figcaption>Both</figcaption></figure>',
      ),
    ).toEqual([
      { type: "video", src: "https://blog.example/a.mp4" },
      { type: "video", src: "https://blog.example/b.mp4", caption: [{ text: "Both" }] },
    ]);
  });
});

describe("the page of a video or an episode", () => {
  const src = (found: (string | Block)[]) =>
    found.map((b) => (typeof b === "string" ? b : "src" in b ? b.src : b.type));

  it("does not repeat its main player in the text, and keeps the others", async () => {
    const body = `<video controls src="/main.mp4"></video>${para("One")}${para("Two")}<video controls src="/other.mp4"></video>${para("Three")}`;
    expect(src(await page(body, '<meta property="og:type" content="video.other">'))).toEqual([
      "p",
      "p",
      "https://blog.example/other.mp4",
      "p",
    ]);
    // The same players in an ordinary article are all part of it.
    expect(src(await page(body))).toEqual([
      "https://blog.example/main.mp4",
      "p",
      "p",
      "https://blog.example/other.mp4",
      "p",
    ]);
  });

  it("knows an episode's player by the file the page names, wherever it stands", async () => {
    expect(
      src(
        await page(
          `<audio controls src="/teaser.mp3"></audio>${para("One")}<audio controls src="/ep1.mp3"></audio>${para("Two")}`,
          '<meta property="og:audio" content="https://blog.example/ep1.mp3">',
        ),
      ),
    ).toEqual(["https://blog.example/teaser.mp3", "p", "p"]);
  });
});

describe("other places a body comes from", () => {
  it("a feed's entry keeps its players", () => {
    expect(
      feedBlocks(
        '<p>Watch:</p><iframe src="https://www.youtube.com/embed/Pa_e9EeCdy8"></iframe><video src="a.mp4"></video>',
        "https://blog.example/posts/",
      ),
    ).toEqual([
      { type: "paragraph", content: [{ text: "Watch:" }] },
      { type: "video", src: "https://www.youtube.com/watch?v=Pa_e9EeCdy8" },
      { type: "video", src: "https://blog.example/posts/a.mp4" },
    ]);
  });

  it("a book keeps a video on the web, and the caption alone of one inside the book", async () => {
    const book = await extractEpub(
      makeEpub(
        [
          {
            file: "one.xhtml",
            html: `<h1>One</h1>
              <figure><video controls="controls" src="film.mp4"/><figcaption>The film</figcaption></figure>
              <figure><video controls="controls" src="https://a.example/film.mp4" poster="p.jpg"/><figcaption>See <a href="two.xhtml">two</a></figcaption></figure>`,
          },
        ],
        { title: "A book", author: "Ada", language: "en" },
      ),
    );
    expect(book.blocks.filter((b) => b.type !== "heading")).toEqual([
      { type: "paragraph", content: [{ text: "The film" }] },
      { type: "video", src: "https://a.example/film.mp4", caption: [{ text: "See two" }] },
    ]);
  });
});
