/** What the app does while its window is looked at, and when it is again (#858, #859). */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEEN_AGAIN } from "./events";
import { AWAY_MS, watchSeenAgain, whileVisible } from "./visible";
import { Time } from "./when";

let state: DocumentVisibilityState = "visible";
const turn = (to: DocumentVisibilityState) => {
  state = to;
  document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
  vi.useFakeTimers();
  state = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "visibilityState");
});

describe("while the window is visible", () => {
  it("runs on its timer, not at all while hidden, and once on the way back", () => {
    const run = vi.fn();
    const stop = whileVisible(run, 60_000);
    vi.advanceTimersByTime(120_000);
    expect(run).toHaveBeenCalledTimes(2);
    turn("hidden");
    vi.advanceTimersByTime(3_600_000);
    expect(run).toHaveBeenCalledTimes(2);
    // Shown and focused are two events of one return.
    turn("visible");
    window.dispatchEvent(new Event("focus"));
    expect(run).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(4);
    stop();
    vi.advanceTimersByTime(600_000);
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("tells the pages once when it is seen again after a while, and not after a glance", () => {
    const seen = vi.fn();
    window.addEventListener(SEEN_AGAIN, seen);
    const stop = watchSeenAgain();
    turn("hidden");
    vi.advanceTimersByTime(AWAY_MS - 1);
    turn("visible");
    expect(seen).not.toHaveBeenCalled();
    // Another window had the focus, as when the extension saved a page.
    window.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(AWAY_MS);
    window.dispatchEvent(new Event("focus"));
    expect(seen).toHaveBeenCalledTimes(1);
    turn("hidden");
    vi.advanceTimersByTime(AWAY_MS);
    turn("visible");
    window.dispatchEvent(new Event("focus"));
    expect(seen).toHaveBeenCalledTimes(2);
    stop();
    window.removeEventListener(SEEN_AGAIN, seen);
  });

  it("lets an age on the page move with the clock", () => {
    render(<Time at={Date.now()} />);
    expect(screen.getByText("just now")).toBeTruthy();
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText("1 min ago")).toBeTruthy();
    // Older than an hour it is right for long enough, and the clock stops.
    act(() => vi.advanceTimersByTime(3_600_000));
    expect(screen.getByText("1 h ago")).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0);
  });
});
