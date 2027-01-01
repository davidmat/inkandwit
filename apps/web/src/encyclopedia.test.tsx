import type {
  EncyclopediaIndex,
  Item,
  Note,
  Page,
  PageComment,
  PageSummary,
} from "@library/schema";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Api, ApiError } from "./api";
import {
  ANSWER_POLL_LIMIT_MS,
  ANSWER_POLL_MS,
  CHANGED_SHOWN,
  changeLine,
  EncyclopediaHome,
  EncyclopediaPage,
  FOUND_SHOWN,
  homeHref,
  numberRuns,
  PageBody,
  pagesNamed,
  relationLabel,
  TopicRedirect,
} from "./Encyclopedia";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  clearNotices();
});

/** A home with one kind, for what is asked of a kind's list. */
const CONCEPTS: EncyclopediaIndex = {
  kinds: [{ key: "concept", name: "Concept", pages: 450 }],
  topics: [],
  recent: [],
  total: 450,
};

const flush = () => act(async () => {});

const summary = (over: Partial<PageSummary> = {}): PageSummary => ({
  id: "p1",
  kind: "concept",
  title: "Link rot",
  summary: "Links that stop working.",
  status: "active",
  itemId: null,
  topicId: null,
  revision: 2,
  unreadOnly: false,
  updatedAt: 1_765_000_000_000,
  ...over,
});

const ITEM: Item = {
  id: "item1",
  type: "article",
  url: "https://example.com/rot",
  title: "Link rot and archiving",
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

const note: Note = {
  id: "n1",
  itemId: null,
  targetType: "page",
  targetId: "p1",
  body: "My own view.",
  createdAt: 1,
  updatedAt: 1,
};

const comment: PageComment = {
  id: "c1",
  pageId: "p1",
  kind: "correction",
  mark: null,
  quote: "stop working",
  anchored: true,
  start: 10,
  end: 22,
  author: "owner",
  origin: null,
  state: "answered",
  messages: [
    { id: "m1", author: "owner", body: "Say how many.", revision: null, createdAt: 1 },
    { id: "m2", author: "librarian", body: "Added the share.", revision: 2, createdAt: 2 },
  ],
  moves: [],
  createdAt: 1,
  updatedAt: 2,
};

const PAGE: Page = {
  ...summary(),
  body: "Half of all links stop working within a decade [highlight:h1].\n\n## Archiving\n\nA snapshot keeps the text [item:item1].\n\n- Saved pages <b>stay</b> [item:item1].",
  citations: [
    {
      type: "highlight",
      id: "h1",
      itemId: "item1",
      title: "Link rot and archiving",
      quote: "Half of all links",
      shelf: "reading",
      asOf: null,
      capture: null,
    },
    {
      type: "item",
      id: "item1",
      itemId: "item1",
      title: "Link rot and archiving",
      quote: null,
      shelf: "reading",
      asOf: null,
      capture: null,
    },
  ],
  links: [
    {
      id: "l1",
      relation: { key: "part_of", name: "part of" },
      direction: "out",
      page: { id: "t1", kind: "topic", title: "Web archiving" },
      explanation: "Filed under its Topic",
    },
  ],
  notes: [note],
  comments: [comment],
  revisions: [
    { revision: 2, cause: "comment", activityId: "a2", reason: null, createdAt: 2 },
    { revision: 1, cause: "compile", activityId: "a1", reason: null, createdAt: 1 },
  ],
  item: null,
  topicItems: [],
  mergedInto: null,
  generatedAt: 2,
  createdAt: 1,
};

describe("the Encyclopedia's home", () => {
  const INDEX: EncyclopediaIndex = {
    kinds: [
      { key: "concept", name: "Concept", pages: 3 },
      { key: "person", name: "Person", pages: 0 },
      { key: "topic", name: "Topic", pages: 1 },
    ],
    topics: [
      {
        page: summary({ id: "t1", kind: "topic", title: "Web archiving" }),
        items: 4,
        pages: [summary()],
      },
    ],
    recent: [
      {
        page: summary(),
        cause: "upkeep",
        causes: ["upkeep", "compile"],
        changes: 5,
        createdAt: Date.now(),
      },
    ],
    total: 4,
  };

  it("lists pages by kind and Topic, shows recent changes and searches pages", async () => {
    const api: Api = { ...emptyApi(), encyclopedia: vi.fn(async () => INDEX) };
    render(<EncyclopediaHome api={api} />);
    await flush();
    const kinds = screen.getByRole("navigation", { name: "Kinds of page" });
    expect(within(kinds).getByText("Concept").getAttribute("href")).toBe(
      "/encyclopedia?kind=concept",
    );
    expect(within(kinds).queryByText("Person")).toBeNull(); // no pages of that kind yet
    const topics = screen.getByRole("region", { name: "Topics" });
    expect(within(topics).getByText("Web archiving").getAttribute("href")).toBe("/encyclopedia/t1");
    expect(within(topics).getByText("4 items · 1 page")).toBeTruthy();
    // A changed page is listed once, with what it says, what changed and how often (#377).
    const recent = screen.getByRole("region", { name: "Recent changes" });
    expect(within(recent).getByText("Link rot").getAttribute("href")).toBe("/encyclopedia/p1");
    expect(within(recent).getByText(summary().summary)).toBeTruthy();
    const line = within(recent).getByText(/^Concept · tidied up, new material added · 5 changes/);
    expect(line.textContent).toBe(
      "Concept · tidied up, new material added · 5\u00a0changes\u00a0this\u00a0week · just now",
    );
    // When it changed is said as every age is, with the exact moment for a pointer (#380).
    expect(line.querySelector("time")?.getAttribute("title")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Earlier changes" })).toBeNull();
    const search = screen.getByRole("form", { name: "Search the Encyclopedia" });
    expect(search.getAttribute("action")).toBe("/search");
    expect((within(search).getByDisplayValue("page") as HTMLInputElement).name).toBe("kind");
  });

  it("leads with six changed pages and what they say, and lists the rest as rows (#377)", async () => {
    const now = Date.now();
    const recent: EncyclopediaIndex["recent"] = Array.from({ length: 8 }, (_, n) => ({
      page: summary({ id: `p${n}`, title: `Page ${n}`, summary: `What page ${n} says.` }),
      cause: "compile" as const,
      causes: ["compile" as const],
      changes: 1,
      createdAt: now - n * 1000,
    }));
    const api: Api = { ...emptyApi(), encyclopedia: vi.fn(async () => ({ ...INDEX, recent })) };
    render(<EncyclopediaHome api={api} />);
    await flush();
    const lead = screen.getByRole("region", { name: "Recent changes" });
    expect(within(lead).getAllByRole("link")).toHaveLength(CHANGED_SHOWN);
    for (let n = 0; n < CHANGED_SHOWN; n++)
      expect(within(lead).getByText(`What page ${n} says.`)).toBeTruthy();
    // The changed pages come before the index of Topics; the earlier ones after it, as rows.
    const sections = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(sections).toEqual(["Recent changes", "Topics", "Earlier changes"]);
    const earlier = screen.getByRole("region", { name: "Earlier changes" });
    expect(
      within(earlier)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Page 6", "Page 7"]);
    expect(within(earlier).queryByText("What page 6 says.")).toBeNull();
  });

  it("says a change in plain words", () => {
    const changed = (over: Partial<EncyclopediaIndex["recent"][number]>) => ({
      page: summary(),
      cause: "compile" as const,
      causes: ["compile" as const],
      changes: 1,
      createdAt: Date.now() - 60_000,
      ...over,
    });
    // One change needs no count.
    expect(changeLine(changed({}), INDEX.kinds)).toBe("Concept · new material added");
    expect(changeLine(changed({ causes: ["comment", "upkeep"], changes: 3 }), INDEX.kinds)).toBe(
      "Concept · revised after your comment, tidied up · 3\u00a0changes\u00a0this\u00a0week",
    );
    // A page that did not change this week says what its latest change was.
    expect(
      changeLine(
        changed({ cause: "merge", causes: [], changes: 0, page: summary({ kind: "essay" }) }),
        INDEX.kinds,
      ),
    ).toBe("essay · after a merge");
  });

  it("lists the pages of one kind", async () => {
    const api: Api = {
      ...emptyApi(),
      encyclopedia: vi.fn(async () => INDEX),
      pages: vi.fn(async () => ({ pages: [summary()], next: null })),
    };
    render(<EncyclopediaHome api={api} kind="concept" />);
    await flush();
    expect(api.pages).toHaveBeenCalledWith({ kind: "concept", limit: 200 });
    expect(screen.getByRole("list", { name: "Concept pages" })).toBeTruthy();
  });
});

describe("the Encyclopedia's home finds a page by its name as it is typed (#387)", () => {
  const INDEX: EncyclopediaIndex = {
    kinds: [
      { key: "concept", name: "Concept", pages: 3 },
      { key: "person", name: "Person", pages: 1 },
    ],
    topics: [],
    recent: [],
    total: 4,
  };
  const PAGES = [
    summary({ id: "p1", title: "Link rot" }),
    summary({ id: "p2", title: "The rotten link", unreadOnly: true }),
    summary({ id: "p3", kind: "person", title: "Émile Rot" }),
    summary({ id: "p4", title: "Archiving" }),
  ];
  const withPages = (over: Partial<Api> = {}): Api => ({
    ...emptyApi(),
    encyclopedia: vi.fn(async () => INDEX),
    pages: vi.fn(async () => ({ pages: PAGES, next: null })),
    ...over,
  });
  const field = () => screen.getByRole("searchbox", { name: "Search the Encyclopedia" });
  const found = () =>
    within(screen.getByRole("list", { name: "Pages found" }))
      .getAllByRole("link")
      .map((link) => link.textContent);

  it("names what holds every word typed, the names that begin with it first", () => {
    const named = (words: string) => pagesNamed(PAGES, words).map((page) => page.title);
    expect(named("rot")).toEqual(["Link rot", "The rotten link", "Émile Rot"]);
    // Every word, in any order, with no case and no accent.
    expect(named("LINK rot")).toEqual(["Link rot", "The rotten link"]);
    expect(named("emile")).toEqual(["Émile Rot"]);
    // A name that begins with what was typed comes before one that only holds it.
    expect(named("the")).toEqual(["The rotten link"]);
    expect(named("ar")).toEqual(["Archiving"]);
    expect(named("  ")).toEqual([]);
  });

  it("has no Search button, and reads the pages' names only once something is typed", async () => {
    const api = withPages();
    render(<EncyclopediaHome api={api} />);
    await flush();
    expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
    expect(api.pages).not.toHaveBeenCalled();
    fireEvent.change(field(), { target: { value: "rot" } });
    await flush();
    expect(api.pages).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "Pages named “rot”" })).toBeTruthy();
    expect(found()).toEqual(["Link rot", "The rotten link", "Émile Rot"]);
    // Across kinds each tile names its kind as the chips do, and what else there is to say.
    const tiles = screen.getByRole("list", { name: "Pages found" });
    expect(within(tiles).getAllByRole("listitem")[1]?.textContent).toContain(
      "Concept · rests on unread sources",
    );
    expect(within(tiles).getAllByRole("listitem")[2]?.textContent).toContain("Person");
    expect(screen.getByRole("status").textContent).toBe("3 pages found");
    // More letters narrow it with no further request.
    fireEvent.change(field(), { target: { value: "rott" } });
    expect(found()).toEqual(["The rotten link"]);
    expect(api.pages).toHaveBeenCalledTimes(1);
    // The field emptied, the home is back.
    fireEvent.change(field(), { target: { value: "" } });
    expect(screen.queryByRole("list", { name: "Pages found" })).toBeNull();
  });

  it("finds among the pages of the kind chosen, and keeps what is typed in the chips' addresses", async () => {
    render(<EncyclopediaHome api={withPages()} kind="person" find="rot" />);
    await flush();
    expect(screen.getByRole("heading", { name: "Person pages named “rot”" })).toBeTruthy();
    expect(found()).toEqual(["Émile Rot"]);
    // A list of one kind does not say the kind on every tile.
    expect(screen.getByRole("list", { name: "Pages found" }).textContent).not.toContain("Person");
    const kinds = screen.getByRole("navigation", { name: "Kinds of page" });
    expect(within(kinds).getByRole("link", { name: /^All/ }).getAttribute("href")).toBe(
      "/encyclopedia?find=rot",
    );
    expect(
      within(kinds)
        .getByRole("link", { name: /^Concept/ })
        .getAttribute("href"),
    ).toBe("/encyclopedia?kind=concept&find=rot");
  });

  it("writes an address the router reads back as the words typed", () => {
    expect(homeHref(undefined, "")).toBe("/encyclopedia");
    expect(homeHref("concept", " ")).toBe("/encyclopedia?kind=concept");
    expect(homeHref(undefined, "link rot")).toBe("/encyclopedia?find=link+rot");
    // The router reads a bare 2026 as a number and a bare true as yes: such a name is quoted.
    expect(homeHref(undefined, "2026")).toBe(`/encyclopedia?find=${encodeURIComponent('"2026"')}`);
    expect(homeHref(undefined, "true")).toBe(`/encyclopedia?find=${encodeURIComponent('"true"')}`);
  });

  it("says when no page has the name, and leads into what the pages say either way", async () => {
    render(<EncyclopediaHome api={withPages()} find="zebra" />);
    await flush();
    expect(screen.getByText("No page has “zebra” in its name.")).toBeTruthy();
    const into = screen.getByRole("link", { name: "Search what the pages say" });
    expect(into.getAttribute("href")).toBe("/search?kind=page&q=zebra");
    expect(screen.getAllByRole("link", { name: "Search what the pages say" })).toHaveLength(1);
    cleanup();
    render(<EncyclopediaHome api={withPages()} find="rot" />);
    await flush();
    expect(
      screen.getByRole("link", { name: "Search what the pages say" }).getAttribute("href"),
    ).toBe("/search?kind=page&q=rot");
  });

  it("goes into what the pages say on Enter, through the app's own link", async () => {
    render(<EncyclopediaHome api={withPages()} find="rot" />);
    await flush();
    const pressed = vi.fn((event: Event) => event.preventDefault());
    screen
      .getByRole("link", { name: "Search what the pages say" })
      .addEventListener("click", pressed);
    const form = screen.getByRole("form", { name: "Search the Encyclopedia" });
    // The form is not sent to the server, which would load the app again.
    expect(fireEvent.submit(form)).toBe(false);
    expect(pressed).toHaveBeenCalledTimes(1);
    // Nothing typed, nothing searched.
    fireEvent.change(field(), { target: { value: "" } });
    expect(fireEvent.submit(form)).toBe(false);
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it("reads every page's name, 200 at a time, and shows 60 of more with what narrows them", async () => {
    const many = Array.from({ length: 130 }, (_, n) => summary({ id: `m${n}`, title: `Rot ${n}` }));
    const pages = vi.fn(async ({ before }: { before?: string } = {}) =>
      before ? { pages: many.slice(70), next: null } : { pages: many.slice(0, 70), next: "c1" },
    ) as Api["pages"];
    render(<EncyclopediaHome api={withPages({ pages })} find="rot" />);
    await flush();
    expect(pages).toHaveBeenCalledTimes(2);
    expect(pages).toHaveBeenLastCalledWith({ limit: 200, before: "c1" });
    expect(found()).toHaveLength(FOUND_SHOWN);
    expect(screen.getByText("The first 60 of 130: more of the name narrows them.")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("130 pages found");
  });

  it("offers Try again when the names cannot be read", async () => {
    const pages = vi
      .fn()
      .mockRejectedValueOnce(new Error("The pages are down."))
      .mockResolvedValue({ pages: PAGES, next: null }) as Api["pages"];
    render(<EncyclopediaHome api={withPages({ pages })} find="rot" />);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("The pages are down.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(found()).toHaveLength(3);
  });

  it("follows the address only where the field did not send it", async () => {
    const sent: string[] = [];
    const api = withPages();
    const at = (find: string) => (
      <EncyclopediaHome api={api} find={find} onFind={(words) => sent.push(words)} />
    );
    const { rerender } = render(at(""));
    await flush();
    // Two letters typed before the address said the first one back.
    fireEvent.change(field(), { target: { value: "r" } });
    fireEvent.change(field(), { target: { value: "ro" } });
    expect(sent).toEqual(["r", "ro"]);
    rerender(at("r"));
    expect((field() as HTMLInputElement).value).toBe("ro");
    rerender(at("ro"));
    expect((field() as HTMLInputElement).value).toBe("ro");
    // The sidebar's link to the Encyclopedia: an address the field did not send empties it.
    rerender(at(""));
    expect((field() as HTMLInputElement).value).toBe("");
    // An address that skipped a letter leaves nothing behind to be taken for an echo later.
    fireEvent.change(field(), { target: { value: "a" } });
    fireEvent.change(field(), { target: { value: "ar" } });
    rerender(at("ar"));
    rerender(at("a"));
    expect((field() as HTMLInputElement).value).toBe("a");
  });

  it("says a page's kind as a word, and no kind on a tile of a list of one kind", async () => {
    const api = withPages({
      pages: vi.fn(async () => ({
        pages: [summary(), summary({ id: "p2", title: "Unread", unreadOnly: true })],
        next: null,
      })),
    });
    render(<EncyclopediaHome api={api} kind="concept" />);
    await flush();
    const tiles = within(screen.getByRole("list", { name: "Concept pages" })).getAllByRole(
      "listitem",
    );
    expect(tiles[0]?.textContent).toBe("Link rotLinks that stop working.");
    expect(tiles[1]?.querySelector("small")?.textContent).toBe("Rests on unread sources");
  });
});

describe("answers that come after the reader moved on (#275)", () => {
  const INDEX_FOR_RACES: EncyclopediaIndex = {
    kinds: [
      { key: "concept", name: "Concept", pages: 1 },
      { key: "topic", name: "Topic", pages: 1 },
    ],
    topics: [],
    recent: [],
    total: 2,
  };

  it("shows the kind chosen last, not a list that answered late", async () => {
    let finishConcepts: (list: { pages: PageSummary[]; next: null }) => void = () => {};
    const api: Api = {
      ...emptyApi(),
      encyclopedia: vi.fn(async () => INDEX_FOR_RACES),
      pages: vi.fn(({ kind }: { kind?: string }) =>
        kind === "concept"
          ? new Promise<{ pages: PageSummary[]; next: null }>((resolve) => {
              finishConcepts = resolve;
            })
          : Promise.resolve({
              pages: [summary({ id: "t1", kind: "topic", title: "Web archiving" })],
              next: null,
            }),
      ) as Api["pages"],
    };
    const { rerender } = render(<EncyclopediaHome api={api} kind="concept" />);
    await flush();
    rerender(<EncyclopediaHome api={api} kind="topic" />);
    await flush();
    expect(screen.getByRole("list", { name: "Topic pages" }).textContent).toContain(
      "Web archiving",
    );
    await act(async () => finishConcepts({ pages: [summary({ title: "Too late" })], next: null }));
    expect(screen.queryByText("Too late")).toBeNull();
    expect(screen.getByRole("list", { name: "Topic pages" }).textContent).toContain(
      "Web archiving",
    );
  });

  it("does not move a reader who left a Topic's address before its page was found", async () => {
    let finish: (list: { pages: PageSummary[]; next: null }) => void = () => {};
    const api: Api = {
      ...emptyApi(),
      pages: vi.fn(
        () =>
          new Promise<{ pages: PageSummary[]; next: null }>((resolve) => {
            finish = resolve;
          }),
      ) as Api["pages"],
    };
    const go = vi.fn();
    const { unmount } = render(<TopicRedirect api={api} topicId="topic-1" go={go} />);
    unmount();
    await act(async () =>
      finish({ pages: [summary({ id: "t1", kind: "topic", topicId: "topic-1" })], next: null }),
    );
    expect(go).not.toHaveBeenCalled();
  });
});

describe("a page", () => {
  it("numbers each citation and lists its sources, and renders text, never HTML", () => {
    const { container } = render(<PageBody body={PAGE.body} citations={PAGE.citations} />);
    const marks = [...container.querySelectorAll("sup.cite a")].map((a) => [
      a.textContent,
      a.getAttribute("href"),
    ]);
    expect(marks).toEqual([
      ["1", "/items/item1#highlight-h1"],
      ["2", "/items/item1"],
      ["2", "/items/item1"],
    ]);
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain("<b>stay</b>");
    // One source: the item, cited as itself and by one highlight, under the numbers of both.
    const sources = screen.getByRole("region", { name: "Sources" });
    const groups = [...sources.querySelectorAll(".source-groups > li")];
    expect(groups).toHaveLength(1);
    expect(groups[0]?.querySelector(".source-numbers")?.textContent).toBe("Cited as 1, 2");
    expect(
      within(sources).getByRole("link", { name: "Link rot and archiving" }).getAttribute("href"),
    ).toBe("/items/item1");
    expect(sources.querySelector("summary")?.textContent).toBe("1 highlight");
  });

  it("lists a source once, however many of its passages the page cites (#366)", () => {
    const cite = (type: "item" | "highlight" | "note", id: string, itemId: string, of: string) => ({
      type,
      id,
      itemId,
      title: of,
      quote: type === "item" ? null : `What ${id} says`,
      shelf: "done" as const,
      asOf:
        type === "note"
          ? { day: "2026-12-02", basis: "written" as const }
          : { day: "2021-05-04", basis: "published" as const },
      capture: null,
    });
    render(
      <PageBody
        body="One [highlight:h1]. Two [item:b]. Three [highlight:h2]. Four [note:n1]. Five [highlight:h3]. Six [item:gone]."
        citations={[
          cite("highlight", "h1", "a", "Raft in 2021"),
          cite("item", "b", "b", "Paxos made simple"),
          cite("highlight", "h2", "a", "Raft in 2021"),
          cite("note", "n1", "a", "Raft in 2021"),
          cite("highlight", "h3", "a", "Raft in 2021"),
        ]}
      />,
    );
    const sources = screen.getByRole("region", { name: "Sources" });
    const groups = [...sources.querySelectorAll(".source-groups > li")];
    // In the order each is first cited; what left the library still has its number.
    expect(groups.map((g) => g.querySelector(".source-title")?.textContent)).toEqual([
      "Raft in 2021",
      "Paxos made simple",
      "No longer in the library",
    ]);
    expect(groups.map((g) => g.querySelector(".source-numbers")?.textContent)).toEqual([
      "Cited as 1, 3–5",
      "Cited as 2",
      "Cited as 6",
    ]);
    const raft = groups[0] as HTMLElement;
    expect(raft.querySelector(".source-head .meta")?.textContent).toMatch(
      /^Read · published .*2021/,
    );
    expect(raft.querySelector("summary")?.textContent).toBe("3 highlights and 1 note");
    // Folded away, each passage keeps its own number, its words and a way to it.
    const passages = [...raft.querySelectorAll("details li")];
    expect(passages.map((li) => li.getAttribute("value"))).toEqual(["1", "3", "4", "5"]);
    expect(passages[2]?.textContent).toMatch(/What n1 says.*your note, written .*2026/);
    expect(passages[0]?.textContent).not.toMatch(/published/);
    expect(
      within(passages[0] as HTMLElement)
        .getByRole("link")
        .getAttribute("href"),
    ).toBe("/items/a#highlight-h1");
    // An item cited as itself and nothing more has nothing to unfold.
    expect(groups[1]?.querySelector("details")).toBeNull();
    expect(raft.querySelectorAll('a[href="/items/a"]')).toHaveLength(1);
  });

  it("writes a source's numbers as runs", () => {
    expect(numberRuns([3])).toBe("3");
    expect(numberRuns([1, 2])).toBe("1, 2");
    expect(numberRuns([1, 2, 3, 4])).toBe("1–4");
    expect(numberRuns([2, 5, 6, 7, 9, 10])).toBe("2, 5–7, 9, 10");
  });

  it("puts the comment box under the text and the member's own first beside it (#366)", async () => {
    const items = Array.from({ length: 40 }, (_, i) => ({
      ...ITEM,
      id: `t${i}`,
      title: `Item ${i + 1}`,
    }));
    const api: Api = {
      ...emptyApi(),
      page: vi.fn(async () => ({ ...PAGE, kind: "topic", topicItems: items })),
    };
    render(<EncyclopediaPage api={api} pageId="p1" />);
    await flush();
    const after = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const text = document.querySelector(".page-body") as Element;
    const form = screen.getByRole("form", { name: "New comment" });
    const topic = screen.getByRole("region", { name: "Items in this Topic" });
    expect(text.parentElement?.nextElementSibling).toBe(form);
    expect(after(form, topic)).toBe(true);
    const rail = screen.getByRole("complementary", { name: "About this page" });
    expect(
      [...rail.children].map((section) => section.getAttribute("aria-label") ?? section.tagName),
    ).toEqual(["Related pages", "Your notes", "Comments", "Sources", "DETAILS"]);

    // Five of the Topic's items, and the rest when asked for.
    expect(within(topic).getAllByRole("listitem")).toHaveLength(5);
    const all = within(topic).getByRole("button", { name: "Show all 40" });
    expect(all.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(all);
    expect(within(topic).getAllByRole("listitem")).toHaveLength(40);
    fireEvent.click(within(topic).getByRole("button", { name: "Show the first five" }));
    expect(within(topic).getAllByRole("listitem")).toHaveLength(5);
  });

  it("shows a Topic's six or seven items without a button", async () => {
    const items = Array.from({ length: 7 }, (_, i) => ({ ...ITEM, id: `t${i}` }));
    const api: Api = { ...emptyApi(), page: vi.fn(async () => ({ ...PAGE, topicItems: items })) };
    render(<EncyclopediaPage api={api} pageId="p1" />);
    await flush();
    const topic = screen.getByRole("region", { name: "Items in this Topic" });
    expect(within(topic).getAllByRole("listitem")).toHaveLength(7);
    expect(within(topic).queryByRole("button")).toBeNull();
  });

  it('reads a relation from each end, never as its name with "(from)" (#384)', () => {
    const implementsIt = { key: "implements", name: "implements" };
    expect(relationLabel(implementsIt, "out")).toBe("Implements");
    expect(relationLabel(implementsIt, "in")).toBe("Implemented by");
    expect(relationLabel({ key: "example_of", name: "example of" }, "in")).toBe("Examples");
    expect(relationLabel({ key: "links_to", name: "links to" }, "in")).toBe("Linked from");
    // A relation the Librarian added has only its name, which reads from the page it starts on.
    const added = { key: "influenced", name: "influenced" };
    expect(relationLabel(added, "out")).toBe("Influenced");
    expect(relationLabel(added, "in")).toBe("Influenced this page");
  });

  it("keeps the owner's notes apart, links pages, and shows comment threads", async () => {
    const api: Api = { ...emptyApi(), page: vi.fn(async () => PAGE) };
    render(<EncyclopediaPage api={api} pageId="p1" />);
    await flush();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Link rot");
    const notes = screen.getByRole("region", { name: "Your notes" });
    expect(within(notes).getByText("My own view.")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Related pages" }).textContent).toContain(
      "Part of: Web archiving",
    );
    const comments = screen.getByRole("region", { name: "Comments" });
    expect(within(comments).getByText("Added the share.")).toBeTruthy();
    expect(within(comments).getByText(/answered/)).toBeTruthy();
    // There is no way to edit the page itself: its body has no control.
    const body = document.querySelector(".page-body");
    expect(body?.querySelectorAll("button, textarea, input, [contenteditable]")).toHaveLength(0);
  });

  it("sends a comment on the whole page and a reply to a thread", async () => {
    const api: Api = {
      ...emptyApi(),
      page: vi.fn(async () => PAGE),
      commentOnPage: vi.fn(async () => comment),
      replyToComment: vi.fn(async () => comment),
    };
    render(<EncyclopediaPage api={api} pageId="p1" />);
    await flush();
    const form = screen.getByRole("form", { name: "New comment" });
    fireEvent.click(within(form).getByLabelText("Question"));
    fireEvent.change(within(form).getByLabelText("Your comment"), {
      target: { value: "Which court opinions?" },
    });
    fireEvent.click(within(form).getByText("Send to the Librarian"));
    await flush();
    expect(api.commentOnPage).toHaveBeenCalledWith("p1", {
      kind: "question",
      body: "Which court opinions?",
    });

    fireEvent.change(screen.getByLabelText("Reply"), { target: { value: "Thanks" } });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await flush();
    expect(api.replyToComment).toHaveBeenCalledWith("c1", "Thanks");
  });

  it("draws a note as a row with one menu, as the reader's details do", async () => {
    const deleteNote = vi.fn(async () => undefined);
    const editNote = vi.fn(async () => note);
    const api: Api = { ...emptyApi(), page: vi.fn(async () => PAGE), deleteNote, editNote };
    render(<EncyclopediaPage api={api} pageId="p1" />);
    await flush();
    const notes = screen.getByRole("region", { name: "Your notes" });
    const row = within(notes).getByText("My own view.").closest("li") as HTMLElement;
    // The row holds the note's words and one button: no Edit and Remove beside every note.
    expect(
      within(row)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["More for this note"]);
    fireEvent.click(within(row).getByRole("button", { name: "More for this note" }));
    fireEvent.click(within(row).getByRole("button", { name: "Edit note" }));
    const field = within(row).getByLabelText("Note") as HTMLTextAreaElement;
    expect(field.value).toBe("My own view.");
    fireEvent.change(field, { target: { value: "My own view, revised." } });
    fireEvent.click(within(row).getByRole("button", { name: "Save note" }));
    await flush();
    expect(editNote).toHaveBeenCalledWith("n1", "My own view, revised.");
    fireEvent.click(within(row).getByRole("button", { name: "More for this note" }));
    fireEvent.click(within(row).getByRole("button", { name: "Remove note" }));
    await flush();
    expect(deleteNote).toHaveBeenCalledWith("n1");
  });

  it("says a comment that could not be sent in a notice, and keeps what was typed (decision 907)", async () => {
    const api: Api = {
      ...emptyApi(),
      page: vi.fn(async () => PAGE),
      commentOnPage: vi.fn(async () => {
        throw new Error("Ink & Wit could not answer just now.");
      }),
    };
    render(
      <>
        <EncyclopediaPage api={api} pageId="p1" />
        <Notices />
      </>,
    );
    await flush();
    const form = screen.getByRole("form", { name: "New comment" });
    const field = within(form).getByLabelText("Your comment") as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "Which court opinions?" } });
    fireEvent.click(within(form).getByText("Send to the Librarian"));
    await flush();
    const card = document.querySelector(".notice-card") as HTMLElement;
    expect(card.textContent).toContain("Ink & Wit could not answer just now.");
    // Nothing is written above the title, out of sight of the form it is about.
    expect(screen.getByRole("article").querySelector('[role="alert"]')).toBeNull();
    expect(field.value).toBe("Which court opinions?");
  });

  it("looks for the Librarian's answer while a comment waits, then stops", async () => {
    vi.useFakeTimers();
    try {
      const waiting: Page = {
        ...PAGE,
        comments: [{ ...comment, state: "open", messages: comment.messages.slice(0, 1) }],
      };
      const page = vi.fn(async () => waiting);
      const api: Api = { ...emptyApi(), page };
      render(<EncyclopediaPage api={api} pageId="p1" />);
      await flush();
      expect(screen.getByText(/waiting for the Librarian/)).toBeTruthy();
      page.mockResolvedValue(PAGE);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ANSWER_POLL_MS);
      });
      expect(screen.getByText("Added the share.")).toBeTruthy();
      const calls = page.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ANSWER_POLL_MS * 3);
      });
      expect(page.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it("looks for the answer to a reopened comment too (PR 107 review)", async () => {
    vi.useFakeTimers();
    try {
      const reopened: Page = { ...PAGE, comments: [{ ...comment, state: "reopened" }] };
      const page = vi.fn(async () => reopened);
      render(<EncyclopediaPage api={{ ...emptyApi(), page }} pageId="p1" />);
      await flush();
      const calls = page.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ANSWER_POLL_MS);
      });
      expect(page.mock.calls.length).toBeGreaterThan(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a failed look and stops looking after a while (PR 107 review)", async () => {
    vi.useFakeTimers();
    try {
      const waiting: Page = {
        ...PAGE,
        comments: [{ ...comment, state: "open", messages: comment.messages.slice(0, 1) }],
      };
      const page = vi.fn(async () => waiting);
      render(<EncyclopediaPage api={{ ...emptyApi(), page }} pageId="p1" />);
      await flush();
      page.mockRejectedValueOnce(new Error("offline"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ANSWER_POLL_MS);
      });
      expect(screen.getByText(/waiting for the Librarian/)).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ANSWER_POLL_LIMIT_MS + ANSWER_POLL_MS);
      });
      const calls = page.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ANSWER_POLL_MS * 5);
      });
      expect(page.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers no Undo for an archive whose item was deleted since, and shows a failed Delete", async () => {
    const moves = (shelf: "stacks" | null) => ({
      ...PAGE,
      comments: [
        {
          ...comment,
          moves: [
            {
              activityId: "a1",
              action: "archive_item" as const,
              itemId: "item1",
              title: "request/request",
              shelf,
              undone: false,
            },
          ],
        },
      ],
    });
    const deleted: Api = { ...emptyApi(), page: vi.fn(async () => moves(null)) };
    render(<EncyclopediaPage api={deleted} pageId="p1" />);
    await flush();
    let comments = screen.getByRole("region", { name: "Comments" });
    expect(within(comments).queryByRole("button", { name: "Undo" })).toBeNull();
    cleanup();

    const failing: Api = {
      ...emptyApi(),
      page: vi.fn(async () => moves("stacks")),
      deleteItem: vi.fn(async () => {
        throw new Error("Could not delete it just now.");
      }),
    };
    render(<EncyclopediaPage api={failing} pageId="p1" />);
    await flush();
    comments = screen.getByRole("region", { name: "Comments" });
    fireEvent.click(within(comments).getByRole("button", { name: "Delete" }));
    await flush();
    expect(within(comments).getByRole("status").textContent).toBe("Could not delete it just now.");
  });

  it("lists the items the Librarian moved for a comment, with Undo and Delete (walkthrough 5)", async () => {
    const moved: Page = {
      ...PAGE,
      comments: [
        {
          ...comment,
          moves: [
            {
              activityId: "a1",
              action: "archive_item",
              itemId: "item1",
              title: "request/request",
              shelf: "stacks",
              undone: false,
            },
          ],
        },
      ],
    };
    const api: Api = {
      ...emptyApi(),
      page: vi.fn(async () => moved),
      deleteItem: vi.fn(async () => {}),
      undo: vi.fn(async () => ({}) as Awaited<ReturnType<Api["undo"]>>),
    };
    render(<EncyclopediaPage api={api} pageId="p1" />);
    await flush();
    const comments = screen.getByRole("region", { name: "Comments" });
    expect(within(comments).getByText(/Archived/)).toBeTruthy();
    fireEvent.click(within(comments).getByRole("button", { name: "Delete" }));
    await flush();
    expect(api.deleteItem).toHaveBeenCalledWith("item1");
    expect(within(comments).getByRole("status").textContent).toContain(
      "Moved “request/request” to Deleted",
    );
    fireEvent.click(within(comments).getByRole("button", { name: "Undo" }));
    await flush();
    expect(api.undo).toHaveBeenCalledWith("a1");
  });

  it("offers a source page's item actions", async () => {
    const source: Page = {
      ...PAGE,
      kind: "source",
      item: ITEM,
      itemId: "item1",
      comments: [],
      links: [],
    };
    const api: Api = {
      ...emptyApi(),
      page: vi.fn(async () => source),
      moveToShelf: vi.fn(async () => ({ ...ITEM, shelf: "stacks" }) as Item),
      deleteItem: vi.fn(async () => {}),
    };
    render(<EncyclopediaPage api={api} pageId="p1" />);
    await flush();
    const item = screen.getByRole("region", { name: "The item" });
    fireEvent.click(within(item).getByText("Archive"));
    await flush();
    expect(api.moveToShelf).toHaveBeenCalledWith("item1", "stacks");
    fireEvent.click(within(item).getByText("Delete"));
    await flush();
    expect(api.deleteItem).toHaveBeenCalledWith("item1");
  });
});

describe("a kind with more pages than one answer holds (#927)", () => {
  const MANY = Array.from({ length: 450 }, (_, i) => summary({ id: `p${i}`, title: `Page ${i}` }));

  it("offers More until every page is listed, and says how many of how many", async () => {
    const pages = vi.fn(
      async ({ before, limit = 50 }: { before?: string; limit?: number } = {}) => {
        const from = Number(before ?? 0);
        const to = from + limit;
        return { pages: MANY.slice(from, to), next: to < MANY.length ? String(to) : null };
      },
    );
    render(
      <EncyclopediaHome
        api={{
          ...emptyApi(),
          encyclopedia: vi.fn(async () => CONCEPTS),
          pages: pages as Api["pages"],
        }}
        kind="concept"
      />,
    );
    await flush();
    const tiles = () =>
      within(screen.getByRole("list", { name: "Concept pages" })).getAllByRole("listitem").length;
    expect(tiles()).toBe(200);
    expect(screen.getByText("200 of 450")).toBeTruthy();
    // Pressed twice, it asks once.
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    await flush();
    expect(tiles()).toBe(400);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    await flush();
    expect(tiles()).toBe(450);
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(pages).toHaveBeenCalledTimes(3);
  });

  it("says that the list could not be read, with Try again and no skeleton", async () => {
    const pages = vi
      .fn()
      .mockRejectedValueOnce(new Error("The library could not be read."))
      .mockResolvedValue({ pages: [summary()], next: null });
    render(
      <EncyclopediaHome
        api={{ ...emptyApi(), encyclopedia: vi.fn(async () => CONCEPTS), pages }}
        kind="concept"
      />,
    );
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("The library could not be read.");
    expect(document.querySelector(".loading")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(screen.getByRole("list", { name: "Concept pages" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("an old Topic address (#929)", () => {
  const topic = summary({ id: "t900", kind: "topic", topicId: "topic-900" });

  it("asks for the Topic's own page, however many Topics there are", async () => {
    const pages = vi.fn(async () => ({ pages: [topic], next: null }));
    const go = vi.fn();
    render(<TopicRedirect api={{ ...emptyApi(), pages }} topicId="topic-900" go={go} />);
    await flush();
    expect(pages).toHaveBeenCalledTimes(1);
    expect(pages).toHaveBeenCalledWith({ kind: "topic", topicId: "topic-900" });
    expect(go).toHaveBeenCalledWith("/encyclopedia/t900");
  });

  it("looks once more for a Topic that is given its page just now, then says it has none", async () => {
    const pages = vi
      .fn()
      .mockResolvedValueOnce({ pages: [], next: null })
      .mockResolvedValueOnce({ pages: [topic], next: null })
      .mockResolvedValue({ pages: [], next: null });
    const api: Api = { ...emptyApi(), pages, encyclopedia: vi.fn(async () => CONCEPTS) };
    const go = vi.fn();
    const first = render(<TopicRedirect api={api} topicId="topic-900" go={go} />);
    await flush();
    expect(go).toHaveBeenCalledWith("/encyclopedia/t900");
    first.unmount();
    render(<TopicRedirect api={api} topicId="topic-901" go={go} />);
    await flush();
    expect(screen.getByText(/This Topic is not in the Encyclopedia/)).toBeTruthy();
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("says that it could not ask, with Try again, and not that the Topic is missing", async () => {
    const pages = vi
      .fn()
      .mockRejectedValueOnce(new ApiError(503, "You are offline. This needs the network."))
      .mockResolvedValue({ pages: [topic], next: null });
    const go = vi.fn();
    render(<TopicRedirect api={{ ...emptyApi(), pages }} topicId="topic-900" go={go} />);
    await flush();
    expect(screen.getByText(/You are offline/)).toBeTruthy();
    expect(screen.queryByText(/not in the Encyclopedia/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(go).toHaveBeenCalledWith("/encyclopedia/t900");
  });
});
