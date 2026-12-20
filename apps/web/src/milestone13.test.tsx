/**
 * Milestone 13 in the web app: the Bulletin's board of cards with their actions, Discuss and
 * Dismiss, Acquisitions as cards, and Chat with streamed answers, citations, what came from
 * outside the library, cards asked for in Chat and saving an answer as a page.
 */
import {
  type Acquisition,
  type Activity,
  type Card,
  type ChatMessage,
  WEBMCP_AGENT_NAME,
} from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { BulletinPage, bulletinViewFrom, ChatPage, outcomeOf } from "./Librarian";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

const AT = Date.UTC(2026, 11, 8, 9);

const acquisition = (over: Partial<Acquisition> = {}): Acquisition => ({
  id: "a1",
  url: "https://e.example/idem",
  title: "Idempotent consumers",
  reason: "Answers your note on duplicate deliveries.",
  origin: "periodicals",
  entryId: "e1",
  highlightId: null,
  state: "pending",
  itemId: null,
  decidedAt: null,
  createdAt: AT,
  ...over,
});

const card = (over: Partial<Card> = {}): Card => ({
  id: "c1",
  kind: "insight",
  origin: "automatic",
  state: "new",
  body: "Two of your sources disagree on retries.",
  refs: [{ type: "item", id: "i1", label: "Retries and backoff" }],
  actions: [{ key: "noted", label: "Noted" }],
  lines: [],
  acquisition: null,
  answer: null,
  chatMessageId: null,
  actedWith: null,
  actedAt: null,
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

const message = (over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "m1",
  author: "owner",
  authorName: null,
  body: "What have I saved about retries?",
  outside: null,
  citations: [],
  steps: [],
  status: "done",
  replyTo: null,
  subject: null,
  cards: [],
  pageId: null,
  createdAt: AT,
  ...over,
});

describe("the Bulletin", () => {
  it("shows cards with their actions, Discuss and Dismiss", async () => {
    const actOnCard = vi.fn(async (id: string, action: string) => ({
      card: card({ id, state: "acted", actedWith: action, actions: [] }),
      itemId: null,
      sourceId: null,
    }));
    const dismissCard = vi.fn(async (id: string) => card({ id, state: "dismissed", actions: [] }));
    const api: Api = {
      ...emptyApi(),
      bulletin: vi.fn(async () => ({
        cards: [
          card(),
          card({
            id: "c2",
            kind: "collection_suggestion",
            body: "Three saves fit a Collection.",
            actions: [{ key: "add", label: "Add to the Collection" }],
          }),
        ],
        next: null,
      })),
      actOnCard,
      dismissCard,
    };
    render(<BulletinPage api={api} />);
    // The first render in the file can be slow on a loaded runner.
    const insight = await screen.findByRole("article", { name: "Insight" }, { timeout: 5000 });
    expect(within(insight).getByText(/disagree on retries/)).toBeTruthy();
    expect(within(insight).getByRole("link", { name: "Discuss" }).getAttribute("href")).toBe(
      "/chat?card=c1",
    );
    expect(within(insight).queryByLabelText("Reply")).toBeNull(); // threaded replies are gone
    // A card that only tells something has one way off the board, and it is not a filled button:
    // Noted and Dismiss did the same, and the page did not say how they differ (#367).
    expect(within(insight).queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(within(insight).getByRole("button", { name: "Noted" }).className).toBe("small");
    // The newest card is the one frame of the board while it is new.
    expect(insight.classList.contains("focal")).toBe(true);
    expect(document.querySelectorAll(".bulletin-board .focal")).toHaveLength(1);
    fireEvent.click(within(insight).getByRole("button", { name: "Noted" }));
    await waitFor(() => expect(actOnCard).toHaveBeenCalledWith("c1", "noted"));
    // Done shows as a stamp on a quieted card, not an "Acted on" label (Bulletin round 2).
    expect(await within(insight).findByText("Noted", {}, { timeout: 5000 })).toBeTruthy();
    expect(insight.getAttribute("data-outcome")).toBe("noted");
    expect(within(insight).queryByRole("button", { name: "Noted" })).toBeNull();
    expect(insight.classList.contains("focal")).toBe(false);

    // A card that asks for a decision can leave the board without one: Dismiss.
    const suggestion = screen.getByRole("article", { name: "Collection suggestion" });
    expect(
      within(suggestion).getByRole("button", { name: "Add to the Collection" }).className,
    ).toBe("primary small");
    fireEvent.click(within(suggestion).getByRole("button", { name: "Dismiss" }));
    expect(await within(suggestion).findByText("Dismissed")).toBeTruthy();
    expect(suggestion.getAttribute("data-outcome")).toBe("set-aside");
    expect(dismissCard).toHaveBeenCalledWith("c2");
    // Its role queries over several cards are slow in jsdom when the suite runs in parallel.
  }, 15_000);

  it("accepts an Acquisition card, and lists the history on its own tab", async () => {
    const actOnCard = vi.fn(async (id: string, action: string) => ({
      card: card({
        id,
        kind: "acquisition",
        state: "acted",
        actedWith: action,
        actions: [],
        acquisition: acquisition({ state: "accepted", itemId: "new" }),
      }),
      itemId: "new",
      sourceId: null,
    }));
    const bulletin = vi.fn(async (options?: { history?: boolean }) => ({
      cards: options?.history
        ? [card({ id: "old", state: "faded", body: "An old insight.", actions: [] })]
        : [
            card({
              kind: "acquisition",
              body: "Answers your note on duplicate deliveries.",
              acquisition: acquisition(),
              actions: [
                { key: "accept", label: "Accept" },
                { key: "decline", label: "Decline" },
              ],
            }),
          ],
      next: null,
    }));
    render(<BulletinPage api={{ ...emptyApi(), bulletin, actOnCard }} />);
    const found = await screen.findByRole("article", { name: "Acquisition" });
    expect(within(found).getByRole("link", { name: "Idempotent consumers" })).toBeTruthy();
    expect(within(found).getByText("From Periodicals")).toBeTruthy();
    fireEvent.click(within(found).getByRole("button", { name: "Accept" }));
    expect(
      (await within(found).findByRole("link", { name: "Open the item" })).getAttribute("href"),
    ).toBe("/items/new");
    expect(actOnCard).toHaveBeenCalledWith("c1", "accept");

    fireEvent.click(screen.getByRole("link", { name: "History" }));
    expect(await screen.findByText("An old insight.")).toBeTruthy();
    expect(screen.getByText("Faded")).toBeTruthy();
    expect(bulletin).toHaveBeenLastCalledWith({ history: true });
    // Like the test above: role queries over several cards are slow in jsdom on a busy runner.
  }, 15_000);

  it("keeps the changes card off the board and lists the changes, with Undo, under Recent changes (acceptance round 1)", async () => {
    const changes = card({
      kind: "changes",
      body: "The Librarian made 2 changes to the library today.",
      lines: [],
      actions: [],
    });
    const insight = card({ id: "c2", kind: "insight", body: "Two of your saves disagree." });
    const moved: Activity = {
      id: "x1",
      role: "librarian",
      origin: null,
      action: "age_to_stacks",
      targetType: "item",
      targetId: "i1",
      summary: "Moved “Old essay” to the Stacks",
      reason: "Untouched for 30 days.",
      undoneAt: null,
      createdAt: Date.now(),
    };
    const undo = vi.fn(async () => ({ ...moved, undoneAt: Date.now() }));
    render(
      <BulletinPage
        api={{
          ...emptyApi(),
          bulletin: async () => ({ cards: [changes, insight], next: null }),
          activity: async () => ({ activities: [moved], next: null }),
          undo,
        }}
      />,
    );
    expect(await screen.findByText("Two of your saves disagree.")).toBeTruthy();
    expect(screen.queryByText("The Librarian made 2 changes to the library today.")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Recent changes" }));
    expect(window.location.search).toBe("?changes=true");
    fireEvent.click(
      await screen.findByRole("button", { name: "Undo: Moved “Old essay” to the Stacks" }),
    );
    expect(await screen.findByText("Undone")).toBeTruthy();
    expect(undo).toHaveBeenCalledWith("x1");
  });
});

describe("the Bulletin's address", () => {
  it("names its tab, so a reload opens the same one", () => {
    expect(bulletinViewFrom("?changes=true")).toBe("changes");
    expect(bulletinViewFrom("?history=true")).toBe("history");
    expect(bulletinViewFrom("")).toBe("board");
  });

  it("does not show a Board list that comes after History was chosen, and loads More once (#275)", async () => {
    let board: (list: { cards: Card[]; next: string | null }) => void = () => {};
    const bulletin = vi.fn((q: { history?: boolean; before?: string }) =>
      q.history
        ? Promise.resolve(
            q.before
              ? { cards: [card({ id: "h2", body: "An older history card." })], next: null }
              : { cards: [card({ id: "h1", body: "A card that left." })], next: "p2" },
          )
        : new Promise<{ cards: Card[]; next: string | null }>((resolve) => {
            board = resolve;
          }),
    );
    const a = { ...emptyApi(), bulletin } as unknown as Api;
    const { rerender } = render(<BulletinPage api={a} search="" />);
    rerender(<BulletinPage api={a} search="?history=true" />);
    expect(await screen.findByText("A card that left.")).toBeTruthy();
    await act(async () =>
      board({ cards: [card({ id: "b1", body: "On the board." })], next: null }),
    );
    expect(screen.queryByText("On the board.")).toBeNull();
    const more = screen.getByRole("button", { name: "More" });
    fireEvent.click(more);
    fireEvent.click(more);
    expect(await screen.findByText("An older history card.")).toBeTruthy();
    expect(bulletin.mock.calls.filter(([q]) => q.before)).toHaveLength(1);
  });

  it("reads past a page of only changes cards", async () => {
    const changes = card({
      kind: "changes",
      body: "The Librarian made 2 changes.",
      lines: [],
      actions: [],
    });
    const bulletin = vi.fn(async (q: { before?: string }) =>
      q.before
        ? { cards: [card({ id: "c2", kind: "insight", body: "An older insight." })], next: null }
        : { cards: [changes], next: "p2" },
    );
    render(
      <BulletinPage api={{ ...emptyApi(), bulletin } as unknown as Api} search="?history=true" />,
    );
    expect(await screen.findByText("An older insight.")).toBeTruthy();
    expect(bulletin).toHaveBeenCalledWith({ history: true, before: "p2" });
  });

  it("follows the router: a tab moves through it, and a new address (Back, the sidebar) switches tab", async () => {
    const go = vi.fn();
    const a = {
      ...emptyApi(),
      bulletin: async () => ({ cards: [], next: null }),
    } as unknown as Api;
    const { rerender } = render(<BulletinPage api={a} search="?changes=true" go={go} />);
    expect(screen.getByRole("link", { name: "Recent changes" }).getAttribute("aria-current")).toBe(
      "page",
    );
    fireEvent.click(screen.getByRole("link", { name: "History" }));
    expect(go).toHaveBeenCalledWith("/bulletin?history=true");
    rerender(<BulletinPage api={a} search="" go={go} />);
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Board" }).getAttribute("aria-current")).toBe("page"),
    );
  });
});

describe("a card's references", () => {
  it("shows the item it is about, not its highlights again as loose quotes (acceptance round 1)", async () => {
    const about = card({
      kind: "insight",
      body: "Picks up Sutton's thread from The Bitter Lesson.",
      refs: [
        { type: "item", id: "i1", label: "The Bitter Lesson" },
        { type: "highlight", id: "h1", label: "Search and learning are the two most important" },
        { type: "highlight", id: "h2", label: "The great power of general purpose methods" },
      ],
    });
    const disagree = card({
      id: "c3",
      kind: "contradiction",
      body: "Two passages disagree.",
      refs: [
        { type: "highlight", id: "h3", label: "Retries need jitter" },
        { type: "highlight", id: "h4", label: "Jitter is never needed" },
      ],
    });
    render(
      <BulletinPage
        api={{ ...emptyApi(), bulletin: async () => ({ cards: [about, disagree], next: null }) }}
      />,
    );
    const about2 = await screen.findByRole("article", { name: "Insight" });
    expect(
      within(within(about2).getByRole("list", { name: "Referenced" }))
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["The Bitter Lesson"]);
    expect(within(about2).queryByRole("list", { name: "Your highlights" })).toBeNull();
    // Two passages that disagree are quoted, as quotations and not as buttons (Bulletin round 2).
    const pair = screen.getByRole("article", { name: "Contradiction" });
    const quotes = within(pair).getByRole("list", { name: "Your highlights" });
    expect(quotes.querySelectorAll("blockquote")).toHaveLength(2);
    expect(within(pair).queryByRole("list", { name: "Referenced" })).toBeNull();
  });

  it("cuts a long highlight until asked, and shows how a card that left the board ended", async () => {
    const long = "To get there, some people like to call this a software factory ".repeat(6).trim();
    const cards = [
      card({
        id: "c4",
        kind: "contradiction",
        body: "Two passages disagree.",
        refs: [
          { type: "highlight", id: "h5", label: long },
          { type: "page", id: "p1", label: "Artificial Intelligence" },
        ],
      }),
      card({ id: "c5", kind: "acquisition", state: "acted", actedWith: "accept", actions: [] }),
      card({ id: "c6", kind: "acquisition", state: "acted", actedWith: "decline", actions: [] }),
    ];
    render(<BulletinPage api={{ ...emptyApi(), bulletin: async () => ({ cards, next: null }) }} />);
    const pair = await screen.findByRole("article", { name: "Contradiction" });
    const quote = within(pair).getByRole("list", { name: "Your highlights" });
    expect(quote.textContent?.length).toBeLessThan(long.length);
    fireEvent.click(within(pair).getByRole("button", { name: "Show the whole passage" }));
    expect(quote.textContent).toContain(long);
    expect(
      within(pair).getByRole("link", { name: "Artificial Intelligence" }).getAttribute("href"),
    ).toBe("/encyclopedia/p1");
    const [accepted, declined] = screen.getAllByRole("article", { name: "Acquisition" });
    expect(accepted?.getAttribute("data-outcome")).toBe("yes");
    expect(within(accepted as HTMLElement).getByText("Accepted")).toBeTruthy();
    expect(declined?.getAttribute("data-outcome")).toBe("no");
    expect(within(declined as HTMLElement).getByText("Declined")).toBeTruthy();
  });
});

describe("how a card that left the board ended", () => {
  it("names every ending, with a no only for a decline or a forgotten recall", () => {
    const ended = (state: Card["state"], actedWith: string | null = null) =>
      outcomeOf(card({ state, actedWith }));
    expect(ended("new")).toBeNull();
    expect(ended("seen")).toBeNull();
    expect(ended("acted", "accept")).toEqual({ tone: "yes", label: "Accepted" });
    expect(ended("acted", "decline")).toEqual({ tone: "no", label: "Declined" });
    expect(ended("acted", "forgot")).toEqual({ tone: "no", label: "Forgotten" });
    // Undoing a change is the owner's correction, not a refusal.
    expect(ended("acted", "undo:ac1")).toEqual({ tone: "noted", label: "Undone" });
    expect(ended("acted", "something-new")).toEqual({ tone: "noted", label: "Done" });
    expect(ended("dismissed")).toEqual({ tone: "set-aside", label: "Dismissed" });
    expect(ended("faded")).toEqual({ tone: "set-aside", label: "Faded" });
  });
});

describe("Chat", () => {
  it("streams the answer, with its sources, what came from outside, and saves it as a page", async () => {
    const answer = message({
      id: "m2",
      author: "librarian",
      body: "Add jitter to retries [highlight:h1].",
      replyTo: "m1",
      status: "done",
      citations: [
        {
          type: "highlight",
          id: "h1",
          itemId: "i9",
          title: "Retries and backoff",
          quote: "Retries need jitter",
        },
        { type: "page", id: "p1", itemId: null, title: "Retries", quote: null },
        // The same item again, as itself and by another highlight: still one source.
        { type: "item", id: "i9", itemId: "i9", title: "Retries and backoff", quote: null },
        {
          type: "highlight",
          id: "h2",
          itemId: "i9",
          title: "Retries and backoff",
          quote: "Cap the backoff",
        },
      ],
      outside: "Most cloud SDKs already add jitter.",
    });
    const followAnswer = vi.fn(async (_id: string, on: (m: ChatMessage) => void) => {
      on({ ...answer, status: "answering", body: "", steps: ["Searched the library"] });
      on(answer);
      return answer;
    });
    const sendChat = vi.fn(async (body: string) => ({
      message: message({ body }),
      answer: { ...answer, status: "pending" as const, body: "", citations: [], outside: null },
    }));
    const saveAnswer = vi.fn(async () => ({ pageId: "p9", message: { ...answer, pageId: "p9" } }));
    render(<ChatPage api={{ ...emptyApi(), sendChat, followAnswer, saveAnswer }} />);
    fireEvent.change(await screen.findByLabelText("Message the Librarian"), {
      target: { value: "How should my consumers retry?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const sources = await screen.findByRole("list", { name: "Sources" });
    expect(sendChat).toHaveBeenCalledWith("How should my consumers retry?", undefined);
    expect(screen.getByText("Add jitter to retries.")).toBeTruthy();
    expect(
      within(sources)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual(["/items/i9", "/encyclopedia/p1"]);
    expect(within(sources).getAllByRole("listitem")[0]?.textContent).toContain("2 highlights");
    const outside = screen.getByRole("complementary", { name: "From outside the library" });
    expect(within(outside).getByText(/cloud SDKs/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save as a page" }));
    expect((await screen.findByRole("link", { name: "an answer page" })).getAttribute("href")).toBe(
      "/encyclopedia/p9",
    );
  });

  it("sends once for a double Enter, not for Enter ending a composition, and stops following on leaving (#275)", async () => {
    let signal: AbortSignal | undefined;
    const followAnswer = vi.fn(
      (_id: string, _on: (m: ChatMessage) => void, given?: AbortSignal) => {
        signal = given;
        return new Promise<ChatMessage>(() => {});
      },
    );
    const sendChat = vi.fn(async (body: string) => ({
      message: message({ body }),
      answer: message({ id: "m2", author: "librarian", status: "pending", body: "" }),
    }));
    const view = render(<ChatPage api={{ ...emptyApi(), sendChat, followAnswer }} />);
    const box = await screen.findByLabelText("Message the Librarian");
    fireEvent.change(box, { target: { value: "日本" } });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    // Safari's Enter that ends the composition comes after compositionend, as keyCode 229.
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    expect(sendChat).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
      fireEvent.keyDown(box, { key: "Enter" });
    });
    await waitFor(() => expect(followAnswer).toHaveBeenCalled());
    expect(sendChat).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(false);
    view.unmount();
    expect(signal?.aborted).toBe(true);
  });

  it("follows an answer as it is written, and stops once the owner scrolls up, across updates (decision 510)", async () => {
    // jsdom has no ResizeObserver: a stand-in lets the test say when the conversation grew.
    const grown: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          grown.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const scrolled = vi.fn();
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      let update: (m: ChatMessage) => void = () => {};
      const answer = message({ id: "m2", author: "librarian", status: "answering", body: "" });
      const api: Api = {
        ...emptyApi(),
        chat: vi.fn(async () => ({ messages: [message(), answer], keepDays: 7 })),
        followAnswer: vi.fn((_id: string, on: (m: ChatMessage) => void) => {
          update = on;
          return new Promise<ChatMessage>(() => {});
        }),
      };
      render(<ChatPage api={api} />);
      await screen.findByText("Thinking…");
      const grow = () => {
        for (const callback of grown) callback();
      };
      // The text shows as React commits; the page starts following in an effect run after that,
      // which a busy runner can leave for later than findByText.
      await waitFor(() => {
        scrolled.mockClear();
        grow();
        expect(scrolled).toHaveBeenCalled();
      });

      // The owner scrolls up to read; the next words neither pull them down nor reset that.
      Object.defineProperty(document.documentElement, "scrollHeight", {
        configurable: true,
        value: 5000,
      });
      fireEvent.scroll(window);
      act(() => update({ ...answer, body: "Retries need" }));
      act(() => update({ ...answer, body: "Retries need jitter and a cap." }));
      scrolled.mockClear();
      grow();
      expect(scrolled).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView;
      Reflect.deleteProperty(document.documentElement, "scrollHeight");
      vi.unstubAllGlobals();
    }
  });

  it("opens with the words Search handed over in its field, and sends nothing (#389)", async () => {
    const sendChat = vi.fn();
    const api: Api = {
      ...emptyApi(),
      chat: vi.fn(async () => ({ messages: [], keepDays: 7 })),
      sendChat,
    };
    const onAsk = vi.fn();
    const { rerender } = render(<ChatPage api={api} ask="  agent undo " onAsk={onAsk} />);
    const field = (await screen.findByLabelText("Message the Librarian")) as HTMLTextAreaElement;
    expect(field.value).toBe("agent undo");
    // The field is where the owner goes on typing, and Send is ready.
    expect(document.activeElement).toBe(field);
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(sendChat).not.toHaveBeenCalled();
    // The address is told to let go of the words, once; what was typed since stays in the field.
    expect(onAsk).toHaveBeenCalledTimes(1);
    fireEvent.change(field, { target: { value: "What did I save about agent undo?" } });
    rerender(<ChatPage api={api} onAsk={onAsk} />);
    expect(field.value).toBe("What did I save about agent undo?");
    expect(onAsk).toHaveBeenCalledTimes(1);
  });

  it("says a day once over its first message, and each message its time of day (#388)", async () => {
    // Noon where the test runs, so a day earlier is yesterday whatever the time zone.
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const noon = today.getTime();
    const DAY = 24 * 60 * 60 * 1000;
    const api: Api = {
      ...emptyApi(),
      chat: vi.fn(async () => ({
        messages: [
          message({ id: "m1", createdAt: noon - DAY, body: "What have I saved about retries?" }),
          message({ id: "m2", author: "librarian", createdAt: noon - DAY + 60_000, body: "Two." }),
          message({ id: "m3", createdAt: noon, body: "And about undo?" }),
        ],
        keepDays: 7,
      })),
    };
    render(<ChatPage api={api} />);
    const list = await screen.findByRole("list", { name: "Conversation" });
    await within(list).findByText("And about undo?");
    // Two days, each said once, in the order of the conversation.
    expect(
      within(list)
        .getAllByRole("heading", { level: 2 })
        .map((h) => h.textContent),
    ).toEqual(["Yesterday", "Today"]);
    const rows = [...list.children].map((row) => row.className.split(" ")[0]);
    expect(rows).toEqual(["chat-day", "chat-message", "chat-message", "chat-day", "chat-message"]);
    // A message says its time of day, with the exact moment under the pointer; no age, no date.
    const times = [...list.querySelectorAll("time")];
    expect(times).toHaveLength(3);
    for (const time of times) {
      expect(time.textContent).toMatch(/^\d{1,2}[:.]\d{2}/);
      expect(time.textContent).not.toMatch(/ago|just now/);
      expect(time.getAttribute("title")).toBeTruthy();
    }
  });

  it("lists a source of an answer on one line, its whole title under the pointer (#388)", async () => {
    const long =
      "A very long title of a saved article that went on for three underlined lines in an answer's sources";
    const api: Api = {
      ...emptyApi(),
      chat: vi.fn(async () => ({
        messages: [
          message({
            id: "m2",
            author: "librarian",
            body: "It argues for small tools [highlight:h1].",
            citations: [
              { type: "highlight", id: "h1", itemId: "i1", title: long, quote: "small tools" },
            ],
          }),
        ],
        keepDays: 7,
      })),
    };
    render(<ChatPage api={api} />);
    const sources = await screen.findByRole("list", { name: "Sources" });
    const link = within(sources).getByRole("link", { name: long });
    expect(link.getAttribute("title")).toBe(long);
    // The line holds the title, which is what is cut, and the count beside it, which is not.
    const line = link.parentElement as HTMLElement;
    expect(line.className).toBe("citation-line");
    expect(line.textContent).toBe(`${long}· 1 highlight`);
  });

  it("keeps the field one line until more is written (#388)", async () => {
    const api: Api = { ...emptyApi(), chat: vi.fn(async () => ({ messages: [], keepDays: 7 })) };
    render(<ChatPage api={api} />);
    const field = (await screen.findByLabelText("Message the Librarian")) as HTMLTextAreaElement;
    expect(field.rows).toBe(1);
    // Its height follows what is written in it: as tall as the text, and its edges.
    const scrollHeight = vi.spyOn(field, "scrollHeight", "get").mockReturnValue(72);
    vi.spyOn(field, "offsetHeight", "get").mockReturnValue(28);
    vi.spyOn(field, "clientHeight", "get").mockReturnValue(24);
    fireEvent.change(field, { target: { value: "one\ntwo\nthree" } });
    expect(field.style.height).toBe("76px");
    scrollHeight.mockReturnValue(24);
    fireEvent.change(field, { target: { value: "" } });
    expect(field.style.height).toBe("28px");
  });

  it("opens about a card (Discuss), and shows cards asked for in Chat with their actions", async () => {
    const asked = card({
      id: "c5",
      kind: "collection_suggestion",
      origin: "chat",
      body: "Add two retry pieces to “Reliability”.",
      actions: [{ key: "add", label: "Add to the Collection" }],
      chatMessageId: "m2",
    });
    const actOnCard = vi.fn(async () => ({
      card: { ...asked, state: "acted" as const, actedWith: "add", actions: [] },
      itemId: null,
      sourceId: null,
    }));
    const api: Api = {
      ...emptyApi(),
      chat: vi.fn(async () => ({
        messages: [
          message({ subject: card(), body: "Why do they disagree?" }),
          message({
            id: "m2",
            author: "librarian",
            body: "One measures latency [item:i1].",
            replyTo: "m1",
            cards: [asked],
          }),
          message({
            id: "m3",
            author: "assistant",
            authorName: "Claude",
            body: "What did they save on queues?",
          }),
          message({
            id: "m4",
            author: "assistant",
            authorName: WEBMCP_AGENT_NAME,
            body: "Which sources argue for small tools?",
          }),
        ],
        keepDays: 7,
      })),
      bulletin: vi.fn(async () => ({ cards: [card()], next: null })),
      actOnCard,
    };
    render(<ChatPage api={api} cardId="c1" />);
    expect(await screen.findByText(/Discussing the card/)).toBeTruthy();
    expect(
      screen.getByRole("listitem", { name: "Claude (connected assistant) said" }),
    ).toBeTruthy();
    // The browser's agent asks over WebMCP, not as a connected assistant (decision 510).
    expect(
      screen.getByRole("listitem", { name: "The browser's agent (WebMCP) said" }),
    ).toBeTruthy();
    const shown = screen.getByRole("article", { name: "Collection suggestion" });
    expect(within(shown).getByText("Asked in Chat")).toBeTruthy();
    fireEvent.click(within(shown).getByRole("button", { name: "Add to the Collection" }));
    expect(await within(shown).findByText("Added to the Collection")).toBeTruthy();
    expect(shown.getAttribute("data-outcome")).toBe("yes");
    expect(actOnCard).toHaveBeenCalledWith("c5", "add");
  });
});
