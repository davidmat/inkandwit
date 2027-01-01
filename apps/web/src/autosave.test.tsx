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
    expect(result.current.failures).toEqual([]);
    act(() => result.current.changed("budget", "typing"));
    act(() => result.current.leave());
    await pass(0);
    expect(result.current.failures).toEqual([{ fields: ["budget"], message: "You are offline." }]);
    // Nothing is on its way, and nothing was saved.
    expect(result.current.mark).toBeNull();
    // Another field saved meanwhile fails too: both are named, and both go again.
    act(() => result.current.changed("notes", "typing"));
    act(() => result.current.leave());
    await pass(0);
    expect(result.current.failures.map((failure) => failure.fields)).toEqual([
      ["budget"],
      ["notes"],
    ]);
    refuse = false;
    act(() => result.current.retry());
    await pass(0);
    expect(send).toHaveBeenLastCalledWith(["budget", "notes"]);
    expect(result.current.failures).toEqual([]);
    expect(result.current.mark).toEqual({ fields: ["budget", "notes"], state: "saved" });
  });

  it("keeps saying a field was not saved while another field is saved after it", async () => {
    // An empty budget is refused; every other field saves.
    const send = vi.fn(async (fields: string[]) => {
      if (fields.includes("budget")) throw new Error("Give the budget as an amount in euros.");
    });
    const { result } = renderHook(() => useAutosave(send));
    act(() => result.current.changed("budget", "typing"));
    act(() => result.current.leave());
    await pass(0);
    const refused = [{ fields: ["budget"], message: "Give the budget as an amount in euros." }];
    expect(result.current.failures).toEqual(refused);
    act(() => result.current.changed("frequency", "now"));
    await pass(0);
    // "Saved" is the other field's; the budget still says it was not saved, and why.
    expect(result.current.mark).toEqual({ fields: ["frequency"], state: "saved" });
    expect(result.current.failures).toEqual(refused);
    // Sent again, it is no longer the one that failed; it is when it fails again.
    act(() => result.current.changed("budget", "typing"));
    act(() => result.current.leave());
    expect(result.current.failures).toEqual([]);
    expect(result.current.mark).toEqual({ fields: ["budget"], state: "saving" });
    await pass(0);
    expect(result.current.failures).toEqual(refused);
    expect(result.current.mark).toBeNull();
  });

  it("sends the fields that wait beside one that cannot be sent, which fails alone", async () => {
    const send = vi.fn(async (_fields: string[]) => {});
    let budget = "";
    const refused = (field: string) =>
      field === "budget" && budget === "" ? "Give the budget as an amount in euros." : null;
    const { result } = renderHook(() => useAutosave(send, refused));
    // The budget is emptied and a choice is made before its field is left: both wait together.
    act(() => result.current.changed("budget", "typing"));
    act(() => result.current.changed("recall", "now"));
    await pass(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith(["recall"]);
    // "Saved" is the choice's alone, and the reason is the budget's alone.
    expect(result.current.mark).toEqual({ fields: ["recall"], state: "saved" });
    const wrong = [{ fields: ["budget"], message: "Give the budget as an amount in euros." }];
    expect(result.current.failures).toEqual(wrong);
    // Asked again while it is still wrong, nothing is sent and it says the same.
    act(() => result.current.retry());
    await pass(0);
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.current.failures).toEqual(wrong);
    expect(result.current.mark).toBeNull();
    // Put right, it goes.
    budget = "25";
    act(() => result.current.retry());
    await pass(0);
    expect(send).toHaveBeenLastCalledWith(["budget"]);
    expect(result.current.failures).toEqual([]);
    expect(result.current.mark).toEqual({ fields: ["budget"], state: "saved" });
  });

  it("keeps a refused field's reason apart from the reason the others were not saved", async () => {
    const send = vi.fn(async (_fields: string[]) => {
      throw new Error("You are offline.");
    });
    const refused = (field: string) => (field === "budget" ? "Give an amount." : null);
    const { result } = renderHook(() => useAutosave(send, refused));
    act(() => result.current.changed("budget", "typing"));
    act(() => result.current.changed("notes", "typing"));
    act(() => result.current.changed("recall", "now"));
    await pass(0);
    expect(send).toHaveBeenLastCalledWith(["notes", "recall"]);
    expect(result.current.failures).toEqual([
      { fields: ["budget"], message: "Give an amount." },
      { fields: ["notes", "recall"], message: "You are offline." },
    ]);
    expect(result.current.mark).toBeNull();
  });

  it("drops a failure when a later save of the same field goes through", async () => {
    // The first save is still on its way when the field is sent again.
    const ends: ((error?: Error) => void)[] = [];
    const send = vi.fn(
      (_fields: string[]) =>
        new Promise<void>((resolve, reject) => {
          ends.push((error) => (error ? reject(error) : resolve()));
        }),
    );
    const { result } = renderHook(() => useAutosave(send));
    act(() => result.current.changed("notes", "typing"));
    act(() => result.current.leave());
    await pass(0);
    act(() => result.current.changed("notes", "typing"));
    act(() => result.current.leave());
    await pass(0);
    await act(async () => ends[0]?.(new Error("You are offline.")));
    expect(result.current.failures).toEqual([{ fields: ["notes"], message: "You are offline." }]);
    await act(async () => ends[1]?.());
    expect(result.current.failures).toEqual([]);
    expect(result.current.mark).toEqual({ fields: ["notes"], state: "saved" });
  });

  it("sends what still waits when the page is left", async () => {
    const send = vi.fn(async (_fields: string[]) => {});
    const { result, unmount } = renderHook(() => useAutosave(send));
    act(() => result.current.changed("notes", "typing"));
    unmount();
    await pass(0);
    expect(send).toHaveBeenCalledWith(["notes"]);
  });

  it("sends what still waits as the page is hidden or closed (#937)", async () => {
    const send = vi.fn(async (_fields: string[]) => {});
    const { result } = renderHook(() => useAutosave(send));
    act(() => result.current.changed("notes", "typing"));
    act(() => void window.dispatchEvent(new Event("pagehide")));
    await pass(0);
    expect(send).toHaveBeenCalledTimes(1);
    act(() => result.current.changed("notes", "typing"));
    const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    seen.mockRestore();
    await pass(0);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("sends what failed once the network is back (#937)", async () => {
    const send = vi
      .fn(async (_fields: string[]) => {})
      .mockRejectedValueOnce(new Error("You are offline."));
    const { result } = renderHook(() => useAutosave(send));
    act(() => result.current.changed("boldness", "now"));
    await pass(0);
    expect(result.current.failures).toHaveLength(1);
    act(() => void window.dispatchEvent(new Event("online")));
    await pass(0);
    expect(send).toHaveBeenLastCalledWith(["boldness"]);
    expect(result.current.failures).toEqual([]);
  });
});
