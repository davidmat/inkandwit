/**
 * Moments of videos in an item's text, and the place and the moves of long recordings
 * (docs/mixed-media.md, step 3), as the item page has them. The numbers in the tests' names are
 * that step's acceptance criteria.
 */
import type { Block, Highlight, ItemContent } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { ItemPage, POSITION_SAVE_MS } from "./ItemPage";
import type { Passage } from "./linked-passage";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { DETAILS_KEY } from "./Reading";
import { emptyApi, makeItem } from "./testing";

const DRUM = "https://media.example.org/drum.mp4";
const TALK = "https://media.example.org/talk.mp3";
const CLIP = "https://media.example.org/clip.mp3";
const HOUR = 3600;

const p = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
const BLOCKS: Block[] = [
  p("Before the players."),
  { type: "video", src: DRUM, caption: [{ text: "The drum" }] },
  { type: "audio", src: TALK, title: "The whole talk", duration: HOUR },
  { type: "audio", src: CLIP, title: "A clip", duration: 40 },
];
const content = (blocks: Block[]): ItemContent => ({
  itemId: "item1",
  blocks,
  extractor: { name: "test", version: "1" },
  quality: 1,
});
const moment = (over: Partial<Highlight> = {}): Highlight => ({
  id: "m1",
  itemId: "item1",
  kind: "video_moment",
  quote: "Every sheet touches it once.",
  prefix: "",
  suffix: "",
  position: null,
  time: { start: 60, end: 69 },
  rects: null,
  capture: {
    source: DRUM,
    mediaType: null,
    at: 65,
    description: null,
    descriptionStatus: "skipped",
  },
  createdAt: 1,
  updatedAt: 1,
  ...over,
});
const pageApi = (over: Partial<Api>, item = makeItem({ id: "item1", title: "Riso" })): Api => ({
  ...emptyApi(),
  getItem: vi.fn(async () => item),
  opened: vi.fn(async () => item),
  listHighlights: vi.fn(async () => ({ highlights: [], notes: [] })),
  getContent: vi.fn(async () => content(BLOCKS)),
  savePlace: vi.fn(async () => {}),
  ...over,
});
const show = (api: Api, props: { startAt?: number; passage?: Passage } = {}) =>
  render(
    <>
      <ItemPage api={api} itemId="item1" {...props} />
      <Notices />
    </>,
  );
const player = (src: string) =>
  document.querySelector(`figure[data-media="${src}"] :is(audio, video)`) as HTMLMediaElement;
const drawn = () => waitFor(() => expect(player(TALK)).not.toBeNull());

const played: { src: string; at: number }[] = [];
const scrolled: Element[] = [];
let playing: Element | null = null;
let length = Number.NaN;
beforeEach(() => {
  played.length = 0;
  scrolled.length = 0;
  playing = null;
  length = Number.NaN;
  localStorage.setItem(DETAILS_KEY, "open");
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  const media = HTMLMediaElement.prototype;
  vi.spyOn(media, "play").mockImplementation(async function (this: HTMLMediaElement) {
    played.push({ src: this.src, at: this.currentTime });
  });
  vi.spyOn(media, "pause").mockImplementation(() => {});
  // jsdom loads no file: a player here has loaded, and plays when a test says so.
  vi.spyOn(media, "readyState", "get").mockReturnValue(4);
  vi.spyOn(media, "duration", "get").mockImplementation(() => length);
  vi.spyOn(media, "paused", "get").mockImplementation(function (this: Element) {
    return playing !== this;
  });
});
afterEach(() => {
  cleanup();
  clearNotices();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a moment of a video in the text", () => {
  it("1: is captured with the video's address and second, and listed with its time", async () => {
    const createCapture = vi.fn(async () => ({ highlight: moment(), note: null }));
    show(pageApi({ createCapture }));
    await drawn();
    expect(screen.queryByRole("button", { name: /Capture moment/ })).toBeNull();
    player(DRUM).currentTime = 65;
    fireEvent(player(DRUM), new Event("timeupdate"));
    fireEvent.click(screen.getByRole("button", { name: "Capture moment: The drum" }));
    await waitFor(() =>
      expect(createCapture).toHaveBeenCalledWith("item1", {
        kind: "video_moment",
        src: DRUM,
        at: 65,
      }),
    );
    const list = await screen.findByRole("list", { name: "Highlights" });
    expect(within(list).getByText("Every sheet touches it once.")).toBeTruthy();
    // 2: nothing watches a file, and the row does not say the item is kept from every model.
    expect(within(list).getByText("Not described: the app cannot see this video.")).toBeTruthy();
  });

  it("3: plays that video from its second when it is opened from the list, not the item's own", async () => {
    const item = makeItem({ id: "item1", type: "video", url: "upload:talk.mp4", title: "Talk" });
    const own = "https://api.test/items/item1/file";
    show(
      pageApi(
        {
          listHighlights: vi.fn(async () => ({ highlights: [moment()], notes: [] })),
          media: vi.fn(async () => ({
            itemId: "item1",
            player: { kind: "video" as const, src: own },
            transcript: {
              status: "done" as const,
              source: "page" as const,
              partial: false,
              error: null,
            },
            visual: { status: "none" as const, scenes: [], partial: false, error: null },
            body: [],
          })),
        },
        item,
      ),
    );
    await drawn();
    const itsOwn = (await screen.findByLabelText("Video player")) as HTMLVideoElement;
    itsOwn.currentTime = 7;
    fireEvent.click(screen.getByRole("button", { name: "Play from 1:05" }));
    expect(played).toEqual([{ src: DRUM, at: 65 }]);
    expect(scrolled.at(-1)).toBe(player(DRUM).closest("figure"));
    expect(itsOwn.currentTime).toBe(7);
  });

  it("3: plays that video once when a link with its time opens the page", async () => {
    const item = makeItem({
      id: "item1",
      type: "video",
      url: "https://www.youtube.com/watch?v=itsOwn1",
      title: "Talk",
    });
    const highlights = [moment()];
    const api = pageApi(
      {
        listHighlights: vi.fn(async () => ({ highlights, notes: [] })),
        deleteHighlight: vi.fn(async () => {}),
      },
      item,
    );
    show(api, { startAt: 65, passage: { type: "highlight", id: "m1" } });
    await waitFor(() => expect(played).toEqual([{ src: DRUM, at: 65 }]));
    // The time in the link is the moment's: the item's own player opens at its start.
    const own = (await screen.findByTitle("Video player")) as HTMLIFrameElement;
    expect(own.src).not.toContain("start=");
    fireEvent.click(screen.getByRole("button", { name: "More for this highlight" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete capture" }));
    await waitFor(() => expect(screen.queryByText("Video moment")).toBeNull());
    expect((screen.getByTitle("Video player") as HTMLIFrameElement).src).toBe(own.src);
    expect(played).toHaveLength(1);
  });

  it("3: says so when the text no longer holds the video", async () => {
    const gone = moment();
    if (gone.capture) gone.capture.source = "https://media.example.org/gone.mp4";
    show(pageApi({ listHighlights: vi.fn(async () => ({ highlights: [gone], notes: [] })) }));
    await drawn();
    fireEvent.click(await screen.findByRole("button", { name: "Play from 1:05" }));
    expect(await screen.findByText("That video is no longer in the text.")).toBeTruthy();
    expect(played).toEqual([]);
  });
});

describe("the place in a long recording in the text", () => {
  it("4: is saved while it plays, at the pace of the item's own player, and where it stops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = pageApi({});
    show(api);
    await drawn();
    const at = (src: string, seconds: number, event = "timeupdate") => {
      player(src).currentTime = seconds;
      fireEvent(player(src), new Event(event));
    };
    // Moved while it stands still, nothing was listened to.
    at(TALK, 700, "seeking");
    playing = player(TALK);
    at(TALK, 0.2);
    expect(api.savePlace).not.toHaveBeenCalled();
    at(TALK, 754);
    at(TALK, 755);
    await act(() => vi.advanceTimersByTimeAsync(POSITION_SAVE_MS));
    at(TALK, 759);
    playing = null;
    at(TALK, 760, "pause");
    at(TALK, HOUR, "pause");
    const saved = (seconds: number) => ["item1", { src: TALK, at: seconds, duration: HOUR }];
    // Played to its end, it starts over.
    expect(vi.mocked(api.savePlace).mock.calls).toEqual([754, 759, 760, 0].map(saved));
    // A clip of under ten minutes keeps none.
    playing = player(CLIP);
    at(CLIP, 20);
    expect(api.savePlace).toHaveBeenCalledTimes(4);
  });

  it("4: is where the player starts on another device", async () => {
    const item = makeItem({
      id: "item1",
      title: "Riso",
      mediaPlaces: [{ src: TALK, at: 754.5 }],
    });
    show(pageApi({}, item));
    await drawn();
    length = HOUR;
    for (const src of [TALK, CLIP]) fireEvent(player(src), new Event("loadedmetadata"));
    expect(player(TALK).currentTime).toBe(754.5);
    expect(player(CLIP).currentTime).toBe(0);
  });
});

describe("the moves of a long recording in the text", () => {
  it("6: are back 15, on 30 and the speed, under that recording alone", async () => {
    show(pageApi({}));
    await drawn();
    const moves = await screen.findByRole("group", { name: "Moves: The whole talk" });
    expect(screen.getAllByRole("button", { name: "On 30 s" })).toHaveLength(1);
    const talk = player(TALK);
    expect(moves.previousElementSibling).toBe(talk);
    talk.currentTime = 100;
    fireEvent.click(within(moves).getByRole("button", { name: "On 30 s" }));
    expect(talk.currentTime).toBe(130);
    fireEvent.click(within(moves).getByRole("button", { name: "Back 15 s" }));
    expect(talk.currentTime).toBe(115);
    fireEvent.change(within(moves).getByRole("combobox"), { target: { value: "1.5" } });
    expect(talk.playbackRate).toBe(1.5);
    expect(player(CLIP).playbackRate).toBe(1);
  });

  it("6: come once the player knows the length, and go when the file does not play", async () => {
    const blocks: Block[] = [p("Before."), { type: "audio", src: TALK, title: "The talk" }];
    show(pageApi({ getContent: vi.fn(async () => content(blocks)) }));
    await drawn();
    expect(screen.queryByRole("group", { name: "Moves: The talk" })).toBeNull();
    length = HOUR;
    fireEvent(player(TALK), new Event("durationchange"));
    expect(await screen.findByRole("button", { name: "On 30 s" })).toBeTruthy();
    fireEvent(player(TALK), new Event("error"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "On 30 s" })).toBeNull());
    expect(screen.getByText(/This recording cannot be played here/)).toBeTruthy();
  });

  it("6: take the lock screen's controls while it plays", async () => {
    const handlers = new Map<string, unknown>();
    const session = {
      metadata: null as { title: string } | null,
      setActionHandler: (action: string, handler: unknown) => handlers.set(action, handler),
    };
    vi.stubGlobal(
      "MediaMetadata",
      class {
        title: string;
        constructor(init: { title: string }) {
          this.title = init.title;
        }
      },
    );
    Object.defineProperty(navigator, "mediaSession", { value: session, configurable: true });
    try {
      show(pageApi({}));
      await drawn();
      await screen.findByRole("group", { name: "Moves: The whole talk" });
      fireEvent(player(TALK), new Event("play"));
      expect(session.metadata?.title).toBe("The whole talk");
      expect(handlers.get("seekforward")).toBeTypeOf("function");
    } finally {
      cleanup();
      Reflect.deleteProperty(navigator, "mediaSession");
      vi.unstubAllGlobals();
    }
  });
});
