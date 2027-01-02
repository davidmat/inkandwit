/** Search: the keyboard, its filters in the address, and what it says while it looks (#880, #883, #884). */
import type { SearchResult } from "@library/schema";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { hrefFor, SEARCH_DEBOUNCE_MS, Search } from "./Search";
import { emptyApi } from "./testing";
import { typeAhead } from "./type-ahead";

const found = (n: number): SearchResult[] =>
  Array.from({ length: n }, (_, i) => ({
    kind: "item",
    id: `r${i}`,
    itemId: `r${i}`,
    title: `Result ${i + 1}`,
    snippet: "the old words and the new ones",
    matchedBy: ["keyword"],
    score: 1,
  }));

/** As the API: no more than the limit it was asked for. */
const searching = (n: number) =>
  vi.fn<Api["search"]>(async ({ limit = 30 }) => ({
    results: found(n).slice(0, Number(limit)),
    meaning: true,
  }));

const field = () => screen.getByRole("searchbox") as HTMLInputElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const wait = () => act(() => vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS));
const rows = () => document.querySelectorAll(".result-row").length;

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/search");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

describe("the keyboard in Search (#880)", () => {
  it("is in the field when nothing is searched for, and not over a page of results", async () => {
    const api: Api = { ...emptyApi(), search: searching(2) };
    const { unmount } = render(<Search api={api} />);
    expect(document.activeElement).toBe(field());
    unmount();
    window.history.replaceState(null, "", "/search?q=undo");
    render(<Search api={api} />);
    await wait();
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps what was typed on the way there, and lets no shortcut take it", () => {
    const shortcut = vi.fn();
    document.addEventListener("keydown", shortcut);
    typeAhead();
    for (const key of ["n", "e", "x", "Backspace", "w", "s"])
      fireEvent.keyDown(document.body, { key });
    expect(shortcut).not.toHaveBeenCalled();
    render(<Search api={{ ...emptyApi(), search: searching(1) }} />);
    expect(field().value).toBe("news");
    // From here on the keys are the field's.
    fireEvent.keyDown(field(), { key: "a" });
    expect(shortcut).toHaveBeenCalledTimes(1);
    document.removeEventListener("keydown", shortcut);
  });

  it("goes to the first result on Enter, also when it was pressed before the answer", async () => {
    render(<Search api={{ ...emptyApi(), search: searching(2) }} />);
    type("undo");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(document.activeElement).toBe(field());
    await wait();
    expect(document.activeElement?.textContent).toBe("Result 1");
  });
});

describe("the filters and the answer (#884)", () => {
  it("keeps every filter in the address, and starts from them", async () => {
    const api: Api = {
      ...emptyApi(),
      search: searching(1),
      topics: vi.fn(async () => ({
        topics: [{ id: "t1", name: "Go", description: "", items: 2 }],
      })),
    };
    const address = "/search?q=undo&kind=item&type=pdf&topic=t1";
    window.history.replaceState(null, "", address);
    render(<Search api={api} />);
    await wait();
    expect(api.search).toHaveBeenLastCalledWith({
      q: "undo",
      kind: "item",
      type: "pdf",
      topic: "t1",
      limit: 31,
    });
    expect((screen.getByLabelText("Topic") as HTMLSelectElement).value).toBe("t1");
    expect(window.location.pathname + window.location.search).toBe(address);
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "" } });
    expect(window.location.search).toBe("?q=undo&kind=item&topic=t1");
  });

  it("drops a filter on a Topic that is gone", async () => {
    window.history.replaceState(null, "", "/search?q=undo&topic=gone");
    render(<Search api={{ ...emptyApi(), search: searching(1) }} />);
    await wait();
    expect(window.location.search).toBe("?q=undo");
  });

  it("says that it is searching, with no words marked that were not searched for", async () => {
    let answer = () => {};
    const search = vi
      .fn<Api["search"]>()
      .mockResolvedValueOnce({ results: found(1), meaning: true })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = () => resolve({ results: found(2), meaning: true });
          }),
      );
    render(<Search api={{ ...emptyApi(), search }} />);
    type("old");
    expect(screen.getByRole("status").textContent).toBe("Searching…");
    await wait();
    expect(screen.getByRole("status").textContent).toBe("1 result.");
    expect(document.querySelector("mark")?.textContent).toBe("old");
    type("new");
    await wait();
    expect(screen.getByRole("status").textContent).toBe("Searching…");
    expect(document.querySelector("mark")).toBeNull();
    expect(document.querySelector(".result-rows")?.className).toContain("stale");
    await act(async () => answer());
    expect(screen.getByRole("status").textContent).toBe("2 results.");
    expect(document.querySelector("mark")?.textContent).toBe("new");
  });

  it("shows more than thirty results, up to what the API answers with", async () => {
    const search = searching(200);
    render(<Search api={{ ...emptyApi(), search }} />);
    type("undo");
    await wait();
    expect(rows()).toBe(30);
    expect(screen.getByRole("status").textContent).toBe("The first 30 results.");
    for (const n of [60, 90, 100]) {
      fireEvent.click(screen.getByRole("button", { name: "Show more results" }));
      await wait();
      expect(rows()).toBe(n);
    }
    expect(screen.queryByRole("button", { name: "Show more results" })).toBeNull();
    expect(search.mock.calls.map(([query]) => query.limit)).toEqual([31, 61, 91, 100]);
    // Another search starts again from the first thirty.
    type("redo");
    await wait();
    expect(rows()).toBe(30);
  });
});

it("leads to the passage, the note and the page a result is about (#883)", () => {
  const at = { itemId: "i 1" };
  expect(hrefFor({ kind: "item", id: "i1", itemId: "i1" })).toBe("/items/i1");
  expect(hrefFor({ kind: "highlight", id: "h1", ...at })).toBe("/items/i%201#highlight-h1");
  expect(hrefFor({ kind: "note", id: "n1", ...at })).toBe("/items/i%201#note-n1");
  expect(hrefFor({ kind: "note", id: "n1", itemId: null, pageId: "p1" })).toBe(
    "/encyclopedia/p1#note-n1",
  );
  // An answer from before the API named the page.
  expect(hrefFor({ kind: "note", id: "n1", itemId: null })).toBe("/encyclopedia");
});
