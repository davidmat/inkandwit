import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TYPING_PAUSE_MS, useAutosave } from "./autosave";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Lets the timers due in `ms` run, and the saves they started settle. */
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("fields that save themselves (decision 825)", () => {
  it("sends a choice at once, and words when typing has stopped for a moment", async () => {
    const send = vi.fn(async (_fields: string[]) => {});
    const { result } = renderHook(() => useAutosave(send));
    expect(result.current.mark).toBeNull();

    act(() => result.current.changed("boldness", "now"));
    expect(send).not.toHaveBeenCalled();
    await pass(0);
    expect(send).toHaveBeenLastCalledWith(["boldness"]);
    expect(result.current.mark).toEqual({ fields: ["boldness"], state: "saved" });

    // Each key puts the pause off; the words go once, when it has passed.
    act(() => result.current.changed("notes", "typing"));
    await pass(TYPING_PAUSE_MS - 100);
    act(() => result.current.changed("notes", "typing"));
    await pass(TYPING_PAUSE_MS - 100);
    expect(send).toHaveBeenCalledTimes(1);
    await pass(100);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(["notes"]);
    expect(result.current.mark).toEqual({ fields: ["notes"], state: "saved" });
  });

  it("sends what waits when the field is left, and says Saving until the answer", async () => {
    let done: () => void = () => {};
    const send = vi.fn(
      (_fields: string[]) =>
        new Promise<void>((resolve) => {
          done = resolve;
        }),
    );
    const { result } = renderHook(() => useAutosave(send));
    act(() => result.current.changed("notes", "typing"));
    act(() => result.current.changed("interests", "typing"));
    act(() => result.current.leave());
    await pass(0);
    expect(send).toHaveBeenCalledWith(["notes", "interests"]);
    expect(result.current.mark?.state).toBe("saving");
    await act(async () => done());
    expect(result.current.mark).toEqual({ fields: ["notes", "interests"], state: "saved" });
    // Nothing waits, so leaving again sends nothing.
    act(() => result.current.leave());
    await pass(TYPING_PAUSE_MS);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends one save after another, so an earlier one never lands on a later one", async () => {
    const order: string[] = [];
    const ends: (() => void)[] = [];
    const send = vi.fn((fields: string[]) => {
      order.push(`start ${fields.join()}`);
      return new Promise<void>((resolve) => {
        ends.push(() => {
          order.push(`end ${fields.join()}`);
          resolve();
        });
      });
    });
    const { result } = renderHook(() => useAutosave(send));
    act(() => result.current.changed("push", "now"));
    await pass(0);
    act(() => result.current.changed("recall", "now"));
    await pass(0);
    expect(order).toEqual(["start push"]);
    // The mark is the newest change's, and the first answer does not turn it to Saved.
    expect(result.current.mark).toEqual({ fields: ["recall"], state: "saving" });
    await act(async () => ends[0]?.());
    expect(result.current.mark).toEqual({ fields: ["recall"], state: "saving" });
    expect(order).toEqual(["start push", "end push", "start recall"]);
    await act(async () => ends[1]?.());
    expect(result.current.mark).toEqual({ fields: ["recall"], state: "saved" });
  });

  it("says why a save failed, and sends the field again as it stands on Try again", async () => {
    let refuse = true;
    const send = vi.fn(async (_fields: string[]) => {
      if (refuse) throw new Error("You are offline.");
    });
    const { result } = renderHook(() => useAutosave(send));
    act(() => result.current.changed("budget", "typing"));
    act(() => result.current.leave());
    await pass(0);
    expect(result.current.mark).toEqual({
      fields: ["budget"],
      state: "failed",
      message: "You are offline.",
    });
    // Another field saved meanwhile fails too: both are named, and both go again.
    act(() => result.current.changed("notes", "typing"));
    act(() => result.current.leave());
    await pass(0);
    expect(result.current.mark?.fields).toEqual(["budget", "notes"]);
    refuse = false;
    act(() => result.current.retry());
    await pass(0);
    expect(send).toHaveBeenLastCalledWith(["budget", "notes"]);
    expect(result.current.mark).toEqual({ fields: ["budget", "notes"], state: "saved" });
  });

  it("sends what still waits when the page is left", async () => {
    const send = vi.fn(async (_fields: string[]) => {});
    const { result, unmount } = renderHook(() => useAutosave(send));
    act(() => result.current.changed("notes", "typing"));
    unmount();
    await pass(0);
    expect(send).toHaveBeenCalledWith(["notes"]);
  });
});
