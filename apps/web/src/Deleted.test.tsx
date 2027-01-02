import type { Item } from "@library/schema";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { DeletedPage } from "./Deleted";
import { CHANGED } from "./events";
import { Library } from "./Library";
import { Notices } from "./Notices";
import { clearNotices } from "./notify";
import { emptyApi } from "./testing";

const item = (over: Partial<Item>): Item => ({
  id: "1",
  type: "article",
  url: "https://example.com/a",
  title: null,
  author: null,
  publishedOn: null,
  site: "example.com",
  language: null,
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
  mediaPlaces: [],
  page: null,
  triageScore: null,
  notForPublication: false,
  doNotProcess: false,
  enrichment: "done",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

afterEach(() => {
  cleanup();
  clearNotices();
});

describe("deleting from the library", () => {
  it("deletes a row and offers Undo, which restores it", async () => {
    let items = [
      item({ id: "1", title: "Keep me", shelf: "stacks" }),
      item({ id: "2", title: "Delete me", shelf: "stacks" }),
    ];
    const api = {
      ...emptyApi(),
      listItems: vi.fn(async () => ({ items, next: null })),
      deleteItem: vi.fn(async (id: string) => {
        items = items.filter((i) => i.id !== id);
      }),
      restoreItem: vi.fn(async (id: string) => {
        const restored = item({ id, title: "Delete me", shelf: "stacks" });
        items = [...items, restored];
        return restored;
      }),
    };
    render(
      <>
        <Library api={api} view="stacks" />
        <Notices />
      </>,
    );
    const list = await screen.findByRole("list", { name: "Saved items" });
    fireEvent.click(within(list).getByRole("button", { name: "More for Delete me" }));
    fireEvent.click(within(list).getByRole("button", { name: "Delete Delete me" }));
    const notice = await vi.waitFor(() => {
      const shown = document.querySelector<HTMLElement>(".notice-card");
      if (!shown) throw new Error("no notice yet");
      return shown;
    });
    expect(notice.textContent).toContain("Deleted “Delete me”");
    expect(api.deleteItem).toHaveBeenCalledWith("2");
    expect(within(list).queryByText("Delete me")).toBeNull();

    fireEvent.click(within(notice).getByRole("button", { name: "Undo" }));
    await screen.findByRole("link", { name: "Delete me" });
    expect(api.restoreItem).toHaveBeenCalledWith("2");
    await vi.waitFor(() => expect(document.querySelector(".notice-card")).toBeNull());
  });
});

describe("the Deleted page", () => {
  it("restores an item, and deletes one permanently only after a second click", async () => {
    const api = {
      ...emptyApi(),
      listItems: vi.fn(async () => ({
        items: [
          // Half read when it was deleted.
          item({ id: "1", title: "Old news", progress: "in_progress", readingFraction: 0.5 }),
          item({ id: "2", title: "Duplicate" }),
        ],
        next: null,
      })),
      restoreItem: vi.fn(async (id: string) => item({ id, title: "Old news", shelf: "stacks" })),
    };
    const changed = vi.fn();
    window.addEventListener(CHANGED, changed);
    onTestFinished(() => window.removeEventListener(CHANGED, changed));
    render(
      <>
        <DeletedPage api={api} />
        <Notices />
      </>,
    );
    const list = await screen.findByRole("list", { name: "Deleted items" });
    expect(api.listItems).toHaveBeenCalledWith({ view: "deleted", limit: 50 });
    const [first, second] = within(list).getAllByRole("listitem") as HTMLElement[];
    // Nothing in Deleted can be read on, so a row shows no progress (#390), and its two buttons
    // go under its words on a phone (`wide-actions`).
    expect(within(list).queryByRole("progressbar")).toBeNull();
    expect(first?.className).toBe("card-row wide-actions");

    fireEvent.click(within(first as HTMLElement).getByRole("button", { name: "Restore" }));
    await vi.waitFor(() => expect(within(list).queryByText("Old news")).toBeNull());
    expect(api.restoreItem).toHaveBeenCalledWith("1");
    // The sidebar's counts follow (#275).
    expect(changed).toHaveBeenCalled();
    // Restore says where the item went, with a way to it (issue #105).
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Restored “Old news” to the Archive.");
    expect(within(notice).getByRole("link", { name: "Open it" }).getAttribute("href")).toBe(
      "/items/1",
    );

    fireEvent.click(
      within(second as HTMLElement).getByRole("button", { name: "Delete permanently" }),
    );
    expect(api.deleteItemPermanently).not.toHaveBeenCalled();
    fireEvent.click(
      within(second as HTMLElement).getByRole("button", { name: "Yes, delete permanently" }),
    );
    await screen.findByText(/Nothing deleted\./);
    expect(api.deleteItemPermanently).toHaveBeenCalledWith("2");
  });

  /** 450 items that wait in Deleted, behind the API. */
  function full() {
    let kept = Array.from({ length: 450 }, (_, i) =>
      item({ id: `d${i}`, title: `Gone ${i}`, deletedAt: 10_000 - i }),
    );
    return {
      ...emptyApi(),
      shelves: vi.fn(async () => ({
        reading: 0,
        reference: 0,
        done: 0,
        stacks: 0,
        all: 0,
        deleted: kept.length,
      })),
      listItems: vi.fn(async ({ limit = 50, before }: { limit?: number; before?: string } = {}) => {
        const from = before ? Number(before) : 0;
        const next = from + limit < kept.length ? String(from + limit) : null;
        return { items: kept.slice(from, from + limit), next };
      }),
      emptyDeleted: vi.fn(async (upTo: number) => {
        kept = [
          ...kept.filter((i) => (i.deletedAt ?? 0) > upTo),
          ...kept.filter((i) => (i.deletedAt ?? 0) <= upTo).slice(200),
        ];
        return kept.length;
      }),
    };
  }

  it("says how many wait, shows them all, and empties in one go (#875)", async () => {
    const api = full();
    render(<DeletedPage api={api} />);
    await screen.findByText("450 items");
    const rows = () => [
      ...screen.getByRole("list", { name: "Deleted items" }).querySelectorAll("li"),
    ];
    expect(rows()).toHaveLength(50);
    expect(rows()[0]?.textContent).toContain("deleted ");
    for (let n = 100; n <= 450; n += 50) {
      fireEvent.click(screen.getByRole("button", { name: /^Show 50 more/ }));
      await vi.waitFor(() => expect(rows()).toHaveLength(n));
    }
    expect(screen.queryByRole("button", { name: /^Show/ })).toBeNull();
    // The second turn is held, so that what is left can be read.
    const turn = api.emptyDeleted.getMockImplementation() as (upTo: number) => Promise<number>;
    let go = () => {};
    const held = new Promise<void>((resolve) => {
      go = resolve;
    });
    api.emptyDeleted.mockImplementationOnce(turn).mockImplementationOnce(async (upTo) => {
      await held;
      return turn(upTo);
    });
    fireEvent.click(screen.getByRole("button", { name: "Empty Deleted" }));
    screen.getByText("Delete all 450 permanently?");
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete all" }));
    await screen.findByText("Deleting for good. 250 items left.");
    go();
    await screen.findByText(/Nothing deleted\./);
    // Up to the newest one that was there when it was asked for.
    expect(api.emptyDeleted.mock.calls).toEqual([[10_000], [10_000], [10_000]]);
  });

  it("shows what is left, and tells the sidebar, when emptying stops part way (#275)", async () => {
    const api = full();
    const once = api.emptyDeleted.getMockImplementation() as (upTo: number) => Promise<number>;
    api.emptyDeleted.mockImplementationOnce(once).mockRejectedValueOnce(new Error("Network down"));
    const changed = vi.fn();
    window.addEventListener(CHANGED, changed);
    onTestFinished(() => window.removeEventListener(CHANGED, changed));
    render(
      <>
        <DeletedPage api={api} />
        <Notices />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Empty Deleted" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete all" }));
    await screen.findByText("Network down");
    await screen.findByText("250 items");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Gone 0")).toBeNull();
    expect(screen.getByText("Gone 200")).toBeTruthy();
  });
});
