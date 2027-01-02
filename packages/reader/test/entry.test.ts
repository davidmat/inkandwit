import type { Block, Enclosure } from "@library/schema";
import { expect, it } from "vitest";
import {
  attachedFiles,
  entryText,
  leadPicture,
  playable,
  shownEnclosures,
  withoutShown,
} from "../src";

const file = (url: string, type: string | null = null): Enclosure => ({ url, type, length: null });
const EPISODE = "https://cdn.example.org/612.mp3";
const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

it("plays three of the attached recordings at most, and leaves other files as links", () => {
  const files = [1, 2, 3, 4].map((n) => file(`https://cdn.example.org/${n}.mp3`));
  expect(playable([file("https://example.org/notes.pdf"), ...files])).toEqual(files.slice(0, 3));
});

it("does not draw a player twice", () => {
  const words: Block = { type: "paragraph", content: [{ text: "Words" }] };
  const blocks: Block[] = [{ type: "audio", src: `${EPISODE}?from=feed` }, words];
  expect(withoutShown(blocks, [file(EPISODE)], "https://example.org/612")).toEqual([words]);
  expect(withoutShown([{ type: "video", src: VIDEO }, words], [], VIDEO)).toEqual([words]);
  expect(shownEnclosures([file(VIDEO, "video/mp4"), file(EPISODE)], VIDEO)).toEqual([
    file(EPISODE),
  ]);
});

it("leads with the attached picture where there is nothing else to see, and lists no picture as a file (#1154)", () => {
  const words: Block = { type: "paragraph", content: [{ text: "Words" }] };
  const picture = file("https://cdn.example.org/hero.jpg?w=1200", "image/jpeg");
  const unnamed = file("https://cdn.example.org/strip.png");
  const url = "https://example.org/a";
  expect(leadPicture([words], [file("https://example.org/a.pdf"), picture, unnamed], url)).toBe(
    picture.url,
  );
  expect(entryText([words], [unnamed], url)).toEqual([
    { type: "image", src: unnamed.url, alt: "" },
    words,
  ]);
  const own: Block = { type: "image", src: "https://example.org/own.jpg", alt: "" };
  expect(leadPicture([words, { type: "quote", blocks: [own] }], [picture], url)).toBeNull();
  expect(leadPicture([words], [picture, file(EPISODE)], url)).toBeNull();
  expect(leadPicture([words], [picture], VIDEO)).toBeNull();
  expect(
    attachedFiles([picture, unnamed, file(EPISODE), file("https://example.org/a.pdf")]),
  ).toEqual([file("https://example.org/a.pdf")]);
});

it("calls a recording one by its name where its type says nothing (#1163)", () => {
  const typed = (name: string, type: string | null) =>
    playable([file(`https://cdn.example.org/${name}`, type)]).length;
  expect(typed("612.mp3", "application/octet-stream")).toBe(1);
  expect(typed("612.flac?from=feed", null)).toBe(1);
  expect(typed("612.mp3", "application/pdf")).toBe(0);
});
