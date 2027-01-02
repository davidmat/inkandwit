import type { ConnectorInfo, Entry, EntryContent, Source } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type Api, ApiError } from "./api";
import { handleAppLinks } from "./links";
import { PeriodicalsPage, panesFor, REFRESH_AFTER_MS } from "./Periodicals";
import { firstOrigin } from "./PeriodicalsArticle";
import { placeHref, readPlace } from "./periodicals-place";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Gives the page a width to measure, as a browser would: jsdom lays nothing out, so without this
 * the page shows its three panes.
 */
function pageWidth(width: number) {
  let now = width;
  const watching = new Set<() => void>();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => now);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      changed: () => void;
      constructor(changed: () => void) {
        this.changed = changed;
      }
      observe() {
        watching.add(this.changed);
      }
      disconnect() {
        watching.delete(this.changed);
      }
    },
  );
  /** The page gets another width, as when the window is resized. */
  return (to: number) => {
    now = to;
    for (const changed of watching) changed();
  };
}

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

const entry = (over: Partial<Entry> = {}): Entry => ({
  id: "e1",
  sourceId: "s1",
  sourceTitle: "Field Notes",
  readAt: null,
  contentKind: "full",
  image: null,
  url: "https://fieldnotes.example.org/a",
  title: "Why queues beat cron jobs",
  author: "Ana Lima",
  publishedAt: Date.UTC(2026, 11, 4),
  summary: "A queue lets each piece fail on its own.",
  state: "unread",
  itemId: null,
  expiresAt: 3,
  createdAt: 10,
  updatedAt: 10,
  ...over,
});

const paragraph = (text: string) => ({ type: "paragraph" as const, content: [{ text }] });

const content = (over: Partial<EntryContent> = {}): EntryContent => ({
  entryId: "e1",
  origin: "feed",
  blocks: [paragraph("The whole article, from the feed.")],
  words: 6,
  feed: true,
  page: "possible",
  pageError: null,
  enclosures: [],
  ...over,
});

function api(over: Partial<Api>): Api {
  return {
    ...emptyApi(),
    connectors: async () => ({ connectors: [FEED] }),
    sources: async () => ({ sources: [source()] }),
    entries: async () => ({
      entries: [entry(), entry({ id: "e2", title: "Second post", createdAt: 9 })],
      next: null,
      asOf: 500,
    }),
    entryContent: async (id) => content({ entryId: id }),
    markEntryRead: async (id, read) =>
      entry({ id, readAt: read ? 99 : null, ...(id === "e2" ? { title: "Second post" } : {}) }),
    ...over,
  };
}

/** The page at an address, following its own links as the router would. */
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
      <PeriodicalsPage api={api} place={readPlace(url.pathname, url.search)} navigate={setHref} />
    </>
  );
}

const address = () => screen.getByTestId("address").textContent;
const key = (k: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.body, { key: k, ...init });

describe("Feeds, the feed reader: places", () => {
  it("reads and writes the address of a list, a folder, a source and an open entry", () => {
    expect(readPlace("/periodicals", "")).toEqual({
      source: null,
      folder: null,
      view: "unread",
      entry: null,
    });
    expect(readPlace("/periodicals/folders/Dev%20tools", "?view=all").folder).toBe("Dev tools");
    const open = readPlace("/periodicals/entries/e1", "?view=saved&source=s1");
    expect(open).toEqual({ source: "s1", folder: null, view: "saved", entry: "e1" });
    expect(placeHref(open)).toBe("/periodicals/entries/e1?source=s1&view=saved");
    expect(placeHref({ ...open, entry: null })).toBe("/periodicals/sources/s1?view=saved");
    expect(placeHref({ source: null, folder: "A/B", view: "all", entry: null })).toBe(
      "/periodicals/folders/A%2FB?view=all",
    );
    // An unknown view falls back to the remembered one.
    expect(readPlace("/periodicals", "?view=starred", "all").view).toBe("all");
  });

  it("opens an entry as its page when the source or the rule says so", () => {
    expect(firstOrigin("auto", "full")).toBe("feed");
    expect(firstOrigin("auto", "excerpt")).toBe("page");
    expect(firstOrigin("auto", "none")).toBe("page");
    expect(firstOrigin("feed", "none")).toBe("feed");
    expect(firstOrigin("page", "full")).toBe("page");
  });
});

describe("Feeds, the feed reader", () => {
  it("lists Unread by default and remembers the view chosen", async () => {
    const entries = vi.fn(async () => ({ entries: [entry()], next: null }));
    const { unmount } = render(<Periodicals api={api({ entries })} />);
    await screen.findByRole("list", { name: "Entries" });
    expect(entries).toHaveBeenCalledWith({ view: "unread" });
    const views = screen.getByRole("navigation", { name: "Entry views" });
    expect(
      within(views)
        .getByRole("link", { name: /Unread/ })
        .getAttribute("aria-current"),
    ).toBe("page");
    fireEvent.click(within(views).getByRole("link", { name: "All" }));
    await waitFor(() => expect(entries).toHaveBeenLastCalledWith({ view: "all" }));
    unmount();
    // The last view chosen is the default next time.
    expect(
      readPlace("/periodicals", "", localStorage.getItem("periodicals.view") as "all").view,
    ).toBe("all");
  });

  it("says when everything is read, with a way to All", async () => {
    render(<Periodicals api={api({ entries: async () => ({ entries: [], next: null }) })} />);
    expect(await screen.findByText(/You have read everything/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Show all entries" }).getAttribute("href")).toBe(
      "/periodicals?view=all",
    );
  });

  it("says that a new subscription is being read, not that everything was", async () => {
    render(
      <Periodicals
        api={api({
          sources: async () => ({ sources: [source({ status: "pending", unreadCount: 0 })] }),
          entries: async () => ({ entries: [], next: null }),
        })}
      />,
    );
    expect(await screen.findByText(/A new subscription is being read/)).toBeTruthy();
    expect(screen.queryByText(/You have read everything/)).toBeNull();
  });

  it("opens an entry in the reader, marks it read and keeps the row in the Unread list", async () => {
    const markEntryRead = vi.fn(async (id: string, read: boolean) =>
      entry({ id, readAt: read ? 99 : null }),
    );
    render(<Periodicals api={api({ markEntryRead })} />);
    const list = await screen.findByRole("list", { name: "Entries" });
    expect(within(list).getAllByText("Unread:")).toHaveLength(2);
    fireEvent.click(within(list).getByRole("link", { name: /Why queues beat cron jobs/ }));
    expect(address()).toBe("/periodicals/entries/e1?view=unread");
    const reader = await screen.findByTestId("reader");
    await waitFor(() => expect(reader.textContent).toContain("The whole article, from the feed."));
    await waitFor(() => expect(markEntryRead).toHaveBeenCalledWith("e1", true));
    // The row stays, now read; the count follows.
    await waitFor(() => expect(within(list).getAllByText("Unread:")).toHaveLength(1));
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    const sources = screen.getByRole("list", { name: "Subscriptions" });
    expect(within(sources).getByRole("link", { name: /Field Notes/ }).textContent).toContain(
      "1 unread",
    );
    // The title links to the original; the article names its source and author.
    const article = screen.getByRole("article", { name: "Entry" });
    expect(
      within(article).getByRole("heading", { level: 1 }).querySelector("a")?.getAttribute("href"),
    ).toBe("https://fieldnotes.example.org/a");
    expect(within(article).getByText(/Ana Lima/)).toBeTruthy();
    // The day it was published dates the article: with its year, while its row says its age.
    expect(article.querySelector(".meta-line time")?.textContent).toMatch(/^Dec \d, 2026$/);
    // Mark as unread keeps it unread until it is opened again.
    fireEvent.click(within(article).getByRole("button", { name: "Mark as unread" }));
    await waitFor(() => expect(markEntryRead).toHaveBeenLastCalledWith("e1", false));
    await waitFor(() => expect(within(list).getAllByText("Unread:")).toHaveLength(2));
    expect(markEntryRead).toHaveBeenCalledTimes(2);
  });

  it("shows the feed's version of an excerpt while its page is read, then the page", async () => {
    let finishPage: (c: EntryContent) => void = () => {};
    const entryContent = vi.fn((_id: string, origin?: string) =>
      origin === "feed"
        ? Promise.resolve(content({ blocks: [paragraph("Only the opening.")], page: "possible" }))
        : new Promise<EntryContent>((resolve) => {
            finishPage = resolve;
          }),
    );
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          entries: async () => ({
            entries: [entry({ contentKind: "excerpt", readAt: 5 })],
            next: null,
          }),
          entryContent,
        })}
      />,
    );
    const reader = await screen.findByTestId("reader");
    await waitFor(() => expect(reader.textContent).toContain("Only the opening."));
    expect(screen.getByText("Reading the full page…")).toBeTruthy();
    expect(entryContent).toHaveBeenCalledWith("e1", "auto");
    await act(async () =>
      finishPage(
        content({
          origin: "page",
          blocks: [paragraph("The whole piece, from its page.")],
          page: "ready",
        }),
      ),
    );
    await waitFor(() => expect(reader.textContent).toContain("The whole piece, from its page."));
    expect(screen.queryByText("Reading the full page…")).toBeNull();
    const version = screen.getByRole("group", { name: "Version" });
    expect(
      within(version).getByRole("button", { name: "Full page" }).getAttribute("aria-pressed"),
    ).toBe("true");
    // The toggle shows the feed's version again, and back, from what was fetched: no request.
    expect(entryContent).toHaveBeenCalledTimes(2);
    fireEvent.click(within(version).getByRole("button", { name: "Feed" }));
    await waitFor(() => expect(reader.textContent).toContain("Only the opening."));
    fireEvent.click(within(version).getByRole("button", { name: "Full page" }));
    await waitFor(() => expect(reader.textContent).toContain("The whole piece, from its page."));
    expect(entryContent).toHaveBeenCalledTimes(2);
  });

  it("ignores a page that answers after the next entry opened (PR 158 review)", async () => {
    let finishPage: (c: EntryContent) => void = () => {};
    const entryContent = vi.fn((id: string, origin?: string) =>
      id === "e1" && origin === "page"
        ? new Promise<EntryContent>((resolve) => {
            finishPage = resolve;
          })
        : Promise.resolve(
            content({ entryId: id, blocks: [paragraph(`The feed's text of ${id}.`)] }),
          ),
    );
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          entries: async () => ({
            entries: [
              entry({ readAt: 5 }),
              entry({ id: "e2", title: "The second one", readAt: 5 }),
            ],
            next: null,
          }),
          entryContent,
        })}
      />,
    );
    const reader = await screen.findByTestId("reader");
    await waitFor(() => expect(reader.textContent).toContain("The feed's text of e1."));
    const version = screen.getByRole("group", { name: "Version" });
    fireEvent.click(within(version).getByRole("button", { name: "Full page" }));
    await waitFor(() => expect(entryContent).toHaveBeenLastCalledWith("e1", "page"));
    key("j");
    await waitFor(() => expect(address()).toBe("/periodicals/entries/e2?view=all"));
    await waitFor(() =>
      expect(screen.getByTestId("reader").textContent).toContain("The feed's text of e2."),
    );
    await act(async () =>
      finishPage(content({ origin: "page", blocks: [paragraph("The page of e1.")] })),
    );
    expect(screen.getByTestId("reader").textContent).toContain("The feed's text of e2.");
    expect(screen.queryByText("Reading the full page…")).toBeNull();
  });

  it("shows the page when the feed's version of it fails (PR 158 review)", async () => {
    const entryContent = vi.fn((_id: string, origin?: string) =>
      origin === "feed"
        ? Promise.reject(new ApiError(422, "This entry has no text in its feed"))
        : Promise.resolve(
            content({ origin: "page", blocks: [paragraph("The page, read.")], page: "ready" }),
          ),
    );
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          sources: async () => ({ sources: [source({ content: "page" })] }),
          entries: async () => ({ entries: [entry({ readAt: 5 })], next: null }),
          entryContent,
        })}
      />,
    );
    const reader = await screen.findByTestId("reader");
    await waitFor(() => expect(reader.textContent).toContain("The page, read."));
    expect(entryContent).toHaveBeenCalledWith("e1", "feed");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("fetches an entry that is not in the list once, also after marking it read (PR 158 review)", async () => {
    const one = vi.fn(async () => entry({ id: "e9", title: "From another page" }));
    const entryContent = vi.fn(async (id: string) => content({ entryId: id }));
    const markEntryRead = vi.fn(async () => entry({ id: "e9", readAt: 50 }));
    render(
      <Periodicals
        at="/periodicals/entries/e9?view=all"
        api={api({ entry: one, entryContent, markEntryRead })}
      />,
    );
    await waitFor(() => expect(markEntryRead).toHaveBeenCalledWith("e9", true));
    const reader = await screen.findByTestId("reader");
    await waitFor(() => expect(reader.textContent).toContain("The whole article, from the feed."));
    // Mark as unread changes the list again.
    fireEvent.click(screen.getByRole("button", { name: "Mark as unread" }));
    await waitFor(() => expect(markEntryRead).toHaveBeenCalledTimes(2));
    expect(one).toHaveBeenCalledTimes(1);
    expect(entryContent).toHaveBeenCalledTimes(1);
  });

  it("drops a list's entries that answer after the owner moved to another list (PR 158 review)", async () => {
    let finishFirst: (page: { entries: Entry[]; next: null }) => void = () => {};
    const entries = vi.fn((query: { source?: string }) =>
      query.source === "s1"
        ? new Promise<{ entries: Entry[]; next: null }>((resolve) => {
            finishFirst = resolve;
          })
        : Promise.resolve({
            entries: [entry({ id: "e2", sourceId: "s2", title: "From the other source" })],
            next: null,
          }),
    );
    render(
      <Periodicals
        at="/periodicals/sources/s1?view=all"
        api={api({
          sources: async () => ({
            sources: [source(), source({ id: "s2", title: "Other" })],
          }),
          entries,
        })}
      />,
    );
    fireEvent.click(await screen.findByRole("link", { name: /^Other/ }));
    const list = await screen.findByRole("list", { name: "Entries" });
    await waitFor(() => expect(list.textContent).toContain("From the other source"));
    await act(async () => finishFirst({ entries: [entry({ title: "Too late" })], next: null }));
    const shown = screen.getByRole("list", { name: "Entries" });
    expect(shown.textContent).toContain("From the other source");
    expect(shown.textContent).not.toContain("Too late");
  });

  it("says an entry it cannot find is gone, with a way back to the list (PR 158 review)", async () => {
    render(
      <Periodicals
        at="/periodicals/entries/missing?view=all"
        api={api({
          entry: async () => {
            throw new ApiError(404, "not found");
          },
        })}
      />,
    );
    const article = await screen.findByRole("article", { name: "Entry" });
    // Nothing went wrong: said calmly, as a thing that is not here (decision 906).
    const gone = await within(article).findByText(/This entry is not in Feeds/);
    expect(gone.getAttribute("role")).toBe("status");
    expect(gone.closest(".failure")?.className).toBe("failure calm");
    expect(within(article).queryByRole("alert")).toBeNull();
    expect(within(article).queryByText("Loading the entry…")).toBeNull();
    // The note's own link, after the toolbar's back arrow (shown on a phone).
    const back = within(article).getAllByRole("link", { name: "Back to the list" }).at(-1);
    if (!back) throw new Error("no link back");
    fireEvent.click(back);
    await waitFor(() => expect(address()).toBe("/periodicals?view=all"));
  });

  it("offers Try again when an entry cannot be fetched (PR 158 review)", async () => {
    const one = vi
      .fn()
      .mockRejectedValueOnce(new Error("The network is down"))
      .mockResolvedValue(entry({ id: "e9", title: "Back again" }));
    render(<Periodicals at="/periodicals/entries/e9?view=all" api={api({ entry: one })} />);
    const article = await screen.findByRole("article", { name: "Entry" });
    expect((await within(article).findByRole("alert")).textContent).toBe("The network is down");
    fireEvent.click(within(article).getByRole("button", { name: "Try again" }));
    await within(article).findByRole("heading", { name: "Back again" });
    expect(one).toHaveBeenCalledTimes(2);
  });

  it("waits for the source's setting before it loads, so a feed-only source never reads its page (PR 158 review)", async () => {
    let answerSources: (answer: { sources: Source[] }) => void = () => {};
    const entryContent = vi.fn(async (id: string) => content({ entryId: id }));
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          sources: () =>
            new Promise((resolve) => {
              answerSources = resolve;
            }),
          entries: async () => ({
            entries: [entry({ contentKind: "excerpt", readAt: 5 })],
            next: null,
          }),
          entryContent,
        })}
      />,
    );
    await screen.findByRole("heading", { name: "Why queues beat cron jobs" });
    expect(entryContent).not.toHaveBeenCalled();
    await act(async () => answerSources({ sources: [source({ content: "feed" })] }));
    const reader = await screen.findByTestId("reader");
    await waitFor(() => expect(reader.textContent).toContain("The whole article, from the feed."));
    expect(entryContent).toHaveBeenCalledTimes(1);
    expect(entryContent).toHaveBeenCalledWith("e1", "auto");
  });

  it("opens an entry by its address when the list fails to load (PR 158 review)", async () => {
    const one = vi.fn(async () => entry({ id: "e9", title: "Opened alone" }));
    render(
      <Periodicals
        at="/periodicals/entries/e9?view=all"
        api={api({
          entries: async () => {
            throw new Error("The list is unavailable");
          },
          entry: one,
        })}
      />,
    );
    const article = await screen.findByRole("article", { name: "Entry" });
    await within(article).findByRole("heading", { name: "Opened alone" });
    expect(one).toHaveBeenCalledWith("e9");
  });

  it("asks once for the next page, however often it is asked for (PR 158 review)", async () => {
    let finishMore: (page: { entries: Entry[]; next: null }) => void = () => {};
    const entries = vi.fn((query: { before?: string }) =>
      query.before
        ? new Promise<{ entries: Entry[]; next: null }>((resolve) => {
            finishMore = resolve;
          })
        : Promise.resolve({ entries: [entry()], next: "cursor-2" as string | null }),
    );
    render(<Periodicals at="/periodicals?view=all" api={api({ entries } as Partial<Api>)} />);
    const list = await screen.findByRole("list", { name: "Entries" });
    await within(list).findByText("Why queues beat cron jobs");
    const more = await screen.findByRole("button", { name: /More entries/ });
    fireEvent.click(more);
    fireEvent.click(more);
    await act(async () =>
      finishMore({ entries: [entry({ id: "e2", title: "Second post" })], next: null }),
    );
    await within(list).findByText("Second post");
    expect(entries.mock.calls.filter(([q]) => q.before === "cursor-2")).toHaveLength(1);
    expect(within(list).getAllByText("Second post")).toHaveLength(1);
  });

  it("drops a next page asked for before the list was refreshed (#275)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let finishMore: (page: { entries: Entry[]; next: null }) => void = () => {};
      let loaded = 0;
      const entries = vi.fn((query: { before?: string }) => {
        if (query.before)
          return new Promise<{ entries: Entry[]; next: string | null }>((resolve) => {
            finishMore = resolve;
          });
        loaded++;
        return Promise.resolve(
          loaded === 1
            ? { entries: [entry()], next: "cursor-2" as string | null }
            : { entries: [entry({ id: "e3", title: "Fresh post" })], next: null },
        );
      });
      render(
        <Periodicals
          at="/periodicals?view=all"
          api={api({ entries, checkSources: async () => ({ sources: ["s1"] }) } as Partial<Api>)}
        />,
      );
      const list = await screen.findByRole("list", { name: "Entries" });
      await within(list).findByText("Why queues beat cron jobs");
      fireEvent.click(await screen.findByRole("button", { name: /More entries/ }));
      await waitFor(() => expect(entries.mock.calls.some(([q]) => q.before)).toBe(true));
      // Refreshed (r) while the next page is out: the fresh list replaces the old one.
      key("r");
      await act(async () => {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(REFRESH_AFTER_MS);
      });
      await waitFor(async () => {
        await act(() => vi.advanceTimersByTimeAsync(100));
        expect(screen.getByRole("list", { name: "Entries" }).textContent).toContain("Fresh post");
      });
      // The old list's next page answers late: it is not added to the fresh one.
      await act(async () =>
        finishMore({ entries: [entry({ id: "e2", title: "Stale page" })], next: null }),
      );
      const shown = screen.getByRole("list", { name: "Entries" });
      expect(shown.textContent).toContain("Fresh post");
      expect(shown.textContent).not.toContain("Stale page");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the feed's version with the reason when the page cannot be read", async () => {
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          entries: async () => ({
            entries: [entry({ contentKind: "excerpt", readAt: 5 })],
            next: null,
          }),
          entryContent: async (_id, origin) =>
            content({
              blocks: [paragraph("Only the opening.")],
              page: origin === "feed" ? "possible" : "failed",
              pageError: origin === "feed" ? null : "The page answered 503",
            }),
        })}
      />,
    );
    const note = await screen.findByText("The full page could not be read.");
    const box = note.closest(".feed-note") as HTMLElement;
    expect(box.textContent).toContain("The page answered 503");
    expect(within(box).getByRole("link", { name: "Open original" }).getAttribute("href")).toBe(
      "https://fieldnotes.example.org/a",
    );
  });

  it("says when the open entry has expired", async () => {
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          entries: async () => ({ entries: [entry({ readAt: 5 })], next: null }),
          entryContent: async () => {
            throw new ApiError(410, "this entry has expired");
          },
        })}
      />,
    );
    const said = await screen.findByText("This entry has expired.");
    // An entry leaves after its 30 days: no fault, so no red and no alarm (decision 909).
    const box = said.closest(".failure") as HTMLElement;
    expect(box.className).toBe("failure calm");
    expect(box.getAttribute("role")).toBe("status");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("plays a video entry, audio enclosures, and lists other files", async () => {
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          entries: async () => ({
            entries: [entry({ url: "https://www.youtube.com/watch?v=abc123", readAt: 5 })],
            next: null,
          }),
          entryContent: async () =>
            content({
              enclosures: [
                {
                  url: "https://www.youtube.com/v/abc123",
                  type: "application/x-shockwave-flash",
                  length: null,
                },
                { url: "https://cdn.example.org/show-12.mp3", type: "audio/mpeg", length: 1000 },
                {
                  url: "https://cdn.example.org/slides.pdf",
                  type: "application/pdf",
                  length: null,
                },
              ],
            }),
        })}
      />,
    );
    const player = await screen.findByTitle("Video player");
    expect(player.getAttribute("src")).toContain("youtube-nocookie.com/embed/abc123");
    await waitFor(() =>
      expect(document.querySelector("audio")?.getAttribute("src")).toBe(
        "https://cdn.example.org/show-12.mp3",
      ),
    );
    const files = screen.getByRole("list", { name: "Attachments" });
    expect(
      within(files)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["slides.pdf"]);
  });

  it("draws the videos, recordings and embeds of an entry's text, and not again what plays above it", async () => {
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          entries: async () => ({ entries: [entry({ readAt: 5 })], next: null }),
          entryContent: async () =>
            content({
              blocks: [
                { type: "paragraph", content: [{ text: "The words." }] },
                // WordPress writes the enclosure into the text too, with a query of its own.
                { type: "audio", src: "https://cdn.example.org/show-12.mp3?_=1" },
                { type: "video", src: "https://cdn.example.org/clip.mp4" },
                { type: "video", src: "https://www.youtube.com/watch?v=q1Talk" },
                { type: "audio", src: "https://cdn.example.org/other.mp3", title: "A bonus" },
                { type: "embed", url: "https://codepen.io/a/embed/b", title: "A pen" },
              ],
              enclosures: [
                { url: "https://cdn.example.org/show-12.mp3", type: "audio/mpeg", length: 1000 },
              ],
            }),
        })}
      />,
    );
    const text = await screen.findByTestId("reader");
    await within(text).findByText("The words.");
    expect(text.querySelector("video")?.getAttribute("src")).toBe(
      "https://cdn.example.org/clip.mp4",
    );
    expect([...text.querySelectorAll("audio")].map((a) => a.getAttribute("src"))).toEqual([
      "https://cdn.example.org/other.mp3",
    ]);
    expect(within(text).getByRole("button", { name: "Play on YouTube" })).toBeTruthy();
    expect(text.querySelector("iframe")).toBeNull();
    // An entry is not an item: no transcript, and none is offered (docs/mixed-media.md, step 2).
    expect(text.querySelector(".reader-transcript, .reader-transcript-state")).toBeNull();
    expect(within(text).queryByRole("button", { name: /transcript/i })).toBeNull();
    expect(within(text).getByRole("link", { name: "A pen" }).getAttribute("href")).toBe(
      "https://codepen.io/a/embed/b",
    );
    // The enclosure keeps its own player, above the text.
    expect(document.querySelectorAll("audio")).toHaveLength(2);
  });

  it("plays an episode in an entry with back, on and the kept speed, as the reader does (decision 915)", async () => {
    window.localStorage.setItem("library:playback-rate", "1.2");
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          entries: async () => ({ entries: [entry({ readAt: 5 })], next: null }),
          entryContent: async () =>
            content({
              enclosures: [
                { url: "https://cdn.example.org/show-12.mp3", type: "audio/mpeg", length: 1000 },
              ],
            }),
        })}
      />,
    );
    const audio = (await screen.findByLabelText("Audio player")) as HTMLAudioElement;
    // The speed chosen in the reader is the entry's too. The player is drawn a moment before it is
    // given its speed, as it is a moment before it listens for `play`.
    await waitFor(() => expect(audio.playbackRate).toBe(1.2));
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

  it("gives the lock screen's controls to the episode that plays, where an entry has two", async () => {
    const handlers = new Map<string, ((details: { seekOffset?: number }) => void) | null>();
    const session = {
      metadata: null as unknown,
      setActionHandler: (action: string, handler: ((d: { seekOffset?: number }) => void) | null) =>
        handlers.set(action, handler),
    };
    vi.stubGlobal(
      "MediaMetadata",
      class {
        constructor(readonly init: { title: string; artist: string }) {}
      },
    );
    Object.defineProperty(navigator, "mediaSession", { configurable: true, value: session });
    try {
      render(
        <Periodicals
          at="/periodicals/entries/e1?view=all"
          api={api({
            entries: async () => ({ entries: [entry({ readAt: 5 })], next: null }),
            entryContent: async () =>
              content({
                enclosures: [
                  { url: "https://cdn.example.org/part-1.mp3", type: "audio/mpeg", length: 1000 },
                  { url: "https://cdn.example.org/part-2.mp3", type: "audio/mpeg", length: 1000 },
                ],
              }),
          })}
        />,
      );
      await waitFor(() => expect(document.querySelectorAll("audio")).toHaveLength(2));
      // The players are drawn a moment before they listen for `play`.
      await waitFor(() => expect(handlers.get("seekforward")).toBeTruthy());
      const [first, second] = [...document.querySelectorAll("audio")] as HTMLAudioElement[];
      for (const audio of [first, second]) {
        Object.defineProperty(audio, "duration", { configurable: true, value: 600 });
        if (audio) audio.currentTime = 100;
      }
      // The member plays the second part: a headphone's "forward" moves that one alone.
      second?.dispatchEvent(new Event("play"));
      handlers.get("seekforward")?.({});
      expect(second?.currentTime).toBe(130);
      expect(first?.currentTime).toBe(100);
      // Then the first: the controls follow it.
      first?.dispatchEvent(new Event("play"));
      handlers.get("seekbackward")?.({});
      expect(first?.currentTime).toBe(85);
      expect(second?.currentTime).toBe(130);
    } finally {
      cleanup();
      Reflect.deleteProperty(navigator, "mediaSession");
      vi.unstubAllGlobals();
    }
  });

  it("moves with j and k, toggles read with m, saves with s and switches version with c", async () => {
    const markEntryRead = vi.fn(async (id: string, read: boolean) =>
      entry({
        id,
        readAt: read ? 99 : null,
        title: id === "e2" ? "Second post" : "Why queues beat cron jobs",
      }),
    );
    const saveEntry = vi.fn(async (id: string) => ({
      entry: entry({ id, state: "saved", itemId: "item7", readAt: 99 }),
      itemId: "item7",
    }));
    const entryContent = vi.fn(async (id: string, origin?: string) =>
      content({ entryId: id, origin: origin === "page" ? "page" : "feed" }),
    );
    render(<Periodicals api={api({ markEntryRead, saveEntry, entryContent })} />);
    // The rows, not only the list: j needs them to know where to go.
    await within(await screen.findByRole("list", { name: "Entries" })).findByText("Second post");
    key("j");
    await waitFor(() => expect(address()).toBe("/periodicals/entries/e1?view=unread"));
    await waitFor(() => expect(markEntryRead).toHaveBeenCalledWith("e1", true));
    key("j");
    expect(address()).toBe("/periodicals/entries/e2?view=unread");
    key("k");
    expect(address()).toBe("/periodicals/entries/e1?view=unread");
    await screen.findByRole("button", { name: "Mark as unread" });
    key("m");
    await waitFor(() => expect(markEntryRead).toHaveBeenLastCalledWith("e1", false));
    await screen.findByRole("group", { name: "Version" });
    key("c");
    await waitFor(() => expect(entryContent).toHaveBeenLastCalledWith("e1", "page"));
    key("s");
    await waitFor(() => expect(saveEntry).toHaveBeenCalledWith("e1"));
    expect(await screen.findByTestId("entry-saved")).toBeTruthy();
    // v opens the original in a new tab.
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    key("v");
    expect(open).toHaveBeenCalledWith(
      "https://fieldnotes.example.org/a",
      "_blank",
      "noopener,noreferrer",
    );
    open.mockRestore();
  });

  it("asks first where more than Undo can name are marked as read, and marks up to when the list was loaded", async () => {
    const markAllRead = vi.fn(async (_: { before: number; source?: string }) => ({ marked: 2 }));
    const sources = vi
      .fn()
      .mockResolvedValueOnce({ sources: [source({ unreadCount: 501 })] })
      .mockResolvedValue({ sources: [source({ unreadCount: 0 })] });
    render(
      <Periodicals at="/periodicals/sources/s1?view=unread" api={api({ markAllRead, sources })} />,
    );
    await screen.findByRole("list", { name: "Entries" });
    key("A", { shiftKey: true });
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Mark 501 entries in Field Notes as read?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Mark as read" }));
    await waitFor(() => expect(markAllRead).toHaveBeenCalledTimes(1));
    // The server's time of the list (500), not the newest row's (10) nor the device's clock:
    // unread entries the view does not show are marked too.
    expect(markAllRead).toHaveBeenCalledWith({ before: 500, source: "s1" });
    const list = screen.getByRole("list", { name: "Entries" });
    await waitFor(() => expect(within(list).queryAllByText("Unread:")).toHaveLength(0));
  });

  it("marks all as read from the Saved view up to when the list was loaded (PR 158 review)", async () => {
    const markAllRead = vi.fn(async (_: { before: number; source?: string }) => ({ marked: 2 }));
    render(
      <Periodicals
        at="/periodicals/sources/s1?view=saved"
        api={api({
          markAllRead,
          entries: async () => ({
            entries: [entry({ state: "saved", itemId: "i1", readAt: 5, createdAt: 1 })],
            next: null,
            asOf: 700,
          }),
        })}
      />,
    );
    await screen.findByRole("list", { name: "Entries" });
    key("A", { shiftKey: true });
    await waitFor(() => expect(markAllRead).toHaveBeenCalledTimes(1));
    expect(markAllRead).toHaveBeenCalledWith({ before: 700, source: "s1" });
  });

  it("checks the list's sources for new entries with r", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const checkSources = vi.fn(async () => ({ sources: ["s1", "s2"] }));
      const entries = vi.fn(async () => ({ entries: [entry()], next: null }));
      render(
        <Periodicals
          api={api({
            sources: async () => ({ sources: [source(), source({ id: "s2", title: "Other" })] }),
            checkSources,
            entries,
          })}
        />,
      );
      await screen.findByRole("list", { name: "Entries" });
      await screen.findByRole("link", { name: /^Other/ });
      const before = entries.mock.calls.length;
      key("r");
      await waitFor(() => expect(checkSources.mock.calls).toEqual([[{}]]));
      // The list is read again once the checks had time to run.
      await act(async () => {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(REFRESH_AFTER_MS);
      });
      await waitFor(async () => {
        await act(() => vi.advanceTimersByTimeAsync(100));
        expect(entries.mock.calls.length).toBeGreaterThan(before);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("groups sources in folders that collapse and list their entries", async () => {
    const entries = vi.fn(async () => ({ entries: [entry()], next: null }));
    render(
      <Periodicals
        api={api({
          sources: async () => ({
            sources: [
              source({ folder: "Engineering", unreadCount: 3 }),
              source({ id: "s2", title: "Lobsters", folder: "Engineering", unreadCount: 4 }),
              source({ id: "s3", title: "Loose", unreadCount: 0 }),
            ],
          }),
          entries,
        })}
      />,
    );
    const folder = await screen.findByRole("link", { name: /^Engineering/ });
    expect(folder.textContent).toContain("7 unread");
    const members = screen.getByRole("list", { name: "Engineering" });
    expect(within(members).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Collapse Engineering" }));
    expect(screen.queryByRole("list", { name: "Engineering" })).toBeNull();
    expect(screen.getByRole("button", { name: "Expand Engineering" })).toBeTruthy();
    fireEvent.click(folder);
    await waitFor(() =>
      expect(entries).toHaveBeenLastCalledWith({ view: "unread", folder: "Engineering" }),
    );
    expect(address()).toBe("/periodicals/folders/Engineering?view=unread");
  });

  it("renames a source, files it in a folder and sets what opens first", async () => {
    const updateSource = vi.fn(async (_id: string, update: Partial<Source>) =>
      source({ ...update, title: update.title ?? "Field Notes" }),
    );
    render(<Periodicals api={api({ updateSource })} />);
    const menu = async (name: string) => {
      fireEvent.click(await screen.findByRole("button", { name: "More for Field Notes" }));
      fireEvent.click(screen.getByRole("button", { name }));
      return screen.findByRole("dialog");
    };
    let dialog = await menu("Rename…");
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: "Notes" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateSource).toHaveBeenCalledWith("s1", { title: "Notes" }));
    expect(await screen.findByRole("link", { name: /^Notes/ })).toBeTruthy();

    updateSource.mockImplementation(async (_id, update) => source({ ...update }));
    fireEvent.click(await screen.findByRole("button", { name: "More for Notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Folder…" }));
    dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "Reading" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateSource).toHaveBeenLastCalledWith("s1", { folder: "Reading" }));

    dialog = await menu("Content…");
    fireEvent.click(within(dialog).getByLabelText(/Full page/));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updateSource).toHaveBeenLastCalledWith("s1", { content: "page" }));
  });

  it("imports a list file with a report per source, and exports one", async () => {
    const importSources = vi.fn(async () => ({
      sources: [
        {
          address: "https://a.example.org/feed",
          title: "A",
          outcome: "added" as const,
          reason: null,
          sourceId: "s9",
        },
        {
          address: "https://b.example.org/feed",
          title: "B",
          outcome: "subscribed" as const,
          reason: null,
          sourceId: "s1",
        },
        {
          address: "ftp://c",
          title: "C",
          outcome: "refused" as const,
          reason: "not a web address",
          sourceId: null,
        },
      ],
    }));
    const exportSources = vi.fn(async () => ({
      blob: new Blob(["<opml/>"]),
      filename: "library-subscriptions.opml",
    }));
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    render(<Periodicals api={api({ importSources, exportSources })} />);
    fireEvent.click(await screen.findByRole("button", { name: "More for Feeds" }));
    fireEvent.click(screen.getByRole("button", { name: "Import OPML…" }));
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no file input");
    expect(input.accept).toBe(".opml");
    const file = new File(["<opml/>"], "feedbin.opml", { type: "text/x-opml" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(importSources).toHaveBeenCalledWith("feed", file));
    const report = await screen.findByRole("list", { name: "Imported subscriptions" });
    expect(
      within(report)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["AAdded", "BAlready subscribed", "CNot added: not a web address"]);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "More for Feeds" }));
    fireEvent.click(screen.getByRole("button", { name: "Export OPML" }));
    await waitFor(() => expect(exportSources).toHaveBeenCalledWith("feed"));
  });

  it("offers Save to highlight for a selection, which saves the entry and opens the item", async () => {
    const saveEntry = vi.fn(async (id: string) => ({
      entry: entry({ id, state: "saved", itemId: "item7", readAt: 99 }),
      itemId: "item7",
    }));
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          entries: async () => ({ entries: [entry({ readAt: 5 })], next: null }),
          saveEntry,
        })}
      />,
    );
    const reader = await screen.findByTestId("reader");
    await waitFor(() => expect(reader.textContent).toContain("The whole article"));
    const walker = document.createTreeWalker(reader, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && (text.textContent ?? "").length < 5) text = walker.nextNode();
    if (!text) throw new Error("no text");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 5);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    fireEvent(document, new Event("selectionchange"));
    fireEvent.click(await screen.findByRole("button", { name: "Save to highlight" }));
    await waitFor(() => expect(saveEntry).toHaveBeenCalledWith("e1"));
    await waitFor(() => expect(address()).toBe("/items/item7"));
  });
});

describe("Feeds: panes from the room beside the sidebar (#357, #376)", () => {
  it("counts three panes from 1130 pixels, two from 780 and one below", () => {
    // The page's width at windows of 1440, 1180, 1024 and 820 pixels, and on a phone.
    expect([1136, 876, 904, 700, 358].map(panesFor)).toEqual([3, 2, 2, 1, 1]);
    expect([1130, 1129, 780, 779].map(panesFor)).toEqual([3, 2, 2, 1]);
  });

  it("shows the sources in their own pane when there is room for three", async () => {
    render(<Periodicals api={api({})} />);
    await screen.findByRole("link", { name: /Why queues beat cron jobs/ });
    expect(screen.getByRole("navigation", { name: "Sources" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Sources: / })).toBeNull();
    expect(screen.getByRole("heading", { name: "All entries", level: 2 })).toBeTruthy();
  });

  it("puts the sources behind the list's title with two panes, and closes them on a choice", async () => {
    pageWidth(900);
    const { container } = render(
      <Periodicals
        api={api({
          sources: async () => ({
            sources: [source(), source({ id: "s2", title: "Slow Reads", unreadCount: 0 })],
          }),
        })}
      />,
    );
    await screen.findByRole("link", { name: /Why queues beat cron jobs/ });
    expect(container.querySelector(".periodicals")?.getAttribute("data-panes")).toBe("2");
    // The sources are not shown until asked for; the list's title is the button that asks.
    expect(screen.queryByRole("navigation", { name: "Sources" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Sources: All entries" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "Mark all as read" })).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const sources = screen.getByRole("navigation", { name: "Sources" });
    expect(toggle.getAttribute("aria-controls")).toBe(sources.id);
    // They take the entries' place: the entries and their button are out of the way.
    expect(screen.queryByRole("link", { name: /Why queues beat cron jobs/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark all as read" })).toBeNull();

    // Escape closes them and gives focus back to the title.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("navigation", { name: "Sources" })).toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(screen.getByRole("link", { name: /Why queues beat cron jobs/ })).toBeTruthy();

    // A choice opens that source's list and closes the sources.
    fireEvent.click(toggle);
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Sources" })).getByRole("link", {
        name: /Slow Reads/,
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("address").textContent).toBe("/periodicals/sources/s2?view=unread"),
    );
    expect(screen.queryByRole("navigation", { name: "Sources" })).toBeNull();
    expect(screen.getByRole("button", { name: "Sources: Slow Reads" })).toBeTruthy();

    // So does the list already shown, which changes no address.
    fireEvent.click(screen.getByRole("button", { name: "Sources: Slow Reads" }));
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Sources" })).getByRole("link", {
        name: /Slow Reads/,
      }),
    );
    expect(screen.queryByRole("navigation", { name: "Sources" })).toBeNull();
  });

  it("leaves the list's keys alone while the sources are open, and closes them when an entry opens", async () => {
    pageWidth(358);
    const view = render(<Periodicals api={api({})} />);
    await screen.findByRole("link", { name: /Why queues beat cron jobs/ });
    fireEvent.click(screen.getByRole("button", { name: "Sources: All entries" }));
    expect(screen.getByRole("navigation", { name: "Sources" })).toBeTruthy();

    // The entries are out of sight: `j` opens none, and Shift+A asks nothing.
    fireEvent.keyDown(document, { key: "j" });
    fireEvent.keyDown(document, { key: "A", shiftKey: true });
    expect(screen.getByTestId("address").textContent).toBe("/periodicals");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("navigation", { name: "Sources" })).toBeTruthy();

    // One Escape closes them, and the keys work again.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("navigation", { name: "Sources" })).toBeNull();
    fireEvent.keyDown(document, { key: "j" });
    await waitFor(() =>
      expect(screen.getByTestId("address").textContent).toMatch(/^\/periodicals\/entries\/e1/),
    );
    view.unmount();

    // An entry that opens while they are open closes them: Escape then leads back to the list.
    pageWidth(358);
    render(<Periodicals api={api({})} />);
    await screen.findByRole("link", { name: /Why queues beat cron jobs/ });
    fireEvent.click(screen.getByRole("button", { name: "Sources: All entries" }));
    // A link from elsewhere, such as the browser's Forward.
    const link = document.createElement("a");
    link.href = "/periodicals/entries/e1";
    document.body.append(link);
    fireEvent.click(link);
    link.remove();
    await screen.findByRole("article", { name: "Entry" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.getByTestId("address").textContent).toBe("/periodicals?view=unread"),
    );
    expect(screen.queryByRole("navigation", { name: "Sources" })).toBeNull();
  });

  it("closes the sources when they get a pane of their own", async () => {
    const resize = pageWidth(900);
    render(<Periodicals api={api({})} />);
    await screen.findByRole("link", { name: /Why queues beat cron jobs/ });
    fireEvent.click(screen.getByRole("button", { name: "Sources: All entries" }));
    // Wider, then narrower again: the sources do not come back open by themselves.
    act(() => resize(1200));
    expect(screen.queryByRole("button", { name: /^Sources: / })).toBeNull();
    act(() => resize(900));
    expect(
      screen.getByRole("button", { name: "Sources: All entries" }).getAttribute("aria-expanded"),
    ).toBe("false");
    expect(screen.getByRole("link", { name: /Why queues beat cron jobs/ })).toBeTruthy();
  });

  it("folds the entry's toolbar by what it holds: at the reader's measure, only once the entry is saved (#385)", async () => {
    // The stylesheet's `rem` at the usual size of text (decision 1653); jsdom has no stylesheet.
    document.documentElement.style.fontSize = "15px";
    onTestFinished(() => void document.documentElement.style.removeProperty("font-size"));
    // An upright tablet's article is the reader's column, 570 pixels at the default text size.
    pageWidth(570);
    const open = render(<Periodicals api={api({})} at="/periodicals/entries/e1" />);
    const bar = within(await screen.findByRole("navigation", { name: "Entry" }));
    await bar.findByRole("button", { name: "Save" });
    expect(bar.getByRole("button", { name: /^Mark as (un)?read$/ })).toBeTruthy();
    expect(bar.queryByRole("button", { name: "More for this entry" })).toBeNull();
    open.unmount();

    // "Saved · Open in the library" takes 107 pixels more than Save, which the row has not got.
    pageWidth(570);
    render(
      <Periodicals
        at="/periodicals/entries/e1"
        api={api({
          entries: async () => ({
            entries: [entry({ state: "saved", itemId: "i1", readAt: 5 })],
            next: null,
          }),
        })}
      />,
    );
    const saved = within(await screen.findByRole("navigation", { name: "Entry" }));
    await saved.findByText("Saved");
    expect(saved.queryByRole("button", { name: /^Mark as (un)?read$/ })).toBeNull();
    fireEvent.click(saved.getByRole("button", { name: "More for this entry" }));
    expect(saved.getByRole("link", { name: "Open in the library" })).toBeTruthy();
  });

  it("folds the entry's toolbar sooner where the browser's text is larger (#967)", async () => {
    document.documentElement.style.fontSize = "18.75px";
    onTestFinished(() => void document.documentElement.style.removeProperty("font-size"));
    pageWidth(570);
    render(<Periodicals api={api({})} at="/periodicals/entries/e1" />);
    const bar = within(await screen.findByRole("navigation", { name: "Entry" }));
    await bar.findByRole("button", { name: "Save" });
    expect(bar.queryByRole("button", { name: /^Mark as (un)?read$/ })).toBeNull();
    expect(bar.getByRole("button", { name: "More for this entry" })).toBeTruthy();
  });

  it("goes back to the list on Escape only where the entry is the one pane shown", async () => {
    pageWidth(900);
    const two = render(<Periodicals api={api({})} at="/periodicals/entries/e1" />);
    await screen.findByRole("article", { name: "Entry" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("address").textContent).toBe("/periodicals/entries/e1");
    two.unmount();

    pageWidth(358);
    const one = render(<Periodicals api={api({})} at="/periodicals/entries/e1" />);
    await screen.findByRole("article", { name: "Entry" });
    expect(one.container.querySelector(".periodicals")?.getAttribute("data-panes")).toBe("1");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.getByTestId("address").textContent).toBe("/periodicals?view=unread"),
    );
  });

  it("keeps a failing source's reason out of the row: a dot, and the words for a screen reader and the menu", async () => {
    render(
      <Periodicals
        api={api({
          sources: async () => ({
            sources: [source({ status: "failing", error: "The feed answered 404" })],
          }),
        })}
      />,
    );
    const status = await screen.findByTestId("source-status");
    expect(status.textContent).toBe("Not working: The feed answered 404");
    expect(status.className).toBe("visually-hidden");
    fireEvent.click(screen.getByRole("button", { name: "More for Field Notes" }));
    expect(screen.getAllByText("Not working: The feed answered 404")).toHaveLength(2);
  });
});

describe("Feeds: its empty state, and the steps along the list (#386)", () => {
  const nothing = (over: Partial<Api> = {}) =>
    api({
      sources: async () => ({ sources: [] }),
      entries: async () => ({ entries: [], next: null, asOf: 1 }),
      ...over,
    });

  it("is its empty state alone with nothing subscribed: one Subscribe, the import beside it, nothing over nothing", async () => {
    render(<Periodicals api={nothing()} />);
    await screen.findByText(/^No subscriptions yet\./);
    // One Subscribe on the page, and the list a reader brings from elsewhere beside it.
    expect(screen.getAllByRole("button", { name: "Subscribe…" })).toHaveLength(1);
    expect(await screen.findByRole("button", { name: "Import OPML…" })).toBeTruthy();
    // No title of a list, no tabs, no button that can do nothing and no panes over nothing.
    expect(screen.queryByRole("navigation", { name: "Entry views" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Sources" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "All entries" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark all as read" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More for Feeds" })).toBeNull();
    expect(screen.queryByText("Entries open here.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Subscribe…" }));
    expect(await screen.findByRole("form", { name: "Subscribe" })).toBeTruthy();
  });

  it("takes a list file from the empty state", async () => {
    const importSources = vi.fn(async () => ({ sources: [] }));
    const { container } = render(<Periodicals api={nothing({ importSources })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Import OPML…" }));
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toBe(".opml");
    const file = new File(["<opml/>"], "feeds.opml", { type: "text/x-opml" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(importSources).toHaveBeenCalledTimes(1));
  });

  it("offers nothing in its header before it knows, and draws the next visit as the last one was", async () => {
    let answer: (found: { sources: Source[] }) => void = () => {};
    const some = api({ sources: () => new Promise((resolve) => (answer = resolve)) });
    const first = render(<Periodicals api={some} />);
    // A Subscribe drawn now would leave for the empty state's own a moment later.
    expect(screen.queryByRole("button", { name: "Subscribe…" })).toBeNull();
    await act(async () => answer({ sources: [source()] }));
    expect(await screen.findByRole("button", { name: "Subscribe…" })).toBeTruthy();
    first.unmount();
    // The next visit reads the sources again, and is drawn with its header before they answer.
    render(<Periodicals api={some} />);
    expect(screen.getByRole("button", { name: "Subscribe…" })).toBeTruthy();
    cleanup();

    const none = nothing({ sources: () => new Promise((resolve) => (answer = resolve)) });
    const empty = render(<Periodicals api={none} />);
    await act(async () => answer({ sources: [] }));
    await screen.findByText(/^No subscriptions yet\./);
    empty.unmount();
    // A page that held nothing the last time draws no list to take away again.
    render(<Periodicals api={none} />);
    expect(screen.queryByRole("button", { name: "Subscribe…" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Entry views" })).toBeNull();
    expect(screen.getByText("Loading subscriptions…")).toBeTruthy();
    await act(async () => answer({ sources: [] }));
    expect(await screen.findByRole("button", { name: "Subscribe…" })).toBeTruthy();
  });

  it("keeps the panes for an entry opened by its address, also with nothing subscribed", async () => {
    render(
      <Periodicals
        api={nothing({ entry: async () => entry() })}
        at="/periodicals/entries/e1?view=all"
      />,
    );
    expect(await screen.findByRole("article", { name: "Entry" })).toBeTruthy();
    expect(await screen.findByText("No subscriptions yet.")).toBeTruthy();
    // The one screen where the header is the only place that offers it.
    expect(screen.getAllByRole("button", { name: "Subscribe…" })).toHaveLength(1);
  });

  it("draws previous and next together, the one with nowhere to go in its place and not offered", async () => {
    render(<Periodicals api={api({})} at="/periodicals/entries/e1?view=all" />);
    const bar = await screen.findByRole("navigation", { name: "Entry" });
    const names = () =>
      [...bar.querySelectorAll("a.icon-button, button.icon-button")]
        .map((step) => step.getAttribute("aria-label") ?? step.textContent)
        .filter((name) => name === "Previous entry" || name === "Next entry");
    // At the first entry: nothing before it, and the place is kept.
    const next = await within(bar).findByRole("link", { name: "Next entry" });
    expect(next.getAttribute("href")).toBe("/periodicals/entries/e2?view=all");
    expect(next.getAttribute("aria-keyshortcuts")).toBe("j");
    expect(within(bar).getByRole("button", { name: "Previous entry" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(names()).toEqual(["Previous entry", "Next entry"]);
    // At the last one it is the other way round: a press where next was lands on nothing.
    fireEvent.click(next);
    await waitFor(() => expect(address()).toBe("/periodicals/entries/e2?view=all"));
    const again = await screen.findByRole("navigation", { name: "Entry" });
    const previous = await within(again).findByRole("link", { name: "Previous entry" });
    expect(previous.getAttribute("href")).toBe("/periodicals/entries/e1?view=all");
    expect(previous.getAttribute("aria-keyshortcuts")).toBe("k");
    expect(within(again).getByRole("button", { name: "Next entry" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("draws no step for an entry with no list around it", async () => {
    render(
      <Periodicals
        api={api({
          entries: async () => ({ entries: [], next: null, asOf: 1 }),
          entry: async () => entry(),
        })}
        at="/periodicals/entries/e1?view=all"
      />,
    );
    const bar = await screen.findByRole("navigation", { name: "Entry" });
    await within(bar).findByRole("button", { name: "Save" });
    expect(within(bar).queryByRole("link", { name: /entry$/ })).toBeNull();
    expect(within(bar).queryByRole("button", { name: /entry$/ })).toBeNull();
  });
});
