/** Feeds keeps its place while entries come, go and are stepped through (#902 to #913). */
import type { ConnectorInfo, Entry, EntryContent, Source } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { UNREAD } from "./events";
import { handleAppLinks } from "./links";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import {
  FIND_AFTER_MS,
  LOOK_MS,
  PeriodicalsPage,
  REFRESH_AFTER_MS,
  SETTLE_MS,
} from "./Periodicals";
import { readPlace } from "./periodicals-place";
import { emptyApi } from "./testing";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  cleanup();
  clearNotices();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const FEED: ConnectorInfo = {
  kind: "feed",
  label: "Feed",
  description: "A feed.",
  fields: [{ name: "address", label: "Feed or site address", type: "url", required: true }],
  listFormat: { name: "OPML", accept: ".opml" },
};

const source = (over: Partial<Source> = {}): Source => ({
  id: "s1",
  kind: "feed",
  address: "https://fieldnotes.example.org/feed/",
  title: "Field Notes",
  feedTitle: "Field Notes",
  folder: null,
  content: "auto",
  iconUrl: null,
  siteUrl: null,
  settings: {},
  status: "ok",
  error: null,
  lastCheckedAt: 1,
  nextCheckAt: 2,
  unreadCount: 2,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

/** Post 9 is above post 8. */
const post = (n: number, over: Partial<Entry> = {}): Entry => ({
  id: `e${n}`,
  sourceId: "s1",
  sourceTitle: "Field Notes",
  readAt: null,
  contentKind: "full",
  image: null,
  url: `https://fieldnotes.example.org/${n}`,
  title: `Post ${n}`,
  author: null,
  publishedAt: n,
  summary: null,
  state: "unread",
  itemId: null,
  expiresAt: 3,
  createdAt: n,
  updatedAt: n,
  sortAt: n,
  ...over,
});

const content = (id: string): EntryContent => ({
  entryId: id,
  origin: "feed",
  blocks: [{ type: "paragraph", content: [{ text: `The text of ${id}.` }] }],
  words: 6,
  feed: true,
  page: "possible",
  pageError: null,
  enclosures: [],
});

/** A server with sources and entries a test changes as it goes. */
function server(posts: Entry[], sources: Source[] = [source()]) {
  const held = { posts, sources };
  const over = {
    connectors: vi.fn(async () => ({ connectors: [FEED] })),
    sources: vi.fn(async () => ({
      sources: held.sources.map((s) => ({
        ...s,
        unreadCount: held.posts.filter((e) => e.sourceId === s.id && e.readAt === null).length,
      })),
    })),
    entries: vi.fn(async (query: { view?: string; source?: string; q?: string } = {}) => ({
      entries: held.posts.filter(
        (e) =>
          (query.view !== "unread" || e.readAt === null) &&
          (!query.source || e.sourceId === query.source) &&
          (e.title ?? "").toLowerCase().includes((query.q ?? "").toLowerCase()),
      ),
      next: null,
      asOf: 500,
    })),
    entry: vi.fn(async (id: string) => {
      const found = held.posts.find((e) => e.id === id);
      if (!found) throw new Error("not found");
      return found;
    }),
    entryContent: vi.fn(async (id: string) => content(id)),
    markEntryRead: vi.fn(async (id: string, read: boolean) => {
      held.posts = held.posts.map((e) =>
        e.id === id ? { ...e, readAt: read ? 99 : null, updatedAt: 99 } : e,
      );
      return held.posts.find((e) => e.id === id) as Entry;
    }),
    markAllRead: vi.fn(async ({ folder }: { folder?: string }) => {
      const inIt = new Set(
        held.sources.filter((s) => !folder || s.folder === folder).map((s) => s.id),
      );
      const ids = held.posts.filter((e) => !e.readAt && inIt.has(e.sourceId)).map((e) => e.id);
      await over.markTheseRead(ids, true);
      return { marked: ids.length, ids };
    }),
    markTheseRead: vi.fn(async (ids: string[], read: boolean) => {
      held.posts = held.posts.map((e) =>
        ids.includes(e.id) ? { ...e, readAt: read ? 99 : null, updatedAt: 100 } : e,
      );
      return { marked: ids.length };
    }),
    saveEntry: vi.fn(async (id: string) => {
      held.posts = held.posts.map((e) =>
        e.id === id ? { ...e, state: "saved" as const, itemId: "item7", readAt: 99 } : e,
      );
      return { entry: held.posts.find((e) => e.id === id) as Entry, itemId: "item7" };
    }),
    updateFolder: vi.fn(async (folder: string, name: string | null) => {
      held.sources = held.sources.map((s) => (s.folder === folder ? { ...s, folder: name } : s));
      return { sources: 1 };
    }),
    updateSource: vi.fn(async (id: string, update: { folder?: string | null }) => {
      held.sources = held.sources.map((s) =>
        s.id === id ? { ...s, folder: update.folder ?? null } : s,
      );
      return held.sources.find((s) => s.id === id) as Source;
    }),
    checkSources: vi.fn(async () => ({ sources: held.sources.map((s) => s.id) })),
    unsubscribe: vi.fn(async (id: string) => {
      held.sources = held.sources.filter((s) => s.id !== id);
      held.posts = held.posts.filter((e) => e.sourceId !== id);
    }),
  };
  return { held, calls: over, api: { ...emptyApi(), ...over } as Api };
}

const moves = vi.fn();
function Periodicals({ api, at = "/periodicals" }: { api: Api; at?: string }) {
  const [href, setHref] = useState(at);
  useEffect(
    () =>
      handleAppLinks({ navigate: async ({ href }) => setHref(href), preloadRoute: async () => {} }),
    [],
  );
  const url = new URL(href, "http://localhost");
  return (
    <>
      <output data-testid="address">{href}</output>
      <PeriodicalsPage
        api={api}
        place={readPlace(url.pathname, url.search)}
        navigate={(to, options) => {
          moves(to, options);
          setHref(to);
        }}
      />
      <Notices />
    </>
  );
}

const address = () => screen.getByTestId("address").textContent;
const key = (k: string, init: KeyboardEventInit = {}, on: Element = document.body) =>
  fireEvent.keyDown(on, { key: k, ...init });
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const rows = () => screen.getByRole("list", { name: "Entries" });
const titles = () => [...rows().querySelectorAll(".item-title")].map((a) => a.textContent);
const loaded = () => waitFor(() => expect(titles().length).toBeGreaterThan(0));
const title = (name: string) => screen.findByRole("heading", { level: 1, name });
const look = () => act(async () => void window.dispatchEvent(new Event("focus")));

/** One pane, as on a phone. */
function phone() {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("scrollTo", vi.fn());
}

describe("next and previous while the list changes (#902)", () => {
  it("steps from an entry that was read before the page was loaded again", async () => {
    const { api } = server([post(9), post(8, { readAt: 5 }), post(7)]);
    render(<Periodicals api={api} at="/periodicals/entries/e8?view=unread" />);
    await title("Post 8");
    await waitFor(() => expect(titles()).toHaveLength(3));
    key("j");
    expect(address()).toBe("/periodicals/entries/e7?view=unread");
    key("k");
    key("k");
    expect(address()).toBe("/periodicals/entries/e9?view=unread");
  });

  it("keeps what was read in the list when new entries are taken in", async () => {
    const { api, held } = server([post(8), post(7)]);
    render(<Periodicals api={api} />);
    await loaded();
    key("j");
    await title("Post 8");
    await pass(SETTLE_MS);
    await waitFor(() => expect(held.posts[0]?.readAt).toBe(99));
    held.posts = [post(9), ...held.posts];
    await pass(LOOK_MS);
    // Offered, not put in by itself: no row moves under the reader.
    expect(titles()).toEqual(["Post 8", "Unread: Post 7"]);
    fireEvent.click(await screen.findByRole("button", { name: "1 new entry" }));
    await waitFor(() => expect(titles()).toEqual(["Unread: Post 9", "Post 8", "Unread: Post 7"]));
    expect(screen.queryByRole("button", { name: "1 new entry" })).toBeNull();
    key("j");
    expect(address()).toBe("/periodicals/entries/e7?view=unread");
  });
});

describe("what is new shows by itself (#904)", () => {
  it("fills an empty list, and tells the sidebar its count", async () => {
    const counts = vi.fn();
    const heard = (event: Event) => counts((event as CustomEvent).detail);
    window.addEventListener(UNREAD, heard);
    const { api, held } = server([]);
    render(<Periodicals api={api} />);
    await screen.findByText(/You have read everything/);
    held.posts = [post(9)];
    await pass(LOOK_MS);
    await waitFor(() => expect(titles()).toEqual(["Unread: Post 9"]));
    expect(counts).toHaveBeenLastCalledWith(1);
    window.removeEventListener(UNREAD, heard);
  });

  it("looks when the window is looked at again, and not while it is hidden", async () => {
    const { api, calls } = server([post(9)]);
    render(<Periodicals api={api} />);
    await loaded();
    const before = calls.sources.mock.calls.length;
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await pass(LOOK_MS * 3);
    expect(calls.sources.mock.calls.length).toBe(before);
    hidden.mockReturnValue(false);
    await look();
    await look();
    expect(calls.sources.mock.calls.length).toBe(before + 1);
  });

  it("refreshes by a button with one request, and says what came", async () => {
    const { api, held, calls } = server([post(8)], [source(), source({ id: "s2", title: "B" })]);
    render(<Periodicals api={api} />);
    await loaded();
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "Check for new entries" });
    fireEvent.click(button);
    key("r");
    expect(button.disabled).toBe(true);
    held.posts = [post(9), ...held.posts];
    held.sources = held.sources.map((s) => ({ ...s, lastCheckedAt: 2 }));
    await pass(REFRESH_AFTER_MS);
    expect(await screen.findByText("1 new entry")).toBeTruthy();
    expect(titles()).toEqual(["Unread: Post 9", "Unread: Post 8"]);
    expect(calls.checkSources.mock.calls).toEqual([[{}]]);
    expect(button.disabled).toBe(false);
  });
});

describe("unsubscribing (#903, #905)", () => {
  it("leaves the source's own list and asks nothing of it again", async () => {
    const { api, calls } = server(
      [post(9), post(8, { sourceId: "s2" })],
      [source(), source({ id: "s2", title: "Other" })],
    );
    render(<Periodicals api={api} at="/periodicals/sources/s1" />);
    await loaded();
    fireEvent.click(await screen.findByRole("button", { name: "More for Field Notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(calls.unsubscribe).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "More for Field Notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe…" }));
    calls.entries.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    await waitFor(() => expect(address()).toBe("/periodicals?view=unread"));
    await waitFor(() => expect(titles()).toEqual(["Unread: Post 8"]));
    await pass(LOOK_MS);
    expect(calls.entries.mock.calls.filter(([q]) => q?.source === "s1")).toEqual([]);
    expect(screen.queryByText("Field Notes")).toBeNull();
  });
});

describe("a phone's list and entry (#906, #909)", () => {
  it("goes back to where the list was, with the focus on the row", async () => {
    phone();
    const { api } = server([post(9), post(8)]);
    render(<Periodicals api={api} />);
    await loaded();
    vi.stubGlobal("scrollY", 1200);
    fireEvent.click(within(rows()).getByRole("link", { name: /Post 8/ }));
    const heading = await title("Post 8");
    await waitFor(() => expect(document.activeElement).toBe(heading));
    fireEvent.click(screen.getByRole("link", { name: "Back to the list" }));
    expect(moves).toHaveBeenLastCalledWith("/periodicals?view=unread", { keepScroll: true });
    expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 1200 });
    expect(document.activeElement?.textContent).toContain("Post 8");
  });
});

describe("moving along the list at speed (#907, #913)", () => {
  it("asks only for the article it stops at, and marks only that one read", async () => {
    const { api, calls } = server([post(9), post(8), post(7)]);
    render(<Periodicals api={api} />);
    await loaded();
    const shelves = calls.sources.mock.calls.length;
    key("j");
    key("j");
    key("j", { repeat: true });
    await title("Post 7");
    await pass(SETTLE_MS);
    await waitFor(() => expect(calls.entryContent).toHaveBeenCalled());
    expect(calls.entryContent.mock.calls.map(([id]) => id)).toEqual(["e7"]);
    await waitFor(() => expect(calls.markEntryRead.mock.calls).toEqual([["e7", true]]));
    expect(calls.sources.mock.calls.length).toBe(shelves);
    expect(document.activeElement?.textContent).toContain("Post 7");
  });

  it("draws only the rows a step changes", async () => {
    let drawn = 0;
    const posts = Array.from({ length: 50 }, (_, i) =>
      Object.defineProperty(post(99 - i), "summary", {
        enumerable: true,
        get: () => {
          drawn++;
          return null;
        },
      }),
    );
    const { api } = server(posts);
    render(<Periodicals api={api} />);
    await loaded();
    await pass(10);
    drawn = 0;
    key("j");
    await title("Post 99");
    expect(drawn).toBeLessThan(10);
  });
});

describe("keys that belong to something else (#911)", () => {
  it("leaves the arrows to a player and to a selection", async () => {
    const { api } = server([post(9), post(8)]);
    render(<Periodicals api={api} />);
    await loaded();
    const player = document.body.appendChild(document.createElement("audio"));
    key("ArrowDown", {}, player);
    key("ArrowDown", { shiftKey: true });
    player.remove();
    expect(address()).toBe("/periodicals");
    key("ArrowDown");
    expect(address()).toBe("/periodicals/entries/e9?view=unread");
  });
});

describe("the sources (#908, #912, #953)", () => {
  it("lists them by name, folders too", async () => {
    const { api } = server(
      [post(9)],
      [
        source({ id: "a", title: "zebra" }),
        source({ id: "b", title: "Éclair" }),
        source({ id: "c", title: "apple 10" }),
        source({ id: "d", title: "Apple 9" }),
      ],
    );
    render(<Periodicals api={api} />);
    await loaded();
    const list = screen.getByRole("list", { name: "Subscriptions" });
    await waitFor(() =>
      expect([...list.querySelectorAll(".source-name")].map((n) => n.textContent)).toEqual([
        "All entries",
        "Apple 9",
        "apple 10",
        "Éclair",
        "zebra",
      ]),
    );
  });

  it("says an import is being done until its report is there", async () => {
    let finish: (report: { sources: [] }) => void = () => {};
    const { api } = server([post(9)]);
    const importSources = vi.fn(() => new Promise<{ sources: [] }>((done) => (finish = done)));
    const { container } = render(<Periodicals api={{ ...api, importSources }} />);
    await loaded();
    const input = container.querySelector<HTMLInputElement>("input[type=file]");
    if (!input) throw new Error("no file field");
    const file = new File(["<opml/>"], "feeds.opml");
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.change(input, { target: { files: [file] } });
    expect((await screen.findByRole("dialog", { name: "Import" })).textContent).toContain(
      "Importing…",
    );
    await act(async () => finish({ sources: [] }));
    expect(screen.getByRole("dialog", { name: "Import" }).textContent).toContain("0 of 0");
    expect(importSources).toHaveBeenCalledTimes(1);
  });

  it("says in Subscribe alone that the kinds of source could not be read", async () => {
    const { api } = server([post(9)]);
    const connectors = vi
      .fn()
      .mockRejectedValueOnce(new Error("Not now"))
      .mockRejectedValueOnce(new Error("Not now"))
      .mockResolvedValue({ connectors: [FEED] });
    render(<Periodicals api={{ ...api, connectors }} />);
    await loaded();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Subscribe…" }));
    const dialog = screen.getByRole("dialog");
    await within(dialog).findByText("Not now");
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await within(dialog).findByLabelText("Feed or site address");
  });
});

/** Opens a menu by what it is of, and presses one of its lines. */
async function choose(of: string, line: string) {
  fireEvent.click(await screen.findByRole("button", { name: `More for ${of}` }));
  const menu = document.querySelector<HTMLElement>(".menu-items");
  if (!menu) throw new Error("no menu is open");
  fireEvent.click(within(menu).getByRole("button", { name: line }));
}
const undo = async () => fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

describe("a row's menu (#910)", () => {
  it("marks and saves without opening, and the counts follow", async () => {
    const { api, calls } = server([post(9), post(8)]);
    render(<Periodicals api={api} />);
    await loaded();
    await choose("Post 9", "Mark as read");
    await waitFor(() => expect(titles()).toEqual(["Post 9", "Unread: Post 8"]));
    const all = within(screen.getByRole("list", { name: "Subscriptions" }));
    await waitFor(() => expect(all.getAllByText("1")).toHaveLength(2));
    await choose("Post 8", "Save");
    const link = await screen.findByRole("link", { name: "Open" });
    expect(link.getAttribute("href")).toBe("/items/item7");
    expect(titles()).toEqual(["Post 9", "Post 8"]);
    expect(address()).toBe("/periodicals");
    expect(calls.entryContent).not.toHaveBeenCalled();
  });

  it("marks exactly the rows under it as read, and Undo brings them back", async () => {
    const { api, calls } = server([post(9), post(8), post(7, { readAt: 5 }), post(6)]);
    render(<Periodicals api={api} at="/periodicals?view=all" />);
    await loaded();
    await choose("Post 9", "Mark older as read");
    await screen.findByText("2 entries marked as read");
    expect(calls.markTheseRead.mock.calls).toEqual([[["e8", "e6"], true]]);
    expect(titles()).toEqual(["Unread: Post 9", "Post 8", "Post 7", "Post 6"]);
    await undo();
    await waitFor(() =>
      expect(titles()).toEqual(["Unread: Post 9", "Unread: Post 8", "Post 7", "Unread: Post 6"]),
    );
  });

  it("marks all as read at once, with Undo", async () => {
    const { api } = server([post(9), post(8)]);
    render(<Periodicals api={api} />);
    await loaded();
    fireEvent.click(await screen.findByRole("button", { name: "Mark all as read" }));
    await waitFor(() => expect(titles()).toEqual(["Post 9", "Post 8"]));
    expect(screen.queryByRole("dialog")).toBeNull();
    await undo();
    await waitFor(() => expect(titles()).toEqual(["Unread: Post 9", "Unread: Post 8"]));
  });
});

describe("a folder's menu (#914)", () => {
  const two = () =>
    server(
      [post(9), post(8, { sourceId: "s2" })],
      [source({ folder: "Blogs" }), source({ id: "s2", title: "Other", folder: "News" })],
    );

  it("renames the folder in one request, and its list keeps showing", async () => {
    const { api, calls } = two();
    render(<Periodicals api={api} at="/periodicals/folders/Blogs?view=all" />);
    await loaded();
    await choose("Blogs", "Rename…");
    const dialog = screen.getByRole("dialog", { name: "Rename Blogs" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: " Good  blogs" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await screen.findByRole("list", { name: "Good blogs" });
    expect(calls.updateFolder.mock.calls).toEqual([["Blogs", "Good blogs"]]);
    expect(address()).toBe("/periodicals/folders/Good%20blogs?view=all");
  });

  it("takes it apart, with Undo, and marks only its own entries", async () => {
    const { api, calls } = two();
    render(<Periodicals api={api} at="/periodicals?view=all" />);
    await loaded();
    await choose("Blogs", "Mark all as read");
    await waitFor(() => expect(titles()).toEqual(["Post 9", "Unread: Post 8"]));
    expect(calls.markAllRead).toHaveBeenCalledWith({ before: 500, folder: "Blogs" });
    clearNotices();
    await choose("Blogs", "Take apart");
    await screen.findByText("Blogs was taken apart");
    await waitFor(() => expect(screen.queryByRole("list", { name: "Blogs" })).toBeNull());
    await undo();
    await screen.findByRole("list", { name: "Blogs" });
  });
});

describe("Subscribe (#915)", () => {
  const FINDS = { ...FEED, finds: "feeds" as const };
  const subscribeTo = async (address: string) => {
    fireEvent.click(await screen.findByRole("button", { name: "Subscribe…" }));
    const field = await screen.findByLabelText<HTMLInputElement>("Feed or site address");
    fireEvent.change(field, { target: { value: address } });
    fireEvent.click(screen.getByRole("button", { name: /^(Find feeds|Subscribe)$/ }));
    return field;
  };
  const found = (over: object) => ({
    settings: { address: "https://new.example/feed" },
    title: "New one",
    detail: "RSS",
    latest: [],
    self: false,
    sourceId: null,
    ...over,
  });

  it("says when it is followed already, and shows it", async () => {
    const { api } = server([post(9)]);
    const subscribe = vi.fn();
    const discoverSources = async () => ({
      problem: null,
      sources: [found({ self: true, sourceId: "s1" })],
    });
    const connectors = async () => ({ connectors: [FINDS] });
    render(<Periodicals api={{ ...api, connectors, subscribe, discoverSources }} />);
    await loaded();
    const field = await subscribeTo("fieldnotes.example.org/feed");
    expect(field.getAttribute("autocapitalize")).toBe("none");
    expect(field.getAttribute("autocorrect")).toBe("off");
    await screen.findByText("You already follow this: Field Notes.");
    expect(subscribe).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Show it" }));
    expect(address()).toBe("/periodicals/sources/s1?view=unread");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says so too where the connector cannot look first", async () => {
    const { api } = server([post(9)]);
    render(<Periodicals api={{ ...api, subscribe: async () => source() }} />);
    await loaded();
    await subscribeTo("fieldnotes.example.org/feed");
    await screen.findByText("You already follow this: Field Notes.");
  });

  it("puts a new source in the folder chosen, and ends at its list", async () => {
    const { api, held, calls } = server([post(9)], [source({ folder: "Blogs" })]);
    const fresh = source({ id: "s9", title: "New one", status: "pending" });
    const subscribe = vi.fn(async () => {
      held.sources = [...held.sources, fresh];
      return fresh;
    });
    const discoverSources = async () => ({ problem: null, sources: [found({})] });
    const connectors = async () => ({ connectors: [FINDS] });
    render(<Periodicals api={{ ...api, connectors, subscribe, discoverSources }} />);
    await loaded();
    await subscribeTo("new.example");
    fireEvent.change(await screen.findByLabelText(/^Folder/), { target: { value: "Blogs" } });
    fireEvent.click(screen.getByRole("button", { name: "Subscribe" }));
    await waitFor(() => expect(address()).toBe("/periodicals/sources/s9?view=unread"));
    expect(calls.updateSource).toHaveBeenCalledWith("s9", { folder: "Blogs" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("finding in a list (#916)", () => {
  it("narrows the list, keeps the words in the address, and brings the list back in its place", async () => {
    const { api, calls } = server([post(9), post(8, { title: "On harbours" }), post(7)]);
    render(<Periodicals api={api} at="/periodicals?view=unread" />);
    await loaded();
    fireEvent.click(await screen.findByRole("button", { name: "Find in All entries" }));
    const field = screen.getByRole("searchbox", { name: "Find in All entries" });
    fireEvent.change(field, { target: { value: "harb" } });
    fireEvent.change(field, { target: { value: "harbour " } });
    await pass(FIND_AFTER_MS);
    await waitFor(() => expect(titles()).toEqual(["Unread: On harbours"]));
    expect(address()).toBe("/periodicals?view=unread&q=harbour");
    expect(calls.entries.mock.calls.filter(([q]) => q?.q)).toEqual([
      [{ view: "unread", q: "harbour" }],
    ]);
    expect(moves).toHaveBeenLastCalledWith(expect.any(String), { keepScroll: true, replace: true });
    expect(screen.queryByRole("button", { name: "Mark all as read" })).toBeNull();
    await choose("On harbours", "Mark as read");
    await waitFor(() => expect(titles()).toEqual(["On harbours"]));
    fireEvent.keyDown(field, { key: "Escape" });
    // All of it at once, the row that was read meanwhile with it, before the API answers again.
    expect(titles()).toEqual(["Unread: Post 9", "On harbours", "Unread: Post 7"]);
    expect(address()).toBe("/periodicals?view=unread");
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("opens on the words of its address, and says when nothing holds them", async () => {
    const { api } = server([post(9)]);
    render(<Periodicals api={api} at="/periodicals?view=all&q=zeppelin" />);
    await screen.findByText(/Nothing here holds “zeppelin”/);
    expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("zeppelin");
  });
});
