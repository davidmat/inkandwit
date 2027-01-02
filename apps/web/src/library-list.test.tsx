/** The Library's list as it is held: in pages, changed in place, looked at with little (#869 to #874). */
import type { Item } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { changedBy, libraryChanged, SEEN_AGAIN } from "./events";
import { type AllFilter, Library, type LibraryView } from "./Library";
import { type Held, leftToShow, PAGE_SIZE, POLL_MS, settle, withFirstPage } from "./library-list";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { emptyApi, makeItem } from "./testing";

const me = { id: "u", name: "Test", admin: false };

afterEach(() => {
  cleanup();
  clearNotices();
  sessionStorage.clear();
  vi.useRealTimers();
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
});

/** A library behind the API: it answers as the real one does, in pages and by cursor. */
function library(items: Item[], over: Partial<Api> = {}) {
  const kept = new Map(items.map((item) => [item.id, item]));
  const gone = new Map<string, Item>();
  const rows = () =>
    [...kept.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
  const change = (id: string, to: Partial<Item>) => {
    const item = { ...(kept.get(id) as Item), ...to };
    item.updatedAt += 1;
    kept.set(id, item);
    return item;
  };
  const api = {
    ...emptyApi(),
    listItems: vi.fn(async (page: Parameters<Api["listItems"]>[0] = {}) => {
      const { limit = 50, before, shelf, type, order } = page;
      const all = rows().filter((i) => (!shelf || i.shelf === shelf) && (!type || i.type === type));
      if (order === "oldest") all.reverse();
      const from = before ? all.findIndex((i) => `${i.createdAt}.${i.id}` === before) + 1 : 0;
      const shown = all.slice(from, from + limit);
      const last = shown.at(-1);
      return {
        items: shown,
        next: last && from + limit < all.length ? `${last.createdAt}.${last.id}` : null,
      };
    }),
    shelves: vi.fn(async () => {
      const on = (shelf: string) => rows().filter((i) => i.shelf === shelf).length;
      return {
        reading: on("reading"),
        reference: on("reference"),
        done: on("done"),
        stacks: on("stacks"),
        all: kept.size,
        deleted: gone.size,
      };
    }),
    getItem: vi.fn(async (id: string) => kept.get(id) as Item),
    moveToShelf: vi.fn(async (id: string, shelf: Item["shelf"]) => change(id, { shelf })),
    deleteItem: vi.fn(async (id: string) => {
      gone.set(id, kept.get(id) as Item);
      kept.delete(id);
    }),
    restoreItem: vi.fn(async (id: string) => {
      kept.set(id, gone.get(id) as Item);
      return gone.get(id) as Item;
    }),
    ...over,
  } as Api;
  return { api: vi.mocked(api), kept, change };
}

/** `n` items, the newest first and named by their place in that order. */
const many = (n: number, over: Partial<Item> = {}) =>
  Array.from({ length: n }, (_, i) =>
    makeItem({ id: `i${i + 1}`, title: `Item ${i + 1}`, createdAt: 10_000 - i, ...over }),
  );

const show = (api: Api, view: LibraryView = "reading", filter: AllFilter = {}) => (
  <>
    <Library api={api} me={me} view={view} initialFilter={filter} />
    <Notices />
  </>
);

const titles = () =>
  within(screen.getByRole("list", { name: "Saved items" }))
    .getAllByRole("listitem")
    .map((row) => row.querySelector(".item-title")?.textContent);

/** Presses one of the list's options. */
const choose = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: "List options" }));
  fireEvent.click(screen.getByRole("button", { name }));
};

const settled = () => act(async () => {});

/** A promise that is answered by hand, for what happens while a request is on its way. */
function held<T>() {
  let answer: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

describe("the rules of a held list", () => {
  const list = (items: Item[], over: Partial<Held> = {}): Held => ({
    key: "reading",
    view: "reading",
    filter: {},
    order: "newest",
    items,
    next: null,
    ...over,
  });
  const ids = (held: Held | null) => held?.items.map((i) => i.id);

  it("puts a row back where it was, and leaves one of a later page to that page", () => {
    const [a, b, c] = many(3) as [Item, Item, Item];
    expect(ids(settle(list([a, c]), { items: [b] }))).toEqual(["i1", "i2", "i3"]);
    expect(ids(settle(list([a, b], { next: "x" }), { items: [c] }))).toEqual(["i1", "i2"]);
    expect(ids(settle(list([a, b]), { items: [{ ...a, shelf: "done" }] }))).toEqual(["i2"]);
    expect(ids(settle(list([a, b]), { gone: ["i2"] }))).toEqual(["i1"]);
    // The rows that stay are not put in order again: one that moved would take the scroll along.
    expect(ids(settle(list([c, a, b]), { items: [{ ...b, title: "New" }] }))).toEqual([
      "i3",
      "i1",
      "i2",
    ]);
  });

  it("asks the API when an item comes back to a list of one Collection", () => {
    const [a, b] = many(2) as [Item, Item];
    const one = list([a], { view: "all", filter: { collection: "c1" } });
    expect(settle(one, { items: [b] })).toBeNull();
    expect(ids(settle(one, { items: [{ ...a, shelf: "done" }] }))).toEqual(["i1"]);
  });

  it("keeps the rows after a first page that is read again, unless there may be rows between", () => {
    const items = many(6);
    const page = (from: number, to: number) => ({ items: items.slice(from, to), next: "n" });
    const deep = list(items.slice(1), { next: "end" });
    expect(ids(withFirstPage(deep, page(0, 3)))).toEqual(["i1", "i2", "i3", "i4", "i5", "i6"]);
    expect(withFirstPage(deep, page(0, 3)).next).toBe("end");
    // Three new items at once, and a page of three: what lies between is not known.
    const old = list(items.slice(4), { next: "end" });
    expect(ids(withFirstPage(old, page(0, 3)))).toEqual(["i1", "i2", "i3"]);
    expect(withFirstPage(old, page(0, 3)).next).toBe("n");
    // A row that left the first page is gone.
    expect(
      ids(withFirstPage(list(items), { items: [items[0], items[2]] as Item[], next: "n" })),
    ).toEqual(["i1", "i3", "i4", "i5", "i6"]);
  });

  it("says how many are left only where the counts say how many there are", () => {
    const counts = { reading: 60, reference: 0, done: 5, stacks: 0, all: 65, deleted: 0 };
    const items = many(50);
    expect(leftToShow(list(items, { next: "x" }), counts)).toBe(10);
    expect(leftToShow(list(items, { view: "all" }), counts)).toBe(15);
    expect(leftToShow(list(items, { view: "all", filter: { type: "pdf" } }), counts)).toBeNull();
    expect(leftToShow(list(items), null)).toBeNull();
  });
});

describe("a long list", () => {
  it("is read to the end of 1,200 items, a page at a time (#869)", async () => {
    const { api } = library(many(1200));
    render(show(api));
    await screen.findByText("Item 1");
    screen.getByRole("button", { name: "Show 50 more (1,150 left)" });
    for (;;) {
      // By its words: by its role, the name of every button of 1,200 rows is worked out each time,
      // which took over thirty seconds on a busy runner (#1222).
      const more = screen.queryByText(/^Show \d+ more/, { selector: "button" });
      if (!more) break;
      // Pressed twice, the page is asked for once.
      fireEvent.click(more);
      fireEvent.click(more);
      await settled();
    }
    expect(titles()).toHaveLength(1200);
    expect(titles().at(-1)).toBe("Item 1200");
    expect(api.listItems).toHaveBeenCalledTimes(24);
    for (const [page] of api.listItems.mock.calls) expect(page?.limit).toBe(PAGE_SIZE);
  }, 60_000);

  it("changes one row for a move, and reads no page again (#869)", async () => {
    const { api } = library(many(120));
    render(show(api));
    await screen.findByText("Item 1");
    fireEvent.click(screen.getByRole("button", { name: /^Show 50 more/ }));
    await settled();
    expect(titles()).toHaveLength(100);
    api.listItems.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Mark as read: Item 70" }));
    await settled();
    expect(api.moveToShelf).toHaveBeenCalledTimes(1);
    expect(titles()).toHaveLength(99);
    expect(titles()).not.toContain("Item 70");
    expect(screen.getByRole("link", { name: /^Unread/ }).textContent).toBe("Unread 119");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    expect(titles()[69]).toBe("Item 70");
    expect(api.listItems).not.toHaveBeenCalled();
  });

  it("goes on with the next page when every row shown was moved", async () => {
    const { api } = library(many(70));
    render(show(api));
    await screen.findByText("Item 1");
    choose("Select");
    fireEvent.click(screen.getByRole("button", { name: "All shown" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as read" }));
    await settled();
    expect(titles()).toHaveLength(20);
    expect(titles()[0]).toBe("Item 51");
  });

  it("keeps the view that was changed to while a move was on its way", async () => {
    const items = [...many(2), makeItem({ id: "s", title: "Stored", shelf: "stacks" })];
    const answer = held<Item>();
    const { api } = library(items, { moveToShelf: vi.fn(() => answer.promise) });
    const { rerender } = render(show(api));
    await screen.findByText("Item 1");
    fireEvent.click(screen.getByRole("button", { name: "Mark as read: Item 1" }));
    rerender(show(api, "stacks"));
    await screen.findByText("Stored");
    answer.answer({ ...(items[0] as Item), shelf: "done" });
    await settled();
    expect(titles()).toEqual(["Stored"]);
    expect(api.listItems.mock.calls.map(([page]) => page?.shelf)).toEqual(["reading", "stacks"]);
  });

  it("does the same for a filter, and for a page that was asked for meanwhile", async () => {
    const items = [...many(60), makeItem({ id: "pdf", title: "Paper", type: "pdf", createdAt: 1 })];
    const answer = held<Item>();
    const { api } = library(items, { moveToShelf: vi.fn(() => answer.promise) });
    render(show(api, "all"));
    await screen.findByText("Item 1");
    fireEvent.click(screen.getByRole("button", { name: "Mark as read: Item 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Show 11 more (11 left)" }));
    answer.answer({ ...(items[0] as Item), shelf: "done" });
    await settled();
    expect(titles()).toHaveLength(61);
    expect(
      within(screen.getAllByRole("listitem")[0] as HTMLElement).getByText("Read"),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Type" }), { target: { value: "pdf" } });
    await screen.findByText("Paper");
    await settled();
    expect(titles()).toEqual(["Paper"]);
  });

  it("does a change to an answer that was read before it", async () => {
    const { api, kept } = library(many(2));
    render(show(api));
    await screen.findByText("Item 1");
    const old = held<{ items: Item[]; next: null }>();
    api.listItems.mockImplementationOnce(() => old.promise);
    const before = [...kept.values()];
    act(() => libraryChanged());
    fireEvent.click(screen.getByRole("button", { name: "Mark as read: Item 1" }));
    await settled();
    old.answer({ items: before, next: null });
    await settled();
    expect(titles()).toEqual(["Item 2"]);
  });

  it("keeps the history entry the router's when a filter is chosen (#870)", async () => {
    window.history.replaceState({ __TSR_key: "k1", __TSR_index: 2 }, "", "/?shelf=all");
    const { api } = library(many(2));
    render(show(api, "all"));
    await screen.findByText("Item 1");
    fireEvent.change(screen.getByRole("combobox", { name: "Type" }), { target: { value: "pdf" } });
    expect(window.location.search).toBe("?shelf=all&type=pdf");
    expect(window.history.state).toEqual({ __TSR_key: "k1", __TSR_index: 2 });
    await settled();
    window.history.replaceState(null, "", "/");
  });

  it("comes back as long as it was left, in one request", async () => {
    window.history.replaceState({ __TSR_key: "long" }, "", "/");
    const { api } = library(many(180));
    const first = render(show(api));
    await screen.findByText("Item 1");
    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByRole("button", { name: /^Show 50 more/ }));
      await settled();
    }
    first.unmount();
    api.listItems.mockClear();
    render(show(api));
    // Nothing of a row was kept (decision 832): bars, until the API answers.
    expect(screen.queryByText("Item 1")).toBeNull();
    await screen.findByText("Item 1");
    expect(titles()).toHaveLength(150);
    expect(api.listItems.mock.calls).toEqual([[{ limit: 150, shelf: "reading" }]]);
    window.history.replaceState(null, "", "/");
  });

  it("is as long as it was when something changes while it is read again (#870)", async () => {
    window.history.replaceState({ __TSR_key: "busy" }, "", "/");
    const { api } = library(many(120));
    const first = render(show(api));
    fireEvent.click(await screen.findByRole("button", { name: /^Show 50 more/ }));
    await settled();
    expect(titles()).toHaveLength(100);
    first.unmount();
    render(show(api));
    // The reader saved its place as it was left, which the list hears before its rows are here.
    libraryChanged();
    await settled();
    expect(titles()).toHaveLength(100);
    window.history.replaceState(null, "", "/");
  });
});

describe("what changed elsewhere (#871)", () => {
  it("is in the list when the window is looked at again, for one read when nothing did", async () => {
    const { api, kept } = library(many(3));
    render(show(api));
    await screen.findByText("Item 1");
    const calls = () =>
      api.listItems.mock.calls.length +
      api.shelves.mock.calls.length +
      vi.mocked(api.upNext).mock.calls.length;
    let before = calls();
    await act(async () => void window.dispatchEvent(new Event(SEEN_AGAIN)));
    expect(calls()).toBe(before + 1);
    kept.set("new", makeItem({ id: "new", title: "Saved on a phone", createdAt: 20_000 }));
    before = calls();
    await act(async () => void window.dispatchEvent(new Event(SEEN_AGAIN)));
    expect(titles()[0]).toBe("Saved on a phone");
    expect(screen.getByRole("link", { name: /^Unread/ }).textContent).toBe("Unread 4");
    expect(calls()).toBe(before + 3);
  });

  it("is read again by itself when a list that failed offline has a network", async () => {
    const { api } = library(many(1));
    api.listItems.mockRejectedValueOnce(new Error("You are offline"));
    render(show(api));
    expect(await screen.findByText("You are offline")).toBeTruthy();
    await act(async () => void window.dispatchEvent(new Event("online")));
    expect(titles()).toEqual(["Item 1"]);
    expect(screen.queryByText("You are offline")).toBeNull();
    // A network that returns to a list that is whole asks for nothing.
    const calls = api.listItems.mock.calls.length;
    await act(async () => void window.dispatchEvent(new Event("online")));
    expect(api.listItems).toHaveBeenCalledTimes(calls);
  });
});

describe("rows still being read (#871)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  it("are asked for less often after a minute, and not while nobody looks", async () => {
    const { api: slow } = library([
      ...many(2),
      makeItem({ id: "slow", title: "Slow", status: "extracting", createdAt: 1 }),
    ]);
    render(show(slow));
    await screen.findByText("Slow");
    const asked = () => slow.getItem.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    const minute = asked();
    expect(minute).toBeGreaterThan(20);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(asked() - minute).toBeLessThanOrEqual(8);
    expect(slow.listItems).toHaveBeenCalledTimes(1);
    expect(slow.upNext).toHaveBeenCalledTimes(1);

    // Hidden for an hour: no call at all, and one look at the row on coming back (#858).
    const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    const hidden = asked();
    await act(() => vi.advanceTimersByTimeAsync(3_600_000));
    expect(asked()).toBe(hidden);
    expect(slow.listItems).toHaveBeenCalledTimes(1);
    seen.mockRestore();
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(asked()).toBe(hidden + 1);
  });

  it("are asked for with the first page when they are many", async () => {
    const { api } = library(many(8, { status: "queued" }));
    render(show(api));
    await screen.findByText("Item 1");
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS + 10));
    expect(api.getItem).not.toHaveBeenCalled();
    expect(api.listItems).toHaveBeenCalledTimes(2);
  });
});

describe("several rows at once (#872)", () => {
  const box = (name: string) => screen.getByRole("checkbox", { name: `Select: ${name}` });

  it("archives fourteen with one notice and one Undo", async () => {
    const { api } = library(many(20));
    render(show(api));
    await screen.findByText("Item 1");
    choose("Select");
    fireEvent.click(box("Item 2"));
    fireEvent.click(box("Item 15"), { shiftKey: true });
    const bar = screen.getByRole("toolbar", { name: "Selected items" });
    expect(within(bar).getByRole("status").textContent).toBe("14 selected");
    const told: (number | undefined)[] = [];
    const listen = (event: Event) => told.push(changedBy(event)?.items?.length);
    window.addEventListener("library:changed", listen);
    fireEvent.click(within(bar).getByRole("button", { name: "Archive" }));
    await settled();
    expect(titles()).toEqual(["Item 1", "Item 16", "Item 17", "Item 18", "Item 19", "Item 20"]);
    // At once: the lists were told one time, of all fourteen.
    expect(told).toEqual([14]);
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(screen.getAllByText("Archived 14 items.")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    window.removeEventListener("library:changed", listen);
    expect(titles()).toHaveLength(20);
    expect(titles()[1]).toBe("Item 2");
  });

  it("says which stayed when some could not be moved", async () => {
    const { api, change } = library(many(3));
    api.moveToShelf.mockImplementation(async (id, shelf) => {
      if (id !== "i1") throw new Error("Ink & Wit could not answer just now.");
      return change(id, { shelf });
    });
    render(show(api));
    await screen.findByText("Item 1");
    choose("Select");
    fireEvent.click(screen.getByRole("button", { name: "All shown" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as read" }));
    await settled();
    expect(titles()).toEqual(["Item 2", "Item 3"]);
    screen.getByText("Marked “Item 1” as read.");
    screen.getByText(
      "“Item 2” and “Item 3” stayed as they were. Ink & Wit could not answer just now.",
    );
  });

  it("works with the keyboard alone", async () => {
    const { api } = library(many(4));
    render(show(api));
    await screen.findByText("Item 1");
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key });
    press("j");
    expect(document.activeElement?.textContent).toBe("Item 1");
    press("x");
    expect(document.activeElement).toBe(box("Item 1"));
    press("j");
    press("j");
    press("x");
    expect((box("Item 3") as HTMLInputElement).checked).toBe(true);
    press("a");
    await settled();
    expect(titles()).toEqual(["Item 2", "Item 4"]);
    // The row that took the place of the one the keyboard was on.
    expect(document.activeElement?.textContent).toBe("Item 4");
    press("x");
    press("Escape");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Item 4");
  });

  it("offers only the moves all of them have, and starts again in another view", async () => {
    const items = [...many(1), makeItem({ id: "r", title: "Kept", shelf: "reference" })];
    const { api } = library(items);
    const { rerender } = render(show(api, "all"));
    await screen.findByText("Item 1");
    choose("Select");
    fireEvent.click(screen.getByRole("button", { name: "All shown" }));
    const bar = screen.getByRole("toolbar");
    expect(within(bar).queryByRole("button", { name: "Mark as read" })).toBeNull();
    expect(within(bar).getByRole("button", { name: "Archive" })).toBeTruthy();
    rerender(show(api, "reference"));
    await settled();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("the keyboard's place in the list (#873)", () => {
  it("goes to the next row after a row's own button, three times over", async () => {
    const { api } = library(many(4));
    render(show(api));
    await screen.findByText("Item 1");
    for (const n of [1, 2, 3]) {
      const button = screen.getByRole("button", { name: `Mark as read: Item ${n}` });
      button.focus();
      fireEvent.click(button);
      await settled();
      expect(document.activeElement?.textContent).toBe(`Item ${n + 1}`);
    }
  });

  it("takes the keyboard from nobody who went elsewhere", async () => {
    const { api } = library(many(3));
    render(show(api));
    await screen.findByText("Item 1");
    const answer = held<Item>();
    api.moveToShelf.mockReturnValueOnce(answer.promise);
    const button = screen.getByRole("button", { name: "Mark as read: Item 1" });
    button.focus();
    fireEvent.click(button);
    fireEvent.pointerDown(document.body);
    button.blur();
    answer.answer(makeItem({ id: "i1", shelf: "done" }));
    await settled();
    expect(titles()).toHaveLength(2);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("a failure in a list (#874)", () => {
  it("is said in the notices' place, and is gone once it worked", async () => {
    const { api } = library(many(2));
    api.moveToShelf.mockRejectedValueOnce(new Error("It is not here."));
    render(show(api));
    await screen.findByText("Item 1");
    fireEvent.click(screen.getByRole("button", { name: "Mark as read: Item 1" }));
    await settled();
    expect(screen.getByText("It is not here.").closest(".notices")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mark as read: Item 1" }));
    await settled();
    expect(screen.queryByText("It is not here.")).toBeNull();
  });
});

describe("“Finished?” (#879)", () => {
  it("marks the item as read, with the usual notice", async () => {
    const { api } = library(many(1, { progress: "finished", readingFraction: 1 }));
    render(show(api));
    await screen.findByText("Item 1");
    fireEvent.click(screen.getByRole("button", { name: "Finished? Mark as read: Item 1" }));
    await settled();
    expect(api.moveToShelf).toHaveBeenCalledWith("i1", "done");
    screen.getByText("Marked “Item 1” as read.");
  });
});

describe("a list read oldest first (#877)", () => {
  it("is asked for from its other end, in pages, and only for the view that was turned", async () => {
    const { api } = library([...many(120), makeItem({ id: "r1", title: "Done", shelf: "done" })]);
    const { rerender } = render(show(api));
    await settled();
    choose("Oldest first");
    await settled();
    expect(api.listItems).toHaveBeenLastCalledWith({
      limit: PAGE_SIZE,
      shelf: "reading",
      order: "oldest",
    });
    expect(titles()[0]).toBe("Item 120");
    expect(screen.getByText("Oldest first")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Show 50 more/ }));
    await settled();
    expect(titles()).toHaveLength(100);
    expect(titles()[99]).toBe("Item 21");

    rerender(show(api, "done"));
    await settled();
    expect(api.listItems).toHaveBeenLastCalledWith({ limit: PAGE_SIZE, shelf: "done" });
    expect(screen.queryByText("Oldest first")).toBeNull();
    rerender(show(api));
    await settled();
    expect(titles()[0]).toBe("Item 120");
    choose("Oldest first");
    await settled();
    expect(titles()[0]).toBe("Item 1");
  });

  it("puts a row back where it was after Undo", async () => {
    const { api } = library(many(5));
    render(show(api));
    await settled();
    choose("Oldest first");
    await settled();
    fireEvent.click(screen.getByRole("button", { name: "Mark as read: Item 4" }));
    await settled();
    expect(titles()).toEqual(["Item 5", "Item 3", "Item 2", "Item 1"]);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await settled();
    expect(titles()).toEqual(["Item 5", "Item 4", "Item 3", "Item 2", "Item 1"]);
  });

  it("shows a new save at the end of a list that was read to its end", async () => {
    const { api, kept } = library(many(60));
    render(show(api));
    await settled();
    choose("Oldest first");
    await settled();
    fireEvent.click(screen.getByRole("button", { name: /^Show 10 more/ }));
    await settled();
    expect(titles()).toHaveLength(60);
    kept.set("new", makeItem({ id: "new", title: "Just saved", createdAt: 20_000 }));
    window.dispatchEvent(new Event("library:saved"));
    await settled();
    await settled();
    expect(titles()).toHaveLength(61);
    expect(titles()[60]).toBe("Just saved");
  });

  it("gives the keyboard to Done once Select was chosen from the menu", async () => {
    const { api } = library(many(3));
    render(show(api));
    await settled();
    choose("Select");
    expect(document.activeElement?.textContent).toBe("Done");
  });
});
