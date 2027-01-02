/** The screens of its shelves, its Collections and what was deleted. */
import type { Page } from "playwright";
import type { Screen, Title } from "../screen.ts";

/**
 * Marks a row of the Reading shelf as read: with the row's own button, or from its More menu on a
 * phone, where the row has no button.
 */
export async function markDone(page: Page, row = 0) {
  const done = page.getByRole("button", { name: /^Mark as read: / }).nth(row);
  if (await done.isVisible()) return done.click();
  await page
    .getByRole("button", { name: /^More for / })
    .nth(row)
    .click();
  await page
    .locator(".menu-items")
    .getByRole("button", { name: "Mark as read", exact: true })
    .click();
}

export const libraryScreens: Screen[] = [
  {
    // `empty` is a library that holds nothing, which welcomes its member (decision 848);
    // `nothing-to-read` is an empty shelf of a library that holds something (#382).
    name: "library-reading",
    path: "/",
    states: ["ready", "empty", "nothing-to-read", "loading", "error", "offline"],
  },
  { name: "library-reference", path: "/reference", states: ["ready"] },
  { name: "library-read", path: "/?shelf=done", states: ["ready"] },
  { name: "library-stacks", path: "/?shelf=stacks", states: ["ready"] },
  { name: "library-all", path: "/?shelf=all", states: ["ready"] },
  {
    name: "library-add-to-collection",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await page
        .getByRole("button", { name: /^More for / })
        .first()
        .click();
      await page
        .getByRole("button", { name: /^Add to Collection: / })
        .first()
        .click();
    },
  },
  {
    // A notice at the foot of the page (decision 827): the first row is marked as read.
    name: "library-undo",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await markDone(page);
      await page.locator(".notice-card").waitFor();
    },
  },
  {
    // A row's More menu: what can be done with an item without opening it.
    name: "library-row-menu",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await page
        .getByRole("button", { name: /^More for / })
        .first()
        .click();
      await page.locator(".menu-items").waitFor();
    },
  },
  {
    // What can be done with the list as a whole (#877).
    name: "library-list-options",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "List options" }).click();
      await page.locator(".menu-items").waitFor();
    },
  },
  {
    name: "library-oldest",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "List options" }).click();
      await page.getByRole("button", { name: "Oldest first" }).click();
      await page.locator(".list-order").waitFor();
    },
  },
  {
    // Several rows selected, for one move of them all (#872).
    name: "library-selecting",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "List options" }).click();
      await page.getByRole("button", { name: "Select", exact: true }).click();
      const boxes = page.getByRole("checkbox");
      await boxes.nth(0).click();
      await boxes.nth(2).click();
      await page.getByText("2 selected").first().waitFor();
    },
  },
  { name: "collections", path: "/collections", states: ["ready", "empty"] },
  { name: "collection", path: "/collections/c1", states: ["ready", "empty"] },
  {
    // What a Collection has besides its items is under More (decision 837): here one kept from
    // publication, which its page says under its name and its menu with a tick.
    name: "collection-menu",
    path: "/collections/c3",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "More for this Collection" }).click();
      await page.getByRole("button", { name: "Not for publication" }).waitFor();
    },
  },
  {
    // Its name is changed in a dialog from that menu.
    name: "collection-rename",
    path: "/collections/c1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "More for this Collection" }).click();
      await page.getByRole("button", { name: "Rename…" }).click();
      await page.getByRole("dialog", { name: "Rename Collection" }).waitFor();
    },
  },
  { name: "deleted", path: "/deleted", states: ["ready", "empty"] },
  {
    // Deleting for good is asked once more, in the row.
    name: "deleted-confirm",
    path: "/deleted",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Delete permanently" }).first().click();
      await page.getByRole("button", { name: "Yes, delete permanently" }).waitFor();
    },
  },
];

/** The tab's title at each address above (decision 785); a name comes from the demo data. */
export const libraryTitles: Title[] = [
  ["/", "Reading · Ink & Wit"],
  ["/reference", "Reference · Ink & Wit"],
  ["/?shelf=done", "Read · Reading · Ink & Wit"],
  ["/?shelf=stacks", "Archive · Reading · Ink & Wit"],
  ["/?shelf=all", "All · Reading · Ink & Wit"],
  ["/collections", "Collections · Ink & Wit"],
  ["/collections/c1", "Agent design · Collections · Ink & Wit"],
  ["/collections/c3", "Home renovation · Collections · Ink & Wit"],
  ["/deleted", "Deleted · Ink & Wit"],
];
