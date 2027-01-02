/**
 * Chat and the Bulletin after the web app's review: an answer is followed to its end (#917), what
 * failed says so where it is looked for (#918, #919), one press is one request (#920), any card can
 * be discussed (#921), an answer's end is announced (#922) and the field keeps its words (#923).
 */
import {
  type Activity,
  type Card,
  CHAT_MOST,
  type ChatMessage,
  UNDO_REFUSED,
} from "@library/schema";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Account } from "./account";
import { type Api, ApiError, createApi } from "./api";
import { ActivityPage, BulletinPage, CardView, ChatPage } from "./Librarian";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  clearNotices();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const AT = Date.UTC(2027, 0, 1, 9);

const card = (over: Partial<Card> = {}): Card => ({
  id: "c1",
  kind: "insight",
  origin: "automatic",
  state: "new",
  body: "Two of your sources disagree on retries.",
  refs: [],
  actions: [{ key: "keep", label: "Keep" }],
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
const answer = (over: Partial<ChatMessage> = {}) =>
  message({ id: "m2", author: "librarian", body: "", replyTo: "m1", ...over });

const withChat = (messages: ChatMessage[], over: Partial<Api> = {}): Api => ({
  ...emptyApi(),
  chat: vi.fn(async () => ({ messages, keepDays: 7 })),
  ...over,
});
const field = async () =>
  (await screen.findByLabelText("Message the Librarian")) as HTMLTextAreaElement;
const write = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const sendButton = () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;

describe("following an answer (#917)", () => {
  /** An API whose streams end at once after `streamed`, and whose conversation holds `stored`. */
  function server(streamed: ChatMessage, stored: () => ChatMessage | Response) {
    const paths: string[] = [];
    const fetchImpl = vi.fn(async (request: Request) => {
      const { pathname } = new URL(request.url);
      paths.push(pathname);
      if (pathname.endsWith("/stream"))
        return new Response(`data: ${JSON.stringify(streamed)}\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      const now = stored();
      return now instanceof Response ? now : Response.json({ messages: [now], keepDays: 7 });
    });
    return { paths, api: createApi("https://api.test", undefined, fetchImpl) };
  }

  it("goes on when the stream ends before the answer does, to the whole answer", async () => {
    vi.useFakeTimers();
    let reads = 0;
    const { api, paths } = server(answer({ status: "answering", body: "Add" }), () =>
      ++reads < 8
        ? answer({ status: "answering", body: "Add jitter" })
        : answer({ body: "Add jitter to retries." }),
    );
    const seen: string[] = [];
    const followed = api.followAnswer("m2", (m) => seen.push(m.body));
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await followed).body).toBe("Add jitter to retries.");
    expect(seen.at(-1)).toBe("Add jitter to retries.");
    // The stream is not opened for ever: after a few times the stored answer is read alone.
    expect(paths.filter((p) => p.endsWith("/stream"))).toHaveLength(5);
  });

  it("outlasts a network or a server that is away, and ends at a refusal", async () => {
    vi.useFakeTimers();
    let reads = 0;
    const away = server(answer({ status: "answering" }), () =>
      ++reads < 3 ? new Response("", { status: 503 }) : answer({ body: "Here." }),
    );
    const followed = away.api.followAnswer("m2", () => {});
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await followed).body).toBe("Here.");

    const refused = server(answer({ status: "answering" }), () => message({ id: "another" }));
    await expect(refused.api.followAnswer("m2", () => {})).rejects.toMatchObject({ status: 404 });
  });

  it("follows anew when the page is looked at again or the network is back, one at a time", async () => {
    const signals: AbortSignal[] = [];
    const followAnswer = vi.fn((_id: string, _on: unknown, signal?: AbortSignal) => {
      if (signal) signals.push(signal);
      return new Promise<ChatMessage>(() => {});
    });
    render(
      <ChatPage api={withChat([message(), answer({ status: "answering" })], { followAnswer })} />,
    );
    await waitFor(() => expect(signals).toHaveLength(1));
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    act(() => void window.dispatchEvent(new Event("online")));
    expect(signals.map((s) => s.aborted)).toEqual([true, true, false]);
  });
});

describe("what failed in Chat (#918, #919)", () => {
  it("says over the field why a message was not sent, and keeps the words", async () => {
    const sendChat = vi.fn(async () => {
      throw new ApiError(429, "The Librarian is resting until 1 February.");
    });
    render(<ChatPage api={withChat([message()], { sendChat })} />);
    const box = await field();
    write(box, "And undo?");
    fireEvent.click(sendButton());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("The Librarian is resting until 1 February.");
    expect(box.form?.contains(alert)).toBe(true);
    expect(box.value).toBe("And undo?");
  });

  it("marks an answer that stopped, keeps its words, and asks its question again", async () => {
    const sendChat = vi.fn(async (body: string) => ({
      message: message({ id: "m3", body }),
      answer: answer({ id: "m4", replyTo: "m3", body: "All of it." }),
    }));
    render(
      <ChatPage
        api={withChat([message(), answer({ status: "failed", body: "Add jitter and" })], {
          sendChat,
        })}
      />,
    );
    expect(await screen.findByText("Add jitter and")).toBeTruthy();
    expect(screen.getByText("The Librarian stopped before the end of this answer.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ask again" }));
    expect(await screen.findByText("All of it.")).toBeTruthy();
    expect(sendChat).toHaveBeenCalledWith("What have I saved about retries?", undefined);
  });

  it("gives the reason for an answer that never began, and never asks for an assistant", async () => {
    render(
      <ChatPage
        api={withChat([
          message({ author: "assistant", authorName: "Claude" }),
          answer({
            status: "failed",
            body: "The Librarian could not answer: no model.",
            failure: "The Librarian could not answer: no model.",
          }),
          answer({ id: "m5", replyTo: "gone", status: "failed" }),
        ])}
      />,
    );
    expect(await screen.findByText("The Librarian could not answer: no model.")).toBeTruthy();
    expect(screen.getByText("The Librarian could not answer.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask again" })).toBeNull();
  });
});

describe("a card's buttons (#920)", () => {
  it("makes one request of two fast presses, and keeps the keyboard on the card", async () => {
    let finish: () => void = () => {};
    const actOnCard = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<Api["actOnCard"]>>>((resolve) => {
          finish = () =>
            resolve({
              card: card({ state: "acted", actedWith: "keep", actions: [] }),
              itemId: null,
              sourceId: null,
            });
        }),
    );
    render(<CardView card={card()} api={{ ...emptyApi(), actOnCard }} />);
    const keep = screen.getByRole("button", { name: "Keep" }) as HTMLButtonElement;
    keep.focus();
    fireEvent.click(keep);
    fireEvent.click(keep);
    expect(keep.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Dismiss" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await act(async () => finish());
    expect(actOnCard).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Kept")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Insight: Kept.");
    expect(document.activeElement).toBe(screen.getByRole("article"));
  });

  it("shows how a card ended that was answered elsewhere, and says any other refusal", async () => {
    const actOnCard = vi.fn(async () => {
      throw new ApiError(409, "This card was already answered.");
    });
    const elsewhere = vi.fn(async () => card({ state: "dismissed", actions: [] }));
    const view = render(
      <CardView card={card()} api={{ ...emptyApi(), actOnCard, card: elsewhere }} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(await screen.findByText("Dismissed")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    view.unmount();

    render(
      <CardView
        card={card()}
        api={{ ...emptyApi(), actOnCard, card: vi.fn(async () => card()) }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect((await screen.findByRole("alert")).textContent).toBe("This card was already answered.");
    expect((screen.getByRole("button", { name: "Keep" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe("what an answer says about itself (#919, #925)", () => {
  const change = (over: Partial<Activity> = {}): Activity => ({
    id: "ac1",
    role: "librarian",
    action: "archive_item",
    targetType: "item",
    targetId: "i1",
    summary: "Archived “Old news”",
    reason: "“Archive it”",
    origin: { via: "chat", messageId: "m1" },
    undoneAt: null,
    createdAt: AT,
    there: true,
    ...over,
  });
  const show = (answers: ChatMessage[], over: Partial<Api> = {}) =>
    render(
      <>
        <ChatPage api={withChat([message(), ...answers], over)} />
        <Notices />
      </>,
    );

  it("says why an answer stopped, once, beside what was written of it", async () => {
    const why = "The Librarian took 12 rounds without an answer.";
    show([
      answer({ status: "failed", body: "Add jitter and", failure: why }),
      answer({ id: "m3", status: "failed", body: why, failure: why }),
    ]);
    expect(
      await screen.findByText(`The Librarian stopped before the end of this answer. ${why}`),
    ).toBeTruthy();
    expect(screen.getAllByText(why)).toHaveLength(1);
  });

  it("says the reason alone for an answer that failed before reasons had a field", async () => {
    const why = "The Librarian could not answer: no model.";
    show([answer({ status: "failed", body: why, failure: null })]);
    expect(await screen.findAllByText(why)).toHaveLength(1);
    expect(screen.queryByText(/stopped before the end/)).toBeNull();
  });

  it("asks for the rest of the newest answer that stopped at its length", async () => {
    const sendChat = vi.fn(async () => ({
      message: message({ id: "m8", body: "Go on" }),
      answer: answer({ id: "m9", replyTo: "m8", body: "And so on." }),
    }));
    show([answer({ body: "One", cut: true }), answer({ id: "m3", body: "Two", cut: true })], {
      sendChat,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Ask for the rest" }));
    expect(await screen.findByText("And so on.")).toBeTruthy();
    expect(sendChat).toHaveBeenCalledWith(
      "Go on with your answer from where it stopped.",
      undefined,
    );
    // No older answer can go on.
    expect(screen.queryByRole("button", { name: "Ask for the rest" })).toBeNull();
    expect(screen.getAllByText(/This answer reached its length limit/)).toHaveLength(2);
  });

  it("leads each number of the outside part to its page, and lists the pages", async () => {
    show([
      answer({
        body: "Here.",
        outside: "So it is called [1], not that [2], nor [3].",
        outsideSources: [
          { title: "Event Sourcing", url: "https://example.com/es" },
          { title: "A trap", url: "javascript:alert(1)" },
        ],
      }),
    ]);
    const number = await screen.findByRole("link", { name: "Web page 1: Event Sourcing" });
    expect(number.getAttribute("href")).toBe("https://example.com/es");
    const outside = within(screen.getByRole("complementary"));
    expect(outside.getAllByRole("link").map((a) => a.textContent)).toEqual([
      "[1]",
      "Event Sourcing",
    ]);
    expect(outside.getByText("· example.com")).toBeTruthy();
    expect(outside.getByText(/not that \[2\], nor \[3\]/)).toBeTruthy();
  });

  it("lists what the Librarian changed, each with Undo, and five until asked for more", async () => {
    const changes = [1, 2, 3, 4, 5, 6].map((n) =>
      change({ id: `ac${n}`, summary: `Archived “News ${n}”` }),
    );
    const undo = vi.fn(async (id: string) => {
      if (id === "ac2") throw new ApiError(409, UNDO_REFUSED.gone);
      return change({ id, summary: "Archived “News 1”", undoneAt: AT });
    });
    show([answer({ body: "Done.", changes })], { undo });
    const list = within(await screen.findByRole("list", { name: "What the Librarian changed" }));
    expect(list.getAllByRole("listitem")).toHaveLength(5);
    expect(list.getByRole("link", { name: "Archived “News 1”" }).getAttribute("href")).toBe(
      "/items/i1",
    );
    fireEvent.click(list.getByRole("button", { name: "Undo: Archived “News 1”" }));
    expect(await list.findByText("Undone")).toBeTruthy();
    fireEvent.click(list.getByRole("button", { name: "Undo: Archived “News 2”" }));
    expect(await list.findByText("Cannot be undone")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all 6 changes" }));
    expect(list.getAllByRole("listitem")).toHaveLength(6);
    expect(list.getByText("Undone")).toBeTruthy();
  });
});

describe("a failure under a long list is a notice (#918)", () => {
  it("says that More of the Bulletin did not come", async () => {
    const bulletin = vi.fn(async (options?: { before?: string }) => {
      if (options?.before) throw new Error("The library could not be reached.");
      return { cards: [card()], next: "x" };
    });
    render(
      <>
        <BulletinPage api={{ ...emptyApi(), bulletin }} />
        <Notices />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "More" }));
    expect(await screen.findByText("The library could not be reached.")).toBeTruthy();
    expect(screen.getByText("Two of your sources disagree on retries.")).toBeTruthy();
  });

  it("marks a change undone elsewhere, and one that nothing can bring back", async () => {
    const change = (id: string) => ({
      id,
      role: "librarian" as const,
      action: "tag",
      summary: `Tagged ${id}`,
      reason: "It fits.",
      origin: null,
      undoneAt: null,
      createdAt: AT,
    });
    const undo = vi.fn(async (id: string) => {
      throw new ApiError(409, id === "one" ? UNDO_REFUSED.already : UNDO_REFUSED.gone);
    });
    const activities = [change("one"), change("two")] as unknown as Awaited<
      ReturnType<Api["activity"]>
    >["activities"];
    render(
      <>
        <ActivityPage
          api={{ ...emptyApi(), undo, activity: vi.fn(async () => ({ activities, next: null })) }}
        />
        <Notices />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Undo: Tagged one" }));
    expect(await screen.findByText("Undone")).toBeTruthy();
    expect(screen.queryByText(UNDO_REFUSED.already)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo: Tagged two" }));
    expect(await screen.findByText(UNDO_REFUSED.gone)).toBeTruthy();
    expect(screen.getByText("Cannot be undone")).toBeTruthy();
  });
});

describe("Discuss (#921)", () => {
  it("reads the one card, and says so when it is gone", async () => {
    const view = render(
      <ChatPage api={withChat([], { card: vi.fn(async () => card()) })} cardId="c1" />,
    );
    expect(await screen.findByText(/Discussing the card/)).toBeTruthy();
    view.unmount();
    const gone = vi.fn(async () => {
      throw new ApiError(404, "That card is no longer there.");
    });
    render(<ChatPage api={withChat([], { card: gone })} cardId="c9" />);
    expect((await screen.findByRole("alert")).textContent).toContain("no longer there");
    expect(screen.queryByText(/Discussing the card/)).toBeNull();
  });
});

describe("the end of an answer (#922)", () => {
  it("is announced once, and the answer's words are in no live region", async () => {
    let on: (m: ChatMessage) => void = () => {};
    const followAnswer = vi.fn((_id: string, show: (m: ChatMessage) => void) => {
      on = show;
      return new Promise<ChatMessage>(() => {});
    });
    render(
      <ChatPage api={withChat([message(), answer({ status: "pending" })], { followAnswer })} />,
    );
    await screen.findByText("Thinking…");
    await waitFor(() => expect(followAnswer).toHaveBeenCalled());
    act(() => on(answer({ body: "Add jitter to retries." })));
    expect(screen.getByText("The Librarian answered.").getAttribute("role")).toBe("status");
    expect(screen.getByText("Add jitter to retries.").closest("[role=status],[aria-live]")).toBe(
      null,
    );
  });
});

describe("Chat's field (#923)", () => {
  const member = { id: "u1" } as NonNullable<React.ContextType<typeof Account>>;
  const chat = (api: Api, user = member) => (
    <Account.Provider value={user}>
      <ChatPage api={api} />
    </Account.Provider>
  );

  it("has what was written and not sent after a look at something else, for that member", async () => {
    const api = withChat([]);
    const first = render(chat(api));
    write(await field(), "What did I read about ");
    first.unmount();
    const again = render(chat(api));
    expect((await field()).value).toBe("What did I read about ");
    again.unmount();
    render(chat(api, { ...member, id: "u2" }));
    expect((await field()).value).toBe("");
  });

  it("lets go of the words that were sent", async () => {
    const sendChat = vi.fn(async (body: string) => ({
      message: message({ id: "m3", body }),
      answer: answer({ body: "Two things." }),
    }));
    const api = withChat([], { sendChat });
    const view = render(chat(api));
    write(await field(), "And undo?");
    fireEvent.click(sendButton());
    await screen.findByText("Two things.");
    expect((await field()).value).toBe("");
    view.unmount();
    render(chat(api));
    expect((await field()).value).toBe("");
  });

  it("counts near the most a message may be, and sends nothing longer", async () => {
    const sendChat = vi.fn();
    render(<ChatPage api={withChat([], { sendChat })} />);
    const box = await field();
    write(box, "a".repeat(CHAT_MOST - 1000));
    expect(screen.queryByText(/of 4,000 characters/)).toBeNull();
    write(box, "a".repeat(CHAT_MOST));
    expect(screen.getByText("4,000 of 4,000 characters")).toBeTruthy();
    expect(sendButton().disabled).toBe(false);
    write(box, "a".repeat(CHAT_MOST + 1));
    expect(screen.getByText(/too long for Chat/)).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(sendChat).not.toHaveBeenCalled();
  });

  it("makes a line with Return where nothing hovers, and sends with the button", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("hover: none"),
      addEventListener() {},
      removeEventListener() {},
    }));
    const sendChat = vi.fn(async (body: string) => ({
      message: message({ id: "m3", body }),
      answer: answer({ body: "Two things." }),
    }));
    render(<ChatPage api={withChat([], { sendChat })} />);
    const box = await field();
    write(box, "And undo?");
    // Not prevented: the browser puts the line in.
    expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(true);
    expect(sendChat).not.toHaveBeenCalled();
    fireEvent.click(sendButton());
    expect(within(await screen.findByRole("list", { name: "Conversation" }))).toBeTruthy();
    expect(sendChat).toHaveBeenCalledTimes(1);
  });
});
