import type { ConnectorInfo, DiscoveredSource, Entry, Source } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { handleAppLinks } from "./links";
import { CHECK_POLL_MS, LOOK_MS, PeriodicalsPage } from "./Periodicals";
import { readPlace } from "./periodicals-place";
import { emptyApi } from "./testing";

afterEach(cleanup);

const FEED_CONNECTOR: ConnectorInfo = {
  kind: "feed",
  label: "Feed",
  description: "An RSS, Atom or JSON Feed subscription.",
  fields: [{ name: "address", label: "Feed or site address", type: "url", required: true }],
};

/** A connector the web app has never heard of: the form must come from its description alone. */
const OTHER_CONNECTOR: ConnectorInfo = {
  kind: "counter",
  label: "Counter",
  description: "Makes one numbered entry per check.",
  fields: [
    { name: "base", label: "Base address", type: "url", required: true },
    { name: "label", label: "Label", type: "text", required: false, help: "Shown on entries" },
  ],
};

const source = (over: Partial<Source>): Source => ({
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

const entry = (over: Partial<Entry>): Entry => ({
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
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

function api(over: Partial<Api>): Api {
  return { ...emptyApi(), ...over };
}

/** The page at an address, following its own links as the router would. */
function Periodicals({ api, at = "/periodicals?view=all" }: { api: Api; at?: string }) {
  const [href, setHref] = useState(at);
  useEffect(
    () =>
      handleAppLinks({
        navigate: async ({ href }) => setHref(href),
        preloadRoute: async () => {},
      }),
    [],
  );
  const url = new URL(href, "http://localhost");
  return (
    <PeriodicalsPage api={api} place={readPlace(url.pathname, url.search)} navigate={setHref} />
  );
}

/** Subscribe is a dialog opened from the page header (milestone 15). */
async function openSubscribe() {
  // The header's button, or the empty state's where nothing is subscribed: never both (#386).
  fireEvent.click(await screen.findByRole("button", { name: "Subscribe…" }));
  return screen.findByRole("form", { name: "Subscribe" });
}

describe("Feeds", () => {
  it("subscribes with the form the connector describes", async () => {
    const subscribe = vi.fn(async (kind: string) => source({ kind, status: "pending" }));
    const sources = vi
      .fn()
      .mockResolvedValueOnce({ sources: [] })
      .mockResolvedValue({ sources: [source({ status: "pending", title: null })] });
    render(
      <Periodicals
        api={api({
          connectors: async () => ({ connectors: [FEED_CONNECTOR] }),
          sources,
          subscribe,
        })}
      />,
    );
    const form = await openSubscribe();
    fireEvent.change(within(form).getByLabelText("Feed or site address"), {
      target: { value: "fieldnotes.example.org" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Subscribe" }));
    await waitFor(() =>
      expect(subscribe).toHaveBeenCalledWith("feed", { address: "fieldnotes.example.org" }),
    );
    const list = await screen.findByRole("list", { name: "Subscriptions" });
    expect(within(list).getByText("https://fieldnotes.example.org/feed/")).toBeTruthy();
    expect(within(list).getByTestId("source-status").textContent).toBe(
      "Checking for the first time…",
    );
  });

  it("fills in a new subscription once its first check is done, without a reload", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const sources = vi
        .fn()
        .mockResolvedValueOnce({ sources: [source({ status: "pending", title: null })] })
        .mockResolvedValue({ sources: [source({ status: "ok" })] });
      const entries = vi.fn(async () => ({ entries: [], next: null }));
      render(
        <Periodicals
          api={api({
            connectors: async () => ({ connectors: [FEED_CONNECTOR] }),
            sources,
            entries,
          })}
        />,
      );
      await screen.findByText("Checking for the first time…");
      const before = entries.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(CHECK_POLL_MS));
      await waitFor(() => expect(screen.queryByText("Checking for the first time…")).toBeNull());
      expect(entries.mock.calls.length).toBeGreaterThan(before);
      const calls = sources.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(CHECK_POLL_MS * 3));
      expect(sources.mock.calls.length).toBe(calls); // checked: no more looking
    } finally {
      vi.useRealTimers();
    }
  });

  it("looks less and less often while a check does not finish, and does not read the entries again (PR 106 review, #912)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const sources = vi.fn(async () => ({
        sources: [source({ status: "pending", title: null })],
      }));
      const entries = vi.fn(async () => ({ entries: [], next: null }));
      render(
        <Periodicals
          api={api({
            connectors: async () => ({ connectors: [FEED_CONNECTOR] }),
            sources,
            entries,
          })}
        />,
      );
      await screen.findByText("Checking for the first time…");
      const entryCalls = entries.mock.calls.length;
      // After 3, 6, 12, 24, 48 and then every 60 seconds, beside the page's own look each minute.
      await act(() => vi.advanceTimersByTimeAsync(CHECK_POLL_MS * 31));
      const calls = sources.mock.calls.length;
      expect(calls).toBeLessThanOrEqual(8);
      await act(() => vi.advanceTimersByTimeAsync(LOOK_MS * 5));
      const later = sources.mock.calls.length - calls;
      expect(later).toBeGreaterThanOrEqual(5);
      expect(later).toBeLessThanOrEqual(12);
      expect(entries.mock.calls.length).toBe(entryCalls); // entries are not reloaded on each look
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders any connector's form without knowing it", async () => {
    const subscribe = vi.fn(async (kind: string) => source({ kind }));
    render(
      <Periodicals
        api={api({
          connectors: async () => ({ connectors: [FEED_CONNECTOR, OTHER_CONNECTOR] }),
          subscribe,
        })}
      />,
    );
    const form = await openSubscribe();
    fireEvent.change(within(form).getByLabelText("Kind"), { target: { value: "counter" } });
    expect(within(form).getByText("Shown on entries")).toBeTruthy();
    fireEvent.change(within(form).getByLabelText("Base address"), {
      target: { value: "https://count.example.com" },
    });
    fireEvent.change(within(form).getByLabelText(/^Label/), { target: { value: "Issue" } });
    fireEvent.click(within(form).getByRole("button", { name: "Subscribe" }));
    await waitFor(() =>
      expect(subscribe).toHaveBeenCalledWith("counter", {
        base: "https://count.example.com",
        label: "Issue",
      }),
    );
  });

  it("browses entries, filters by subscription, and pages", async () => {
    const entries = vi.fn(async (query?: { source?: string; before?: string }) =>
      query?.before
        ? { entries: [entry({ id: "e3", title: "Older" })], next: null }
        : query?.source === "s2"
          ? {
              entries: [entry({ id: "e9", sourceId: "s2", title: "From the other one" })],
              next: null,
            }
          : { entries: [entry({}), entry({ id: "e2", title: "Second" })], next: "5.e2" },
    );
    render(
      <Periodicals
        api={api({
          sources: async () => ({
            sources: [
              source({}),
              source({ id: "s2", title: null, status: "failing", error: "the feed answered 500" }),
            ],
          }),
          entries,
        })}
      />,
    );
    const list = await screen.findByRole("list", { name: "Entries" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    // A row opens the entry in the reader, keeping the list in the address.
    const first = within(list).getByRole("link", { name: /Why queues beat cron jobs/ });
    expect(first.getAttribute("href")).toBe("/periodicals/entries/e1?view=all");
    expect(within(list).getAllByText("Field Notes")).toHaveLength(2);

    const subscriptions = screen.getByRole("list", { name: "Subscriptions" });
    // Only a source that is not working says so under its name.
    expect(
      within(subscriptions)
        .getAllByTestId("source-status")
        .map((s) => s.textContent),
    ).toEqual(["Not working: the feed answered 500"]);
    // On phones the status line is hidden: the failure is still in the link's name and title.
    const failing = within(subscriptions).getByRole("link", { name: /^Not working: / });
    expect(failing.getAttribute("title")).toBe("Not working: the feed answered 500");

    fireEvent.click(screen.getByRole("button", { name: "More entries" }));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(3));
    expect(entries).toHaveBeenLastCalledWith({ view: "all", before: "5.e2" });

    // A source in the left pane shows only its entries.
    fireEvent.click(failing);
    await waitFor(() => expect(screen.getByText("From the other one")).toBeTruthy());
    expect(entries).toHaveBeenLastCalledWith({ view: "all", source: "s2" });
  });

  it("saves an entry into the library and links to the item", async () => {
    const saveEntry = vi.fn(async (id: string) => ({
      entry: entry({ id, state: "saved", itemId: "item7", readAt: 5 }),
      itemId: "item7",
    }));
    render(
      <Periodicals
        at="/periodicals/entries/e1?view=all"
        api={api({
          sources: async () => ({ sources: [source({})] }),
          entries: async () => ({ entries: [entry({ readAt: 4 })], next: null }),
          entryContent: async () => ({
            entryId: "e1",
            origin: "feed",
            blocks: [
              {
                type: "paragraph",
                content: [{ text: "A queue lets each piece fail on its own." }],
              },
            ],
            words: 9,
            feed: true,
            page: "possible",
            pageError: null,
            enclosures: [],
          }),
          saveEntry,
        })}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    const saved = await screen.findByTestId("entry-saved");
    expect(saveEntry).toHaveBeenCalledWith("e1");
    expect(within(saved).getByRole("link").getAttribute("href")).toBe("/items/item7");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("unsubscribes and checks on request", async () => {
    const unsubscribe = vi.fn(async () => {});
    const checkSources = vi.fn(async () => ({ sources: [] }));
    const sources = vi
      .fn()
      .mockResolvedValueOnce({ sources: [source({})] })
      .mockResolvedValueOnce({ sources: [source({})] })
      .mockResolvedValue({ sources: [] });
    render(<Periodicals api={api({ sources, unsubscribe, checkSources })} />);
    // A source's actions are in its menu.
    fireEvent.click(await screen.findByRole("button", { name: /^More for / }));
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(checkSources).toHaveBeenCalledWith({ source: "s1" }));
    fireEvent.click(screen.getByRole("button", { name: /^More for / }));
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe…" }));
    // It asks first, and says what goes (#905).
    const dialog = screen.getByRole("dialog", { name: "Unsubscribe from Field Notes?" });
    expect(dialog.textContent).toContain("2 of them unread");
    expect(unsubscribe).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Unsubscribe" }));
    await waitFor(() => expect(unsubscribe).toHaveBeenCalledWith("s1"));
    // The last subscription is gone: the page is its empty state, with the one Subscribe (#386).
    expect(await screen.findByText(/^No subscriptions yet\./)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Subscriptions" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Subscribe…" })).toHaveLength(1);
  });

  describe("finding what an address leads to (decision 1010)", () => {
    const FINDER: ConnectorInfo = { ...FEED_CONNECTOR, finds: "feeds" };
    const found = (address: string, over: Partial<DiscoveredSource> = {}): DiscoveredSource => ({
      settings: { address },
      title: address.replace("https://site.example/", "Site: "),
      detail: "RSS",
      latest: [{ title: `Newest of ${address}`, publishedAt: Date.UTC(2026, 11, 4) }],
      self: false,
      sourceId: null,
      ...over,
    });
    async function look(
      over: Partial<Api>,
      address = "site.example",
      connector: Partial<ConnectorInfo> = {},
    ) {
      const subscribe = vi.fn(async () => source({}));
      const used = { subscribe, ...over };
      render(
        <Periodicals
          api={api({
            connectors: async () => ({ connectors: [{ ...FINDER, ...connector }] }),
            ...used,
          })}
        />,
      );
      const form = await openSubscribe();
      fireEvent.change(within(form).getByLabelText("Feed or site address"), {
        target: { value: address },
      });
      fireEvent.click(within(form).getByRole("button", { name: "Find feeds" }));
      return { form, subscribe: used.subscribe };
    }
    const boxes = (form: HTMLElement) => within(form).getAllByRole<HTMLInputElement>("checkbox");

    it("offers the feeds found, the first one not followed ticked, and subscribes to the ticked", async () => {
      const discoverSources = vi.fn(async () => ({
        problem: null,
        sources: [
          found("https://site.example/a", { sourceId: "s9" }),
          found("https://site.example/b"),
          found("https://site.example/c"),
        ],
      }));
      const { form, subscribe } = await look({ discoverSources });
      const group = await within(form).findByRole("group", { name: "Found at site.example" });
      expect(discoverSources).toHaveBeenCalledWith("feed", { address: "site.example" });
      expect(subscribe).not.toHaveBeenCalled();
      expect(boxes(form).map((b) => [b.checked, b.disabled])).toEqual([
        [false, true],
        [true, false],
        [false, false],
      ]);
      expect(group.textContent).toContain("Already subscribed · RSS · site.example/a");
      expect(group.textContent).toContain("Newest of https://site.example/b");
      fireEvent.click(within(form).getByRole("checkbox", { name: "Site: c" }));
      fireEvent.click(within(form).getByRole("button", { name: "Subscribe to 2" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(vi.mocked(subscribe).mock.calls).toEqual([
        ["feed", { address: "https://site.example/b" }],
        ["feed", { address: "https://site.example/c" }],
      ]);
    });

    it("subscribes at once to an address that is a feed itself", async () => {
      const { subscribe } = await look({
        discoverSources: async () => ({
          problem: null,
          sources: [found("https://site.example/feed", { self: true })],
        }),
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(subscribe).toHaveBeenCalledWith("feed", { address: "https://site.example/feed" });
    });

    it("says when nothing was found, and offers to subscribe anyway only when the site could not be read", async () => {
      const discoverSources = vi
        .fn()
        .mockResolvedValueOnce({ problem: null, sources: [] })
        .mockResolvedValueOnce({ problem: "The site did not answer.", sources: [] });
      const { form, subscribe } = await look({ discoverSources });
      const status = within(form).getByRole("status");
      await waitFor(() => expect(status.textContent).toBe("No feeds found at site.example."));
      expect(within(form).queryByRole("button", { name: "Subscribe anyway" })).toBeNull();
      fireEvent.click(within(form).getByRole("button", { name: "Find feeds" }));
      fireEvent.click(await within(form).findByRole("button", { name: "Subscribe anyway" }));
      expect(status.textContent).toContain("The site did not answer.");
      await waitFor(() =>
        expect(subscribe).toHaveBeenCalledWith("feed", { address: "site.example" }),
      );
    });

    it("makes a feed of a page that has none, and shows it before it is subscribed to", async () => {
      const makeSource = vi.fn(async () => ({
        problem: null,
        sources: [found("https://feeds.example/x.atom", { detail: "Made from site.example" })],
      }));
      const { form, subscribe } = await look(
        { discoverSources: async () => ({ problem: null, sources: [] }), makeSource },
        "site.example",
        { makes: "feed" },
      );
      fireEvent.click(
        await within(form).findByRole("button", { name: "Make a feed from this page" }),
      );
      const group = await within(form).findByRole("group", { name: "Made from site.example" });
      expect(makeSource).toHaveBeenCalledWith("feed", { address: "site.example" });
      expect(subscribe).not.toHaveBeenCalled();
      expect(group.textContent).toContain("Newest of https://feeds.example/x.atom");
      expect(within(form).queryByRole("button", { name: /^Make a feed/ })).toBeNull();
      fireEvent.click(within(form).getByRole("button", { name: "Subscribe" }));
      await waitFor(() =>
        expect(subscribe).toHaveBeenCalledWith("feed", {
          address: "https://feeds.example/x.atom",
        }),
      );
    });

    it("says why no feed could be made, and offers nothing that cannot work", async () => {
      const problem = "No list of articles was found on this page.";
      const { form } = await look(
        {
          discoverSources: async () => ({ problem: null, sources: [] }),
          makeSource: async () => ({ problem, sources: [] }),
        },
        "site.example",
        { makes: "feed" },
      );
      fireEvent.click(
        await within(form).findByRole("button", { name: "Make a feed from this page" }),
      );
      const status = within(form).getByRole("status");
      await waitFor(() => expect(status.textContent).toBe(problem));
      expect(within(form).queryByRole("button", { name: "Subscribe anyway" })).toBeNull();
      expect(within(form).queryByRole("button", { name: /^Make a feed/ })).toBeNull();
      expect(within(form).getByRole("button", { name: "Find feeds" })).toBeTruthy();
    });

    it("forgets what was found when the address changes", async () => {
      const { form } = await look({
        discoverSources: async () => ({
          problem: null,
          sources: [found("https://site.example/a")],
        }),
      });
      await within(form).findByRole("checkbox");
      fireEvent.change(within(form).getByLabelText("Feed or site address"), {
        target: { value: "other.example" },
      });
      expect(within(form).queryByRole("checkbox")).toBeNull();
      expect(within(form).getByRole("button", { name: "Find feeds" })).toBeTruthy();
    });

    it("keeps what is left to do when one of several is refused", async () => {
      const subscribe = vi
        .fn()
        .mockResolvedValueOnce(source({ id: "s2" }))
        .mockRejectedValueOnce(new Error("Too many tries."));
      const { form } = await look({
        subscribe,
        discoverSources: async () => ({
          problem: null,
          sources: [found("https://site.example/a"), found("https://site.example/b")],
        }),
      });
      fireEvent.click(await within(form).findByRole("checkbox", { name: "Site: b" }));
      fireEvent.click(within(form).getByRole("button", { name: "Subscribe to 2" }));
      expect((await within(form).findByRole("alert")).textContent).toBe("Too many tries.");
      expect(boxes(form).map((b) => [b.checked, b.disabled])).toEqual([
        [false, true],
        [true, false],
      ]);
      expect(within(form).getByRole("button", { name: "Subscribe" })).toBeTruthy();
    });
  });

  it("says why an action failed", async () => {
    render(
      <Periodicals
        api={api({
          connectors: async () => ({ connectors: [FEED_CONNECTOR] }),
          subscribe: async () => {
            throw new Error("Feed or site address must be a web address");
          },
        })}
      />,
    );
    const form = await openSubscribe();
    fireEvent.change(within(form).getByLabelText("Feed or site address"), {
      target: { value: "nonsense" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Subscribe" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Feed or site address must be a web address",
    );
    // Closing the dialog takes the failure with it; it is not shown again on reopening.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("alert")).toBeNull();
    await openSubscribe();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("shows a failed entries load once, and Try again reloads the entries", async () => {
    const entries = vi
      .fn()
      .mockRejectedValueOnce(new Error("Entries are down."))
      .mockResolvedValue({ entries: [entry({})], next: null });
    render(
      <Periodicals api={api({ sources: async () => ({ sources: [source({})] }), entries })} />,
    );
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toEqual(["Entries are down."]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Entries" })).toBeTruthy();
    expect(entries).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says once that nothing of Feeds could be loaded, with one Try again for all of it", async () => {
    const down = new Error("Ink & Wit could not answer just now.");
    const sources = vi
      .fn()
      .mockRejectedValueOnce(down)
      .mockResolvedValue({ sources: [source({})] });
    const entries = vi
      .fn()
      .mockRejectedValueOnce(down)
      .mockResolvedValue({ entries: [entry({})], next: null });
    render(<Periodicals api={api({ sources, entries })} />);
    // The subscriptions and the entries failed together: one line and one button, not a frame
    // in every pane (decision 909).
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toEqual(["Ink & Wit could not answer just now."]);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(screen.queryByRole("navigation", { name: "Sources" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Entries" })).toBeTruthy();
    expect(await screen.findByRole("list", { name: "Subscriptions" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a failure when the entries of another source cannot load", async () => {
    const entries = vi
      .fn()
      .mockResolvedValueOnce({ entries: [entry({})], next: null })
      .mockRejectedValueOnce(new Error("Entries are down."));
    render(
      <Periodicals api={api({ sources: async () => ({ sources: [source({})] }), entries })} />,
    );
    await screen.findByRole("list", { name: "Entries" });
    const subscriptions = screen.getByRole("list", { name: "Subscriptions" });
    fireEvent.click(within(subscriptions).getByRole("link", { name: /^Field Notes/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("Entries are down.");
    expect(screen.queryByRole("list", { name: "Entries" })).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
