/**
 * A card is new until the owner has seen it (#367): the board reports the new cards that were on
 * screen for a moment, together, and tells the sidebar. jsdom draws nothing, so what is on screen
 * is said by a stand-in for the browser's IntersectionObserver.
 */
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CARDS_CHANGED } from "./events";
import { SEEN_AFTER_MS, TOGETHER_MS, useCardsSeen } from "./seen";

type Seen = (ids: string[]) => Promise<{ seen: number }>;

let observers: FakeObserver[] = [];

class FakeObserver {
  readonly watched = new Set<Element>();
  constructor(private readonly callback: IntersectionObserverCallback) {
    observers.push(this);
  }
  observe(element: Element) {
    this.watched.add(element);
  }
  unobserve(element: Element) {
    this.watched.delete(element);
  }
  disconnect() {
    this.watched.clear();
  }
  /** The browser says how much of a card is on screen, in a window 800 high. */
  show(id: string, ratio: number, height = 200) {
    const target = [...this.watched].find((e) => (e as HTMLElement).dataset.card === id);
    if (!target) return;
    const entry = {
      target,
      isIntersecting: ratio > 0,
      intersectionRatio: ratio,
      intersectionRect: { height: height * ratio },
      rootBounds: { height: 800 },
    } as unknown as IntersectionObserverEntry;
    this.callback([entry], this as unknown as IntersectionObserver);
  }
}

function Board({ api, cards }: { api: { markCardsSeen: Seen }; cards: [string, boolean][] }) {
  const board = useRef<HTMLDivElement>(null);
  useCardsSeen(
    api,
    board,
    cards.filter(([, fresh]) => fresh).map(([id]) => id),
  );
  return (
    <div ref={board}>
      {cards.map(([id]) => (
        <article key={id} data-card={id} />
      ))}
    </div>
  );
}

const hidden = (state: "visible" | "hidden") => {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
};

let changed = 0;
const count = () => {
  changed += 1;
};

beforeEach(() => {
  observers = [];
  changed = 0;
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  window.addEventListener(CARDS_CHANGED, count);
});

afterEach(() => {
  cleanup();
  window.removeEventListener(CARDS_CHANGED, count);
  hidden("visible");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("the board reports the cards it showed", () => {
  it("reports new cards that stayed on screen for a moment, together, and tells the sidebar", async () => {
    const markCardsSeen = vi.fn<Seen>(async (ids) => ({ seen: ids.length }));
    render(
      <Board
        api={{ markCardsSeen }}
        cards={[
          ["a", true],
          ["b", true],
          ["c", true],
          ["old", false],
        ]}
      />,
    );
    const [observer] = observers;
    // Only the new cards are watched.
    expect(observer?.watched.size).toBe(3);
    observer?.show("a", 1);
    observer?.show("b", 0.6);
    // A sliver of a card is not the card.
    observer?.show("c", 0.2);
    await settle(SEEN_AFTER_MS - 100);
    expect(markCardsSeen).not.toHaveBeenCalled();
    await settle(100 + TOGETHER_MS);
    expect(markCardsSeen).toHaveBeenCalledTimes(1);
    expect(markCardsSeen).toHaveBeenCalledWith(["a", "b"]);
    expect(changed).toBe(1);
    // A card scrolled past is not seen; one that fills half the window is, however tall it is.
    observer?.show("c", 0.6);
    await settle(SEEN_AFTER_MS / 2);
    observer?.show("c", 0);
    await settle(SEEN_AFTER_MS * 2);
    expect(markCardsSeen).toHaveBeenCalledTimes(1);
    observer?.show("c", 0.25, 2000);
    await settle(SEEN_AFTER_MS + TOGETHER_MS);
    expect(markCardsSeen).toHaveBeenLastCalledWith(["c"]);
    expect(changed).toBe(2);
  });

  it("counts nothing while the window is hidden, and goes on when it is looked at again", async () => {
    const markCardsSeen = vi.fn<Seen>(async (ids) => ({ seen: ids.length }));
    render(<Board api={{ markCardsSeen }} cards={[["a", true]]} />);
    observers[0]?.show("a", 1);
    await settle(SEEN_AFTER_MS / 2);
    act(() => hidden("hidden"));
    await settle(SEEN_AFTER_MS * 3);
    expect(markCardsSeen).not.toHaveBeenCalled();
    act(() => hidden("visible"));
    await settle(SEEN_AFTER_MS + TOGETHER_MS);
    expect(markCardsSeen).toHaveBeenCalledWith(["a"]);
  });

  it("keeps what could not be said (offline) and says it with the next card, or on the way out", async () => {
    const markCardsSeen = vi
      .fn<Seen>(async (ids) => ({ seen: ids.length }))
      .mockRejectedValueOnce(new Error("You are offline"));
    const { unmount } = render(
      <Board
        api={{ markCardsSeen }}
        cards={[
          ["a", true],
          ["b", true],
          ["c", true],
        ]}
      />,
    );
    observers[0]?.show("a", 1);
    await settle(SEEN_AFTER_MS + TOGETHER_MS);
    expect(markCardsSeen).toHaveBeenCalledTimes(1);
    expect(changed).toBe(0);
    observers[0]?.show("b", 1);
    await settle(SEEN_AFTER_MS + TOGETHER_MS);
    expect(markCardsSeen).toHaveBeenLastCalledWith(["a", "b"]);
    expect(changed).toBe(1);
    // Seen, and the page is left before the report went out: it goes out then.
    observers[0]?.show("c", 1);
    await settle(SEEN_AFTER_MS);
    unmount();
    expect(markCardsSeen).toHaveBeenLastCalledWith(["c"]);
  });

  it("does not report a card twice when more of the board is loaded, nor tell the sidebar of nothing", async () => {
    const markCardsSeen = vi.fn<Seen>(async () => ({ seen: 0 }));
    const { rerender } = render(<Board api={{ markCardsSeen }} cards={[["a", true]]} />);
    observers[0]?.show("a", 1);
    await settle(SEEN_AFTER_MS + TOGETHER_MS);
    expect(markCardsSeen).toHaveBeenCalledTimes(1);
    // The API said none of them was new (acted on in the meantime): the count is left alone.
    expect(changed).toBe(0);
    rerender(
      <Board
        api={{ markCardsSeen }}
        cards={[
          ["a", true],
          ["d", true],
        ]}
      />,
    );
    const later = observers.at(-1);
    expect([...(later?.watched ?? [])].map((e) => (e as HTMLElement).dataset.card)).toEqual(["d"]);
  });

  it("does nothing where the browser cannot say what is on screen", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const markCardsSeen = vi.fn<Seen>(async () => ({ seen: 0 }));
    render(<Board api={{ markCardsSeen }} cards={[["a", true]]} />);
    expect(observers).toHaveLength(0);
  });
});
