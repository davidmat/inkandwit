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
    expect(api.listItems).toHaveBeenCalledWith({ view: "deleted", limit: 200 });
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

  it("tells the sidebar when Delete all stops part way (#275)", async () => {
    const api = {
      ...emptyApi(),
      listItems: vi.fn(async () => ({
        items: [item({ id: "1", title: "One" }), item({ id: "2", title: "Two" })],
        next: null,
      })),
      deleteItemPermanently: vi.fn(async (id: string) => {
        if (id === "2") throw new Error("Network down");
      }),
    };
    const changed = vi.fn();
    window.addEventListener(CHANGED, changed);
    onTestFinished(() => window.removeEventListener(CHANGED, changed));
    render(<DeletedPage api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Empty Deleted" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete all" }));
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    expect(api.deleteItemPermanently).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("One")).toBeNull();
    expect(screen.getByText("Two")).toBeTruthy();
  });
});
