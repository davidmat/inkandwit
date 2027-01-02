import type { Collection, Item, Link, ListedCollection } from "@library/schema";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { CollectionPage, CollectionsPage } from "./Collections";
import { COLLECTIONS_CHANGED } from "./events";
import { ItemDetails } from "./ItemDetails";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { marked, SEARCH_DEBOUNCE_MS, Search } from "./Search";
import { emptyApi } from "./testing";

const ITEM: Item = {
  id: "item1",
  type: "article",
  url: "https://example.com/a",
  title: "Errors are values",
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
  triageScore: 0.75,
  notForPublication: false,
  doNotProcess: false,
  enrichment: "done",
  createdAt: 1,
  updatedAt: 1,
};

const collection = (over: Partial<ListedCollection>): ListedCollection => ({
  id: "c1",
  name: "Go",
  notForPublication: false,
  createdAt: 1,
  updatedAt: 1,
  itemCount: 0,
  ...over,
});

afterEach(() => {
  clearNotices();
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/"); // Search keeps its query in the address
});

const flush = () => act(async () => {});

describe("search", () => {
  beforeEach(() => vi.useFakeTimers());

  it("searches as the owner types, with filters, and links each result", async () => {
    const api: Api = {
      ...emptyApi(),
      topics: vi.fn(async () => ({
        topics: [{ id: "t1", name: "Go", description: "", items: 2 }],
      })),
      search: vi.fn(async () => ({
        meaning: true,
        results: [
          {
            kind: "item" as const,
            id: "item1",
            itemId: "item1",
            title: "Errors are values",
            snippet: "errors are values",
            matchedBy: ["keyword" as const, "meaning" as const],
            score: 1,
          },
          {
            kind: "page" as const,
            id: "p1",
            itemId: null,
            title: "Error handling",
            snippet: "",
            matchedBy: ["meaning" as const],
            score: 0.5,
          },
        ],
      })),
    };
    render(<Search api={api} />);
    await flush();
    fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "t1" } });
    fireEvent.change(screen.getByLabelText("Search the library"), { target: { value: "errors" } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(api.search).toHaveBeenCalledTimes(1);
    expect(api.search).toHaveBeenCalledWith({ q: "errors", topic: "t1", limit: 31 });
    const results = screen.getByRole("list", { name: "Search results" });
    expect(within(results).getByText("Errors are values").getAttribute("href")).toBe(
      "/items/item1",
    );
    expect(within(results).getByText("Error handling").getAttribute("href")).toBe(
      "/encyclopedia/p1",
    );
    expect(
      within(results)
        .getAllByTestId("matched-by")
        .map((m) => m.textContent),
    ).toEqual(["Matches your words and the meaning", "Matches the meaning"]);
    expect(within(results).getByText("errors", { selector: "mark" })).toBeTruthy();

    // The kind chips filter as buttons that say which one is on.
    const everything = screen.getByRole("button", { name: "Everything" });
    expect(everything.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Encyclopedia pages" }));
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(api.search).toHaveBeenLastCalledWith({
      q: "errors",
      topic: "t1",
      kind: "page",
      limit: 31,
    });
    expect(everything.getAttribute("aria-pressed")).toBe("false");
  });

  it("marks the query's words in text, ignoring short words and regex characters", () => {
    const { container } = render(<p>{marked("Errors are values (a+b)", "errors a+b")}</p>);
    expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual([
      "Errors",
      "a+b",
    ]);
  });

  it("says why a result was found only where the results differ in it (#384)", async () => {
    const result = (id: string, matchedBy: ("keyword" | "meaning")[]) => ({
      kind: "item" as const,
      id,
      itemId: id,
      title: `Result ${id}`,
      snippet: "",
      matchedBy,
      score: 1,
    });
    const search = vi
      .fn()
      .mockResolvedValueOnce({
        meaning: true,
        results: [result("1", ["keyword", "meaning"]), result("2", ["keyword", "meaning"])],
      })
      .mockResolvedValue({
        meaning: true,
        results: [result("1", ["keyword"]), result("2", ["meaning"])],
      });
    render(<Search api={{ ...emptyApi(), search }} />);
    const box = screen.getByLabelText("Search the library");
    fireEvent.change(box, { target: { value: "w" } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    // Both were found the same way: the line the review read under every result is not there.
    expect(screen.getByText("Result 2")).toBeTruthy();
    expect(screen.queryAllByTestId("matched-by")).toHaveLength(0);
    fireEvent.change(box, { target: { value: "x" } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(screen.getAllByTestId("matched-by").map((m) => m.textContent)).toEqual([
      "Matches your words",
      "Matches the meaning",
    ]);
  });

  it("hands the words to Chat, under the results and where nothing was found (#389)", async () => {
    const found = {
      meaning: true,
      results: [
        {
          kind: "item" as const,
          id: "item1",
          itemId: "item1",
          title: "Errors are values",
          snippet: "",
          matchedBy: ["keyword" as const],
          score: 1,
        },
      ],
    };
    const search = vi
      .fn()
      .mockResolvedValueOnce(found)
      .mockResolvedValue({ meaning: true, results: [] });
    render(<Search api={{ ...emptyApi(), search }} />);
    const box = screen.getByLabelText("Search the library");
    // Before anything is searched for there is nothing to hand over.
    expect(screen.queryByRole("link", { name: /ask the Librarian in Chat/i })).toBeNull();
    fireEvent.change(box, { target: { value: " errors & values? " } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    // Under the results: the address carries the words, trimmed and escaped.
    expect(
      screen.getByRole("link", { name: "Ask the Librarian in Chat" }).getAttribute("href"),
    ).toBe("/chat?ask=errors%20%26%20values%3F");
    fireEvent.change(box, { target: { value: "nothing like this" } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(screen.getByText(/No matches/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "ask the Librarian in Chat" }).getAttribute("href"),
    ).toBe("/chat?ask=nothing%20like%20this");
  });

  it("offers Try again when a search fails, and searches again", async () => {
    const earlier = {
      kind: "item" as const,
      id: "i1",
      itemId: "i1",
      title: "From the earlier query",
      snippet: "",
      matchedBy: ["keyword" as const],
      score: 1,
    };
    const search = vi
      .fn()
      .mockResolvedValueOnce({ meaning: true, results: [earlier] })
      .mockRejectedValueOnce(new Error("Search is down."))
      .mockResolvedValue({ meaning: true, results: [] });
    const api: Api = { ...emptyApi(), search };
    render(<Search api={api} />);
    const box = screen.getByLabelText("Search the library");
    fireEvent.change(box, { target: { value: "w" } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(screen.getByText("From the earlier query")).toBeTruthy();
    fireEvent.change(box, { target: { value: "x" } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(screen.getByRole("alert").textContent).toBe("Search is down.");
    // The earlier query's results go with the failure.
    expect(screen.queryByText("From the earlier query")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(search).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the query in the address and starts from it", async () => {
    window.history.replaceState(null, "", "/search?q=retries");
    const search = vi.fn(async () => ({ results: [], semantic: true }) as never);
    render(<Search api={{ ...emptyApi(), search }} />);
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("retries");
    await vi.waitFor(() => expect(search).toHaveBeenCalledWith({ q: "retries", limit: 31 }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    expect(window.location.search).toBe("");
  });

  it("searches only Encyclopedia pages when the address asks for them (#273)", async () => {
    window.history.replaceState(null, "", "/search?kind=page&q=retries");
    const search = vi.fn(async () => ({ results: [], semantic: true }) as never);
    render(<Search api={{ ...emptyApi(), search }} />);
    await vi.waitFor(() =>
      expect(search).toHaveBeenCalledWith({ q: "retries", kind: "page", limit: 31 }),
    );
    expect(new URLSearchParams(window.location.search).get("kind")).toBe("page");
  });

  it("keeps words the router reads as something else: a phrase in quotes, a number (#387)", async () => {
    // As a link in the app carries them (`asTyped`), and as the address holds them after typing.
    window.history.replaceState(
      null,
      "",
      `/search?${new URLSearchParams({ q: '"\\"agent undo\\""' })}`,
    );
    const search = vi.fn(async () => ({ results: [], semantic: true }) as never);
    const { unmount } = render(<Search api={{ ...emptyApi(), search }} />);
    const box = () => screen.getByRole("searchbox") as HTMLInputElement;
    expect(box().value).toBe('"agent undo"');
    await vi.waitFor(() => expect(search).toHaveBeenCalledWith({ q: '"agent undo"', limit: 31 }));
    fireEvent.change(box(), { target: { value: "1e3" } });
    expect(new URLSearchParams(window.location.search).get("q")).toBe('"1e3"');
    fireEvent.change(box(), { target: { value: "plain words" } });
    expect(window.location.search).toBe("?q=plain+words");
    unmount();
    // An address from before the rule: a phrase in quotes is still that phrase.
    window.history.replaceState(null, "", `/search?${new URLSearchParams({ q: '"agent undo"' })}`);
    render(<Search api={{ ...emptyApi(), search }} />);
    expect(box().value).toBe('"agent undo"');
  });

  it("ignores a kind it does not know", async () => {
    window.history.replaceState(null, "", "/search?kind=nonsense&q=retries");
    const search = vi.fn(async () => ({ results: [], semantic: true }) as never);
    render(<Search api={{ ...emptyApi(), search }} />);
    await vi.waitFor(() => expect(search).toHaveBeenCalledWith({ q: "retries", limit: 31 }));
    expect(window.location.search).toBe("?q=retries");
  });

  it("shows a starting point before anything is typed", () => {
    render(<Search api={emptyApi()} />);
    expect(screen.getByText(/Search everything you saved/)).toBeTruthy();
  });

  it("says when meaning-based search rests, with no word about money", async () => {
    const api: Api = {
      ...emptyApi(),
      search: vi.fn(async () => ({ meaning: false, results: [] })),
    };
    render(<Search api={api} />);
    fireEvent.change(screen.getByLabelText("Search the library"), { target: { value: "x" } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(screen.getByText(/keyword matches only/)).toBeTruthy();
  });
});

describe("Collections", () => {
  it("forgets a failed load once Try again worked, on both pages (#874)", async () => {
    const failing = <T,>(answer: T) =>
      vi.fn(async () => answer).mockRejectedValueOnce(new Error("The library is away."));
    const api: Api = {
      ...emptyApi(),
      listCollections: failing({ collections: [collection({})] }),
      getCollection: failing({ collection: collection({}), items: [] }),
    };
    for (const page of [
      <CollectionsPage key="all" api={api} />,
      <CollectionPage key="one" api={api} collectionId="c1" />,
    ]) {
      const { unmount } = render(page);
      await flush();
      expect(screen.getByRole("alert").textContent).toContain("The library is away.");
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await flush();
      expect(screen.queryByRole("alert")).toBeNull();
      unmount();
    }
  });

  it("lists Collections with what each holds, and creates one", async () => {
    let list = [
      collection({ notForPublication: true, itemCount: 3 }),
      collection({ id: "c0", name: "One", itemCount: 1 }),
      collection({ id: "c9", name: "None" }),
    ];
    const api: Api = {
      ...emptyApi(),
      listCollections: vi.fn(async () => ({ collections: list })),
      createCollection: vi.fn(async (name: string) => {
        const created = collection({ id: "c2", name });
        list = [created, ...list];
        // The client says so after each change to a Collection (`api/core.ts`).
        window.dispatchEvent(new Event(COLLECTIONS_CHANGED));
        return created;
      }),
    };
    render(<CollectionsPage api={api} />);
    await flush();
    // A tile says how many items it holds, and its one setting on the same line (#389).
    const tiles = () =>
      within(screen.getByRole("list", { name: "Collections" }))
        .getAllByRole("listitem")
        .map((tile) => tile.textContent);
    expect(tiles()).toEqual(["Go3 items · Not for publication", "One1 item", "NoneNo items"]);
    expect(screen.getByTestId("not-for-publication")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("New Collection name"), { target: { value: "Rust" } });
    fireEvent.click(screen.getByText("Create"));
    await flush();
    expect(api.createCollection).toHaveBeenCalledWith("Rust");
    expect(tiles()).toHaveLength(4);
  });

  it("browses a Collection, removes an item, flags it not for publication and removes it", async () => {
    let items = [ITEM];
    let current: Collection = collection({});
    const navigate = vi.fn();
    const api: Api = {
      ...emptyApi(),
      getCollection: vi.fn(async () => ({ collection: current, items })),
      addToCollection: vi.fn(async () => {
        items = [ITEM];
      }),
      restoreCollection: vi.fn(async () => current),
      removeFromCollection: vi.fn(async () => {
        items = [];
      }),
      updateCollection: vi.fn(async (_id, update) => {
        current = { ...current, ...update } as Collection;
        return current;
      }),
    };
    render(
      <>
        <CollectionPage api={api} collectionId="c1" navigate={navigate} />
        <Notices />
      </>,
    );
    await flush();
    // Its name is a title to read, with what it holds under it (#389).
    expect(screen.getByRole("heading", { level: 1, name: "Go" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("1 item")).toBeTruthy();
    // A row is the Library's row: where it is from, its shelf and its age.
    const row = within(screen.getByRole("list", { name: "Items in Collection" })).getByRole(
      "listitem",
    );
    expect(row.querySelector(".meta")?.textContent).toMatch(/^example\.com · Unread · /);
    expect(row.querySelector(".meta time")).toBeTruthy();
    expect(screen.getByText("Errors are values")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More for Errors are values" }));
    fireEvent.click(screen.getByText("Remove from Collection"));
    await flush();
    expect(api.removeFromCollection).toHaveBeenCalledWith("c1", "item1");
    expect(screen.getByText(/No items in this Collection yet\./)).toBeTruthy();
    expect(screen.getByText("No items")).toBeTruthy();
    // Undo puts it back (#876).
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await flush();
    expect(api.addToCollection).toHaveBeenCalledWith("c1", "item1");
    expect(screen.getByText("1 item")).toBeTruthy();

    // Not for publication is set under More, and the page says so under its title.
    expect(screen.queryByTestId("not-for-publication")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More for this Collection" }));
    const keep = screen.getByRole("button", { name: "Not for publication" });
    expect(keep.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(keep);
    await flush();
    expect(api.updateCollection).toHaveBeenCalledWith("c1", { notForPublication: true });
    expect(screen.getByTestId("not-for-publication").textContent).toMatch(/the Publicist never/);
    expect(screen.getByRole("status").textContent).toMatch(/^Not for publication\./);
    fireEvent.click(screen.getByRole("button", { name: "More for this Collection" }));
    expect(
      screen.getByRole("button", { name: "Not for publication" }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Not for publication" }));
    await flush();
    expect(api.updateCollection).toHaveBeenLastCalledWith("c1", { notForPublication: false });
    expect(screen.queryByTestId("not-for-publication")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "More for this Collection" }));
    fireEvent.click(screen.getByText("Remove Collection"));
    await flush();
    expect(api.deleteCollection).toHaveBeenCalledWith("c1");
    // The page leaves for the others, where the notice offers Undo (#876).
    expect(navigate).toHaveBeenCalledWith("/collections");
    expect(screen.getByText(/^Removed the Collection “Go”\. Its items are still/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await flush();
    expect(api.restoreCollection).toHaveBeenCalledWith("c1");
  });

  it("renames a Collection in a dialog from its More menu (#389)", async () => {
    let current: Collection = collection({});
    const updateCollection = vi.fn(async (_id: string, update: { name?: string }) => {
      if (update.name === "Taken") throw new Error("Another Collection has that name.");
      current = { ...current, ...update } as Collection;
      return current;
    });
    const api: Api = {
      ...emptyApi(),
      getCollection: vi.fn(async () => ({ collection: current, items: [] })),
      updateCollection,
    };
    render(<CollectionPage api={api} collectionId="c1" />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "More for this Collection" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename…" }));
    const dialog = screen.getByRole("dialog", { name: "Rename Collection" });
    const field = within(dialog).getByLabelText("Collection name") as HTMLInputElement;
    expect(field.value).toBe("Go");

    // The same name changes nothing and asks nothing of the server.
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await flush();
    expect(updateCollection).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    // A name another Collection has is said in the dialog, which stays.
    fireEvent.click(screen.getByRole("button", { name: "More for this Collection" }));
    fireEvent.click(screen.getByRole("button", { name: "Rename…" }));
    const again = () => screen.getByRole("dialog", { name: "Rename Collection" });
    fireEvent.change(within(again()).getByLabelText("Collection name"), {
      target: { value: "Taken" },
    });
    fireEvent.click(within(again()).getByRole("button", { name: "Rename" }));
    await flush();
    expect(within(again()).getByRole("alert").textContent).toBe(
      "Another Collection has that name.",
    );

    fireEvent.change(within(again()).getByLabelText("Collection name"), {
      target: { value: "  Rust  " },
    });
    fireEvent.click(within(again()).getByRole("button", { name: "Rename" }));
    await flush();
    expect(updateCollection).toHaveBeenLastCalledWith("c1", { name: "Rust" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Rust" })).toBeTruthy();
  });
});

describe("the item's details", () => {
  const link: Link = {
    id: "l1",
    source: {
      type: "highlight",
      id: "h1",
      itemId: "item1",
      title: "Errors are values",
      quote: "errors are values",
    },
    target: {
      type: "highlight",
      id: "h2",
      itemId: "item2",
      title: "Exceptions",
      quote: "exceptions hide control flow",
    },
    relation: { key: "contradicts", name: "contradicts" },
    explanation: "One treats errors as values, the other hides them in control flow.",
    evidence: { source: "errors are values", target: "exceptions hide control flow" },
    confidence: 0.9,
    decidedBy: "decision",
    dismissed: false,
    createdAt: 1,
  };

  it("shows renditions, tags and Topics, and dismisses a link", async () => {
    const api: Api = {
      ...emptyApi(),
      getEnrichment: vi.fn(async () => ({
        itemId: "item1",
        summary: "Go treats errors as ordinary values.",
        keyPoints: ["Errors are values", "Program with them"],
        whyItMatters: "You write Go parsers.",
        tags: [{ id: "g", name: "go" }],
        topics: [{ id: "t1", name: "Programming", description: "" }],
      })),
      itemLinks: vi.fn(async () => ({ links: [link] })),
    };
    render(<ItemDetails api={api} item={ITEM} onItem={() => {}} />);
    await flush();
    expect(screen.getByText("Go treats errors as ordinary values.")).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Key points" })).getAllByRole("listitem"),
    ).toHaveLength(2);
    expect(screen.getByText(/You write Go parsers/)).toBeTruthy();
    expect(screen.getByText("Programming").getAttribute("href")).toBe("/topics/t1");
    expect(screen.getByTestId("tags").textContent).toBe("#go");

    const links = screen.getByRole("region", { name: "Links" });
    expect(within(links).getByText("contradicts")).toBeTruthy();
    expect(within(links).getByText("Exceptions").getAttribute("href")).toBe("/items/item2");
    fireEvent.click(within(links).getByText("Dismiss"));
    await flush();
    expect(api.dismissLink).toHaveBeenCalledWith("l1");
    expect(screen.queryByRole("region", { name: "Links" })).toBeNull();
  });

  it("says why there is no summary, and offers to try one that failed again (#1034)", async () => {
    const none = {
      itemId: "item1",
      summary: null,
      keyPoints: [],
      whyItMatters: null,
      tags: [],
      topics: [],
    };
    const onItem = vi.fn();
    const api: Api = {
      ...emptyApi(),
      getEnrichment: vi.fn(async () => none),
      getItem: vi.fn(async () => ({ ...ITEM, enrichment: "pending" as const })),
      enrich: vi.fn(async () => {}),
    };
    const draw = (over: Partial<typeof ITEM>) => (
      <ItemDetails api={api} item={{ ...ITEM, status: "ready", ...over }} onItem={onItem} />
    );
    const { rerender } = render(draw({ enrichment: "skipped", doNotProcess: true }));
    await flush();
    expect(screen.getByText(/marked “Do not process”/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Summarise" })).toBeNull();

    rerender(draw({ enrichment: "skipped" }));
    await flush();
    expect(screen.getByText("There is too little text here to summarise.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Summarise" })).toBeNull();

    rerender(draw({ enrichment: "failed" }));
    await flush();
    expect(screen.getByText("The summary could not be made.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Summarise" }));
    await flush();
    expect(api.enrich).toHaveBeenCalledWith("item1");
    expect(onItem).toHaveBeenCalledWith(expect.objectContaining({ enrichment: "pending" }));

    rerender(draw({ enrichment: "pending" }));
    await flush();
    expect(screen.getByText("Summarising and organising…")).toBeTruthy();
    expect(screen.queryByText("The summary could not be made.")).toBeNull();
  });

  it("keeps both of two quick clicks on Collection chips (#275)", async () => {
    let finish: (() => void) | null = null;
    const setItemCollections = vi.fn(
      (_id: string, ids: string[]) =>
        new Promise<string[]>((resolve) => {
          finish = () => resolve(ids);
        }),
    );
    const api: Api = {
      ...emptyApi(),
      listCollections: vi.fn(async () => ({
        collections: [collection({}), collection({ id: "c2", name: "Rust" })],
      })),
      setItemCollections,
    };
    render(<ItemDetails api={api} item={ITEM} onItem={vi.fn()} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    fireEvent.click(screen.getByRole("button", { name: "Rust" }));
    await flush();
    expect(setItemCollections).toHaveBeenCalledTimes(1);
    await act(async () => finish?.());
    expect(setItemCollections).toHaveBeenLastCalledWith("item1", ["c1", "c2"]);
    await act(async () => finish?.());
    expect(screen.getByRole("button", { name: "Rust" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Go" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("puts the item in Collections and sets its flags", async () => {
    const onItem = vi.fn();
    const api: Api = {
      ...emptyApi(),
      listCollections: vi.fn(async () => ({ collections: [collection({})] })),
      updateItem: vi.fn(async (_id, update) => ({ ...ITEM, ...update }) as Item),
    };
    render(<ItemDetails api={api} item={ITEM} onItem={onItem} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await flush();
    expect(api.setItemCollections).toHaveBeenCalledWith("item1", ["c1"]);
    expect(screen.getByRole("button", { name: "Go" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByLabelText("Not for publication"));
    await flush();
    expect(api.updateItem).toHaveBeenCalledWith("item1", { notForPublication: true });
    expect(onItem).toHaveBeenCalledWith(expect.objectContaining({ notForPublication: true }));
  });
});
