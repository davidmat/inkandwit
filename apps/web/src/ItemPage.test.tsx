import type { Block, Highlight, Item, ItemContent, ItemReport, Note } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { CHANGED, marked, SEEN_AGAIN } from "./events";
import {
  hideRepeatedTitle,
  ItemPage,
  PROCESSING_POLL_MS,
  PROGRESS_SAVE_MS,
  TOUCH_SELECTION_SETTLE_MS,
} from "./ItemPage";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { Popover, place } from "./Popover";
import {
  AUTO_HIGHLIGHT_KEY,
  applyReadingText,
  DETAILS_KEY,
  READING_SIZE_KEY,
  READING_WIDTH_KEY,
  readReadingText,
} from "./Reading";
import { emptyApi } from "./testing";
import { day } from "./when";

const CODE =
  "def total(items):\n    result = 0\n    for item in items:\n        result += item\n    return result";

const BLOCKS: Block[] = [
  { type: "heading", level: 2, content: [{ text: "Why sums matter" }] },
  { type: "paragraph", content: [{ text: "Adding numbers is the oldest program there is." }] },
  { type: "code", language: "python", text: CODE },
  { type: "paragraph", content: [{ text: "Every language has a way to do it." }] },
];

const ITEM: Item = {
  id: "item1",
  type: "article",
  url: "https://example.com/sums",
  title: "On sums",
  author: "Ada",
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
  triageScore: null,
  notForPublication: false,
  doNotProcess: false,
  enrichment: "done",
  createdAt: 1,
  updatedAt: 1,
};

const CONTENT: ItemContent = {
  itemId: "item1",
  blocks: BLOCKS,
  extractor: { name: "test", version: "1" },
  quality: 1,
};

const highlight = (over: Partial<Highlight>): Highlight => ({
  id: "h1",
  itemId: "item1",
  kind: "text",
  capture: null,
  quote: "oldest program",
  prefix: "",
  suffix: "",
  position: null,
  time: null,
  rects: null,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const note = (over: Partial<Note>): Note => ({
  id: "n1",
  itemId: "item1",
  targetType: "highlight",
  targetId: "h1",
  body: "A note",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

function fakeApi(over: Partial<Api> = {}): Api {
  return {
    ...emptyApi(),
    me: vi.fn(),
    listItems: vi.fn(),
    save: vi.fn(),
    register: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    getItem: vi.fn(async () => ITEM),
    getContent: vi.fn(async () => CONTENT),
    savePlace: vi.fn(async () => {}),
    saveProgress: vi.fn(async (_id, update) => ({
      ...ITEM,
      readingOffset: update.offset,
      readingFraction: update.fraction,
      progress: update.progress ?? "in_progress",
    })),
    opened: vi.fn(async () => ITEM),
    listHighlights: vi.fn(async () => ({ highlights: [], notes: [] })),
    createHighlight: vi.fn(async (itemId, body) => ({
      highlight: highlight({
        id: "new",
        itemId,
        quote: body.quote,
        position: body.position ?? null,
      }),
      note: null,
    })),
    deleteHighlight: vi.fn(async () => {}),
    addNote: vi.fn(async (body) => note({ id: "added", ...body })),
    editNote: vi.fn(async (id, body) => note({ id, body })),
    deleteNote: vi.fn(async () => {}),
    ...over,
  };
}

/** Selects from the start of `from` to the end of the next `to` in the reader's text. */
function selectText(root: HTMLElement, from: string, to: string) {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  const all = nodes.map((n) => n.data).join("");
  const start = all.indexOf(from);
  const end = all.indexOf(to, start) + to.length;
  const point = (offset: number, preferNext: boolean): [Text, number] => {
    let pos = 0;
    for (const n of nodes) {
      const next = pos + n.data.length;
      if (offset < next || (offset === next && !preferNext)) return [n, offset - pos];
      pos = next;
    }
    throw new Error("out of range");
  };
  const range = document.createRange();
  range.setStart(...point(start, true));
  range.setEnd(...point(end, false));
  const selection = document.getSelection() as Selection;
  selection.removeAllRanges();
  selection.addRange(range);
  act(() => {
    document.dispatchEvent(new Event("selectionchange"));
  });
}

const scrolledTo: Element[] = [];
beforeEach(() => {
  scrolledTo.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledTo.push(this);
  };
});
afterEach(() => {
  localStorage.removeItem(DETAILS_KEY);
  localStorage.removeItem(READING_SIZE_KEY);
  localStorage.removeItem(READING_WIDTH_KEY);
  delete document.documentElement.dataset.readingSize;
  delete document.documentElement.dataset.readingWidth;
  cleanup();
  clearNotices();
  document.getSelection()?.removeAllRanges();
});

async function open(api: Api) {
  // With the shell's place for notices, where "Moved to …" and its Undo are shown.
  render(
    <>
      <ItemPage api={api} itemId="item1" />
      <Notices />
    </>,
  );
  const reader = await screen.findByTestId("reader");
  await vi.waitFor(() => expect(reader.querySelector("pre")).not.toBeNull());
  return reader;
}

describe("item page", () => {
  it("renders the reading view with highlighted, copyable code", async () => {
    const api = fakeApi();
    const reader = await open(api);
    expect(screen.getByRole("heading", { level: 1, name: "On sums" })).toBeTruthy();
    expect(reader.querySelector("h2")?.textContent).toBe("Why sums matter");
    expect(reader.querySelector("pre code")?.textContent).toBe(CODE);
    // Its colours come with the highlighter, which is loaded for a text that holds code (#896).
    await vi.waitFor(() =>
      expect(reader.querySelector("pre .hljs-keyword")?.textContent).toBe("def"),
    );
    expect(within(reader).getByRole("button", { name: "Copy python code" })).toBeTruthy();
    expect(api.opened).toHaveBeenCalledWith("item1");
  });

  it("says what the text lacks of its file, and nothing where it lacks nothing (#1112)", async () => {
    const missing = "The pages of this PDF are pictures: it has no text to search or highlight.";
    await open(fakeApi({ getContent: vi.fn(async () => ({ ...CONTENT, missing })) }));
    expect(document.querySelector(".text-missing")?.textContent).toBe(missing);
    cleanup();
    await open(fakeApi());
    expect(document.querySelector(".text-missing")).toBeNull();
  });

  it("shows an item opened while still processing once it is ready, without a reload", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const getItem = vi
        .fn<Api["getItem"]>()
        .mockResolvedValueOnce({ ...ITEM, status: "queued" })
        .mockResolvedValueOnce({ ...ITEM, status: "extracting" })
        .mockResolvedValue(ITEM);
      const api = fakeApi({ getItem });
      render(<ItemPage api={api} itemId="item1" />);
      expect(await screen.findByText("Still processing…")).toBeTruthy();
      // Asked for once up front (most opened items are ready), then again once it is ready.
      expect(api.getContent).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("reader").querySelector("pre")).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(PROCESSING_POLL_MS));
      await act(() => vi.advanceTimersByTimeAsync(PROCESSING_POLL_MS));
      const reader = await screen.findByTestId("reader");
      await vi.waitFor(() => expect(reader.querySelector("pre")).not.toBeNull());
      expect(getItem).toHaveBeenCalledTimes(3);
      expect(api.getContent).toHaveBeenCalledTimes(2);
      // Ready: no more checks.
      await act(() => vi.advanceTimersByTimeAsync(PROCESSING_POLL_MS * 3));
      expect(getItem).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores the reading position", async () => {
    const offset = "Why sums matter\nAdding numbers is the oldest program there is.\n".length + 5;
    const reader = await open(
      fakeApi({ getItem: vi.fn(async () => ({ ...ITEM, readingOffset: offset })) }),
    );
    expect(scrolledTo).toEqual([reader.querySelector("pre code")]);
  });

  it("saves the reading position after scrolling", async () => {
    const api = fakeApi();
    await open(api);
    vi.useFakeTimers();
    try {
      fireEvent.scroll(window);
      expect(api.saveProgress).not.toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(PROGRESS_SAVE_MS);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(api.saveProgress).toHaveBeenCalledWith(
      "item1",
      { offset: expect.any(Number), fraction: expect.any(Number) },
      false,
    );
    await vi.waitFor(() => expect(screen.getByTestId("progress").textContent).toBe("In progress"));
  });

  it("creates a highlight from a selection in a code block, keeping its exact text", async () => {
    const api = fakeApi();
    const reader = await open(api);
    selectText(reader, "result = 0", "result += item");
    fireEvent.click(screen.getByRole("button", { name: "Highlight" }));
    const quote = "result = 0\n    for item in items:\n        result += item";
    await vi.waitFor(() =>
      expect(api.createHighlight).toHaveBeenCalledWith("item1", expect.objectContaining({ quote })),
    );
    await vi.waitFor(() => expect(reader.querySelectorAll("mark").length).toBeGreaterThan(0));
    const marked = [...reader.querySelectorAll("mark")].map((m) => m.textContent).join("");
    expect(marked).toBe(quote);
    expect(reader.querySelector("pre code")?.textContent).toBe(CODE);
  });

  it("highlights a selection made with the mouse as soon as the button is released", async () => {
    const api = fakeApi();
    const reader = await open(api);
    fireEvent.pointerDown(reader, { pointerType: "mouse" });
    selectText(reader, "oldest program", "there is");
    // While the button is down the selection is not finished: nothing is offered yet.
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    fireEvent.pointerUp(reader, { pointerType: "mouse" });
    await vi.waitFor(() =>
      expect(api.createHighlight).toHaveBeenCalledWith(
        "item1",
        expect.objectContaining({ quote: "oldest program there is" }),
      ),
    );
    // The highlight's panel opens next to it, to add a note or take the highlight back.
    const panel = await screen.findByRole("dialog", { name: "Highlight" });
    expect(within(panel).getByRole("button", { name: "Add note" })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Delete highlight" }));
    await vi.waitFor(() => expect(api.deleteHighlight).toHaveBeenCalledWith("new"));
  });

  it("offers Highlight when the button was released outside the window (#275)", async () => {
    const api = fakeApi();
    const reader = await open(api);
    fireEvent.pointerDown(reader, { pointerType: "mouse" });
    selectText(reader, "oldest program", "there is");
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    // No pointerup comes back: the next move with no button down ends the selecting.
    fireEvent.pointerMove(document, { pointerType: "mouse", buttons: 1 });
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    fireEvent.pointerMove(document, { pointerType: "mouse", buttons: 0 });
    expect(await screen.findByRole("toolbar", { name: "Selection" })).toBeTruthy();
    expect(api.createHighlight).not.toHaveBeenCalled();
    // The same when the window loses focus while the button is down.
    fireEvent.pointerDown(reader, { pointerType: "mouse" });
    selectText(reader, "Every language", "do it");
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    fireEvent.blur(window);
    expect(await screen.findByRole("toolbar", { name: "Selection" })).toBeTruthy();
  });

  it("does not highlight a selection that overlaps a highlight by itself", async () => {
    const api = fakeApi({
      listHighlights: vi.fn(async () => ({
        highlights: [
          highlight({ id: "h1", quote: "oldest program", position: { start: 38, end: 52 } }),
        ],
        notes: [],
      })),
    });
    const reader = await open(api);
    await vi.waitFor(() =>
      expect(reader.querySelector("mark")?.textContent).toBe("oldest program"),
    );
    fireEvent.pointerDown(reader, { pointerType: "mouse" });
    selectText(reader, "the oldest", "program there");
    fireEvent.pointerUp(reader, { pointerType: "mouse" });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    expect(api.createHighlight).not.toHaveBeenCalled();
    expect(screen.getByRole("toolbar", { name: "Selection" })).toBeTruthy();
  });

  it("shows what the browser's agent highlighted without a reload, and drops it on undo (#1046)", async () => {
    let highlights: Highlight[] = [];
    const api = fakeApi({ listHighlights: vi.fn(async () => ({ highlights, notes: [] })) });
    const reader = await open(api);
    const drawn = () => reader.querySelector("mark")?.textContent;
    highlights = [highlight({ id: "h1", position: { start: 38, end: 52 } })];
    act(() => marked("another"));
    expect(api.listHighlights).toHaveBeenCalledTimes(1);
    act(() => marked("item1"));
    await vi.waitFor(() => expect(drawn()).toBe("oldest program"));
    highlights = [];
    act(() => marked("item1"));
    await vi.waitFor(() => expect(drawn()).toBeUndefined());
  });

  it("makes one highlight when the button is released twice before the first is stored", async () => {
    type Created = Awaited<ReturnType<Api["createHighlight"]>>;
    let store: (value: Created) => void = () => {};
    const createHighlight = vi.fn(() => new Promise<Created>((resolve) => (store = resolve)));
    const api = fakeApi({ createHighlight });
    const reader = await open(api);
    for (let i = 0; i < 2; i++) {
      fireEvent.pointerDown(reader, { pointerType: "mouse" });
      selectText(reader, "oldest program", "there is");
      fireEvent.pointerUp(reader, { pointerType: "mouse" });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    }
    expect(createHighlight).toHaveBeenCalledTimes(1);
    await act(async () =>
      store({ highlight: highlight({ id: "new", position: { start: 38, end: 61 } }), note: null }),
    );
  });

  it("places a panel again once what it is about is drawn", async () => {
    let rect: DOMRect | null = null;
    render(
      <Popover anchor={() => rect} role="dialog" label="Late">
        <button type="button">Do</button>
      </Popover>,
    );
    const panel = screen.getByRole("dialog", { name: "Late" });
    expect(panel.className).toContain("unanchored");
    // The mark is drawn after the panel's first render, with no further render of the page.
    rect = { top: 100, bottom: 120, left: 200, width: 80, height: 20 } as DOMRect;
    await vi.waitFor(() => expect(panel.className).not.toContain("unanchored"));
    expect(panel.style.top).toBe("128px");
  });

  it("leaves a right click on a selection alone", async () => {
    const api = fakeApi();
    const reader = await open(api);
    selectText(reader, "oldest program", "there is");
    fireEvent.pointerDown(reader, { pointerType: "mouse", button: 2 });
    fireEvent.pointerUp(reader, { pointerType: "mouse", button: 2 });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    expect(api.createHighlight).not.toHaveBeenCalled();
    expect(screen.getByRole("toolbar", { name: "Selection" })).toBeTruthy();
  });

  it("offers Highlight next to a selection on a touch screen, or with auto-highlight off", async () => {
    const api = fakeApi();
    const reader = await open(api);
    // A finger: the selection is still adjusted with its handles, so nothing is highlighted.
    fireEvent.pointerDown(reader, { pointerType: "touch" });
    selectText(reader, "oldest program", "there is");
    fireEvent.pointerUp(reader, { pointerType: "touch" });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
    expect(api.createHighlight).not.toHaveBeenCalled();
    // The handles may still drag it further: Highlight waits until it keeps still (#393),
    // and then sits at the bottom of the screen, clear of the system's own menu.
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    const toolbar = await screen.findByRole(
      "toolbar",
      { name: "Selection" },
      { timeout: TOUCH_SELECTION_SETTLE_MS + 1000 },
    );
    expect(toolbar.className).toContain("unanchored");
    // Dragging a handle again puts it away until the selection is still once more.
    selectText(reader, "oldest program", "do it");
    expect(screen.queryByRole("toolbar", { name: "Selection" })).toBeNull();
    expect(
      await screen.findByRole(
        "toolbar",
        { name: "Selection" },
        { timeout: TOUCH_SELECTION_SETTLE_MS + 1000 },
      ),
    ).toBeTruthy();
    // A selection changed from a keyboard is no finger's: it is offered at once.
    fireEvent.keyDown(document.body, { key: "ArrowRight", shiftKey: true });
    selectText(reader, "oldest program", "there is");
    expect(screen.getByRole("toolbar", { name: "Selection" })).toBeTruthy();

    // A mouse, with the Membership setting off.
    localStorage.setItem(AUTO_HIGHLIGHT_KEY, "off");
    try {
      fireEvent.pointerDown(reader, { pointerType: "mouse" });
      selectText(reader, "Every language", "do it");
      fireEvent.pointerUp(reader, { pointerType: "mouse" });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
      expect(api.createHighlight).not.toHaveBeenCalled();
      fireEvent.click(
        within(screen.getByRole("toolbar", { name: "Selection" })).getByRole("button", {
          name: "Highlight",
        }),
      );
      await vi.waitFor(() => expect(api.createHighlight).toHaveBeenCalledTimes(1));
    } finally {
      localStorage.removeItem(AUTO_HIGHLIGHT_KEY);
    }
  });

  it("offers to add a clicked link to the Library or open it in a new tab", async () => {
    const save = vi.fn(async () => ({
      id: "saved1",
      type: "article" as const,
      status: "queued" as const,
    }));
    const api = fakeApi({
      save,
      getContent: vi.fn(async () => ({
        ...CONTENT,
        blocks: [
          {
            type: "paragraph" as const,
            content: [
              { text: "Read " },
              { text: "the follow-up", href: "https://example.org/follow-up" },
              { text: " next." },
            ],
          },
          ...BLOCKS,
        ],
      })),
    });
    const reader = await open(api);
    const link = within(reader).getByRole("link", { name: "the follow-up" });
    // A plain click stays on the item and offers the two moves.
    expect(fireEvent.click(link)).toBe(false);
    const panel = screen.getByRole("toolbar", { name: "Link" });
    expect(within(panel).getByText("example.org")).toBeTruthy();
    const openLink = within(panel).getByRole("link", { name: "Open in new tab" });
    expect(openLink.getAttribute("href")).toBe("https://example.org/follow-up");
    expect(openLink.getAttribute("target")).toBe("_blank");
    fireEvent.click(within(panel).getByRole("button", { name: "Add to Library" }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith("https://example.org/follow-up"));
    expect(await within(panel).findByText("Added to your Library")).toBeTruthy();
    // The keyboard is in the panel, not at the end of the page; closing gives it back.
    expect(panel.contains(document.activeElement)).toBe(true);
    // Escape closes it.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("toolbar", { name: "Link" })).toBeNull();
    // A click with a modifier key is the browser's own (a new tab).
    expect(fireEvent.click(link, { metaKey: true })).toBe(true);
    expect(screen.queryByRole("toolbar", { name: "Link" })).toBeNull();
    // Selecting the link's text ends in a click on it: the page stays, and no link panel opens.
    selectText(reader, "the follow", "-up");
    expect(fireEvent.click(link)).toBe(false);
    expect(screen.queryByRole("toolbar", { name: "Link" })).toBeNull();
  });

  it("opens the highlight, not the link, for a highlighted link", async () => {
    const api = fakeApi({
      getContent: vi.fn(async () => ({
        ...CONTENT,
        blocks: [
          {
            type: "paragraph" as const,
            content: [
              { text: "Read " },
              { text: "the follow-up", href: "https://example.org/follow-up" },
              { text: " next." },
            ],
          },
          ...BLOCKS,
        ],
      })),
      listHighlights: vi.fn(async () => ({
        highlights: [highlight({ id: "h1", quote: "follow-up", position: { start: 9, end: 18 } })],
        notes: [],
      })),
    });
    const reader = await open(api);
    await vi.waitFor(() => expect(reader.querySelector("a mark")?.textContent).toBe("follow-up"));
    fireEvent.click(reader.querySelector("a mark") as HTMLElement);
    expect(await screen.findByRole("dialog", { name: "Highlight" })).toBeTruthy();
    expect(screen.queryByRole("toolbar", { name: "Link" })).toBeNull();
  });

  it("adds, edits and removes a note on a highlight", async () => {
    const api = fakeApi({
      editNote: vi.fn(async (id: string, body: string) => note({ id, body, targetId: "new" })),
    });
    const reader = await open(api);
    selectText(reader, "oldest", "program");
    fireEvent.click(screen.getByRole("button", { name: "Highlight and add note" }));
    const dialog = await screen.findByRole("dialog", { name: "Highlight" });
    // The note field is open and focused at once, so typing never reaches the page's shortcuts.
    const field = await within(dialog).findByRole("textbox", { name: "Note" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, {
      target: { value: "The very first one" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save note" }));
    await vi.waitFor(() =>
      expect(api.addNote).toHaveBeenCalledWith({
        targetType: "highlight",
        targetId: "new",
        body: "The very first one",
      }),
    );
    await within(dialog).findByText("The very first one");
    await vi.waitFor(() => expect(reader.querySelector("mark.has-note")).not.toBeNull());

    fireEvent.click(within(dialog).getByRole("button", { name: "Edit note" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Note" }), {
      target: { value: "Edited" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save note" }));
    await vi.waitFor(() => expect(api.editNote).toHaveBeenCalledWith("added", "Edited"));
    await within(dialog).findByText("Edited");

    fireEvent.click(within(dialog).getByRole("button", { name: "Remove note" }));
    await vi.waitFor(() => expect(api.deleteNote).toHaveBeenCalledWith("added"));
    await vi.waitFor(() => expect(within(dialog).queryByText("Edited")).toBeNull());
    await vi.waitFor(() => expect(reader.querySelector("mark.has-note")).toBeNull());
  });

  it("opens a highlight by clicking it, and deletes it", async () => {
    const text = "Why sums matter\nAdding numbers is the ";
    const api = fakeApi({
      listHighlights: vi.fn(async () => ({
        highlights: [highlight({ position: { start: text.length, end: text.length + 14 } })],
        notes: [],
      })),
    });
    const reader = await open(api);
    await vi.waitFor(() =>
      expect(reader.querySelector("mark")?.textContent).toBe("oldest program"),
    );
    fireEvent.click(reader.querySelector("mark") as Element);
    const dialog = await screen.findByRole("dialog", { name: "Highlight" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete highlight" }));
    await vi.waitFor(() => expect(api.deleteHighlight).toHaveBeenCalledWith("h1"));
    await vi.waitFor(() => expect(reader.querySelector("mark")).toBeNull());
  });

  it("shows all of the item's highlights and notes together", async () => {
    const text = "Why sums matter\nAdding numbers is the ";
    const api = fakeApi({
      listHighlights: vi.fn(async () => ({
        highlights: [
          highlight({ id: "h1", position: { start: text.length, end: text.length + 14 } }),
          highlight({ id: "h2", quote: CODE.slice(0, 30), position: { start: 64, end: 94 } }),
          highlight({ id: "h3", quote: "a passage that was removed", position: null }),
        ],
        notes: [
          note({ id: "n1", targetId: "h1", body: "First program ever" }),
          note({ id: "n2", targetType: "item", targetId: "item1", body: "Read this again" }),
        ],
      })),
    });
    await open(api);
    // They are in the Details, which open when asked for.
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    const section = screen.getByRole("region", { name: "Highlights and notes" });
    const items = within(within(section).getByRole("list", { name: "Highlights" })).getAllByRole(
      "listitem",
    );
    expect(items.map((li) => li.querySelector("blockquote")?.textContent)).toEqual([
      "oldest program",
      CODE.slice(0, 30),
      "a passage that was removed",
    ]);
    expect(within(items[0] as HTMLElement).getByText("First program ever")).toBeTruthy();
    expect(within(items[2] as HTMLElement).getByText(/Not found in the current text/)).toBeTruthy();
    // The code highlight keeps its line breaks and indentation on the page.
    expect(items[1]?.querySelector("blockquote")?.textContent).toContain("\n    result =");
    const itemNotes = within(section).getByRole("list", { name: "Item notes" });
    expect(within(itemNotes).getByText("Read this again")).toBeTruthy();

    // An item note can be added from the same place.
    fireEvent.click(within(section).getByRole("button", { name: "Add a note to this item" }));
    fireEvent.change(within(section).getByRole("textbox", { name: "Note" }), {
      target: { value: "Also see the follow-up" },
    });
    fireEvent.click(within(section).getByRole("button", { name: "Save note" }));
    await vi.waitFor(() =>
      expect(api.addNote).toHaveBeenCalledWith({
        targetType: "item",
        targetId: "item1",
        body: "Also see the follow-up",
      }),
    );
    await within(itemNotes).findByText("Also see the follow-up");
  });

  it("keeps a highlight's row in the details to its quote and one menu (#385)", async () => {
    const text = "Why sums matter\nAdding numbers is the ";
    const api = fakeApi({
      listHighlights: vi.fn(async () => ({
        highlights: [
          highlight({ id: "h1", position: { start: text.length, end: text.length + 14 } }),
          highlight({ id: "h3", quote: "a passage that was removed", position: null }),
        ],
        notes: [
          note({ id: "n1", targetId: "h1", body: "First program ever" }),
          note({ id: "n2", targetType: "item", targetId: "item1", body: "Read this again" }),
        ],
      })),
    });
    const reader = await open(api);
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    const section = screen.getByRole("region", { name: "Highlights and notes" });
    const [first, lost] = within(
      within(section).getByRole("list", { name: "Highlights" }),
    ).getAllByRole("listitem") as [HTMLElement, HTMLElement];
    // In sight: the quote, which is the way to its place in the text, and More.
    const names = (within_: HTMLElement) =>
      within(within_)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names(first)).toEqual(["oldest program", "More for this highlight"]);
    // A highlight that lost its place in the text has nowhere to go to.
    expect(names(lost)).toEqual(["More for this highlight"]);

    const mark = reader.querySelector("mark") as HTMLElement;
    const shown = vi.spyOn(mark, "scrollIntoView");
    fireEvent.click(within(first).getByRole("button", { name: "oldest program" }));
    expect(shown).toHaveBeenCalledWith({ block: "center" });

    // What changes the row is behind More, Delete last.
    fireEvent.click(within(first).getByRole("button", { name: "More for this highlight" }));
    expect(names(first).slice(2)).toEqual([
      "Copy",
      "Copy with source",
      "Edit note",
      "Remove note",
      "Delete highlight",
    ]);
    fireEvent.click(within(first).getByRole("button", { name: "Edit note" }));
    const field = within(first).getByRole("textbox", { name: "Note" }) as HTMLTextAreaElement;
    expect(field.value).toBe("First program ever");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "The first one" } });
    fireEvent.click(within(first).getByRole("button", { name: "Save note" }));
    await vi.waitFor(() => expect(api.editNote).toHaveBeenCalledWith("n1", "The first one"));
    await vi.waitFor(() => expect(within(first).queryByRole("textbox")).toBeNull());

    fireEvent.click(within(lost).getByRole("button", { name: "More for this highlight" }));
    expect(names(lost).slice(1)).toEqual([
      "Copy",
      "Copy with source",
      "Add note",
      "Delete highlight",
    ]);
    fireEvent.click(within(lost).getByRole("button", { name: "Delete highlight" }));
    await vi.waitFor(() => expect(api.deleteHighlight).toHaveBeenCalledWith("h3"));

    // A note on the item is a row of the same kind.
    const itemNote = within(within(section).getByRole("list", { name: "Item notes" })).getByRole(
      "listitem",
    );
    expect(names(itemNote)).toEqual(["More for this note"]);
    fireEvent.click(within(itemNote).getByRole("button", { name: "More for this note" }));
    fireEvent.click(within(itemNote).getByRole("button", { name: "Remove note" }));
    await vi.waitFor(() => expect(api.deleteNote).toHaveBeenCalledWith("n2"));
  });

  it("puts a row's note field away with the note that More removed (#385)", async () => {
    const text = "Why sums matter\nAdding numbers is the ";
    const api = fakeApi({
      listHighlights: vi.fn(async () => ({
        highlights: [
          highlight({ id: "h1", position: { start: text.length, end: text.length + 14 } }),
        ],
        notes: [note({ id: "n1", targetId: "h1", body: "First program ever" })],
      })),
    });
    await open(api);
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    const row = within(
      within(screen.getByRole("region", { name: "Highlights and notes" })).getByRole("list", {
        name: "Highlights",
      }),
    ).getByRole("listitem");
    const more = () =>
      fireEvent.click(within(row).getByRole("button", { name: "More for this highlight" }));
    more();
    fireEvent.click(within(row).getByRole("button", { name: "Edit note" }));
    expect(within(row).getByRole("textbox", { name: "Note" })).toBeTruthy();
    // The field is open, and the note is removed from the menu beside it.
    more();
    fireEvent.click(within(row).getByRole("button", { name: "Remove note" }));
    await vi.waitFor(() => expect(api.deleteNote).toHaveBeenCalledWith("n1"));
    // No empty field is left offering to save what was removed, and the row asks anew.
    await vi.waitFor(() => expect(within(row).queryByRole("textbox")).toBeNull());
    expect(within(row).queryByText("First program ever")).toBeNull();
    more();
    expect(within(row).getByRole("button", { name: "Add note" })).toBeTruthy();
  });

  it("puts the sheet of details away before it shows a quote in the text (#385)", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("1279px") }));
    try {
      const text = "Why sums matter\nAdding numbers is the ";
      const api = fakeApi({
        listHighlights: vi.fn(async () => ({
          highlights: [highlight({ position: { start: text.length, end: text.length + 14 } })],
          notes: [],
        })),
      });
      const reader = await open(api);
      fireEvent.click(screen.getByRole("button", { name: "Details" }));
      const rail = screen.getByRole("complementary", { name: "Details" });
      const shown = vi.spyOn(reader.querySelector("mark") as HTMLElement, "scrollIntoView");
      fireEvent.click(within(rail).getByRole("button", { name: "oldest program" }));
      expect(shown).toHaveBeenCalled();
      expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("closes a highlight's panel on Esc or a press elsewhere: it has no Close button (#385)", async () => {
    const text = "Why sums matter\nAdding numbers is the ";
    const api = fakeApi({
      listHighlights: vi.fn(async () => ({
        highlights: [highlight({ position: { start: text.length, end: text.length + 14 } })],
        notes: [],
      })),
    });
    const reader = await open(api);
    await vi.waitFor(() => expect(reader.querySelector("mark")).not.toBeNull());
    fireEvent.click(reader.querySelector("mark") as Element);
    const dialog = await screen.findByRole("dialog", { name: "Highlight" });
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Add note", "Copy", "Copy with source", "Delete highlight"]);
    fireEvent.keyDown(document, { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Highlight" })).toBeNull());

    fireEvent.click(reader.querySelector("mark") as Element);
    await screen.findByRole("dialog", { name: "Highlight" });
    fireEvent.pointerDown(screen.getByRole("heading", { level: 1 }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Highlight" })).toBeNull());
  });
});

describe("shelf moves in the reader", () => {
  it("marks the item Done and undoes it", async () => {
    const moveToShelf = vi.fn(async (_id: string, shelf: Item["shelf"]) => ({ ...ITEM, shelf }));
    await open(fakeApi({ moveToShelf }));
    expect(screen.getByTestId("shelf").textContent).toBe("Unread");
    // The toolbar shows the moves; Keep as reference, Open original and Delete are under More,
    // with the text's size and its lines before Delete (decision 834).
    const actions = screen.getByRole("navigation", { name: "Item" });
    fireEvent.click(within(actions).getByRole("button", { name: "More for this item" }));
    expect(
      within(actions)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([
      "Mark as read",
      "Archive",
      "Details",
      "",
      "Keep as reference",
      "Share",
      "Small",
      "Medium",
      "Large",
      "Narrow",
      "Wide",
      "Report a problem…",
      "Delete",
    ]);
    expect(within(actions).getByRole("link", { name: "Open original" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Mark as read" }));
    });
    expect(moveToShelf).toHaveBeenCalledWith("item1", "done");
    expect(screen.getByTestId("shelf").textContent).toBe("Read");
    // The notice names the item: it is still there on the next page (decision 827).
    expect(screen.getByText(`Marked “${ITEM.title}” as read.`)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(moveToShelf).toHaveBeenLastCalledWith("item1", "reading");
    expect(screen.getByTestId("shelf").textContent).toBe("Unread");
    expect(screen.queryByText(/^Marked /)).toBeNull();
  });

  it("says that the link was copied, where there is no share sheet", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText }, share: undefined });
    try {
      await open(fakeApi());
      const actions = screen.getByRole("navigation", { name: "Item" });
      fireEvent.click(within(actions).getByRole("button", { name: "More for this item" }));
      await act(async () => {
        fireEvent.click(within(actions).getByRole("button", { name: "Share" }));
      });
      expect(writeText).toHaveBeenCalledWith(ITEM.url);
      // In sight, and said to a screen reader: the notice is a status (decision 827).
      expect((await screen.findByText("Link copied.")).closest("[role=status]")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("undoes a move from its notice after the page was left, and changes nothing there", async () => {
    const moveToShelf = vi.fn(async (_id: string, shelf: Item["shelf"]) => ({ ...ITEM, shelf }));
    const changed = vi.fn();
    window.addEventListener(CHANGED, changed);
    const view = render(
      <>
        <ItemPage api={fakeApi({ moveToShelf })} itemId="item1" />
        <Notices />
      </>,
    );
    try {
      await screen.findByTestId("reader");
      await act(async () => {
        fireEvent.click(await screen.findByRole("button", { name: "Archive" }));
      });
      expect(moveToShelf).toHaveBeenLastCalledWith("item1", "stacks");
      // The owner goes back to the Library; the notice is still at the foot of the page.
      view.rerender(
        <>
          <p>The Library</p>
          <Notices />
        </>,
      );
      changed.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      });
      expect(moveToShelf).toHaveBeenLastCalledWith("item1", "reading");
      // The sidebar's counts and a Library on screen follow.
      expect(changed).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    } finally {
      window.removeEventListener(CHANGED, changed);
    }
  });

  it("does not move an item read to the end, but asks whether it is Done", async () => {
    const moveToShelf = vi.fn(async (_id: string, shelf: Item["shelf"]) => ({ ...ITEM, shelf }));
    const api = fakeApi({
      moveToShelf,
      saveProgress: vi.fn(async () => ({
        ...ITEM,
        readingFraction: 1,
        progress: "finished" as const,
      })),
    });
    await open(api);
    vi.useFakeTimers();
    try {
      fireEvent.scroll(window);
      await act(async () => {
        vi.advanceTimersByTime(PROGRESS_SAVE_MS);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(await screen.findByText("You reached the end.")).toBeTruthy();
    expect(screen.getByTestId("shelf").textContent).toBe("Unread");
    expect(moveToShelf).not.toHaveBeenCalled();
  });

  it("shows no progress or Done prompt on a Reference item, and Back returns to the view it came from (acceptance round 1)", async () => {
    window.sessionStorage.setItem("library:place", "/?shelf=reference");
    try {
      const reference = {
        ...ITEM,
        shelf: "reference" as const,
        readingFraction: 1,
        progress: "finished" as const,
      };
      await open(
        fakeApi({
          getItem: vi.fn(async () => reference),
          opened: vi.fn(async () => reference),
        }),
      );
      await vi.waitFor(() => expect(screen.getByTestId("shelf").textContent).toBe("Reference"));
      expect(screen.queryByTestId("progress")).toBeNull();
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(screen.queryByText("You reached the end.")).toBeNull();
      expect(screen.getByRole("link", { name: "Back to the Library" }).getAttribute("href")).toBe(
        "/?shelf=reference",
      );
    } finally {
      window.sessionStorage.clear();
    }
  });

  it("shows a resurfaced archived item back on Reading once opened", async () => {
    await open(
      fakeApi({
        getItem: vi.fn(async () => ({ ...ITEM, shelf: "stacks" as const, resurfaced: true })),
        opened: vi.fn(async () => ({ ...ITEM, shelf: "reading" as const })),
      }),
    );
    await vi.waitFor(() => expect(screen.getByTestId("shelf").textContent).toBe("Unread"));
  });
});

describe("reader states (milestone 15)", () => {
  it("says a failed page could not be read, and offers to read it again or delete it (#375)", async () => {
    let status: Item["status"] = "failed";
    const failed = () => ({
      ...ITEM,
      title: null,
      status,
      error: status === "failed" ? "The page answered 403." : null,
    });
    // Saving the address again starts the capture again (decision 466).
    const save = vi.fn(async () => {
      status = "ready";
      return { id: "item1", type: "article" as const, status: "queued" as const };
    });
    render(
      <ItemPage api={fakeApi({ getItem: vi.fn(async () => failed()), save })} itemId="item1" />,
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't read this page.");
    expect(alert.textContent).toContain("The page answered 403.");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("example.com");
    // Not a page to mark Done or to archive: the bar keeps the way back and the menu.
    const bar = screen.getByRole("navigation", { name: "Item" });
    expect(within(bar).getByRole("link", { name: "Back to the Library" })).toBeTruthy();
    for (const name of ["Mark as read", "Archive", "Details"])
      expect(within(bar).queryByRole("button", { name }), name).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "More for this item" }));
    expect(within(bar).queryByRole("button", { name: "Keep as reference" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    const offered = alert.closest(".failure") as HTMLElement;
    expect(within(offered).getByRole("link", { name: "Open original" })).toBeTruthy();
    expect(within(offered).getByRole("button", { name: "Delete" })).toBeTruthy();
    // Retry reads the page again, and the text is shown once it was read.
    fireEvent.click(within(offered).getByRole("button", { name: "Retry" }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith(ITEM.url));
    await vi.waitFor(() =>
      expect(screen.getByTestId("reader").textContent).toContain("Adding numbers is the oldest"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(bar).getByRole("button", { name: "Mark as read" })).toBeTruthy();
  });

  it("leads to the page when the site turned the server away, and shows what came of it", async () => {
    let status: Item["status"] = "failed";
    const getItem = vi.fn(async () => ({
      ...ITEM,
      status,
      error: status === "failed" ? "example.com sends robots away." : null,
      refused: status === "failed" ? true : undefined,
    }));
    render(<ItemPage api={fakeApi({ getItem })} itemId="item1" />);
    const offered = (await screen.findByRole("alert")).closest(".failure") as HTMLElement;
    const first = offered.querySelector(".failure-actions")?.firstElementChild;
    expect(first?.textContent).toBe("Open the page");
    expect(first?.getAttribute("href")).toBe(ITEM.url);
    expect(offered.textContent).toContain("press the extension there");
    expect(within(offered).queryByRole("link", { name: "Open original" })).toBeNull();
    // Saved with the extension in the other tab, it is read when the member is back at this one.
    status = "ready";
    await act(async () => void window.dispatchEvent(new Event(SEEN_AGAIN)));
    await vi.waitFor(() =>
      expect(screen.getByTestId("reader").textContent).toContain("Adding numbers is the oldest"),
    );
  });

  it("offers no Retry for a file that could not be read, only to delete it", async () => {
    const deleteItem = vi.fn(async () => {});
    const file = {
      ...ITEM,
      url: "upload:report.pdf",
      title: "report.pdf",
      site: null,
      status: "failed" as const,
      error: "The file has no text.",
    };
    render(
      <ItemPage api={fakeApi({ getItem: vi.fn(async () => file), deleteItem })} itemId="item1" />,
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't read this file.");
    const offered = alert.closest(".failure") as HTMLElement;
    expect(within(offered).queryByRole("button", { name: "Retry" })).toBeNull();
    expect(within(offered).queryByRole("link", { name: "Open original" })).toBeNull();
    await act(async () => {
      fireEvent.click(within(offered).getByRole("button", { name: "Delete" }));
    });
    expect(deleteItem).toHaveBeenCalledWith("item1");
    expect(screen.getByText("Deleted “report.pdf”.")).toBeTruthy();
  });

  it("says a Retry that could not start, and keeps the page as it was", async () => {
    const failed = { ...ITEM, status: "failed" as const, error: "The page answered 403." };
    const save = vi.fn(async () => {
      throw new Error("You are offline.");
    });
    render(
      <>
        <ItemPage api={fakeApi({ getItem: vi.fn(async () => failed), save })} itemId="item1" />
        <Notices />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    // Said where notices are (decision 907), and it stays until it is closed.
    const said = await screen.findByText("You are offline.");
    expect(said.closest(".notice-card")).not.toBeNull();
    expect(said.closest("article")).toBeNull();
    expect(screen.getByText("Couldn't read this page.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("says an action that did not work in a notice, never above the title (decision 907)", async () => {
    const api = fakeApi({
      listHighlights: vi.fn(async () => ({
        highlights: [highlight({ id: "h1", quote: "Adding numbers" })],
        notes: [],
      })),
      deleteHighlight: vi.fn(async () => {
        throw new Error("Ink & Wit could not answer just now.");
      }),
    });
    localStorage.setItem(DETAILS_KEY, "open");
    await open(api);
    fireEvent.click(await screen.findByRole("button", { name: "More for this highlight" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Delete highlight" }));
    });
    const said = await screen.findByText("Ink & Wit could not answer just now.");
    const card = said.closest(".notice-card") as HTMLElement;
    expect(card).not.toBeNull();
    // Nothing is written into the page, where a reader far down it would not see it.
    expect(screen.getByRole("article").querySelector('[role="alert"]')).toBeNull();
    // It went wrong, so it stays until it is closed.
    expect(within(card).getByRole("button", { name: /close|dismiss/i })).toBeTruthy();
    // The highlight is still there.
    expect(screen.getByRole("button", { name: "More for this highlight" })).toBeTruthy();
  });

  it("says where the text would be that it could not be loaded, and loads it on Try again", async () => {
    // The page asks for the text ahead of the item, and once more when that did not answer:
    // both fail here, and the third answer is the text.
    let calls = 0;
    const getContent = vi.fn(async () => {
      calls += 1;
      if (calls <= 2) throw new Error("Ink & Wit could not answer just now.");
      return CONTENT;
    });
    render(<ItemPage api={fakeApi({ getContent })} itemId="item1" />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Ink & Wit could not answer just now.");
    // The item is here: its title and its bar stand, and the failure is in the reading column.
    expect(screen.getByRole("heading", { level: 1, name: "On sums" })).toBeTruthy();
    const box = alert.closest(".failure") as HTMLElement;
    expect(box.closest(".reader-main")).not.toBeNull();
    // No skeleton goes on waiting for a text that will not come.
    expect(document.querySelector(".loading")).toBeNull();
    fireEvent.click(within(box).getByRole("button", { name: "Try again" }));
    await vi.waitFor(() =>
      expect(screen.getByTestId("reader").textContent).toContain("Adding numbers is the oldest"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says so when a page still being read can no longer be checked, and checks again on Try again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      // The item opens while it is read, the next check gets no answer, and after Try again
      // it is still being read, then ready.
      const getItem = vi
        .fn<Api["getItem"]>()
        .mockResolvedValueOnce({ ...ITEM, status: "extracting" })
        .mockRejectedValueOnce(new Error("Ink & Wit could not answer just now."))
        .mockResolvedValueOnce({ ...ITEM, status: "extracting" })
        .mockResolvedValue(ITEM);
      render(<ItemPage api={fakeApi({ getItem })} itemId="item1" />);
      expect(await screen.findByText("Still processing…")).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(PROCESSING_POLL_MS));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe("Ink & Wit could not answer just now.");
      // The checks have ended, so the page does not go on saying it waits.
      expect(screen.queryByText("Still processing…")).toBeNull();
      const box = alert.closest(".failure") as HTMLElement;
      expect(box.closest(".reader-main")).not.toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(PROCESSING_POLL_MS * 3));
      expect(getItem).toHaveBeenCalledTimes(2);
      fireEvent.click(within(box).getByRole("button", { name: "Try again" }));
      expect(await screen.findByText("Still processing…")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(PROCESSING_POLL_MS));
      const reader = await screen.findByTestId("reader");
      await vi.waitFor(() => expect(reader.textContent).toContain("Adding numbers is the oldest"));
      expect(getItem).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a page that is not read yet in the reading column, without a place for highlights", async () => {
    const waiting = { ...ITEM, status: "extracting" as const };
    render(<ItemPage api={fakeApi({ getItem: vi.fn(async () => waiting) })} itemId="item1" />);
    expect(await screen.findByText("Still processing…")).toBeTruthy();
    const page = screen.getByRole("article");
    // The column of a page for reading (decision 907): the stylesheet sizes it by this.
    expect(page.getAttribute("data-details")).toBe("closed");
    // No text, so nothing to select: the page does not ask for highlights.
    expect(page.textContent).not.toContain("No highlights yet");
    expect(screen.queryByRole("region", { name: "Highlights and notes" })).toBeNull();
    cleanup();
    // The same column for a page that could not be read, and from the first draw.
    const failed = { ...ITEM, status: "failed" as const, error: "The page answered 403." };
    render(<ItemPage api={fakeApi({ getItem: vi.fn(async () => failed) })} itemId="item1" />);
    expect(screen.getByRole("article").getAttribute("data-details")).toBe("closed");
    await screen.findByText("Couldn't read this page.");
    expect(screen.getByRole("article").getAttribute("data-details")).toBe("closed");
  });

  it("says where the address is kept when Retry is answered with another item", async () => {
    // An older copy of the page, or this item deleted on another device: the save answers with
    // the one item for the address (decision 752), and nothing is read again for this one.
    const failed = { ...ITEM, status: "failed" as const, error: "The page answered 403." };
    const getItem = vi.fn(async () => failed);
    const save = vi.fn(async () => ({
      id: "item 2",
      type: "article" as const,
      status: "ready" as const,
    }));
    render(<ItemPage api={fakeApi({ getItem, save })} itemId="item1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    const said = await screen.findByRole("status");
    expect(said.textContent).toContain("This address is kept as another item");
    expect(within(said).getByRole("link", { name: "Open that item" }).getAttribute("href")).toBe(
      "/items/item%202",
    );
    // This item is as it was: still failed, with its moves, and not loaded again.
    expect(screen.getByText("Couldn't read this page.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
    expect(getItem).toHaveBeenCalledTimes(1);
  });

  it("offers Try again when the item cannot be loaded, and loads it again", async () => {
    let calls = 0;
    const getItem = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("The server did not answer.");
      return ITEM;
    });
    render(<ItemPage api={fakeApi({ getItem })} itemId="item1" />);
    // The way back is there while the item loads, and when it could not be loaded (#375).
    expect(screen.getByRole("link", { name: "Back to the Library" })).toBeTruthy();
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("link", { name: "Back to the Library" })).toBeTruthy();
    fireEvent.click(again);
    expect(await screen.findByRole("heading", { level: 1, name: "On sums" })).toBeTruthy();
  });

  it("says where the reader is in the bar: a line, and how long the rest takes (#375)", async () => {
    // A text of about a thousand words; in this test's window nothing of it is read yet.
    const long: ItemContent = {
      ...CONTENT,
      blocks: [
        ...Array.from({ length: 100 }, () => ({
          type: "paragraph" as const,
          content: [{ text: "Ten words make a line of this text, every time." }],
        })),
        { type: "code", language: null, text: "done" },
      ],
    };
    await open(fakeApi({ getContent: vi.fn(async () => long) }));
    const bar = screen.getByRole("navigation", { name: "Item" });
    const line = await within(bar).findByRole("progressbar", { name: "Read so far" });
    expect(line.getAttribute("aria-valuenow")).toBe("0");
    expect(within(bar).getByText("5 min left")).toBeTruthy();
    expect(line.getAttribute("aria-valuetext")).toBe("0%, about 5 min left");
    // The line under the title names the state; the bar's line is the one bar there is.
    expect(screen.getByTestId("shelf").textContent).toBe("Unread");
    expect(screen.queryByTestId("progress")).toBeNull();
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
  });

  it("draws no line for a video, whose player has its own", async () => {
    const video = { ...ITEM, type: "video" as const };
    await open(fakeApi({ getItem: vi.fn(async () => video), opened: vi.fn(async () => video) }));
    await screen.findByTestId("reader");
    expect(screen.queryByRole("progressbar", { name: "Read so far" })).toBeNull();
  });
  it("keeps the details closed until Details opens them, in order, and remembers it", async () => {
    await open(
      fakeApi({
        getEnrichment: vi.fn(async (itemId: string) => ({
          itemId,
          summary: "Sums of a list.",
          keyPoints: [],
          whyItMatters: null,
          tags: [],
          topics: [],
        })),
      }),
    );
    // The text comes first: the summary, Topics and highlights wait behind Details (#352).
    expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
    const button = within(screen.getByRole("navigation", { name: "Item" })).getByRole("button", {
      name: "Details",
    });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe("item-rail");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const rail = screen.getByRole("complementary", { name: "Details" });
    expect(rail.id).toBe("item-rail");
    await within(rail).findByText("Sums of a list.");
    const order = [...rail.querySelectorAll(".rail-heading")].map((h) => h.textContent);
    expect(order).toEqual(["Summary", "Highlights and notes", "Collections", "Settings"]);
    expect(localStorage.getItem(DETAILS_KEY)).toBe("open");
    // Close puts them away again, and the next item opens without them.
    fireEvent.click(within(rail).getByRole("button", { name: "Close details" }));
    expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(localStorage.getItem(DETAILS_KEY)).toBeNull();
  });

  it("sets the text's size and its lines under More, and keeps them on this browser (#385)", async () => {
    await open(fakeApi());
    const bar = screen.getByRole("navigation", { name: "Item" });
    fireEvent.click(within(bar).getByRole("button", { name: "More for this item" }));
    const size = within(bar).getByRole("group", { name: "Text size" });
    const lines = within(bar).getByRole("group", { name: "Lines" });
    const pressed = (group: HTMLElement) =>
      within(group)
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-pressed") === "true")
        .map((b) => b.textContent);
    // Medium text in narrow lines until the reader chooses, and nothing is stored for that.
    expect(pressed(size)).toEqual(["Medium"]);
    expect(pressed(lines)).toEqual(["Narrow"]);
    fireEvent.click(within(size).getByRole("button", { name: "Large" }));
    expect(document.documentElement.dataset.readingSize).toBe("large");
    expect(localStorage.getItem(READING_SIZE_KEY)).toBe("large");
    // The menu stays open, so the text is seen to change and the next choice is one press away.
    fireEvent.click(within(lines).getByRole("button", { name: "Wide" }));
    expect(document.documentElement.dataset.readingWidth).toBe("wide");
    expect(localStorage.getItem(READING_WIDTH_KEY)).toBe("wide");
    expect(pressed(size)).toEqual(["Large"]);
    expect(pressed(lines)).toEqual(["Wide"]);
    // Back to what it was: nothing on the page or in storage says so.
    fireEvent.click(within(size).getByRole("button", { name: "Medium" }));
    fireEvent.click(within(lines).getByRole("button", { name: "Narrow" }));
    expect(document.documentElement.dataset.readingSize).toBeUndefined();
    expect(document.documentElement.dataset.readingWidth).toBeUndefined();
    expect(localStorage.getItem(READING_SIZE_KEY)).toBeNull();
    expect(localStorage.getItem(READING_WIDTH_KEY)).toBeNull();
    // Any other item of the menu still closes it.
    expect(within(bar).getByRole("button", { name: "Delete" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(within(bar).queryByRole("group", { name: "Text size" })).toBeNull();
  });

  it("opens with the text as this browser's reader left it (#385)", async () => {
    localStorage.setItem(READING_SIZE_KEY, "small");
    localStorage.setItem(READING_WIDTH_KEY, "wide");
    expect(readReadingText()).toEqual({ size: "small", width: "wide", pages: "sheet" });
    // What `main.tsx` does at the start, before anything is drawn.
    applyReadingText(readReadingText(), { store: false });
    expect(document.documentElement.dataset).toMatchObject({
      readingSize: "small",
      readingWidth: "wide",
    });
    await open(fakeApi());
    const bar = screen.getByRole("navigation", { name: "Item" });
    fireEvent.click(within(bar).getByRole("button", { name: "More for this item" }));
    expect(
      within(within(bar).getByRole("group", { name: "Text size" }))
        .getByRole("button", { name: "Small" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    // A value nobody offers is read as the default.
    localStorage.setItem(READING_SIZE_KEY, "huge");
    localStorage.setItem(READING_WIDTH_KEY, "");
    expect(readReadingText()).toEqual({ size: "medium", width: "narrow", pages: "sheet" });
  });

  it("names each fact under the title as a piece of its own, with no dot written between them (#385)", async () => {
    await open(fakeApi());
    const line = document.querySelector(".item-header .meta-line") as HTMLElement;
    // The dots are drawn by the stylesheet before each piece, so none can end or begin a row.
    expect(Array.from(line.children).map((piece) => piece.textContent)).toEqual([
      "example.com",
      "Ada",
      "Unread",
    ]);
    expect(line.textContent).not.toContain("·");
    expect(line.querySelector("a")?.getAttribute("href")).toBe(ITEM.url);
  });

  it("keeps the bar inside the narrowest phones: the first move stays, the others are under More (#385)", async () => {
    const queries = (matching: string[]) =>
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: matching.some((part) => query.includes(part)),
      }));
    try {
      // 320 pixels: Mark as read stays in the bar, and Archive is the menu's first item.
      queries(["800px", "24.3125em", "1279px"]);
      await open(fakeApi());
      let bar = screen.getByRole("navigation", { name: "Item" });
      expect(within(bar).getByRole("button", { name: "Mark as read" })).toBeTruthy();
      expect(within(bar).queryByRole("button", { name: "Archive" })).toBeNull();
      fireEvent.click(within(bar).getByRole("button", { name: "More for this item" }));
      const items = Array.from(bar.querySelectorAll(".menu-items > button, .menu-items > a"));
      expect(items.map((item) => item.textContent).slice(0, 2)).toEqual([
        "Archive",
        "Keep as reference",
      ]);
      cleanup();
      // Any other phone: both moves are in the bar, as on a desk.
      queries(["800px", "1279px"]);
      await open(fakeApi());
      bar = screen.getByRole("navigation", { name: "Item" });
      expect(within(bar).getByRole("button", { name: "Mark as read" })).toBeTruthy();
      expect(within(bar).getByRole("button", { name: "Archive" })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("as a sheet on a narrow screen, never reopens by itself and closes on a press outside", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("1279px") }));
    try {
      localStorage.setItem(DETAILS_KEY, "open");
      await open(fakeApi());
      expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Details" }));
      const rail = screen.getByRole("complementary", { name: "Details" });
      // A press inside the sheet keeps it.
      fireEvent.pointerDown(within(rail).getByRole("heading", { name: "Highlights and notes" }));
      expect(screen.getByRole("complementary", { name: "Details" })).toBeTruthy();
      fireEvent.pointerDown(screen.getByRole("heading", { level: 1 }));
      expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
      // Esc puts it away too, with the focus outside it.
      fireEvent.click(screen.getByRole("button", { name: "Details" }));
      expect(screen.getByRole("complementary", { name: "Details" })).toBeTruthy();
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("offers Capture a region in the toolbar for a PDF", async () => {
    render(
      <ItemPage
        api={fakeApi({
          getItem: vi.fn(async () => ({ ...ITEM, type: "pdf" as const })),
          layout: vi.fn(() => new Promise<never>(() => {})),
          openFile: vi.fn(() => new Promise<never>(() => {})),
        })}
        itemId="item1"
      />,
    );
    const bar = await screen.findByRole("navigation", { name: "Item" });
    expect(within(bar).getByRole("button", { name: "Capture a region" })).toBeTruthy();
  });

  it("hides the toolbar's moves once the item is deleted, with Undo", async () => {
    await open(fakeApi({ deleteItem: vi.fn(async () => {}) }));
    const bar = screen.getByRole("navigation", { name: "Item" });
    fireEvent.click(within(bar).getByRole("button", { name: "More for this item" }));
    await act(async () => {
      fireEvent.click(within(bar).getByRole("button", { name: "Delete" }));
    });
    expect(within(bar).queryByRole("button", { name: "Mark as read" })).toBeNull();
    expect(within(bar).queryByRole("button", { name: "More for this item" })).toBeNull();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });
});

describe("reporting a problem with a page (decision 847)", () => {
  const AT = Date.parse("2026-12-20T09:00:00Z");
  const share = (over: Partial<ItemReport> = {}): ItemReport => ({
    id: "share1",
    note: "",
    createdAt: AT,
    until: AT + 30 * 86_400_000,
    openedAt: null,
    ...over,
  });
  const more = () => {
    const bar = screen.getByRole("navigation", { name: "Item" });
    fireEvent.click(within(bar).getByRole("button", { name: "More for this item" }));
    return bar;
  };

  it("says what is shared before anything is, shares the page, and shows that it is shared", async () => {
    const reportItem = vi.fn(async (_id: string, note: string) => share({ note }));
    const stopItemReport = vi.fn(async () => {});
    await open(fakeApi({ reportItem, stopItemReport }));
    expect(screen.queryByText(/Shared with the admin/)).toBeNull();
    fireEvent.click(within(more()).getByRole("button", { name: "Report a problem…" }));
    const dialog = screen.getByRole("dialog", { name: "Report a problem" });
    // What the admin will see, for how long, and that it can be taken back.
    expect(dialog.textContent).toContain("shares this one page with the admin for 30 days");
    expect(dialog.textContent).toContain("its address, the copy that was saved, the text read");
    expect(dialog.textContent).toContain("Nothing else in your library is shared");
    expect(reportItem).not.toHaveBeenCalled();
    const words = within(dialog).getByRole("textbox", { name: "What is wrong? (optional)" });
    expect((words as HTMLTextAreaElement).maxLength).toBe(500);
    fireEvent.change(words, { target: { value: "  The code lost its line breaks. " } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Share with the admin" }));
    });
    expect(reportItem).toHaveBeenCalledWith("item1", "The code lost its line breaks.");
    expect(screen.queryByRole("dialog", { name: "Report a problem" })).toBeNull();

    // Under the title for as long as it is shared: until when, and whether it was opened.
    const line = screen.getByText(/^Shared with the admin until/).closest("p") as HTMLElement;
    expect(line.textContent).toContain(
      `Shared with the admin until ${day(AT + 30 * 86_400_000)}. The admin has not opened it yet.`,
    );
    expect(within(line).getByRole("button", { name: "Stop sharing" })).toBeTruthy();
    // The menu offers the way back in place of the report.
    const bar = more();
    expect(within(bar).queryByRole("button", { name: "Report a problem…" })).toBeNull();
    expect(within(bar).getByRole("button", { name: "Stop sharing with the admin" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });

    // The notice says it once more, with Undo.
    expect(screen.getByText("Shared with the admin for 30 days.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(stopItemReport).toHaveBeenCalledWith("item1");
    expect(screen.queryByText(/^Shared with the admin until/)).toBeNull();
    expect(within(more()).getByRole("button", { name: "Report a problem…" })).toBeTruthy();
  });

  it("shows the admin's answer where the page was reported, until it is reported again (#758)", async () => {
    const itemReport = vi.fn(async () => ({
      report: null,
      answered: {
        answer: "fixed" as const,
        words: "It was the second page.",
        answeredAt: Date.now() - 3 * 3_600_000,
      },
    }));
    await open(fakeApi({ itemReport, reportItem: vi.fn(async () => share()) }));
    const line = (await screen.findByText(/^The admin fixed the problem\./)).closest(
      "div",
    ) as HTMLElement;
    expect(line.textContent).toContain("Answered 3 h ago; the page is no longer shared.");
    expect(line.textContent).toContain("“It was the second page.”");
    fireEvent.click(within(more()).getByRole("button", { name: "Report a problem…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Share with the admin" }));
    await screen.findByText(/^Shared with the admin until/);
    expect(screen.queryByText(/^The admin fixed the problem/)).toBeNull();
  });

  it("shows a shared page as shared when it opens, with when the admin opened it, and stops", async () => {
    const opened = Date.now() - 3 * 3_600_000;
    const itemReport = vi.fn(async () => ({
      report: share({ openedAt: opened }),
      answered: null,
    }));
    const stopItemReport = vi.fn(async () => {});
    await open(fakeApi({ itemReport, stopItemReport }));
    expect(itemReport).toHaveBeenCalledWith("item1");
    const line = (await screen.findByText(/^Shared with the admin until/)).closest(
      "p",
    ) as HTMLElement;
    expect(line.textContent).toContain("The admin first opened it 3 h ago.");
    // The exact moment is behind both, for a pointer and for a machine.
    for (const time of line.querySelectorAll("time")) {
      expect(time.getAttribute("title")).toBeTruthy();
      expect(Number.isNaN(Date.parse(time.getAttribute("datetime") ?? ""))).toBe(false);
    }
    await act(async () => {
      fireEvent.click(within(line).getByRole("button", { name: "Stop sharing" }));
    });
    expect(stopItemReport).toHaveBeenCalledWith("item1");
    expect(screen.queryByText(/^Shared with the admin until/)).toBeNull();
    expect(screen.getByText("No longer shared with the admin.")).toBeTruthy();
  });

  it("keeps the dialog and says why when the page could not be shared, and Cancel shares nothing", async () => {
    const reportItem = vi.fn(async () => {
      throw new Error("The server did not answer.");
    });
    await open(fakeApi({ reportItem }));
    fireEvent.click(within(more()).getByRole("button", { name: "Report a problem…" }));
    const dialog = screen.getByRole("dialog", { name: "Report a problem" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Share with the admin" }));
    });
    expect(within(dialog).getByRole("alert").textContent).toBe("The server did not answer.");
    expect(screen.queryByText(/^Shared with the admin until/)).toBeNull();
    // It can be tried again, or left.
    const again = within(dialog).getByRole("button", { name: "Share with the admin" });
    expect((again as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Report a problem" })).toBeNull();
    expect(reportItem).toHaveBeenCalledTimes(1);
  });

  it("offers it where a page could not be read, until the page is shared", async () => {
    const failed = { ...ITEM, status: "failed" as const, error: "The page answered 403." };
    const reportItem = vi.fn(async () => share());
    render(
      <>
        <ItemPage
          api={fakeApi({ getItem: vi.fn(async () => failed), reportItem })}
          itemId="item1"
        />
        <Notices />
      </>,
    );
    const offered = (await screen.findByRole("alert")).closest(".failure") as HTMLElement;
    fireEvent.click(within(offered).getByRole("button", { name: "Report a problem…" }));
    const dialog = screen.getByRole("dialog", { name: "Report a problem" });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Share with the admin" }));
    });
    // Sent with no words: the page's own error says what is wrong.
    expect(reportItem).toHaveBeenCalledWith("item1", "");
    expect(screen.getByText(/^Shared with the admin until/)).toBeTruthy();
    expect(within(offered).queryByRole("button", { name: "Report a problem…" })).toBeNull();
    expect(within(offered).getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("takes the share back from its notice after the page was left", async () => {
    const stopItemReport = vi.fn(async () => {});
    const view = render(
      <>
        <ItemPage
          api={fakeApi({ reportItem: vi.fn(async () => share()), stopItemReport })}
          itemId="item1"
        />
        <Notices />
      </>,
    );
    await screen.findByTestId("reader");
    fireEvent.click(within(more()).getByRole("button", { name: "Report a problem…" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share with the admin" }));
    });
    view.rerender(
      <>
        <p>The Library</p>
        <Notices />
      </>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(stopItemReport).toHaveBeenCalledWith("item1");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("shows no line and stays usable when the share cannot be asked for, as offline", async () => {
    const itemReport = vi.fn(async () => {
      throw new Error("offline");
    });
    await open(fakeApi({ itemReport }));
    expect(screen.queryByText(/^Shared with the admin until/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(more()).getByRole("button", { name: "Report a problem…" })).toBeTruthy();
  });
});

describe("the language of a text (decision 1420)", () => {
  it("is the item's, on the text and its title, and the page's where it is not known", async () => {
    const said = async (language: string | null) => {
      const reader = await open(fakeApi({ getItem: vi.fn(async () => ({ ...ITEM, language })) }));
      const title = screen.getByRole("heading", { level: 1 });
      const found = [reader, title].map((it) => it.getAttribute("lang"));
      cleanup();
      return found;
    };
    expect(await said("nl")).toEqual(["nl", "nl"]);
    expect(await said(null)).toEqual([null, null]);
  });
});

describe("the page's own title", () => {
  it("is hidden when the text opens with the item's title, and kept otherwise", () => {
    const root = document.createElement("div");
    root.innerHTML = "<h1>How to Do  Great Work</h1><p>July 2023</p>";
    hideRepeatedTitle(root, "How to do great work");
    expect(root.querySelector("h1")?.hasAttribute("hidden")).toBe(true);
    const other = document.createElement("div");
    other.innerHTML = "<p>Intro</p><h1>How to Do Great Work</h1>";
    hideRepeatedTitle(other, "How to Do Great Work");
    expect(other.querySelector("h1")?.hasAttribute("hidden")).toBe(false);
  });
});

describe("a popover's place", () => {
  const viewport = { width: 1000, height: 800 };
  const size = { width: 200, height: 50 };
  it("is below its anchor, centred on it", () => {
    expect(place({ top: 100, bottom: 120, left: 400, width: 100 }, size, viewport)).toEqual({
      top: 128,
      left: 350,
    });
  });
  it("is above when there is no room below, and stays inside the window", () => {
    expect(place({ top: 760, bottom: 780, left: 0, width: 40 }, size, viewport)).toEqual({
      top: 702,
      left: 8,
    });
    expect(place({ top: 100, bottom: 120, left: 980, width: 20 }, size, viewport).left).toBe(792);
    // A selection taller than the window: the panel stays in sight.
    expect(place({ top: -500, bottom: 1500, left: 400, width: 100 }, size, viewport).top).toBe(742);
  });
  it("keeps clear of the sidebar, which is drawn over what slides under it", () => {
    // A link at the start of a line on a tablet: the pane begins 72 pixels in.
    const beside = { ...viewport, left: 72 };
    expect(place({ top: 100, bottom: 120, left: 90, width: 60 }, size, beside).left).toBe(80);
    // Far from the sidebar nothing changes.
    expect(place({ top: 100, bottom: 120, left: 400, width: 100 }, size, beside).left).toBe(350);
  });
});
