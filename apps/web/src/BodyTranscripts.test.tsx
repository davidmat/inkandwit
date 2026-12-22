/**
 * The transcripts of videos and recordings in an item's text (docs/mixed-media.md, step 2), as
 * the item page shows them: asked for, being made, failed, and joining the page as it is.
 */
import { contentText } from "@library/reader";
import type { Block, BlockTranscript, Highlight, ItemContent, ItemMedia } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { ItemPage } from "./ItemPage";
import { MEDIA_POLL_MS } from "./Media";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { DETAILS_KEY } from "./Reading";
import { emptyApi, makeItem } from "./testing";

const DRUM = "https://media.example.org/drum.mp4";
const PRESS = "https://media.example.org/press.mp3";

const p = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
const said = (start: number, text: string): Block =>
  ({ ...p(text), time: { start, end: start + 9 } }) as Block;
const TRANSCRIPT = [said(0, "This is the drum."), said(12, "Every sheet touches it once.")];

const body = (transcript?: Block[]): Block[] => [
  p("Before the player."),
  {
    type: "video",
    src: DRUM,
    caption: [{ text: "The drum" }],
    ...(transcript ? { transcript } : {}),
  },
  p("After the player."),
  { type: "audio", src: PRESS, title: "The press" },
];

const content = (blocks: Block[]): ItemContent => ({
  itemId: "item1",
  blocks,
  extractor: { name: "test", version: "1" },
  quality: 1,
});

const media = (states: BlockTranscript[]): ItemMedia => ({
  itemId: "item1",
  player: null,
  transcript: { status: "none", source: null, partial: false, error: null },
  visual: { status: "none", scenes: [], partial: false, error: null },
  body: states,
});

const state = (
  src: string,
  status: BlockTranscript["status"],
  error: string | null = null,
): BlockTranscript => ({ src, status, error });

const highlightOf = (blocks: Block[], quote: string, start?: number): Highlight => {
  const at = contentText(blocks).indexOf(quote);
  return {
    id: "h1",
    itemId: "item1",
    kind: "text",
    capture: null,
    quote,
    prefix: "",
    suffix: "",
    position: { start: at, end: at + quote.length },
    time: start === undefined ? null : { start, end: start + 9 },
    rects: null,
    createdAt: 1,
    updatedAt: 1,
  };
};

const pageApi = (over: Partial<Api>): Api => ({
  ...emptyApi(),
  getItem: vi.fn(async () => makeItem({ id: "item1", title: "Riso" })),
  opened: vi.fn(async () => makeItem({ id: "item1", title: "Riso" })),
  listHighlights: vi.fn(async () => ({ highlights: [], notes: [] })),
  getContent: vi.fn(async () => content(body())),
  ...over,
});

const show = (api: Api) =>
  render(
    <>
      <ItemPage api={api} itemId="item1" />
      <Notices />
    </>,
  );

const figure = (src: string) =>
  document.querySelector(`figure[data-media="${src}"]`) as HTMLElement;

const played: { src: string; at: number }[] = [];
const scrolled: Element[] = [];
beforeEach(() => {
  played.length = 0;
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (
    this: HTMLMediaElement,
  ) {
    played.push({ src: this.src, at: this.currentTime });
  });
  // jsdom loads no file: a player here can be moved at once.
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(4);
});
afterEach(() => {
  cleanup();
  clearNotices();
  localStorage.removeItem(DETAILS_KEY);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the transcripts of an article's players", () => {
  it("offers the button, says while it is made, and adds what arrives to the page as it is (criterion 6)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let states = [state(DRUM, "none"), state(PRESS, "none")];
    let blocks = body();
    const api = pageApi({
      media: vi.fn(async () => media(states)),
      getContent: vi.fn(async () => content(blocks)),
      listHighlights: vi.fn(async () => ({
        highlights: [highlightOf(blocks, "After the")],
        notes: [],
      })),
      requestBlockTranscript: vi.fn(async (_id, src) => {
        states = states.map((s) => (s.src === src ? state(src, "pending") : s));
      }),
    });
    show(api);
    const button = await screen.findByRole("button", { name: "Get the transcript: The drum" });
    expect(screen.getByRole("button", { name: "Get the transcript: The press" })).toBeTruthy();
    const video = document.querySelector("video");

    fireEvent.click(button);
    expect(api.requestBlockTranscript).toHaveBeenCalledWith("item1", DRUM);
    expect(within(figure(DRUM)).getByRole("status").textContent).toBe("Making the transcript…");
    await act(() => vi.advanceTimersByTimeAsync(10));

    blocks = body(TRANSCRIPT);
    states = [state(DRUM, "done"), state(PRESS, "none")];
    await act(() => vi.advanceTimersByTimeAsync(MEDIA_POLL_MS + 10));
    await waitFor(() => expect(figure(DRUM).querySelector("details")).not.toBeNull());
    expect(figure(DRUM).querySelector("details")?.open).toBe(false);
    expect(within(figure(DRUM)).queryByRole("status")).toBeNull();
    // The player that may be playing is the same one, and the highlight is at the same words.
    expect(document.querySelector("video")).toBe(video);
    await waitFor(() =>
      expect(document.querySelector('mark[data-highlight="h1"]')?.textContent).toBe("After the"),
    );

    // Nothing is being made now, so nothing more is asked.
    const asked = vi.mocked(api.media).mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(MEDIA_POLL_MS * 3));
    expect(api.media).toHaveBeenCalledTimes(asked);
  });

  it("says why a transcript failed, with a way to try again", async () => {
    const api = pageApi({
      media: vi.fn(async () => media([state(DRUM, "failed", "The file is too large.")])),
      requestBlockTranscript: vi.fn(async () => {
        throw new Error("Wait a minute, then try again.");
      }),
    });
    show(api);
    const again = await screen.findByRole("button", { name: "Try again: The drum" });
    expect(within(figure(DRUM)).getByRole("status").textContent).toContain(
      "No transcript: The file is too large.",
    );
    // A player that is not named offers nothing.
    expect(within(figure(PRESS)).queryByRole("button")).toBeNull();
    fireEvent.click(again);
    // Asking itself failed: said where notices are, and the button is there again.
    expect(await screen.findByText("Wait a minute, then try again.")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Try again: The drum" })).toBeTruthy();
  });

  it("opens the transcript for a highlight inside it and plays that player from its time (criterion 6)", async () => {
    localStorage.setItem(DETAILS_KEY, "open");
    const blocks = body(TRANSCRIPT);
    show(
      pageApi({
        getContent: vi.fn(async () => content(blocks)),
        media: vi.fn(async () => media([state(DRUM, "done"), state(PRESS, "none")])),
        listHighlights: vi.fn(async () => ({
          highlights: [highlightOf(blocks, "touches it once", 12)],
          notes: [],
        })),
      }),
    );
    await waitFor(() => expect(document.querySelector("mark")).not.toBeNull());
    const fold = figure(DRUM).querySelector("details") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    fireEvent.click(document.querySelector(".quote-link") as HTMLElement);
    expect(fold.open).toBe(true);
    expect(scrolled.at(-1)).toBe(document.querySelector("mark"));

    fireEvent.click(document.querySelector('[aria-label="Play from 0:12"]') as HTMLElement);
    fireEvent.click(screen.getByText("This is the drum."));
    fireEvent.click(document.querySelector("mark") as HTMLElement);
    expect(played).toEqual([
      { src: DRUM, at: 12 },
      { src: DRUM, at: 0 },
      { src: DRUM, at: 12 },
    ]);
  });

  it("asks nothing for an item with no player in its text", async () => {
    const api = pageApi({ getContent: vi.fn(async () => content([p("Only words.")])) });
    show(api);
    await screen.findByText("Only words.");
    expect(api.media).not.toHaveBeenCalled();
  });
});
