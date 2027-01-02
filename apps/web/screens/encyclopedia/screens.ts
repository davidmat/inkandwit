/** The screens of the Encyclopedia's pages and the comments on them. */
import type { Screen, Title } from "../screen.ts";

/** Selects all of a paragraph, its citations with it. */
function selectBlock(block: Element) {
  getSelection()?.selectAllChildren(block);
}

export const encyclopediaScreens: Screen[] = [
  { name: "encyclopedia", path: "/encyclopedia", states: ["ready", "empty", "loading", "error"] },
  { name: "encyclopedia-kind", path: "/encyclopedia?kind=concept", states: ["ready"] },
  // A page found by its name as it is typed, and a name no page has (#387).
  { name: "encyclopedia-find", path: "/encyclopedia?find=agent", states: ["ready"] },
  { name: "encyclopedia-find-none", path: "/encyclopedia?find=zebra", states: ["ready"] },
  { name: "encyclopedia-page", path: "/encyclopedia/pg1", states: ["ready", "loading", "error"] },
  {
    // A passage is selected, over a citation: the panel beside it leads to the comment (#928).
    name: "encyclopedia-passage",
    path: "/encyclopedia/pg1",
    states: ["ready"],
    act: async (page) => {
      await page.locator(".page-body p").nth(2).evaluate(selectBlock);
      await page.getByRole("button", { name: "Comment on this passage" }).waitFor();
    },
  },
  {
    // A number in the text was pressed: the passage its sentence rests on, beside it (#1025).
    name: "encyclopedia-cited",
    path: "/encyclopedia/pg1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("link", { name: /^Source 2:/ }).click();
      await page.getByRole("dialog", { name: "Source 2" }).waitFor();
    },
  },
  // What the page said at an earlier revision, with what that one changed (#1024).
  {
    name: "encyclopedia-revision",
    path: "/encyclopedia/pg1?revision=2",
    states: ["ready", "empty", "loading", "error"],
  },
  // A long Topic page: forty items and thirty sources (#366).
  { name: "encyclopedia-topic", path: "/encyclopedia/pg2", states: ["ready"] },
  {
    // What a page folds away, opened: its contents where there is one column, and its revisions
    // with Undo on the latest (#931).
    name: "encyclopedia-unfolded",
    path: "/encyclopedia/pg2",
    states: ["ready"],
    act: async (page) => {
      await page.locator(".page-contents").first().waitFor();
      await page.evaluate(() => {
        for (const fold of document.querySelectorAll<HTMLDetailsElement>(
          "details.page-contents, details.revisions",
        ))
          fold.open = true;
        document.querySelector("details.revisions")?.scrollIntoView({ block: "center" });
      });
    },
  },
  {
    // The owner's note on a page is its words and one More menu (decision 908). Where the page
    // has one column the notes open from its bar.
    name: "encyclopedia-note-menu",
    path: "/encyclopedia/pg2",
    states: ["ready"],
    act: async (page) => {
      const notes = page.getByRole("button", { name: "Notes and comments" });
      if (await notes.isVisible()) await notes.click();
      const more = page.getByRole("button", { name: "More for this note" }).first();
      await more.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await more.click();
      await page.locator(".menu-items").waitFor();
    },
  },
];

/** The tab's title at each address above (decision 785); a name comes from the demo data. */
export const encyclopediaTitles: Title[] = [
  ["/encyclopedia", "Encyclopedia · Ink & Wit"],
  ["/encyclopedia?kind=concept", "Encyclopedia · Ink & Wit"],
  ["/encyclopedia?find=agent", "Encyclopedia · Ink & Wit"],
  ["/encyclopedia?find=zebra", "Encyclopedia · Ink & Wit"],
  ["/encyclopedia/pg1", "Agent scaffolding · Encyclopedia · Ink & Wit"],
  ["/encyclopedia/pg1?revision=2", "Agent scaffolding, revision 2 · Encyclopedia · Ink & Wit"],
  ["/encyclopedia/pg2", "AI agents · Encyclopedia · Ink & Wit"],
];
