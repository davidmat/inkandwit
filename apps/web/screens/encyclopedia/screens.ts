/** The screens of the Encyclopedia's pages and the comments on them. */
import type { Screen, Title } from "../screen.ts";

export const encyclopediaScreens: Screen[] = [
  { name: "encyclopedia", path: "/encyclopedia", states: ["ready", "empty", "loading", "error"] },
  { name: "encyclopedia-kind", path: "/encyclopedia?kind=concept", states: ["ready"] },
  // A page found by its name as it is typed, and a name no page has (#387).
  { name: "encyclopedia-find", path: "/encyclopedia?find=agent", states: ["ready"] },
  { name: "encyclopedia-find-none", path: "/encyclopedia?find=zebra", states: ["ready"] },
  { name: "encyclopedia-page", path: "/encyclopedia/pg1", states: ["ready", "loading", "error"] },
  // A long Topic page: forty items and thirty sources (#366).
  { name: "encyclopedia-topic", path: "/encyclopedia/pg2", states: ["ready"] },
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
  ["/encyclopedia/pg2", "AI agents · Encyclopedia · Ink & Wit"],
];
