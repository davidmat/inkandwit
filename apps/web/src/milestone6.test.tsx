import type { Block, Highlight, Item, ItemMedia, PdfLayout } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { ItemPage } from "./ItemPage";
import { DETAILS_KEY } from "./Reading";
import { emptyApi, openedFile } from "./testing";

afterEach(() => {
  cleanup();
  document.getSelection()?.removeAllRanges();
});

const item = (over: Partial<Item>): Item => ({
  id: "item1",
  type: "article",
  url: "https://example.com/a",
  title: "Title",
  author: null,
  publishedOn: null,
  site: "example.com",
  language: "en",
  status: "ready",
  error: null,
  progress: "unread",
  readingOffset: null,
  readingFraction: 0,
  shelf: "reading",
  shelfChangedAt: 1,
  shelfChangedBy: "system",
  touchedAt: 1,
  resurfaced: false,
  mediaPosition: null,
  mediaPlaces: [],
  page: null,
  triageScore: 0.5,
  notForPublication: false,
  doNotProcess: false,
  enrichment: "done",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const highlight = (over: Partial<Highlight>): Highlight => ({
  id: "h1",
  itemId: "item1",
  kind: "text",
  capture: null,
  quote: "",
  prefix: "",
  suffix: "",
  position: null,
  time: null,
  rects: null,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

function api(over: Partial<Api>): Api {
  return { ...emptyApi(), ...over };
}

/** Selects text from the start of `from` to the end of `to` inside `root`. */
function select(root: HTMLElement, from: string, to: string) {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  const find = (needle: string, end: boolean): [Text, number] => {
    for (const n of nodes) {
      const at = n.data.indexOf(needle);
      if (at >= 0) return [n, end ? at + needle.length : at];
    }
    throw new Error(`not found: ${needle}`);
  };
  const range = document.createRange();
  range.setStart(...find(from, false));
  range.setEnd(...find(to, true));
  const selection = document.getSelection() as Selection;
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

// "Alpha beta" on page one, "Gamma" on page two.
const PDF_BLOCKS: Block[] = [
  { type: "paragraph", content: [{ text: "Alpha beta" }] },
  { type: "paragraph", content: [{ text: "Gamma" }] },
];
const LAYOUT: PdfLayout = {
  pages: [
    {
      width: 600,
      height: 800,
      spans: [
        { o: 0, l: 5, x: 0.1, y: 0.1, w: 0.1, h: 0.02 },
        { o: 6, l: 4, x: 0.21, y: 0.1, w: 0.08, h: 0.02 },
      ],
    },
    { width: 600, height: 800, spans: [{ o: 11, l: 5, x: 0.5, y: 0.5, w: 0.2, h: 0.03 }] },
  ],
};

// These tests read the captures listed in the item's Details, which open when asked for.
beforeEach(() => localStorage.setItem(DETAILS_KEY, "open"));
afterEach(() => localStorage.removeItem(DETAILS_KEY));

describe("PDF item page", () => {
  function pdfApi(highlights: Highlight[]) {
    return api({
      getItem: vi.fn(async () => item({ type: "pdf", url: "upload:paper.pdf", site: null })),
      getContent: vi.fn(async () => ({
        itemId: "item1",
        blocks: PDF_BLOCKS,
        extractor: { name: "pdf", version: "1" },
        quality: 1,
      })),
      listHighlights: vi.fn(async () => ({ highlights, notes: [] })),
      layout: vi.fn(async () => LAYOUT),
      openFile: vi.fn(async () => openedFile()),
      createHighlight: vi.fn(async (_id, body) => ({
        highlight: highlight({
          id: "new",
          quote: body.quote,
          position: body.position ?? null,
          rects: [{ page: 0, x: 0.21, y: 0.1, w: 0.08, h: 0.02 }],
        }),
        note: null,
      })),
    });
  }

  it("draws the original pages, and highlights at their rectangles after every reload", async () => {
    const drawn: number[] = [];
    const renderPdf = vi.fn(async () => async (page: number) => {
      drawn.push(page);
    });
    const saved = highlight({
      id: "h1",
      quote: "Gamma",
      position: { start: 11, end: 16 },
      rects: [{ page: 1, x: 0.5, y: 0.5, w: 0.2, h: 0.03 }],
    });
    for (let load = 0; load < 2; load++) {
      const view = render(<ItemPage api={pdfApi([saved])} itemId="item1" renderPdf={renderPdf} />);
      await waitFor(() => expect(document.querySelectorAll(".pdf-page")).toHaveLength(2));
      expect(screen.getByText("Uploaded file")).toBeTruthy();
      const box = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          '.pdf-page[data-page="1"] .pdf-highlight',
        );
        expect(found).not.toBeNull();
        return found;
      });
      expect(box?.dataset.highlight).toBe("h1");
      expect(box?.style.left).toBe("50%");
      expect(box?.style.top).toBe("50%");
      expect(box?.style.width).toBe("20%");
      expect(document.querySelector('.pdf-page[data-page="0"] .pdf-highlight')).toBeNull();
      view.unmount();
    }
    // jsdom has no IntersectionObserver: every page is drawn at once.
    expect(drawn).toEqual([0, 1, 0, 1]);
  });

  it("lets go of the parsed PDF when the reader closes (#275)", async () => {
    const destroy = vi.fn();
    const renderPdf = vi.fn(async () => Object.assign(async () => {}, { destroy }));
    const view = render(<ItemPage api={pdfApi([])} itemId="item1" renderPdf={renderPdf} />);
    await waitFor(() => expect(document.querySelectorAll(".pdf-page")).toHaveLength(2));
    expect(destroy).not.toHaveBeenCalled();
    view.unmount();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("offers a link of the PDF's own as any link in a text, and stays on the page", async () => {
    const [first, ...rest] = LAYOUT.pages;
    const href = "https://example.com/cited";
    const links = [{ href, x: 0.1, y: 0.1, w: 0.1, h: 0.02 }];
    const pdf = pdfApi([]);
    pdf.layout = vi.fn(async () => ({
      pages: [{ ...(first as PdfLayout["pages"][0]), links }, ...rest],
    }));
    render(<ItemPage api={pdf} itemId="item1" renderPdf={async () => async () => {}} />);
    const link = await screen.findByRole("link", { name: "Alpha" });
    // `false` is a click the page took: the browser does not follow it.
    expect(fireEvent.click(link)).toBe(false);
    expect(await screen.findByRole("button", { name: /Add to (the )?Library/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /new tab/i }).getAttribute("href")).toBe(href);
  });

  it("highlights text selected on a page", async () => {
    const pdf = pdfApi([]);
    render(<ItemPage api={pdf} itemId="item1" renderPdf={async () => async () => {}} />);
    await waitFor(() => expect(document.querySelectorAll(".pdf-text-layer span")).toHaveLength(3));
    select(document.querySelector(".pdf-text-layer") as HTMLElement, "beta", "beta");
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Highlight" }));
    });
    expect(pdf.createHighlight).toHaveBeenCalledWith(
      "item1",
      expect.objectContaining({ quote: "beta", position: { start: 6, end: 10 } }),
    );
    await waitFor(() =>
      expect(document.querySelector('.pdf-page[data-page="0"] .pdf-highlight')).not.toBeNull(),
    );
  });
});

const TRANSCRIPT: Block[] = [
  { type: "heading", level: 1, content: [{ text: "A talk about queues" }] },
  { type: "heading", level: 2, content: [{ text: "Transcript" }] },
  {
    type: "paragraph",
    content: [{ text: "Welcome to a talk about queues." }],
    time: { start: 0, end: 6 },
  },
  {
    type: "paragraph",
    content: [{ text: "Each stage can be retried without losing work." }],
    time: { start: 16, end: 25 },
  },
];

const MEDIA: ItemMedia = {
  itemId: "item1",
  player: { kind: "youtube", videoId: "q1Talk" },
  transcript: { status: "done", source: "watch", partial: false, error: null },
  visual: { status: "none", scenes: [], partial: false, error: null },
  body: [],
};

describe("video item page", () => {
  function videoApi(over: Partial<Api> = {}) {
    return api({
      getItem: vi.fn(async () =>
        item({ type: "video", url: "https://www.youtube.com/watch?v=q1Talk" }),
      ),
      getContent: vi.fn(async () => ({
        itemId: "item1",
        blocks: TRANSCRIPT,
        extractor: { name: "site-youtube+transcript", version: "1" },
        quality: 1,
      })),
      listHighlights: vi.fn(async () => ({
        highlights: [
          highlight({
            id: "h1",
            quote: "retried without losing",
            position: { start: 81, end: 103 },
            time: { start: 18.4, end: 22 },
          }),
        ],
        notes: [],
      })),
      media: vi.fn(async () => MEDIA),
      ...over,
    });
  }

  /** The commands posted to YouTube's player. */
  function playerCommands(): { func: string; args: unknown[] }[] {
    const frame = screen.getByTitle("Video player") as HTMLIFrameElement;
    const target = frame.contentWindow as Window;
    const sent: { func: string; args: unknown[] }[] = [];
    vi.spyOn(target, "postMessage").mockImplementation((message: unknown) => {
      sent.push(JSON.parse(String(message)));
    });
    return sent;
  }

  /** YouTube's player answers the page: from then on it takes commands. */
  function playerAnswers() {
    const frame = screen.getByTitle("Video player") as HTMLIFrameElement;
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: frame.contentWindow,
          data: JSON.stringify({ event: "onReady" }),
        }),
      );
    });
  }

  it("draws the player at once, hides the saved page's poster, and keeps a time clicked before the player answers", async () => {
    let answer: (media: ItemMedia) => void = () => {};
    const media = vi.fn(() => new Promise<ItemMedia>((resolve) => (answer = resolve)));
    render(
      <ItemPage
        api={videoApi({
          media,
          listHighlights: vi.fn(async () => ({ highlights: [], notes: [] })),
          getContent: vi.fn(async () => ({
            itemId: "item1",
            blocks: [
              {
                type: "image" as const,
                src: "https://i.ytimg.com/vi/q1Talk/hqdefault.jpg",
                alt: "A talk about queues",
                caption: [
                  { text: "Watch on YouTube", href: "https://www.youtube.com/watch?v=q1Talk" },
                ],
              },
              { type: "paragraph" as const, content: [{ text: "Video by Queue Conf" }] },
              ...TRANSCRIPT,
            ],
            extractor: { name: "site-youtube+transcript", version: "1" },
            quality: 1,
          })),
        })}
        itemId="item1"
      />,
    );
    // The media request has not answered, and the player is there: the address names the video.
    const frame = (await screen.findByTitle("Video player")) as HTMLIFrameElement;
    expect(frame.src).toContain("/embed/q1Talk?");
    await waitFor(() => expect(document.querySelectorAll("p.reader-timed")).toHaveLength(2));
    // The poster and the channel line would show the video and its author a second time.
    expect(document.querySelector("figure.reader-image")?.hasAttribute("hidden")).toBe(true);
    expect(screen.getByText("Video by Queue Conf").closest("p")?.hasAttribute("hidden")).toBe(true);

    // A passage clicked while the player loads is not lost: it plays once the player answers.
    const sent = playerCommands();
    fireEvent.click(screen.getByText("Welcome to a talk about queues."));
    expect(sent.filter((m) => m.func === "seekTo")).toEqual([]);
    playerAnswers();
    expect(sent).toContainEqual({ event: "command", func: "seekTo", args: [0, true] });
    expect(sent).toContainEqual({ event: "command", func: "playVideo", args: [] });

    // The same player stays when the media request answers.
    await act(async () => answer(MEDIA));
    expect(screen.getByTitle("Video player")).toBe(frame);
  });

  it("plays the video from a transcript passage, a highlight, and the highlight list", async () => {
    render(<ItemPage api={videoApi()} itemId="item1" />);
    await screen.findByTitle("Video player");
    const frame = screen.getByTitle("Video player") as HTMLIFrameElement;
    expect(frame.src).toContain("youtube-nocookie.com/embed/q1Talk?enablejsapi=1");
    // YouTube plays only for a page that names its site, which the app's pages do for nobody else.
    expect(frame.getAttribute("referrerpolicy")).toBe("strict-origin-when-cross-origin");
    await waitFor(() => expect(document.querySelectorAll("p.reader-timed")).toHaveLength(2));
    const sent = playerCommands();
    playerAnswers();

    // A passage plays from its start.
    fireEvent.click(screen.getByText("Welcome to a talk about queues."));
    expect(sent).toContainEqual({ event: "command", func: "seekTo", args: [0, true] });

    // A highlight on the transcript plays from its time, from the text and from the list.
    // (The marks are drawn again when the highlights settle, so the mark is looked up afresh.)
    await waitFor(() => {
      const mark = document.querySelector<HTMLElement>('mark[data-highlight="h1"]');
      expect(mark).not.toBeNull();
      fireEvent.click(mark as HTMLElement);
      expect(sent).toContainEqual({ event: "command", func: "seekTo", args: [18.4, true] });
    });
    sent.length = 0;
    const list = screen.getByRole("list", { name: "Highlights" });
    fireEvent.click(within(list).getByRole("button", { name: "Play from 0:18" }));
    expect(sent).toContainEqual({ event: "command", func: "seekTo", args: [18.4, true] });
  });

  it("asks for the visual pass, and shows what it saw with times", async () => {
    let media: ItemMedia = MEDIA;
    const requestVisualPass = vi.fn(async () => {
      media = {
        ...MEDIA,
        visual: {
          status: "done",
          scenes: [{ start: 30, end: 75, text: "A slide titled Backpressure." }],
          partial: false,
          error: null,
        },
      };
    });
    render(
      <ItemPage
        api={videoApi({ media: vi.fn(async () => media), requestVisualPass })}
        itemId="item1"
      />,
    );
    await screen.findByTitle("Video player");
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Run visual pass" }));
    });
    expect(requestVisualPass).toHaveBeenCalledWith("item1");
    expect(await screen.findByText("A slide titled Backpressure.")).toBeTruthy();
    const sent = playerCommands();
    playerAnswers();
    fireEvent.click(screen.getByRole("button", { name: "Play from 0:30" }));
    expect(sent).toContainEqual({ event: "command", func: "seekTo", args: [30, true] });
  });

  it("says a visual pass is partial, why running it again failed, and offers to run it again (#519)", async () => {
    const requestVisualPass = vi.fn(async () => {});
    render(
      <ItemPage
        api={videoApi({
          media: vi.fn(async () => ({
            ...MEDIA,
            visual: {
              status: "done" as const,
              scenes: [{ start: 30, end: 75, text: "A slide titled Backpressure." }],
              partial: true,
              error: "The video could not be read.",
            },
          })),
          requestVisualPass,
        })}
        itemId="item1"
      />,
    );
    const note = (await screen.findByTestId("visual-partial")).textContent ?? "";
    expect(note).toContain(
      "scenes may be missing. Running it again failed: The video could not be read.",
    );
    expect(note).not.toContain("..");
    // What was seen is still shown, with no second offer of the first run.
    expect(screen.getByText("A slide titled Backpressure.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run visual pass" })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Run it again" }));
    });
    expect(requestVisualPass).toHaveBeenCalledWith("item1");
  });

  it("keeps a partial pass's scenes in view while it runs again (#519)", async () => {
    render(
      <ItemPage
        api={videoApi({
          media: vi.fn(async () => ({
            ...MEDIA,
            visual: {
              status: "pending" as const,
              scenes: [{ start: 30, end: 75, text: "A slide titled Backpressure." }],
              partial: true,
              error: null,
            },
          })),
        })}
        itemId="item1"
      />,
    );
    expect(await screen.findByText("Watching the video…")).toBeTruthy();
    expect(screen.getByText("A slide titled Backpressure.")).toBeTruthy();
    expect(screen.queryByTestId("visual-partial")).toBeNull();
  });

  it("plays an audio file from a passage", async () => {
    const play = vi.fn(async () => {});
    Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: play });
    render(
      <ItemPage
        api={videoApi({
          getItem: vi.fn(async () => item({ type: "audio", url: "https://pod.example/42.mp3" })),
          media: vi.fn(async () => ({
            ...MEDIA,
            player: { kind: "audio" as const, src: "https://api.test/items/item1/file" },
          })),
        })}
        itemId="item1"
      />,
    );
    const audio = (await screen.findByLabelText("Audio player")) as HTMLAudioElement;
    expect(audio.getAttribute("crossorigin")).toBe("use-credentials");
    await waitFor(() => expect(document.querySelectorAll("p.reader-timed")).toHaveLength(2));
    fireEvent.click(document.querySelectorAll<HTMLElement>("p.reader-timed")[1] as HTMLElement);
    expect(audio.currentTime).toBe(16);
    expect(play).toHaveBeenCalled();
  });

  it("plays an episode from its own host, with back, on and a kept speed (decision 852)", async () => {
    window.localStorage.removeItem("library:playback-rate");
    render(
      <ItemPage
        api={videoApi({
          getItem: vi.fn(async () =>
            item({ type: "audio", url: "https://podcasts.apple.com/gb/podcast/x/id1?i=2" }),
          ),
          media: vi.fn(async () => ({
            ...MEDIA,
            player: { kind: "audio" as const, src: "https://traffic.example.com/ep-42.mp3" },
          })),
        })}
        itemId="item1"
      />,
    );
    const audio = (await screen.findByLabelText("Audio player")) as HTMLAudioElement;
    // A podcast's host answers no CORS request with the session: the file is asked for plainly.
    expect(audio.getAttribute("crossorigin")).toBeNull();
    Object.defineProperty(audio, "duration", { configurable: true, value: 600 });
    audio.currentTime = 100;
    fireEvent.click(screen.getByRole("button", { name: "Back 15 s" }));
    expect(audio.currentTime).toBe(85);
    fireEvent.click(screen.getByRole("button", { name: "On 30 s" }));
    expect(audio.currentTime).toBe(115);
    fireEvent.change(screen.getByRole("combobox", { name: "Speed" }), { target: { value: "1.5" } });
    expect(audio.playbackRate).toBe(1.5);
    expect(window.localStorage.getItem("library:playback-rate")).toBe("1.5");
    window.localStorage.removeItem("library:playback-rate");
  });

  const NOTHING = { status: "none" as const, source: null, partial: false, error: null };

  it("plays a video on Vimeo in Vimeo's player, from a time and with its place (#1127)", async () => {
    const saveProgress = vi.fn(async () => item({}));
    const src = "https://vimeo.com/76979871";
    render(
      <ItemPage
        api={videoApi({
          getItem: vi.fn(async () => item({ type: "video", url: src })),
          media: vi.fn(async () => ({
            ...MEDIA,
            player: { kind: "vimeo" as const, src },
            transcript: { ...NOTHING, possible: false },
          })),
          saveProgress,
        })}
        itemId="item1"
      />,
    );
    const frame = (await screen.findByTitle("Video player")) as HTMLIFrameElement;
    expect(frame.src).toBe("https://player.vimeo.com/video/76979871");
    // It plays, so nothing says that it does not; and no transcript is offered.
    await waitFor(() => expect(screen.getByRole("region", { name: "Media" })).toBeTruthy());
    expect(screen.queryByText(/cannot be played here/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Get transcript" })).toBeNull();

    // A time pressed before the player answers is played once it does.
    const sent = vi.spyOn(frame.contentWindow as Window, "postMessage");
    fireEvent.click(await screen.findByText("Welcome to a talk about queues."));
    const said = () => sent.mock.calls.map(([message]) => String(message));
    expect(said().filter((message) => message.includes("setCurrentTime"))).toEqual([]);
    const answer = (data: object) =>
      act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: frame.contentWindow,
            data: JSON.stringify(data),
          }),
        );
      });
    await answer({ event: "ready" });
    expect(said().filter((message) => message.includes("setCurrentTime"))).toHaveLength(1);
    expect(said()).toContain(JSON.stringify({ method: "play" }));
  });

  it("says once that a video does not play here, with the way to its page (#1127)", async () => {
    render(
      <ItemPage
        api={videoApi({
          getItem: vi.fn(async () =>
            item({ type: "video", url: "https://www.ted.com/talks/a_talk" }),
          ),
          media: vi.fn(async () => ({
            ...MEDIA,
            player: null,
            transcript: {
              ...NOTHING,
              status: "failed" as const,
              error: "no captions, audio or video found to transcribe",
              possible: false,
            },
          })),
        })}
        itemId="item1"
      />,
    );
    const said = await screen.findByText(/This video cannot be played here\./);
    expect(within(said).getByRole("link", { name: "Open it at ted.com" })).toHaveProperty(
      "href",
      "https://www.ted.com/talks/a_talk",
    );
    expect(screen.queryByTestId("transcript-status")).toBeNull();
    expect(screen.queryByRole("button", { name: "Get transcript" })).toBeNull();
  });

  it("says that a file did not load, in the place of its player (#1131)", async () => {
    render(
      <ItemPage
        api={videoApi({
          getItem: vi.fn(async () => item({ type: "audio", url: "https://pod.example/7" })),
          media: vi.fn(async () => ({
            ...MEDIA,
            player: { kind: "audio" as const, src: "https://cdn.pod.example/7.mp3" },
          })),
        })}
        itemId="item1"
      />,
    );
    const player = await screen.findByLabelText("Audio player");
    expect(screen.queryByText(/cannot be played here/)).toBeNull();
    fireEvent.error(player);
    const said = await screen.findByText(/This recording cannot be played here\./);
    expect(within(said).getByRole("link")).toHaveProperty("href", "https://pod.example/7");
    expect(screen.queryByLabelText("Audio player")).toBeNull();
    expect(screen.queryByRole("button", { name: "Back 15 s" })).toBeNull();
    // Its transcript stays what it is.
    expect(screen.getByTestId("transcript-status")).toBeTruthy();
  });

  it("offers to get a transcript when there is none", async () => {
    const requestTranscript = vi.fn(async () => {});
    render(
      <ItemPage
        api={videoApi({
          media: vi.fn(async () => ({
            ...MEDIA,
            transcript: {
              status: "failed" as const,
              source: null,
              partial: false,
              error: "no captions",
            },
          })),
          requestTranscript,
        })}
        itemId="item1"
      />,
    );
    expect((await screen.findByTestId("transcript-status")).textContent).toContain("no captions");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Get transcript" }));
    });
    expect(requestTranscript).toHaveBeenCalledWith("item1");
  });

  it("says a transcript is partial and offers to make it again (#215)", async () => {
    const requestTranscript = vi.fn(async () => {});
    render(
      <ItemPage
        api={videoApi({
          media: vi.fn(async () => ({
            ...MEDIA,
            transcript: {
              status: "done" as const,
              source: "watch" as const,
              partial: true,
              error: null,
            },
          })),
          requestTranscript,
        })}
        itemId="item1"
      />,
    );
    expect((await screen.findByTestId("transcript-status")).textContent).toContain(
      "Part of this transcript could not be read",
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Make it again" }));
    });
    expect(requestTranscript).toHaveBeenCalledWith("item1");
  });

  it("says why making a partial transcript again failed, and still offers it (#215)", async () => {
    render(
      <ItemPage
        api={videoApi({
          media: vi.fn(async () => ({
            ...MEDIA,
            transcript: {
              status: "done" as const,
              source: "watch" as const,
              partial: true,
              error: "The video could not be read.",
            },
          })),
        })}
        itemId="item1"
      />,
    );
    const status = (await screen.findByTestId("transcript-status")).textContent ?? "";
    expect(status).toContain(
      "lines may be missing. Making it again failed: The video could not be read.",
    );
    expect(status).not.toContain("..");
    expect(screen.getByRole("button", { name: "Make it again" })).toBeTruthy();
  });

  it("says why a recording found no room, as the one sentence the API answers with", async () => {
    const line =
      "The library has no room for more files. Deleting some permanently makes room, and links still save as always.";
    render(
      <ItemPage
        api={videoApi({
          media: vi.fn(async () => ({
            ...MEDIA,
            transcript: { status: "failed" as const, source: null, partial: false, error: line },
          })),
        })}
        itemId="item1"
      />,
    );
    const status = await screen.findByTestId("transcript-status");
    expect(status.textContent).toContain(`No transcript: ${line} `);
    expect(status.textContent).not.toContain("..");
  });
});
