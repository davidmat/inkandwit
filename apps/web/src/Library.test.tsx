import type { Item } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Account } from "./account";
import type { Api } from "./api";
import { ADD, libraryChanged } from "./events";
import { Home } from "./Home";
import { filterFrom, Library, libraryPlace, movedNotice, movesFor, viewFrom } from "./Library";
import { PAGE_SIZE, POLL_MS } from "./library-list";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { inviteToken } from "./Register";
import { emptyApi } from "./testing";

const item = (over: Partial<Item>): Item => ({
  id: "1",
  type: "article",
  url: "https://example.com/a",
  title: null,
  author: null,
  publishedOn: null,
  site: "example.com",
  language: null,
  status: "queued",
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
  ...over,
});

function fakeApi(over: Partial<Api> = {}): Api {
  return {
    ...emptyApi(),
    me: vi.fn(async () => null),
    listItems: vi.fn(async () => ({ items: [], next: null })),
    save: vi.fn(async () => ({ id: "new", type: "article" as const, status: "queued" as const })),
    register: vi.fn(),
    signIn: vi.fn(async () => ({ id: "u", name: "David", admin: false })),
    signOut: vi.fn(async () => {}),
    getItem: vi.fn(),
    getContent: vi.fn(),
    saveProgress: vi.fn(),
    savePlace: vi.fn(),
    opened: vi.fn(async (id: string) => item({ id })),
    listHighlights: vi.fn(async () => ({ highlights: [], notes: [] })),
    createHighlight: vi.fn(),
    deleteHighlight: vi.fn(async () => {}),
    addNote: vi.fn(),
    editNote: vi.fn(),
    deleteNote: vi.fn(async () => {}),
    ...over,
  };
}

afterEach(() => {
  cleanup();
  clearNotices();
  vi.useRealTimers();
});

describe("Library", () => {
  it("lists saved items with their processing state", async () => {
    const api = fakeApi({
      listItems: vi.fn(async () => ({
        items: [
          item({ id: "1", status: "queued" }),
          item({ id: "2", status: "extracting", url: "https://example.com/b" }),
          item({ id: "3", status: "ready", title: "A good read" }),
          item({ id: "4", status: "failed", error: "site unreachable" }),
        ],
        next: null,
      })),
    });
    render(<Library api={api} me={{ id: "u", name: "David", admin: false }} />);
    const list = await screen.findByRole("list", { name: "Saved items" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => within(row).queryByTestId("status")?.textContent ?? null)).toEqual([
      "Saving…",
      "Extracting…",
      null,
      "Couldn't read this page.",
    ]);
    const link = within(rows[2] as HTMLElement).getByRole("link", { name: "A good read" });
    expect(link.getAttribute("href")).toBe("/items/3"); // opens the reading view
    // The site's name is text: the row has one link, its title, and the menu opens the original
    // (#364).
    expect(within(rows[2] as HTMLElement).getByText(/example\.com/)).toBeTruthy();
    expect(within(rows[2] as HTMLElement).getAllByRole("link")).toHaveLength(1);
    expect(rows[3]?.textContent).toContain("site unreachable");
  });

  it("offers Retry on a save that failed, and names the row by its address (#378)", async () => {
    let status: Item["status"] = "failed";
    const failed = () =>
      item({
        id: "4",
        title: null,
        url: "https://www.example.com/2026/a-long-read/?utm=x",
        status,
        error: status === "failed" ? "The page answered 403." : null,
      });
    const save = vi.fn(async () => {
      status = "queued";
      return { id: "4", type: "article" as const, status: "queued" as const };
    });
    const api = fakeApi({
      listItems: vi.fn(async () => ({
        items: [failed(), item({ id: "5", status: "ready" })],
        next: null,
      })),
      save,
    });
    render(<Library api={api} me={{ id: "u", name: "David", admin: false }} />);
    const list = await screen.findByRole("list", { name: "Saved items" });
    const [row, other] = within(list).getAllByRole("listitem") as [HTMLElement, HTMLElement];
    // The address without its scheme, www, query or closing slash; the line under it says why.
    expect(within(row).getByRole("link", { name: "example.com/2026/a-long-read" })).toBeTruthy();
    expect(within(row).getByTestId("status").parentElement?.textContent).toContain(
      // The reason is a sentence; its closing dot gives way to the dots between the line's parts.
      "Couldn't read this page. The page answered 403 · ",
    );
    // Retry is the failed row's one button; a row that is fine has none.
    expect(within(other).queryByRole("button", { name: /^Retry/ })).toBeNull();
    expect(within(row).queryByRole("button", { name: /^Mark as read: / })).toBeNull();
    fireEvent.click(
      within(row).getByRole("button", { name: "Retry: example.com/2026/a-long-read" }),
    );
    // Saving the address again starts the capture again, and the row says so.
    await waitFor(() => expect(save).toHaveBeenCalledWith(failed().url));
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("Saving…"));
    expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();
  });

  it("offers no Retry for a file that could not be read", async () => {
    const api = fakeApi({
      listItems: vi.fn(async () => ({
        items: [
          item({
            id: "6",
            title: "notes.pdf",
            url: "upload:6",
            status: "failed",
            error: "no text",
          }),
        ],
        next: null,
      })),
    });
    render(<Library api={api} me={{ id: "u", name: "David", admin: false }} />);
    const row = within(await screen.findByRole("list", { name: "Saved items" })).getByRole(
      "listitem",
    );
    expect(within(row).getByTestId("status").textContent).toBe("Couldn't read this file.");
    expect(within(row).queryByRole("button", { name: /^Retry/ })).toBeNull();
  });

  it("names the type of items that are not articles", async () => {
    const api = fakeApi({
      listItems: vi.fn(async () => ({
        items: [
          item({ id: "1", type: "video", status: "ready" }),
          item({ id: "2", type: "tweet", status: "ready" }),
          item({ id: "3", status: "ready" }),
        ],
        next: null,
      })),
    });
    render(<Library api={api} me={{ id: "u", name: "David", admin: false }} />);
    const rows = within(await screen.findByRole("list", { name: "Saved items" })).getAllByRole(
      "listitem",
    );
    expect(rows.map((row) => within(row).queryByTestId("type")?.textContent ?? null)).toEqual([
      "Video",
      "Thread",
      null,
    ]);
  });

  it("refreshes until processing finishes, and after a save elsewhere", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let status: Item["status"] = "queued";
    const listItems = vi.fn(async () => ({ items: [item({ status })], next: null }));
    const getItem = vi.fn(async () => item({ status }));
    const upNext = vi.fn(async () => ({ entries: [] }));
    const api = fakeApi({ listItems, getItem, upNext });
    render(<Library api={api} me={{ id: "u", name: "David", admin: false }} />);
    expect((await screen.findByTestId("status")).textContent).toBe("Saving…");
    // A tick asks for the item that is being read, and for nothing else (#871).
    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(getItem).toHaveBeenCalledTimes(1);
    expect(listItems).toHaveBeenCalledTimes(1);
    expect(upNext).toHaveBeenCalledTimes(1);
    status = "ready";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    expect(screen.queryByTestId("status")).toBeNull();
    // What is ranked is asked for once, now that there is something new to rank.
    expect(upNext).toHaveBeenCalledTimes(2);
    const calls = listItems.mock.calls.length;
    const asked = getItem.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    });
    // Stops polling once nothing is processing.
    expect(listItems.mock.calls.length).toBe(calls);
    expect(getItem.mock.calls.length).toBe(asked);
    await act(async () => {
      window.dispatchEvent(new Event("library:saved"));
    });
    expect(listItems.mock.calls.length).toBe(calls + 1);
  });
});

describe("Library views", () => {
  const me = { id: "u", name: "David", admin: false };

  it("reads the view from the address, Reading by default", () => {
    expect(viewFrom("")).toBe("reading");
    expect(viewFrom("?shelf=stacks")).toBe("stacks");
    expect(viewFrom("?shelf=done")).toBe("done");
    expect(viewFrom("?shelf=nonsense")).toBe("reading");
  });

  it("shows Unread, Read, Archive and All as Reading's tabs with counts (decisions 850 and 1666)", async () => {
    const listItems = vi.fn(async () => ({ items: [], next: null }));
    const api = fakeApi({
      listItems,
      shelves: vi.fn(async () => ({
        reading: 3,
        reference: 2,
        done: 4,
        stacks: 1,
        all: 10,
        deleted: 0,
      })),
    });
    render(<Library api={api} me={me} view="stacks" />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Reading");
    const tabs = screen.getByRole("navigation", { name: "Reading views" });
    await within(tabs).findByText("1");
    const links = within(tabs).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual(["Unread 3", "Read 4", "Archive 1", "All 10"]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/",
      "/?shelf=done",
      "/?shelf=stacks",
      "/?shelf=all",
    ]);
    expect(within(tabs).getByRole("link", { current: "page" }).textContent).toBe("Archive 1");
    expect(listItems).toHaveBeenCalledWith({ limit: PAGE_SIZE, shelf: "stacks" });
  });

  it("shows Reference as a section of its own, without tabs or Up next (decision 850)", async () => {
    const listItems = vi.fn(async () => ({ items: [], next: null }));
    const upNext = vi.fn(async () => ({ entries: [] }));
    render(<Library api={fakeApi({ listItems, upNext })} me={me} view="reference" />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Reference");
    expect(screen.queryByRole("navigation", { name: "Reading views" })).toBeNull();
    await act(async () => {});
    expect(listItems).toHaveBeenCalledWith({ limit: PAGE_SIZE, shelf: "reference" });
    expect(upNext).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
  });

  it("lists every shelf in All, with the shelf named on each row", async () => {
    const listItems = vi.fn(async () => ({
      items: [item({ id: "1", shelf: "done", title: "Finished one" })],
      next: null,
    }));
    render(<Library api={fakeApi({ listItems })} me={me} view="all" />);
    const row = await screen.findByRole("listitem");
    expect(within(row).getByTestId("shelf").textContent).toBe("Read");
    expect(listItems).toHaveBeenCalledWith({ limit: PAGE_SIZE });
  });

  it("takes the All filters from the address when it moves there from another view (#273)", async () => {
    const listItems = vi.fn(async () => ({ items: [], next: null }));
    const api = fakeApi({ listItems });
    const { rerender } = render(<Library api={api} me={me} view="reading" />);
    await act(async () => {});
    rerender(<Library api={api} me={me} view="all" initialFilter={{ shelf: "done" }} />);
    await act(async () => {});
    expect(listItems).toHaveBeenLastCalledWith({ limit: PAGE_SIZE, shelf: "done" });
    expect((screen.getByRole("combobox", { name: "Shelf" }) as HTMLSelectElement).value).toBe(
      "done",
    );
    expect(libraryPlace()).toBe("/?shelf=all&in=done");
  });

  it("filters All by shelf and type with selects kept in the address (issue #91)", async () => {
    const listItems = vi.fn(async () => ({ items: [], next: null }));
    render(
      <Library api={fakeApi({ listItems })} me={me} view="all" initialFilter={{ type: "repo" }} />,
    );
    await screen.findByText("Nothing here matches these filters.");
    expect(listItems).toHaveBeenCalledWith({ limit: PAGE_SIZE, type: "repo" });
    fireEvent.change(screen.getByRole("combobox", { name: "Shelf" }), {
      target: { value: "done" },
    });
    await act(async () => {});
    expect(listItems).toHaveBeenLastCalledWith({ limit: PAGE_SIZE, type: "repo", shelf: "done" });
    expect(window.location.search).toBe("?shelf=all&in=done&type=repo");
    expect((screen.getByRole("combobox", { name: "Shelf" }) as HTMLSelectElement).value).toBe(
      "done",
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Type" }), { target: { value: "" } });
    await act(async () => {});
    expect(listItems).toHaveBeenLastCalledWith({ limit: PAGE_SIZE, shelf: "done" });
    expect(filterFrom("?shelf=all&in=done&type=nope")).toEqual({ shelf: "done" });
    expect(filterFrom("?shelf=all&in=constructor&type=toString")).toEqual({});
    // Kept for the All tab, so leaving All and coming back finds the same filters.
    expect(screen.getByRole("link", { name: /^All/ }).getAttribute("href")).toBe(
      "/?shelf=all&in=done",
    );
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("drops a late answer for an earlier filter (PR 104 review)", async () => {
    let answerAny: (v: { items: Item[]; next: null }) => void = () => {};
    const listItems = vi.fn((query: { shelf?: string }) =>
      query.shelf === "done"
        ? Promise.resolve({
            items: [item({ id: "d", shelf: "done", title: "Finished" })],
            next: null,
          })
        : new Promise<{ items: Item[]; next: null }>((resolve) => {
            answerAny = resolve;
          }),
    );
    render(<Library api={fakeApi({ listItems: listItems as never })} me={me} view="all" />);
    await act(async () => {});
    fireEvent.change(screen.getByRole("combobox", { name: "Shelf" }), {
      target: { value: "done" },
    });
    await screen.findByText("Finished");
    await act(async () => {
      answerAny({ items: [item({ id: "s", title: "Stale" })], next: null });
    });
    expect(screen.queryByText("Stale")).toBeNull();
    expect(screen.getByText("Finished")).toBeTruthy();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("drops a Collection filter whose Collection is gone (PR 104 review)", async () => {
    const listItems = vi.fn(async () => ({ items: [], next: null }));
    const listCollections = vi.fn(async () => ({
      collections: [{ id: "c1", name: "Distributed systems" } as never],
    }));
    render(
      <Library
        api={fakeApi({ listItems, listCollections })}
        me={me}
        view="all"
        initialFilter={{ collection: "gone" }}
      />,
    );
    await screen.findByRole("option", { name: "Distributed systems" });
    await act(async () => {});
    expect(listItems).toHaveBeenLastCalledWith({ limit: PAGE_SIZE });
    expect(window.location.search).toBe("?shelf=all");
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("drops a Collection filter when the Collections cannot be loaded (PR 104 review)", async () => {
    const listItems = vi.fn(async () => ({ items: [], next: null }));
    const listCollections = vi.fn(async () => {
      throw new Error("offline");
    });
    render(
      <Library
        api={fakeApi({ listItems, listCollections })}
        me={me}
        view="all"
        initialFilter={{ collection: "c1" }}
      />,
    );
    await act(async () => {});
    await act(async () => {});
    expect(listItems).toHaveBeenLastCalledWith({ limit: PAGE_SIZE });
    expect(window.location.search).toBe("?shelf=all");
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("filters All by Collection", async () => {
    const listItems = vi.fn(async () => ({ items: [], next: null }));
    const listCollections = vi.fn(async () => ({
      collections: [{ id: "c1", name: "Distributed systems" } as never],
    }));
    render(<Library api={fakeApi({ listItems, listCollections })} me={me} view="all" />);
    const select = await screen.findByRole("combobox", { name: "Collection" });
    await screen.findByRole("option", { name: "Distributed systems" });
    fireEvent.change(select, { target: { value: "c1" } });
    await act(async () => {});
    expect(listItems).toHaveBeenLastCalledWith({ limit: PAGE_SIZE, collection: "c1" });
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("shows Up next with a reason each beside Reading", async () => {
    const upNext = vi.fn(async () => ({
      entries: [
        {
          rank: 1,
          reason: "You are 40% through it.",
          item: item({ id: "9", title: "Half read", status: "ready", readingFraction: 0.4 }),
        },
      ],
    }));
    render(<Library api={fakeApi({ upNext })} me={me} view="reading" />);
    const block = await screen.findByRole("region", { name: "Up next" });
    expect(within(block).getByRole("link", { name: "Half read" })).toBeTruthy();
    expect(within(block).getByText("You are 40% through it.")).toBeTruthy();
    expect(within(block).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");
    cleanup();
    upNext.mockClear();
    render(<Library api={fakeApi({ upNext })} me={me} view="stacks" />);
    await screen.findByText(/Nothing in the Archive\./);
    expect(upNext).not.toHaveBeenCalled();
  });

  it("keeps the tabs' counts and Up next's room while the list is read again, for the same member only (#382)", async () => {
    const entries = [1, 2, 3].map((n) => ({
      rank: n,
      reason: `Reason ${n}.`,
      item: item({ id: `${n}`, title: `Item ${n}`, status: "ready" }),
    }));
    const api = fakeApi({
      listItems: vi.fn(async () => ({ items: entries.map((e) => e.item), next: null })),
      shelves: vi.fn(async () => ({
        reading: 3,
        reference: 2,
        stacks: 1,
        done: 0,
        all: 6,
        deleted: 0,
      })),
      upNext: vi.fn(async () => ({ entries })),
    });
    const tabs = (container: HTMLElement) =>
      [...container.querySelectorAll(".view-tabs a")].map((a) => a.textContent);
    // The first time nothing is known, so nothing is guessed: no count, and no place for Up next.
    const first = render(<Library api={api} me={me} view="reading" />);
    expect(tabs(first.container)).toEqual(["Unread", "Read", "Archive", "All"]);
    expect(first.container.querySelector(".up-next")).toBeNull();
    await screen.findByRole("region", { name: "Up next" });
    const counted = tabs(first.container);
    expect(counted).toEqual(["Unread 3", "Read 0", "Archive 1", "All 6"]);
    cleanup();

    // Opened again, with its data on the way: the counts are there, and bars where Up next was.
    api.listItems = vi.fn(() => new Promise<never>(() => {}));
    const again = render(<Library api={api} me={me} view="reading" />);
    expect(tabs(again.container)).toEqual(counted);
    const place = again.container.querySelector(".up-next");
    expect(place?.getAttribute("aria-hidden")).toBe("true");
    expect(place?.querySelectorAll(".skeleton-row")).toHaveLength(3);
    // The place is bars only: no title, no link, and no region for a screen reader.
    expect(place?.querySelector("a")).toBeNull();
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
    expect(screen.queryByText("Item 1")).toBeNull();
    cleanup();

    // Another shelf has no Up next, and so no place for it.
    const stacks = render(<Library api={api} me={me} view="stacks" />);
    expect(tabs(stacks.container)).toEqual(counted);
    expect(stacks.container.querySelector(".up-next")).toBeNull();
    cleanup();

    // A list that cannot be read keeps the counts, and says so without the bars.
    api.listItems = vi.fn(async () => {
      throw new Error("The server did not answer. Try again.");
    });
    const failed = render(<Library api={api} me={me} view="reading" />);
    await screen.findByRole("alert");
    expect(tabs(failed.container)).toEqual(counted);
    expect(failed.container.querySelector(".up-next")).toBeNull();
    cleanup();

    // Another member in the same tab is shown nothing of it (decision 760).
    api.listItems = vi.fn(() => new Promise<never>(() => {}));
    const other = render(<Library api={api} me={{ ...me, id: "another" }} view="reading" />);
    expect(tabs(other.container)).toEqual(["Unread", "Read", "Archive", "All"]);
    expect(other.container.querySelector(".up-next")).toBeNull();
  });

  it("holds Up next's room on the way from another shelf to Reading (#382, PR 450 review)", async () => {
    const entries = [1, 2].map((n) => ({
      rank: n,
      reason: `Reason ${n}.`,
      item: item({ id: `${n}`, title: `Item ${n}`, status: "ready" }),
    }));
    const archived = item({ id: "r", title: "An old manual", status: "ready", shelf: "stacks" });
    let hold = false;
    let answer: (() => void) | null = null;
    const api = fakeApi({
      listItems: vi.fn(async (query?: { shelf?: string }) => {
        if (hold && query?.shelf === "reading") await new Promise<void>((done) => (answer = done));
        return {
          items: query?.shelf === "stacks" ? [archived] : entries.map((e) => e.item),
          next: null,
        };
      }),
      upNext: vi.fn(async () => ({ entries })),
    });
    const drawn = render(<Library api={api} me={me} view="reading" />);
    await screen.findByRole("region", { name: "Up next" });
    // The same Library goes to the Archive, which has no Up next and no place for one.
    drawn.rerender(<Library api={api} me={me} view="stacks" />);
    await screen.findByRole("link", { name: "An old manual" });
    expect(drawn.container.querySelector(".up-next")).toBeNull();
    // And back: the Archive's list stays until Reading's answers, with Up next's room held, so
    // nothing moves when it does.
    hold = true;
    drawn.rerender(<Library api={api} me={me} view="reading" />);
    await waitFor(() => expect(answer).not.toBeNull());
    expect(screen.getByRole("link", { name: "An old manual" })).toBeTruthy();
    const place = drawn.container.querySelector(".up-next");
    expect(place?.getAttribute("aria-hidden")).toBe("true");
    expect(place?.querySelectorAll(".skeleton-row")).toHaveLength(2);
    await act(async () => {
      answer?.();
    });
    const block = await screen.findByRole("region", { name: "Up next" });
    expect(within(block).getAllByRole("listitem")).toHaveLength(2);
    expect(drawn.container.querySelectorAll(".up-next")).toHaveLength(1);
  });

  it("keeps no place for Up next once the shelf has none (#382)", async () => {
    const one = {
      rank: 1,
      reason: "Reason.",
      item: item({ id: "1", title: "Item", status: "ready" }),
    };
    let entries = [one];
    const api = fakeApi({
      listItems: vi.fn(async () => ({ items: [one.item], next: null })),
      upNext: vi.fn(async () => ({ entries })),
    });
    render(<Library api={api} me={me} view="reading" />);
    await screen.findByRole("region", { name: "Up next" });
    // The Librarian names nothing now, and the list says so when it is read again.
    entries = [];
    await act(async () => {
      libraryChanged();
    });
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
    cleanup();
    api.listItems = vi.fn(() => new Promise<never>(() => {}));
    const again = render(<Library api={api} me={me} view="reading" />);
    expect(again.container.querySelector(".up-next")).toBeNull();
  });

  it("offers Add on an empty shelf that says to add, and asks the shell for the dialog (#382)", async () => {
    const asked = vi.fn();
    window.addEventListener(ADD, asked);
    try {
      // The library holds something, on another shelf: one that holds nothing at all welcomes
      // its member instead (decision 848, `Setup.test.tsx`).
      const elsewhere = vi.fn(async () => ({
        reading: 0,
        reference: 1,
        stacks: 0,
        done: 0,
        all: 1,
        deleted: 0,
      }));
      render(<Library api={fakeApi({ shelves: elsewhere })} me={me} view="reading" />);
      await screen.findByText(/Nothing to read\./);
      const add = screen.getByRole("button", { name: "Add a link or a file" });
      expect(add.getAttribute("aria-haspopup")).toBe("dialog");
      fireEvent.click(add);
      expect(asked).toHaveBeenCalledTimes(1);
      cleanup();
      // All, with nothing saved yet, says the same; a shelf that is filled by a move does not,
      // and neither does an answer to filters.
      render(<Library api={fakeApi()} me={me} view="all" />);
      await screen.findByText(/Nothing saved yet\./);
      expect(screen.getByRole("button", { name: "Add a link or a file" })).toBeTruthy();
      cleanup();
      render(<Library api={fakeApi()} me={me} view="reference" />);
      await screen.findByText(/No reference items\./);
      expect(screen.queryByRole("button", { name: "Add a link or a file" })).toBeNull();
      cleanup();
      render(<Library api={fakeApi()} me={me} view="all" initialFilter={{ type: "repo" }} />);
      await screen.findByText("Nothing here matches these filters.");
      expect(screen.queryByRole("button", { name: "Add a link or a file" })).toBeNull();
    } finally {
      window.removeEventListener(ADD, asked);
    }
  });

  it("reads its list again after a change made elsewhere, and not after its own (decision 827, #869)", async () => {
    const items = [item({ id: "1", title: "Read me", status: "ready" })];
    const listItems = vi.fn(async () => ({ items, next: null }));
    const moveToShelf = vi.fn(async (id: string, shelf: Item["shelf"]) => item({ id, shelf }));
    render(<Library api={fakeApi({ listItems, moveToShelf })} me={me} view="reading" />);
    const row = await screen.findByRole("listitem");
    expect(listItems).toHaveBeenCalledTimes(1);
    // Undo in a notice, pressed on this page for a move made on another: the list is read again.
    await act(async () => {
      libraryChanged();
    });
    expect(listItems).toHaveBeenCalledTimes(2);
    // Its own move changes the row it is about, and reads nothing of the list.
    await act(async () => {
      fireEvent.click(within(row).getByRole("button", { name: "Mark as read: Read me" }));
    });
    expect(listItems).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("list", { name: "Saved items" })).toBeNull();
  });

  it("marks an item Done from its row, then undoes it, and re-ranks Up next", async () => {
    let items = [item({ id: "1", title: "Read me", status: "ready" })];
    const moveToShelf = vi.fn(async (id: string, shelf: Item["shelf"]) => {
      items = shelf === "reading" ? [item({ id, title: "Read me", status: "ready" })] : [];
      return item({ id, shelf, title: "Read me", status: "ready" });
    });
    const upNext = vi.fn(async () => ({ entries: [] }));
    render(
      <>
        <Library
          api={fakeApi({
            listItems: vi.fn(async () => ({ items, next: null })),
            // The one item stays in the library when it is Done, so the library is never empty.
            shelves: vi.fn(async () => ({
              reading: items.length,
              reference: 0,
              done: 1 - items.length,
              stacks: 0,
              all: 1,
              deleted: 0,
            })),
            moveToShelf,
            upNext,
          })}
          me={me}
          view="reading"
        />
        <Notices />
      </>,
    );
    const row = await screen.findByRole("listitem");
    // The primary move is on the row; the rest, and Delete, are under More (milestone 15).
    fireEvent.click(within(row).getByRole("button", { name: "More for Read me" }));
    expect(
      within(row)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Mark as read", "", "Archive", "Keep as reference", "Add to Collection…", "Delete"]);
    fireEvent.keyDown(document, { key: "Escape" });
    const before = upNext.mock.calls.length;
    await act(async () => {
      fireEvent.click(within(row).getByRole("button", { name: "Mark as read: Read me" }));
    });
    expect(moveToShelf).toHaveBeenCalledWith("1", "done");
    expect(screen.getByRole("status").textContent).toContain("Marked “Read me” as read.");
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(upNext.mock.calls.length).toBeGreaterThan(before);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(moveToShelf).toHaveBeenLastCalledWith("1", "reading");
    expect(await screen.findByRole("link", { name: "Read me" })).toBeTruthy();
  });

  it("puts the main move in the row's menu on phones, where the row's button is hidden", async () => {
    const matchMedia = vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal("matchMedia", matchMedia);
    try {
      render(
        <Library
          api={fakeApi({
            listItems: vi.fn(async () => ({
              items: [item({ id: "1", title: "Read me", status: "ready" })],
              next: null,
            })),
          })}
          me={me}
          view="reading"
        />,
      );
      const row = await screen.findByRole("listitem");
      fireEvent.click(within(row).getByRole("button", { name: "More for Read me" }));
      expect(
        within(row)
          .getAllByRole("button")
          .map((b) => b.textContent),
      ).toEqual([
        "Mark as read",
        "",
        "Mark as read",
        "Archive",
        "Keep as reference",
        "Add to Collection…",
        "Delete",
      ]);
      expect(matchMedia).toHaveBeenCalledWith("(max-width: 800px)");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("moves along rows with j and k, and archives the focused one with a", async () => {
    const moveToShelf = vi.fn(async (id: string, shelf: Item["shelf"]) => item({ id, shelf }));
    render(
      <Library
        api={fakeApi({
          listItems: vi.fn(async () => ({
            items: [
              item({ id: "1", title: "First", status: "ready" }),
              item({ id: "2", title: "Second", status: "ready" }),
            ],
            next: null,
          })),
          moveToShelf,
        })}
        me={me}
        view="reading"
      />,
    );
    await screen.findByRole("link", { name: "Second" });
    fireEvent.keyDown(document, { key: "j" });
    expect(document.activeElement?.textContent).toBe("First");
    fireEvent.keyDown(document, { key: "j" });
    expect(document.activeElement?.textContent).toBe("Second");
    fireEvent.keyDown(document, { key: "k" });
    expect(document.activeElement?.textContent).toBe("First");
    await act(async () => {
      fireEvent.keyDown(document, { key: "a" });
    });
    expect(moveToShelf).toHaveBeenCalledWith("1", "stacks");
    // Focus on the row's menu button still counts as that row.
    screen.getByRole("button", { name: "More for Second" }).focus();
    await act(async () => {
      fireEvent.keyDown(document, { key: "e" });
    });
    expect(moveToShelf).toHaveBeenLastCalledWith("2", "done");
  });

  it("archives to the Archive, where rows offer Move to Reading and Delete", async () => {
    const listItems = vi.fn(async () => ({
      items: [item({ id: "1", title: "Old", shelf: "stacks", status: "ready" })],
      next: null,
    }));
    render(<Library api={fakeApi({ listItems })} me={me} view="stacks" />);
    const row = await screen.findByRole("listitem");
    fireEvent.click(within(row).getByRole("button", { name: "More for Old" }));
    expect(
      within(row)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Move to Reading", "", "Add to Collection…", "Delete"]);
  });

  it("adds a row's item to a Collection from its menu (issue #105)", async () => {
    const listItems = vi.fn(async () => ({
      items: [item({ id: "1", title: "Old", shelf: "stacks", status: "ready" })],
      next: null,
    }));
    const api = fakeApi({ listItems });
    api.listCollections = vi.fn(async () => ({
      collections: [
        { id: "c1", name: "Agent design" } as never,
        { id: "c2", name: "Home renovation" } as never,
      ],
      suggested: ["c2"],
    }));
    render(<Library api={api} me={me} view="stacks" />);
    const row = await screen.findByRole("listitem");
    fireEvent.click(within(row).getByRole("button", { name: "More for Old" }));
    fireEvent.click(within(row).getByRole("button", { name: "Add to Collection: Old" }));
    const dialog = await screen.findByRole("dialog", { name: "Add to Collection" });
    // Suggested first, as in the reader.
    const chips = await within(dialog).findAllByRole("button", { pressed: false });
    expect(chips.map((c) => c.textContent)).toEqual([
      "Home renovation · suggested",
      "Agent design",
    ]);
    fireEvent.click(chips[1] as HTMLElement);
    await vi.waitFor(() => expect(api.setItemCollections).toHaveBeenCalledWith("1", ["c1"]));
    expect(await within(dialog).findByRole("button", { pressed: true })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    // The keyboard goes on from the row it came from (#873).
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More for Old" }));
  });

  it("shows no progress or Finished? on Reference, and keeps the list in two columns (acceptance round 1)", async () => {
    const listItems = vi.fn(async () => ({
      items: [
        item({
          id: "1",
          title: "A reference",
          shelf: "reference",
          status: "ready",
          readingFraction: 1,
          progress: "finished",
        }),
      ],
      next: null,
    }));
    const { container } = render(<Library api={fakeApi({ listItems })} me={me} view="reference" />);
    const row = (await screen.findAllByRole("listitem"))[0] as HTMLElement;
    expect(within(row).queryByRole("progressbar")).toBeNull();
    expect(within(row).queryByText("Finished?")).toBeNull();
    // The same two-column layout as Reading, with no Up next beside it.
    expect(container.querySelector(".split")).not.toBeNull();
    expect(screen.queryByRole("region", { name: "Up next" })).toBeNull();
  });

  it("keeps the view and its filters for an item's Back button (acceptance round 1)", async () => {
    const listItems = vi.fn(async () => ({ items: [], next: null }));
    const { unmount } = render(<Library api={fakeApi({ listItems })} me={me} view="reference" />);
    await act(async () => {});
    expect(libraryPlace()).toBe("/reference");
    unmount();
    render(
      <Library api={fakeApi({ listItems })} me={me} view="all" initialFilter={{ type: "repo" }} />,
    );
    await act(async () => {});
    expect(libraryPlace()).toBe("/?shelf=all&type=repo");
    fireEvent.change(screen.getByRole("combobox", { name: "Shelf" }), {
      target: { value: "stacks" },
    });
    await act(async () => {});
    expect(libraryPlace()).toBe("/?shelf=all&in=stacks&type=repo");
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("says as read and as unread by where the item was (decision 1183)", () => {
    const at = (shelf: Item["shelf"]) => item({ id: "1", title: "One", shelf });
    expect(movedNotice("done", at("reading"))).toBe("Marked “One” as read.");
    expect(movedNotice("reading", at("done"))).toBe("Marked “One” as unread.");
    expect(movedNotice("reading", at("stacks"))).toBe("Moved “One” to Reading.");
    expect(movesFor("done")).toEqual([{ to: "reading", label: "Mark as unread" }]);
  });

  it("shows progress on rows and asks whether a finished item is Done", async () => {
    const listItems = vi.fn(async () => ({
      items: [
        item({
          id: "1",
          title: "Read through",
          status: "ready",
          readingFraction: 1,
          progress: "finished",
        }),
        item({
          id: "2",
          title: "Video half",
          type: "video",
          status: "ready",
          readingFraction: 0.5,
        }),
      ],
      next: null,
    }));
    render(<Library api={fakeApi({ listItems })} me={me} view="reading" />);
    const [first, second] = (await screen.findAllByRole("listitem")) as HTMLElement[];
    expect(within(first as HTMLElement).getByText("Finished?")).toBeTruthy();
    expect(
      within(second as HTMLElement)
        .getByRole("progressbar")
        .getAttribute("aria-valuenow"),
    ).toBe("50");
  });

  it("draws a bar only for real progress, and one that agrees with Finished? (#364)", async () => {
    const bar = (row: HTMLElement) =>
      within(row).queryByRole("progressbar")?.getAttribute("aria-valuenow") ?? null;
    const listItems = vi.fn(async () => ({
      items: [
        // One glance at an item leaves a few per cent: not started.
        item({ id: "1", title: "Glanced at", status: "ready", readingFraction: 0.06 }),
        item({ id: "2", title: "Never opened", status: "ready", readingFraction: 0 }),
        item({ id: "3", title: "Started", status: "ready", readingFraction: 0.1 }),
        // The end was reached, and the owner scrolled back to a passage since.
        item({
          id: "4",
          title: "Read, then reopened",
          status: "ready",
          readingFraction: 0.14,
          progress: "finished",
        }),
        // Done says it: no bar and no question.
        item({
          id: "5",
          title: "Done with",
          status: "ready",
          shelf: "done",
          readingFraction: 1,
          progress: "finished",
        }),
      ],
      next: null,
    }));
    render(<Library api={fakeApi({ listItems })} me={me} view="all" />);
    const rows = (await screen.findAllByRole("listitem")) as HTMLElement[];
    expect(rows.map(bar)).toEqual([null, null, "10", "100", null]);
    expect(rows.map((row) => within(row).queryByText("Finished?") !== null)).toEqual([
      false,
      false,
      false,
      true,
      false,
    ]);
    // The bar ends the line of metadata, not a line of its own.
    const started = rows[2] as HTMLElement;
    expect(within(started).getByRole("progressbar").closest(".meta")).not.toBeNull();
  });
});

describe("Library errors", () => {
  const me = { id: "u", name: "David", admin: false };
  it("says so when a refresh fails while items are on screen", async () => {
    let calls = 0;
    const listItems = vi.fn(async () => {
      calls += 1;
      if (calls > 1) throw new Error("The server did not answer.");
      return { items: [item({ id: "1", title: "Kept", status: "ready" })], next: null };
    });
    render(
      <>
        <Library api={fakeApi({ listItems })} me={me} view="reading" />
        <Notices />
      </>,
    );
    await screen.findByRole("link", { name: "Kept" });
    await act(async () => libraryChanged());
    // In the notices' place, where it is seen however far the list is scrolled (#874).
    const notice = (await screen.findByText("The server did not answer.")).closest(".notices");
    expect(within(notice as HTMLElement).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Kept" })).toBeTruthy();
  });
});

describe("Home", () => {
  it("offers passkey sign-in when signed out, then shows the library", async () => {
    const api = fakeApi();
    render(<Home api={api} />);
    const button = await screen.findByRole("button", { name: "Sign in with a passkey" });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(api.signIn).toHaveBeenCalled();
    expect(await screen.findByRole("navigation", { name: "Reading views" })).toBeTruthy();
  });

  it("draws the Library at once inside the shell, which has asked for the account already (#382)", async () => {
    const api = fakeApi();
    const me = { id: "u", name: "David", admin: false };
    render(
      <Account.Provider value={me}>
        <Home api={api} />
      </Account.Provider>,
    );
    // No second question, and no bare skeleton before the tabs: they are there in the first draw.
    expect(screen.getByRole("navigation", { name: "Reading views" })).toBeTruthy();
    expect(api.me).not.toHaveBeenCalled();
    // This library holds nothing, so what arrives is the welcome (decision 848).
    await screen.findByRole("heading", { name: "Welcome to your library" });
    cleanup();
    // Signed out, the shell says so, and the card is drawn without asking either.
    render(
      <Account.Provider value={null}>
        <Home api={api} />
      </Account.Provider>,
    );
    expect(screen.getByRole("button", { name: "Sign in with a passkey" })).toBeTruthy();
    expect(api.me).not.toHaveBeenCalled();
  });

  it("shows why sign-in failed", async () => {
    const api = fakeApi({
      signIn: vi.fn(async () => Promise.reject(new Error("This passkey is not registered."))),
    });
    render(<Home api={api} />);
    const button = await screen.findByRole("button", { name: "Sign in with a passkey" });
    await act(async () => {
      fireEvent.click(button);
    });
    expect((await screen.findByRole("alert")).textContent).toBe("This passkey is not registered.");
  });
});

describe("invite links", () => {
  it("read the token from the fragment", () => {
    expect(inviteToken("#invite=abc_123")).toBe("abc_123");
    expect(inviteToken("")).toBeNull();
  });
});
