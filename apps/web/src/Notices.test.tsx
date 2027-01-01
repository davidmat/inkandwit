import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Notices } from "./Notices";
import { clearNotices, NOTICE_MS, newestAction, notify, runNotice } from "./notify";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  clearNotices();
  vi.useRealTimers();
});

/** Lets `ms` pass, and what was started meanwhile settle. */
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const cards = () => [...document.querySelectorAll<HTMLElement>(".notice-card")];
const card = () => cards()[0] ?? null;
const texts = () => cards().map((shown) => shown.querySelector("p")?.textContent);

describe("the one place for notices (decision 827, #374)", () => {
  it("shows a notice for eight seconds, then lets it go", async () => {
    render(<Notices />);
    expect(card()).toBeNull();
    act(() => void notify({ text: "Restored “Old news” to the Archive." }));
    expect(texts()).toEqual(["Restored “Old news” to the Archive."]);
    await pass(NOTICE_MS - 100);
    expect(texts()).toHaveLength(1);
    await pass(100);
    expect(card()).toBeNull();
  });

  it("keeps every notice while the pointer is over them or the keyboard is in them", async () => {
    render(<Notices />);
    act(
      () =>
        void notify({
          text: "Marked “Read me” as read.",
          action: { label: "Undo", run: async () => {} },
        }),
    );
    const shown = card() as HTMLElement;
    const region = screen.getByRole("status");
    await pass(NOTICE_MS - 1000);
    fireEvent.pointerEnter(region);
    await pass(NOTICE_MS * 2);
    expect(card()).toBeTruthy();
    // It has its eight seconds again once the pointer has left.
    fireEvent.pointerLeave(region);
    await pass(NOTICE_MS - 100);
    expect(card()).toBeTruthy();
    const undo = within(shown).getByRole("button", { name: "Undo" });
    act(() => undo.focus());
    await pass(NOTICE_MS * 2);
    expect(card()).toBeTruthy();
    // Focus that moves within the notices holds them still.
    act(() => within(shown).getByRole("button", { name: "Close the notice" }).focus());
    await pass(NOTICE_MS * 2);
    expect(card()).toBeTruthy();
    act(() => (document.activeElement as HTMLElement).blur());
    await pass(NOTICE_MS);
    expect(card()).toBeNull();
  });

  it("does what a notice offers and lets it go, and closes one when asked", async () => {
    const run = vi.fn(async () => {});
    render(
      <>
        <main id="content" tabIndex={-1} />
        <Notices />
      </>,
    );
    act(() => void notify({ text: "Deleted “Old news”.", action: { label: "Undo", run } }));
    const undo = screen.getByRole("button", { name: "Undo" });
    // The newest notice that offers something is the one `z` acts on, and its button says so.
    expect(undo.getAttribute("aria-keyshortcuts")).toBe("z");
    undo.focus();
    await act(async () => {
      fireEvent.click(undo);
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(card()).toBeNull();
    // The button went with its notice: the keyboard is back at the page.
    expect(document.activeElement?.id).toBe("content");

    act(() => void notify({ text: "Saved 1 item." }));
    fireEvent.click(screen.getByRole("button", { name: "Close the notice" }));
    expect(card()).toBeNull();
  });

  it("lets later notices go after one went with the keyboard in it, or from under the pointer", async () => {
    // A button that goes with its notice sends no blur, and a card that goes from under a
    // pointer that does not move sends no leave: neither may hold the next notices for good.
    render(
      <>
        <main id="content" tabIndex={-1} />
        <Notices />
      </>,
    );
    const run = vi.fn(async () => {});
    act(() => void notify({ text: "Deleted “Old news”.", action: { label: "Undo", run } }));
    const undo = screen.getByRole("button", { name: "Undo" });
    act(() => undo.focus());
    await act(async () => {
      fireEvent.click(undo);
    });
    expect(card()).toBeNull();
    act(() => void notify({ text: "Saved 1 item." }));
    await pass(NOTICE_MS);
    expect(card()).toBeNull();

    // Closed with the keyboard on its cross.
    act(() => void notify({ text: "Saved 2 items." }));
    const cross = screen.getByRole("button", { name: "Close the notice" });
    act(() => cross.focus());
    await act(async () => {
      fireEvent.click(cross);
    });
    act(() => void notify({ text: "Saved 3 items." }));
    await pass(NOTICE_MS);
    expect(card()).toBeNull();

    // Closed with the pointer, which then stays where the notice was.
    act(() => void notify({ text: "Saved 4 items." }));
    fireEvent.pointerEnter(screen.getByRole("status"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close the notice" }));
    });
    act(() => void notify({ text: "Saved 5 items." }));
    await pass(NOTICE_MS);
    expect(card()).toBeNull();
  });

  it("says why Undo did not work, stays, and tries again when asked", async () => {
    let online = false;
    const run = vi.fn(async () => {
      if (!online) throw new Error("You are offline.");
    });
    render(<Notices />);
    act(() => void notify({ text: "Marked “Read me” as read.", action: { label: "Undo", run } }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(texts()).toEqual(["Marked “Read me” as read. Undo did not work: You are offline."]);
    // What went wrong is not taken away after eight seconds.
    await pass(NOTICE_MS * 2);
    expect(card()).toBeTruthy();
    online = true;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(card()).toBeNull();
  });

  it("does not run an action twice while it is on its way", async () => {
    let done: () => void = () => {};
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          done = resolve;
        }),
    );
    render(<Notices />);
    let id = 0;
    act(() => {
      id = notify({ text: "Marked “Read me” as read.", action: { label: "Undo", run } });
    });
    act(() => void runNotice(id));
    act(() => void runNotice(id));
    expect(run).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
    // On its way, it is not the one the shortcut acts on, and it does not leave.
    expect(newestAction()).toBeNull();
    await pass(NOTICE_MS * 2);
    expect(card()).toBeTruthy();
    await act(async () => done());
    expect(card()).toBeNull();
  });

  it("puts a notice of the same name in the other's place, and shows three at most", async () => {
    render(<Notices />);
    act(() => void notify({ name: "drop", text: "Saving…", stays: true }));
    act(() => void notify({ text: "Marked “Read me” as read." }));
    // "Saving…" stays for as long as the saving does.
    await pass(NOTICE_MS - 100);
    act(() => void notify({ name: "drop", text: "Saved 2 items." }));
    expect(texts()).toEqual(["Saved 2 items.", "Marked “Read me” as read."]);
    await pass(100);
    expect(texts()).toEqual(["Saved 2 items."]);
    act(() => {
      for (const n of [1, 2, 3]) notify({ text: `Notice ${n}` });
    });
    expect(texts()).toEqual(["Notice 1", "Notice 2", "Notice 3"]);
  });

  it("is a live region before its first notice, which is added inside it (#863)", () => {
    render(<Notices />);
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    act(() => void notify({ text: "Saved 1 item." }));
    expect(screen.getByRole("status")).toBe(region);
    expect(region.contains(card())).toBe(true);
    // Each is read by itself: the cards are no regions of their own, and one that comes does not
    // have the others read again.
    expect(region.querySelector("[role]")).toBeNull();
    expect(region.getAttribute("aria-atomic")).toBe("false");
  });

  it("never pushes out a notice that must stay (#863)", () => {
    render(<Notices />);
    act(() => void notify({ text: "Could not delete it.", stays: true }));
    act(() => {
      for (const n of [1, 2, 3]) notify({ text: `Notice ${n}` });
    });
    expect(texts()).toEqual(["Could not delete it.", "Notice 2", "Notice 3"]);
    act(() => {
      for (const n of [1, 2, 3]) notify({ text: `Fault ${n}`, stays: true });
    });
    // None of these may go, and the newest is always shown.
    expect(texts()).toEqual(["Could not delete it.", "Fault 1", "Fault 2", "Fault 3"]);
  });

  it("shows a link to where the notice leads, and the shell's own notice above the others", () => {
    render(
      <Notices>
        <div className="notice-card">
          <p>1 change could not be applied</p>
        </div>
      </Notices>,
    );
    act(
      () =>
        void notify({ text: "Restored “Old news”.", link: { label: "Open it", href: "/items/1" } }),
    );
    expect(texts()).toEqual(["1 change could not be applied", "Restored “Old news”."]);
    expect(screen.getByRole("link", { name: "Open it" }).getAttribute("href")).toBe("/items/1");
  });
});
