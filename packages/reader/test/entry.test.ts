import type { Block, Enclosure } from "@library/schema";
import { expect, it } from "vitest";
import { playable, shownEnclosures, withoutShown } from "../src";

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
