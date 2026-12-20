import type { ListedCollection } from "@library/schema";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Api } from "./api";
import { COLLECTIONS_SHOWN, ItemCollections } from "./ItemCollections";
import { emptyApi } from "./testing";

afterEach(cleanup);

const collection = (id: string, name: string): ListedCollection => ({
  id,
  name,
  notForPublication: false,
  createdAt: 1,
  updatedAt: 1,
  itemCount: 0,
});

const flush = () => act(async () => {});

/** A library with `names` as its Collections, the item in `own`, and `suggested` for it. */
function library(names: string[], own: string[] = [], suggested: string[] = []) {
  const collections = names.map((name, i) => collection(`c${i + 1}`, name));
  const api: Api = {
    ...emptyApi(),
    listCollections: vi.fn(async () => ({ collections, suggested })),
    itemCollections: vi.fn(async () => own),
    setItemCollections: vi.fn(async (_id: string, ids: string[]) => ids),
    createCollection: vi.fn(async (name: string) => collection("new", name)),
  };
  return api;
}

const chips = () =>
  [...document.querySelectorAll("button.chip")].map(
    (chip) => `${chip.textContent}${chip.getAttribute("aria-pressed") === "true" ? " ✓" : ""}`,
  );
const field = () => screen.getByRole("textbox", { name: "Find or name a Collection" });
const said = () => document.querySelector(".chip-count")?.textContent;

const MANY = [
  "Agent design",
  "Calm software",
  "Compilers",
  "Databases",
  "Gardening",
  "Home renovation",
  "Queues",
  "Rust",
  "Typography",
  "Writing",
  "Agents at work",
];

describe("an item's Collections (#385)", () => {
  it("shows every Collection as a chip while they are few, and narrows them as a name is typed", async () => {
    const api = library(["Go", "Rust", "Gardening"], ["c2"]);
    render(<ItemCollections api={api} itemId="item1" />);
    await flush();
    expect(chips()).toEqual(["Go", "Rust ✓", "Gardening"]);
    expect(said()).toBe("");

    fireEvent.change(field(), { target: { value: "g" } });
    expect(chips()).toEqual(["Go", "Gardening"]);
    // What Enter would make is said on a button, and not once a Collection has that name.
    expect(screen.getByRole("button", { name: "New Collection “g”" })).toBeTruthy();
    fireEvent.change(field(), { target: { value: "go" } });
    expect(chips()).toEqual(["Go"]);
    expect(screen.queryByRole("button", { name: /^New Collection/ })).toBeNull();

    // Enter on a name that exists puts the item there, and makes nothing.
    fireEvent.submit(field());
    await flush();
    expect(api.createCollection).not.toHaveBeenCalled();
    expect(api.setItemCollections).toHaveBeenLastCalledWith("item1", ["c2", "c1"]);
    expect((field() as HTMLInputElement).value).toBe("");
    expect(chips()).toEqual(["Go ✓", "Rust ✓", "Gardening"]);
  });

  it("makes a new Collection from the name typed, with the button or with Enter", async () => {
    const api = library(["Go"]);
    render(<ItemCollections api={api} itemId="item1" />);
    await flush();
    fireEvent.change(field(), { target: { value: "  Zig  " } });
    expect(chips()).toEqual([]);
    expect(said()).toBe("No Collection has that name yet.");
    fireEvent.click(screen.getByRole("button", { name: "New Collection “Zig”" }));
    await flush();
    expect(api.createCollection).toHaveBeenCalledWith("Zig");
    expect(api.setItemCollections).toHaveBeenLastCalledWith("item1", ["new"]);
    expect(chips()).toEqual(["Zig ✓", "Go"]);
  });

  it("shows only the item's own and the suggested ones once there are many, and finds the rest by name", async () => {
    expect(MANY.length).toBeGreaterThan(COLLECTIONS_SHOWN);
    // The item is in Rust; Queues is suggested for it.
    const api = library(MANY, ["c8"], ["c7"]);
    render(<ItemCollections api={api} itemId="item1" />);
    await flush();
    expect(chips()).toEqual(["Queues · suggested", "Rust ✓"]);
    expect(said()).toBe("9 more. Type a name to find one.");

    fireEvent.change(field(), { target: { value: "agent" } });
    expect(chips()).toEqual(["Agent design", "Agents at work"]);
    expect(said()).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Agent design" }));
    await flush();
    expect(api.setItemCollections).toHaveBeenLastCalledWith("item1", ["c8", "c1"]);
    expect(chips()).toEqual(["Agent design ✓", "Agents at work"]);

    // The field emptied, the chip pressed here stands with the item's own.
    fireEvent.change(field(), { target: { value: "" } });
    expect(chips()).toEqual(["Queues · suggested", "Agent design ✓", "Rust ✓"]);
    // Taken out again, it keeps its chip, to be pressed again where it stood.
    fireEvent.click(screen.getByRole("button", { name: "Agent design" }));
    await flush();
    expect(chips()).toEqual(["Queues · suggested", "Agent design", "Rust ✓"]);
    expect(said()).toBe("8 more. Type a name to find one.");
  });

  it("shows eight of the Collections that match, and says how many more do", async () => {
    const api = library(Array.from({ length: 12 }, (_, i) => `Notes ${i + 1}`));
    render(<ItemCollections api={api} itemId="item1" />);
    await flush();
    expect(chips()).toEqual([]);
    fireEvent.change(field(), { target: { value: "notes" } });
    expect(chips()).toHaveLength(8);
    expect(said()).toBe("4 more match. Keep typing to find one.");
  });

  it("empties the field on Esc before Esc reaches what the field is in", async () => {
    const onKey = vi.fn();
    render(
      // biome-ignore lint/a11y/noStaticElementInteractions: stands for the dialog or the details around the field.
      <div onKeyDown={onKey}>
        <ItemCollections api={library(["Go"])} itemId="item1" />
      </div>,
    );
    await flush();
    fireEvent.change(field(), { target: { value: "zi" } });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect((field() as HTMLInputElement).value).toBe("");
    expect(onKey).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(onKey).toHaveBeenCalledTimes(1);
  });
});
