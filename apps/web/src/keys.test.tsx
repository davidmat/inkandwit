import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { forPage, setShortcuts } from "./keys";
import { Library } from "./Library";
import { PeriodicalsPage } from "./Periodicals";
import { readPlace } from "./periodicals-place";
import { Shell } from "./Shell";
import { emptyApi } from "./testing";

afterEach(() => {
  cleanup();
  setShortcuts(true);
  document.body.innerHTML = "";
});

/** What the gate answers for a key pressed on this element. */
function gate(target: Element, init: KeyboardEventInit & { keyCode?: number }) {
  let answer: boolean | null = null;
  const onKey = (event: KeyboardEvent) => {
    answer = forPage(event);
  };
  document.addEventListener("keydown", onKey);
  fireEvent.keyDown(target, init);
  document.removeEventListener("keydown", onKey);
  return answer;
}

describe("the one gate for the app's keys (#864)", () => {
  it("leaves keys in a field, a menu or a dialog, and those of an input method, alone", () => {
    document.body.innerHTML = `
      <input id="field"><p id="words" contenteditable="plaintext-only">Words</p>
      <div class="menu-items"><button id="item">Rename</button></div>
      <div role="dialog"><button id="in-dialog">Save</button></div>
      <a id="row" href="/items/i1">A row</a>`;
    const at = (id: string) => document.getElementById(id) as HTMLElement;
    for (const id of ["field", "words", "item", "in-dialog"])
      expect(gate(at(id), { key: "e" }), id).toBe(false);
    expect(gate(at("row"), { key: "e" })).toBe(true);
    expect(gate(at("row"), { key: "e", isComposing: true })).toBe(false);
    expect(gate(at("row"), { key: "e", keyCode: 229 })).toBe(false);
    expect(gate(at("row"), { key: "e", metaKey: true })).toBe(false);
  });

  it("holds back single keys while shortcuts are off, and never the arrows or Escape", () => {
    setShortcuts(false);
    for (const key of ["n", "/", "z", "j", "A"])
      expect(gate(document.body, { key }), key).toBe(false);
    for (const key of ["ArrowDown", "Escape", "Enter"])
      expect(gate(document.body, { key }), key).toBe(true);
    setShortcuts(true);
    expect(gate(document.body, { key: "n" })).toBe(true);
  });

  const item = (id: string) => ({
    id,
    url: `https://example.com/${id}`,
    title: `Item ${id}`,
    type: "article",
    status: "ready",
    shelf: "reading",
    savedAt: 1,
  });
  const api = () =>
    ({
      ...emptyApi(),
      me: vi.fn(async () => ({ id: "u1", name: "David", admin: false })),
      listItems: vi.fn(async () => ({ items: [item("a"), item("b")] })),
      moveToShelf: vi.fn(async () => {}),
      checkSources: vi.fn(async () => ({ sources: ["s1"] })),
    }) as unknown as ReturnType<typeof emptyApi>;

  it("is asked by the shell, the Library and Feeds", async () => {
    const a = api();
    const navigate = vi.fn();
    const sources = [
      {
        id: "s1",
        title: "A feed",
        url: "https://example.com/feed",
        unreadCount: 0,
        status: "ok",
        kind: "rss",
      },
    ];
    a.sources = vi.fn(async () => ({ sources })) as never;
    for (const [what, page, key, happened] of [
      ["the shell", null, "/", () => navigate.mock.calls.length],
      [
        "Feeds",
        <PeriodicalsPage
          key="feeds"
          api={a}
          place={readPlace("/periodicals", "")}
          navigate={() => {}}
        />,
        "r",
        () => vi.mocked(a.checkSources).mock.calls.length,
      ],
      [
        "the Library",
        <Library key="library" api={a} />,
        "j",
        () => Number(document.activeElement?.classList.contains("item-title")),
      ],
    ] as const) {
      setShortcuts(false);
      await act(async () => {
        render(
          <Shell api={a} path="/" navigate={navigate}>
            {page}
          </Shell>,
        );
      });
      await act(async () => void fireEvent.keyDown(document.body, { key }));
      expect(happened(), `${what}, off`).toBe(0);
      setShortcuts(true);
      await act(async () => void fireEvent.keyDown(document.body, { key }));
      expect(happened(), `${what}, on`).toBe(1);
      cleanup();
    }
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
