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
import type { Api } from "./api";
import {
  ANSWER_POLL_LIMIT_MS,
  ANSWER_POLL_MS,
  EncyclopediaHome,
  EncyclopediaPage,
  PageBody,
  TopicRedirect,
} from "./Encyclopedia";
import { emptyApi } from "./testing";

afterEach(cleanup);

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
    { revision: 2, cause: "comment", activityId: "a2", createdAt: 2 },
    { revision: 1, cause: "compile", activityId: "a1", createdAt: 1 },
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
    recent: [{ page: summary(), cause: "compile", createdAt: 1_765_000_000_000 }],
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
    const recent = screen.getByRole("region", { name: "Recent changes" });
    expect(within(recent).getByText("Link rot").getAttribute("href")).toBe("/encyclopedia/p1");
    const search = screen.getByRole("form", { name: "Search the Encyclopedia" });
    expect(search.getAttribute("action")).toBe("/search");
    expect((within(search).getByDisplayValue("page") as HTMLInputElement).name).toBe("kind");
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
    const replace = vi.fn();
    const location = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...location, replace },
    });
    try {
      const { unmount } = render(<TopicRedirect api={api} topicId="topic-1" />);
      unmount();
      await act(async () =>
        finish({ pages: [summary({ id: "t1", kind: "topic", topicId: "topic-1" })], next: null }),
      );
      expect(replace).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: location });
    }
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
    const sources = screen.getByRole("region", { name: "Sources" });
    expect(within(sources).getAllByRole("listitem")).toHaveLength(2);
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
    expect(within(comments).getByText(/Archived to the Stacks/)).toBeTruthy();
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
