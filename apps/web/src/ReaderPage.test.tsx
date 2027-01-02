/**
 * What the reader's page does around the text (#886 to #892): keeps the place, opens at a linked
 * passage, goes on to the next text, and answers to its keys.
 */
import type { Block, Highlight, Item, ItemContent, Note } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { CHANGED } from "./events";
import { withSource } from "./ItemMarks";
import { ItemPage } from "./ItemPage";
import { type Passage, passageIn, wordsHash } from "./linked-passage";
import { keepOrder } from "./list-order";
import { Notices } from "./Notices";
import { listAt, neighboursOf } from "./neighbours";
import { clearNotices } from "./notify";
import { DETAILS_KEY } from "./Reading";
import { POSITION_SAVE_MS, PROGRESS_SAVE_MS, usePlayedPlace } from "./reading-place";
import { emptyApi, makeItem } from "./testing";

const p = (text: string): Block => ({ type: "paragraph", content: [{ text }] });
const h = (level: 2 | 3, text: string): Block => ({ type: "heading", level, content: [{ text }] });
const BLOCKS = [
  h(2, "First"),
  p("The oldest program there is."),
  h(3, "Second"),
  p("Every language has a way."),
  h(2, "Third"),
  p("The end of it."),
];
const ITEM = makeItem({ id: "item1", title: "On sums", url: "https://example.com/sums" });
const content = (id: string): ItemContent => ({
  itemId: id,
  blocks: BLOCKS,
  extractor: { name: "test", version: "1" },
  quality: 1,
});
const mark = (over: Partial<Highlight> = {}): Highlight => ({
  id: "h1",
  itemId: "item1",
  kind: "text",
  capture: null,
  quote: "oldest program",
  prefix: "",
  suffix: "",
  position: { start: 10, end: 24 },
  time: null,
  rects: null,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});
const note = (over: Partial<Note> = {}): Note => ({
  id: "n1",
  itemId: "item1",
  targetType: "highlight",
  targetId: "h1",
  body: "A note",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});
const api = (over: Partial<Api> = {}, item: Item = ITEM): Api => ({
  ...emptyApi(),
  getItem: vi.fn(async () => item),
  opened: vi.fn(async () => item),
  getContent: vi.fn(async (id: string) => content(id)),
  listHighlights: vi.fn(async () => ({ highlights: [mark()], notes: [note()] })),
  saveProgress: vi.fn(async () => item),
  listItems: vi.fn(async () => ({ items: [item], next: null })),
  ...over,
});

const scrolled: string[] = [];
beforeEach(() => {
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push((this.id || this.textContent) ?? "");
  };
  window.scrollBy = vi.fn();
});
afterEach(() => {
  cleanup();
  clearNotices();
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function open(
  with_: Api,
  props: { passage?: Passage; navigate?: (to: string) => void } = {},
) {
  const page = render(
    <>
      <ItemPage api={with_} itemId="item1" {...props} />
      <Notices />
    </>,
  );
  await waitFor(() =>
    expect(screen.getByTestId("reader").textContent).toContain("The oldest program"),
  );
  return page;
}

describe("the place in a text (#886)", () => {
  it("is saved when the item is left right after a scroll, measured from the text still there", async () => {
    const library = api();
    const page = await open(library);
    // The place is measured from the text itself: gone, every leaf would be.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const above = this.isConnected && !this.textContent?.startsWith("Every");
      return { top: above ? -50 : 10, bottom: above ? -10 : 30, height: 20 } as DOMRect;
    });
    const changed = vi.fn();
    window.addEventListener(CHANGED, changed);
    fireEvent.scroll(window);
    page.unmount();
    expect(library.saveProgress).toHaveBeenCalledTimes(1);
    expect(library.saveProgress).toHaveBeenCalledWith(
      "item1",
      expect.objectContaining({
        offset: "First\nThe oldest program there is.\nSecond\n".length,
      }),
      true,
    );
    // The list it goes back to reads its rows again.
    await waitFor(() => expect(changed).toHaveBeenCalled());
    window.removeEventListener(CHANGED, changed);
  });

  it("is saved once, and not at all where nothing moved", async () => {
    const library = api();
    const page = await open(library);
    fireEvent(window, new Event("pagehide"));
    expect(library.saveProgress).not.toHaveBeenCalled();
    vi.useFakeTimers();
    fireEvent.scroll(window);
    await act(async () => vi.advanceTimersByTime(PROGRESS_SAVE_MS));
    expect(library.saveProgress).toHaveBeenCalledTimes(1);
    page.unmount();
    expect(library.saveProgress).toHaveBeenCalledTimes(1);
  });

  it("does not save the page's own move to where it was left", async () => {
    const library = api({}, { ...ITEM, readingOffset: 50 });
    await open(library);
    expect(scrolled).toContain("Every language has a way.");
    fireEvent.scroll(window);
    fireEvent(window, new Event("pagehide"));
    expect(library.saveProgress).not.toHaveBeenCalled();
    // A press takes the page in hand: what scrolls it then is the member.
    fireEvent.pointerDown(document.body);
    fireEvent.scroll(window);
    fireEvent(window, new Event("pagehide"));
    expect(library.saveProgress).toHaveBeenCalledTimes(1);
  });
});

function Player({ library, from }: { library: Api; from: number | null }) {
  const report = usePlayedPlace({ api: library, itemId: "item1", from, onSaved: () => {} });
  play.now = report;
  return null;
}
const play: { now: ReturnType<typeof usePlayedPlace> } = { now: () => {} };

describe("the place in the item's own player (#886)", () => {
  it("keeps a pause that comes two seconds after a save", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const library = api();
    render(<Player library={library} from={0} />);
    play.now(10, 100);
    expect(library.saveProgress).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2000);
    play.now(12, 100);
    expect(library.saveProgress).toHaveBeenCalledTimes(1);
    play.now(12, 100, true);
    expect(library.saveProgress).toHaveBeenLastCalledWith(
      "item1",
      { position: 12, fraction: 0.12 },
      false,
    );
  });

  it("keeps the last second on leaving, and nothing that did not move", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const library = api();
    const still = render(<Player library={library} from={30} />);
    play.now(30.1, 100, true);
    still.unmount();
    expect(library.saveProgress).not.toHaveBeenCalled();
    const page = render(<Player library={library} from={30} />);
    play.now(40, 100);
    vi.advanceTimersByTime(POSITION_SAVE_MS - 1000);
    play.now(44, 100);
    page.unmount();
    expect(library.saveProgress).toHaveBeenCalledTimes(2);
    expect(library.saveProgress).toHaveBeenLastCalledWith(
      "item1",
      { position: 44, fraction: 0.44 },
      true,
    );
  });
});

describe("a link to a passage (#887)", () => {
  it("reads what an address names", () => {
    expect(passageIn("#highlight-a_1-b")).toEqual({ type: "highlight", id: "a_1-b" });
    expect(passageIn("note-7")).toEqual({ type: "note", id: "7" });
    for (const other of ["", "#top", "#highlight-", "#note-a b"])
      expect(passageIn(other)).toBeNull();
  });

  it("opens at the highlight with its panel, and not where the text was left", async () => {
    await open(api({}, { ...ITEM, readingOffset: 60 }), {
      passage: { type: "highlight", id: "h1" },
    });
    await screen.findByRole("dialog", { name: "Highlight" });
    expect(scrolled).toEqual(["oldest program"]);
  });

  it("opens at the highlight a note is on, once in strict mode too", async () => {
    render(
      <StrictMode>
        <ItemPage api={api()} itemId="item1" passage={{ type: "note", id: "n1" }} />
      </StrictMode>,
    );
    const panel = await screen.findByRole("dialog", { name: "Highlight" });
    expect(panel.textContent).toContain("A note");
    expect(scrolled.every((to) => to === "oldest program")).toBe(true);
  });

  it("opens the details at a note on the item", async () => {
    await open(
      api({
        listHighlights: vi.fn(async () => ({
          highlights: [],
          notes: [note({ targetType: "item", targetId: "item1" })],
        })),
      }),
      { passage: { type: "note", id: "n1" } },
    );
    await waitFor(() => expect(scrolled).toContain("note-n1"));
    expect(screen.getByRole("button", { name: "Details" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
  });

  it("opens at words nobody marked, and points them out (#1025)", async () => {
    expect(passageIn(wordsHash("50% of it, or more"))).toEqual({
      type: "words",
      id: "50% of it, or more",
    });
    // The router may have read the address already.
    expect(passageIn("words-50% of it")).toEqual({ type: "words", id: "50% of it" });
    const page = await open(api({}, { ...ITEM, readingOffset: 60 }), {
      passage: { type: "words", id: "language has" },
    });
    await waitFor(() => expect(scrolled).toContain("language has"));
    expect(page.container.querySelector("mark.linked-words")?.textContent).toBe("language has");
    expect(screen.queryByRole("dialog", { name: "Highlight" })).toBeNull();
  });

  it("says when the words are in the text no more, and opens where it was left", async () => {
    await open(api({}, { ...ITEM, readingOffset: 50 }), {
      passage: { type: "words", id: "words of an older text" },
    });
    await screen.findByText("That passage is no longer in the text.");
    expect(scrolled).toEqual(["Every language has a way."]);
  });

  it("says when it is gone, and opens where the text was left", async () => {
    await open(api({}, { ...ITEM, readingOffset: 50 }), {
      passage: { type: "highlight", id: "gone" },
    });
    await screen.findByText("That highlight is no longer here.");
    expect(scrolled).toEqual(["Every language has a way."]);
  });
});

const row = (id: string, createdAt: number, over: Partial<Item> = {}) =>
  makeItem({ id, title: id, createdAt, ...over });

describe("the next text (#888)", () => {
  it("is found in the list the item was opened from", () => {
    expect(listAt("/")).toEqual({ shelf: "reading" });
    expect(listAt("/?shelf=stacks")).toEqual({ shelf: "stacks" });
    expect(listAt("/collections/c1")).toBeNull();
  });

  it("is the one under this one, ready, also once this one left the list", async () => {
    const list = [row("a", 9), row("b", 7), row("waiting", 4, { status: "queued" }), row("c", 3)];
    const library = api({ listItems: vi.fn(async () => ({ items: list, next: null })) });
    const near = async (item: Item) => {
      const { next, previous } = await neighboursOf(library, item, { shelf: "reading" });
      return [previous?.id ?? null, next?.id ?? null];
    };
    expect(await near(row("b", 7))).toEqual(["a", "c"]);
    expect(await near(row("gone", 5))).toEqual(["b", "c"]);
    expect(await near(row("a", 9))).toEqual([null, "b"]);
    expect(await near(row("c", 3))).toEqual(["b", null]);
  });

  it("follows a list that is read oldest first (#877)", async () => {
    keepOrder("reading", "oldest");
    const query = listAt("/");
    expect(query).toEqual({ shelf: "reading", order: "oldest" });
    expect(listAt("/?shelf=done")).toEqual({ shelf: "done" });
    keepOrder("reading", "newest");
    const list = [row("c", 3), row("b", 7), row("a", 9)];
    const library = api({ listItems: vi.fn(async () => ({ items: list, next: null })) });
    const found = await neighboursOf(library, row("b", 7), query ?? {});
    expect([found.previous?.id, found.next?.id]).toEqual(["c", "a"]);
  });

  it("is asked for past the first page, where this one is further down", async () => {
    const listItems = vi.fn(async (query?: { before?: string }) =>
      query?.before
        ? { items: [row("below", 1)], next: null }
        : { items: [row("top", 9)], next: "9.top" },
    );
    const found = await neighboursOf(
      api({ listItems: listItems as unknown as Api["listItems"] }),
      row("here", 2),
      { shelf: "reading" },
    );
    expect(listItems).toHaveBeenLastCalledWith({ limit: 10, before: "2.here", shelf: "reading" });
    expect([found.previous, found.next?.id]).toEqual([null, "below"]);
  });

  it("stands at the end, and stays when the item is marked as read", async () => {
    const here: Item = { ...ITEM, createdAt: 5, progress: "finished", readingFraction: 1 };
    const list = [here, row("next", 3, { title: "What comes after" })];
    const moved = vi.fn(async () => ({ ...here, shelf: "done" as const }));
    await open(
      api(
        { listItems: vi.fn(async () => ({ items: list, next: null })), moveToShelf: moved },
        here,
      ),
    );
    const link = await screen.findByRole("link", { name: /What comes after/ });
    expect(link.getAttribute("href")).toBe("/items/next");
    const end = screen.getByText("You reached the end.").closest("p") as HTMLElement;
    fireEvent.click(within(end).getByRole("button", { name: "Mark as read" }));
    await waitFor(() => expect(screen.queryByText("You reached the end.")).toBeNull());
    expect(screen.getByRole("link", { name: /What comes after/ })).toBe(link);
  });
});

describe("the reader's keys (#889)", () => {
  const press = (key: string, on: Element = document.body, more: KeyboardEventInit = {}) =>
    fireEvent.keyDown(on, { key, ...more });

  it("marks as read and archives, and leaves a field and a modifier alone", async () => {
    const moveToShelf = vi.fn(async (_: string, shelf: Item["shelf"]) => ({ ...ITEM, shelf }));
    await open(api({ moveToShelf }));
    press("e", document.body, { metaKey: true });
    const field = document.body.appendChild(document.createElement("input"));
    press("e", field);
    field.remove();
    expect(moveToShelf).not.toHaveBeenCalled();
    press("e");
    await waitFor(() => expect(moveToShelf).toHaveBeenCalledWith("item1", "done"));
  });

  it("opens the details, and goes to the texts beside this one", async () => {
    const here = { ...ITEM, createdAt: 5 };
    const navigate = vi.fn();
    const listItems = vi.fn(async () => ({
      items: [row("newer", 8), here, row("older", 2)],
      next: null,
    }));
    await open(api({ listItems }, here), { navigate });
    press("d");
    expect(screen.getByRole("complementary", { name: "Details" })).toBeTruthy();
    press("j");
    await waitFor(() => expect(navigate).toHaveBeenLastCalledWith("/items/older"));
    press("k");
    await waitFor(() => expect(navigate).toHaveBeenLastCalledWith("/items/newer"));
    // The list was read once for both.
    expect(listItems).toHaveBeenCalledTimes(1);
  });

  it("highlights what is selected, with a note when Shift is held", async () => {
    const createHighlight = vi.fn(async () => ({
      highlight: mark({ id: "new", position: { start: 50, end: 60 } }),
      note: null,
    }));
    await open(
      api({ createHighlight, listHighlights: vi.fn(async () => ({ highlights: [], notes: [] })) }),
    );
    press("h");
    expect(createHighlight).not.toHaveBeenCalled();
    const text = screen.getByText("Every language has a way.").firstChild as Text;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 14);
    await act(async () => {
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    press("H", document.body, { shiftKey: true });
    await waitFor(() => expect(createHighlight).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("textbox", { name: "Note" })).toBeTruthy();
  });
});

describe("Copy and Contents (#890, #891)", () => {
  it("copies a highlight's words, alone or with where they are from", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await open(api());
    fireEvent.click(screen.getByText("oldest program", { selector: "mark" }));
    const panel = await screen.findByRole("dialog", { name: "Highlight" });
    fireEvent.click(within(panel).getByRole("button", { name: "Copy with source" }));
    await screen.findByText("Copied with its source.");
    expect(writeText).toHaveBeenCalledWith("oldest program\nOn sums: https://example.com/sums");
    vi.unstubAllGlobals();
    expect(withSource("Words", { title: "A file", url: "upload:1" })).toBe("Words\nA file");
  });

  it("lists the headings in the details and goes to one", async () => {
    localStorage.setItem(DETAILS_KEY, "open");
    await open(api());
    const contents = await screen.findByRole("region", { name: "Contents" });
    expect(
      within(contents)
        .getAllByRole("listitem")
        .map((li) => [li.textContent, li.dataset.depth]),
    ).toEqual([
      ["First", "0"],
      ["Second", "1"],
      ["Third", "0"],
    ]);
    fireEvent.click(within(contents).getByRole("button", { name: "Third" }));
    expect(window.scrollBy).toHaveBeenCalled();
  });
});
