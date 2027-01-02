/**
 * Milestone 14: media captures in the web app (decision 217). An image in the reading view, a
 * region of a PDF page and a moment in a video are captured; captures show their image and
 * description; Encyclopedia pages show them as figures, and a video moment opens the player at
 * its time (decision 281).
 */
import type {
  Block,
  Capture,
  Highlight,
  Item,
  ItemMedia,
  PageCitation,
  PdfLayout,
} from "@library/schema";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { PageBody } from "./Encyclopedia";
import { ItemPage } from "./ItemPage";
import { DETAILS_KEY } from "./Reading";
import { emptyApi, makeItem, openedFile } from "./testing";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const capture = (over: Partial<Capture> = {}): Capture => ({
  source: null,
  mediaType: "image/png",
  at: null,
  description: null,
  descriptionStatus: "pending",
  ...over,
});

const highlight = (over: Partial<Highlight>): Highlight => ({
  id: "c1",
  itemId: "item1",
  kind: "image",
  quote: "",
  prefix: "",
  suffix: "",
  position: null,
  time: null,
  rects: null,
  capture: capture(),
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

function page(item: Item, blocks: Block[], over: Partial<Api> = {}): Api {
  return {
    ...emptyApi(),
    getItem: vi.fn(async () => item),
    getContent: vi.fn(async () => ({
      itemId: item.id,
      blocks,
      extractor: { name: "test", version: "1" },
      quality: 1,
    })),
    listHighlights: vi.fn(async () => ({ highlights: [], notes: [] })),
    ...over,
  };
}

const DIAGRAM = "https://example.com/img/pipeline.png";
const ARTICLE: Block[] = [
  { type: "paragraph", content: [{ text: "Every saved page passes through a queue of stages." }] },
  {
    type: "image",
    src: DIAGRAM,
    alt: "The pipeline",
    caption: [{ text: "The three stages" }],
  },
];

// These tests read the captures listed in the item's Details, which open when asked for.
beforeEach(() => localStorage.setItem(DETAILS_KEY, "open"));
afterEach(() => localStorage.removeItem(DETAILS_KEY));

describe("capturing an image in the reading view", () => {
  it("clicking an image offers to capture it, and the capture is listed with its image", async () => {
    const createCapture = vi.fn(async (_id: string, body: { kind: string }) => ({
      highlight: highlight({
        id: "c1",
        quote: "The three stages",
        capture: capture({ source: DIAGRAM }),
        ...(body.kind === "image" ? {} : {}),
      }),
      note: null,
    }));
    const api = page(makeItem({ id: "item1", title: "Pipelines" }), ARTICLE, { createCapture });
    render(<ItemPage api={api} itemId="item1" />);
    const img = await waitFor(() => {
      const found = document.querySelector<HTMLImageElement>(".reader-image img");
      expect(found).not.toBeNull();
      return found as HTMLImageElement;
    });
    fireEvent.click(img);
    const toolbar = screen.getByRole("toolbar", { name: "Image" });
    fireEvent.click(within(toolbar).getByText("Capture image"));
    await waitFor(() =>
      expect(createCapture).toHaveBeenCalledWith("item1", {
        kind: "image",
        source: DIAGRAM,
        alt: "The pipeline",
      }),
    );
    const list = await screen.findByRole("list", { name: "Highlights" });
    const shown = within(list).getByRole("img") as HTMLImageElement;
    expect(shown.src).toBe("https://api.test/highlights/c1/media");
    expect(within(list).getByTestId("capture-description").textContent).toBe("Describing…");
    // Deleting it is behind the row's More (decision 835).
    fireEvent.click(within(list).getByRole("button", { name: "More for this highlight" }));
    expect(within(list).getByText("Delete capture")).toBeTruthy();
    // The captured image is marked in the content.
    await waitFor(() =>
      expect(document.querySelector(".reader-image")?.classList.contains("captured")).toBe(true),
    );
  });

  it("shows a capture's description, and says why an item never sent to a model has none", async () => {
    const api = page(makeItem({ id: "item1" }), ARTICLE, {
      listHighlights: vi.fn(async () => ({
        highlights: [
          highlight({
            id: "c1",
            capture: capture({
              source: DIAGRAM,
              description: "A diagram of three stages.",
              descriptionStatus: "done",
            }),
          }),
          highlight({ id: "c2", capture: capture({ descriptionStatus: "skipped" }) }),
        ],
        notes: [],
      })),
    });
    render(<ItemPage api={api} itemId="item1" />);
    const list = await screen.findByRole("list", { name: "Highlights" });
    const descriptions = within(list)
      .getAllByTestId("capture-description")
      .map((p) => p.textContent);
    expect(descriptions).toEqual([
      "A diagram of three stages.",
      "Not described: this item is never sent to a model.",
    ]);
  });
});

describe("a capture whose description could not be made", () => {
  it("offers to describe it again, and says that it is being done (#1129)", async () => {
    const shown = (descriptionStatus: "failed" | "pending") => ({
      highlights: [highlight({ id: "c1", capture: capture({ descriptionStatus }) })],
      notes: [],
    });
    const describeCapture = vi.fn(async () => {});
    const listHighlights = vi
      .fn()
      .mockResolvedValueOnce(shown("failed"))
      .mockResolvedValue(shown("pending"));
    const api = page(makeItem({ id: "item1" }), ARTICLE, { describeCapture, listHighlights });
    render(<ItemPage api={api} itemId="item1" />);
    const list = await screen.findByRole("list", { name: "Highlights" });
    fireEvent.click(within(list).getByRole("button", { name: "Describe again" }));
    await waitFor(() => expect(describeCapture).toHaveBeenCalledWith("c1"));
    await waitFor(() =>
      expect(within(list).getByTestId("capture-description").textContent).toBe("Describing…"),
    );
    expect(within(list).queryByRole("button", { name: "Describe again" })).toBeNull();
  });
});

const LAYOUT: PdfLayout = {
  pages: [{ width: 600, height: 800, spans: [{ o: 0, l: 5, x: 0.1, y: 0.1, w: 0.1, h: 0.02 }] }],
};

describe("capturing a region of a PDF page", () => {
  it("drags a rectangle on a page and sends the region and its drawn image", async () => {
    const createCapture = vi.fn(async () => ({
      highlight: highlight({
        id: "r1",
        kind: "pdf_region",
        rects: [{ page: 0, x: 0.25, y: 0.25, w: 0.5, h: 0.25 }],
      }),
      note: null,
    }));
    const api = page(
      makeItem({ id: "item1", type: "pdf", url: "upload:paper.pdf" }),
      [{ type: "paragraph", content: [{ text: "Alpha" }] }],
      {
        createCapture,
        layout: vi.fn(async () => LAYOUT),
        openFile: vi.fn(async () => openedFile()),
      },
    );
    const renderPdf = vi.fn(async () => async (_page: number, canvas: HTMLCanvasElement) => {
      canvas.width = 600;
      canvas.height = 800;
    });
    render(<ItemPage api={api} itemId="item1" renderPdf={renderPdf} />);
    const pageBox = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".pdf-page");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    await waitFor(() =>
      expect((pageBox.querySelector("canvas") as HTMLCanvasElement).width).toBe(600),
    );
    vi.spyOn(pageBox, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 400,
      right: 400,
      bottom: 400,
      x: 0,
      y: 0,
      toJSON() {},
    });

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage() {},
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,UkVHSU9O",
    );
    fireEvent.click(screen.getByText("Capture a region"));
    expect(screen.getByRole("status").textContent).toContain("Drag a rectangle");
    const layer = pageBox.querySelector("canvas") as HTMLCanvasElement;
    fireEvent.pointerDown(layer, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(layer, { clientX: 300, clientY: 200 });
    fireEvent.pointerUp(layer, { clientX: 300, clientY: 200 });

    await waitFor(() =>
      expect(createCapture).toHaveBeenCalledWith("item1", {
        kind: "pdf_region",
        rect: { page: 0, x: 0.25, y: 0.25, w: 0.5, h: 0.25 },
        image: { mediaType: "image/png", data: "UkVHSU9O" },
      }),
    );
    // The region is drawn on the page like a highlight.
    await waitFor(() =>
      expect(document.querySelector('.pdf-highlight[data-highlight="r1"]')).not.toBeNull(),
    );
  });
});

const TRANSCRIPT: Block[] = [
  {
    type: "paragraph",
    content: [{ text: "Here is the slide on backpressure." }],
    time: { start: 40, end: 52 },
  },
];
const YOUTUBE: ItemMedia = {
  itemId: "item1",
  player: { kind: "youtube", videoId: "q1Talk" },
  transcript: { status: "done", source: "watch", partial: false, error: null },
  visual: { status: "none", scenes: [], partial: false, error: null },
  body: [],
};

describe("capturing a moment in a video", () => {
  const video = makeItem({
    id: "item1",
    type: "video",
    url: "https://www.youtube.com/watch?v=q1Talk",
  });

  it("captures the moment on screen, and lists it with a play button at its time", async () => {
    const createCapture = vi.fn(async (_id: string, body: Parameters<Api["createCapture"]>[1]) => ({
      highlight: highlight({
        id: "m1",
        kind: "video_moment",
        quote: "Here is the slide on backpressure.",
        time: { start: 40, end: 52 },
        capture: capture({ at: "at" in body ? body.at : 0, mediaType: null }),
      }),
      note: null,
    }));
    const api = page(video, TRANSCRIPT, { createCapture, media: vi.fn(async () => YOUTUBE) });
    render(<ItemPage api={api} itemId="item1" startAt={45} />);
    const frame = (await screen.findByTitle("Video player")) as HTMLIFrameElement;
    // Opened at a moment: the player starts there.
    expect(frame.src).toContain("&start=45");

    fireEvent.click(screen.getByText("Capture this moment"));
    // YouTube's player is not the page's to read: the moment is sent without a picture, and
    // the browser is asked nothing (decision 421).
    await waitFor(() =>
      expect(createCapture).toHaveBeenCalledWith("item1", { kind: "video_moment", at: 45 }),
    );
    const list = await screen.findByRole("list", { name: "Highlights" });
    expect(within(list).getByText("Video moment")).toBeTruthy();
    expect(within(list).getByLabelText("Play from 0:45")).toBeTruthy();
  });

  it("sends the frame it can draw from a video file", async () => {
    const createCapture = vi.fn(async () => ({
      highlight: highlight({ id: "m2", kind: "video_moment", capture: capture({ at: 0 }) }),
      note: null,
    }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage() {},
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,RlJBTUU=",
    );
    vi.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(360);
    const api = page(makeItem({ id: "item1", type: "video", url: "upload:talk.mp4" }), TRANSCRIPT, {
      createCapture,
      media: vi.fn(async () => ({
        ...YOUTUBE,
        player: { kind: "video" as const, src: "https://api.test/items/item1/file" },
      })),
    });
    render(<ItemPage api={api} itemId="item1" />);
    await screen.findByLabelText("Video player");
    fireEvent.click(screen.getByText("Capture this moment"));
    await waitFor(() =>
      expect(createCapture).toHaveBeenCalledWith("item1", {
        kind: "video_moment",
        at: 0,
        image: { mediaType: "image/png", data: "RlJBTUU=" },
      }),
    );
  });
});

describe("a video or a recording that was left part way (#533)", () => {
  const left = (over: Partial<Item>) =>
    makeItem({
      id: "item1",
      type: "video",
      url: "https://www.youtube.com/watch?v=q1Talk",
      progress: "in_progress",
      ...over,
    });
  const shown = async (item: Item, startAt?: number) => {
    const api = page(item, TRANSCRIPT, { media: vi.fn(async () => YOUTUBE) });
    render(<ItemPage api={api} itemId="item1" {...(startAt === undefined ? {} : { startAt })} />);
    return ((await screen.findByTitle("Video player")) as HTMLIFrameElement).src;
  };

  it("starts where it was left", async () => {
    expect(await shown(left({ mediaPosition: 312.4, readingFraction: 0.4 }))).toContain(
      "&start=312",
    );
  });

  it("starts at its beginning when it was never played, or was played to its end", async () => {
    expect(await shown(left({ mediaPosition: null, readingFraction: 0 }))).not.toContain("&start=");
    cleanup();
    expect(await shown(left({ mediaPosition: 590, readingFraction: 0.99 }))).not.toContain(
      "&start=",
    );
  });

  it("starts at the second a link asks for, not where it was left", async () => {
    expect(await shown(left({ mediaPosition: 312, readingFraction: 0.4 }), 45)).toContain(
      "&start=45",
    );
  });

  it("is where a file starts too, and a place saved while it plays does not move it", async () => {
    const item = left({ url: "upload:talk.mp4", mediaPosition: 120, readingFraction: 0.3 });
    const saveProgress = vi.fn(async () => ({ ...item, mediaPosition: 126 }));
    const api = page(item, TRANSCRIPT, {
      saveProgress,
      media: vi.fn(async () => ({
        ...YOUTUBE,
        player: { kind: "video" as const, src: "https://api.test/items/item1/file" },
      })),
    });
    const { container } = render(<ItemPage api={api} itemId="item1" />);
    const video = await waitFor(() => {
      const element = container.querySelector("video");
      if (!element) throw new Error("no player yet");
      return element;
    });
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(120);

    // It plays on: the place is saved, the item comes back with it, and the player is left alone.
    Object.defineProperty(video, "duration", { value: 400, configurable: true });
    video.currentTime = 126;
    fireEvent.timeUpdate(video);
    await waitFor(() => expect(saveProgress).toHaveBeenCalled());
    video.currentTime = 131;
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(131);
  });
});

describe("captures as figures on Encyclopedia pages", () => {
  const citations: PageCitation[] = [
    {
      type: "highlight",
      id: "c1",
      itemId: "a1",
      title: "Pipelines",
      quote: "The three stages",
      shelf: "reading",
      asOf: null,
      capture: {
        kind: "image",
        at: null,
        hasMedia: true,
        description: "A diagram of three stages.",
      },
    },
    {
      type: "highlight",
      id: "m1",
      itemId: "v1",
      title: "A talk about queues",
      quote: "Here is the slide on backpressure.",
      shelf: "done",
      asOf: null,
      capture: {
        kind: "video_moment",
        at: 45,
        hasMedia: false,
        description: "A slide on backpressure.",
      },
    },
  ];
  const body =
    "A pipeline has three stages [highlight:c1].\n\n[figure:c1]\n\nThe talk shows backpressure [highlight:m1].\n\n[figure:m1]";

  it("shows the capture with its citation; a video moment's link opens the player at its time", () => {
    render(
      <PageBody
        body={body}
        citations={citations}
        mediaUrl={(id) => `https://api.test/highlights/${id}/media`}
      />,
    );
    const image = screen.getByRole("figure", { name: "Image" });
    expect((within(image).getByRole("img") as HTMLImageElement).src).toBe(
      "https://api.test/highlights/c1/media",
    );
    expect(image.textContent).toContain("A diagram of three stages.");
    // The figure's citation is the same numbered source as the sentence's.
    expect(within(image).getByText("1").closest("a")?.getAttribute("href")).toBe(
      "/items/a1#highlight-c1",
    );

    const moment = screen.getByRole("figure", { name: "Video moment" });
    expect(within(moment).queryByRole("img")).toBeNull();
    expect(within(moment).getByText("▶ Play from 0:45").getAttribute("href")).toBe(
      "/items/v1?t=45#highlight-m1",
    );
    // No figure line is shown as text.
    expect(document.body.textContent).not.toContain("[figure:");
  });
});
