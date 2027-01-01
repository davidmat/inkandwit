/** The screens of the subscriptions and their entries. */
import type { Page } from "playwright";
import type { Screen, Title } from "../screen.ts";

/** Feeds' sources: with fewer than three panes they open from the list's title (#357). */
async function showSources(page: Page) {
  const title = page.getByRole("button", { name: /^Sources: / });
  if (await title.count()) await title.click();
}

export const feedsScreens: Screen[] = [
  // Feeds, the feed reader (epic #152): lists, the open entry and its states.
  { name: "periodicals", path: "/periodicals", states: ["ready", "empty", "loading", "error"] },
  { name: "periodicals-all", path: "/periodicals?view=all", states: ["ready"] },
  {
    name: "periodicals-folder",
    path: "/periodicals/folders/Engineering?view=all",
    states: ["ready"],
  },
  {
    name: "periodicals-read-everything",
    path: "/periodicals/sources/src2?view=unread",
    states: ["ready"],
  },
  {
    name: "periodicals-entry",
    path: "/periodicals/entries/en1?view=unread",
    states: ["ready", "loading", "error"],
  },
  { name: "periodicals-full-page", path: "/periodicals/entries/en5?view=all", states: ["ready"] },
  { name: "periodicals-page-failed", path: "/periodicals/entries/en4?view=all", states: ["ready"] },
  { name: "periodicals-podcast", path: "/periodicals/entries/en6?view=all", states: ["ready"] },
  { name: "periodicals-expired", path: "/periodicals/entries/en9?view=all", states: ["ready"] },
  {
    // With fewer than three panes the sources open from the list's title (#357).
    name: "periodicals-sources",
    path: "/periodicals",
    states: ["ready"],
    act: showSources,
  },
  {
    name: "periodicals-source-menu",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await showSources(page);
      await page.getByRole("button", { name: /^More for Simon/ }).click();
    },
  },
  {
    name: "periodicals-unsubscribe",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await showSources(page);
      await page.getByRole("button", { name: /^More for Simon/ }).click();
      await page.getByRole("button", { name: "Unsubscribe…" }).click();
      await page.getByRole("dialog").waitFor();
    },
  },
  {
    // Entries that came while the list was open wait above it (decision 1681).
    name: "periodicals-new",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await page.locator(".entry-row").first().waitFor();
      await page.evaluate(() => localStorage.setItem("screens.arrived", "1"));
      // The page looks no sooner than a second after it last did.
      await page.waitForTimeout(1100);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.getByRole("button", { name: /^\d+ new entr/ }).waitFor();
      await page.evaluate(() => localStorage.removeItem("screens.arrived"));
    },
  },
  {
    name: "periodicals-row-menu",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      const row = page.locator(".entry-row").nth(1);
      await row.hover();
      await row.getByRole("button", { name: /^More for/ }).click();
      await page.locator(".menu-items").waitFor();
    },
  },
  {
    name: "periodicals-folder-menu",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await showSources(page);
      await page.getByRole("button", { name: "More for Engineering" }).click();
      await page.locator(".menu-items").waitFor();
    },
  },
  {
    name: "periodicals-folder-rename",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await showSources(page);
      await page.getByRole("button", { name: "More for Engineering" }).click();
      await page.getByRole("button", { name: "Rename…" }).click();
      await page.getByRole("dialog").getByRole("textbox").fill("Science");
    },
  },
  {
    // A list narrowed to what holds the words (decision 1688).
    name: "periodicals-find",
    path: "/periodicals?view=all&q=spec",
    states: ["ready"],
  },
  { name: "periodicals-find-nothing", path: "/periodicals?view=all&q=zeppelin", states: ["ready"] },
  {
    // An address that is followed already.
    name: "periodicals-followed",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Subscribe…" }).click();
      await page.getByLabel("Feed or site address").fill("followed.example.org/feed");
      await page.getByRole("button", { name: "Find feeds" }).click();
      await page.getByRole("button", { name: "Show it" }).waitFor();
    },
  },
  {
    name: "periodicals-content",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await showSources(page);
      await page.getByRole("button", { name: /^More for Simon/ }).click();
      await page.getByRole("button", { name: "Content…" }).click();
    },
  },
  {
    name: "periodicals-mark-all",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Mark all as read" }).click();
      await page.getByRole("button", { name: "Undo" }).waitFor();
    },
  },
  {
    // On a phone an entry's toolbar is one row, and what is used less is behind More (decision
    // 790); a wider window has the room, and no such menu.
    name: "periodicals-entry-menu",
    path: "/periodicals/entries/en1?view=unread",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Save", exact: true }).waitFor();
      const more = page.getByRole("button", { name: "More for this entry" });
      if (!(await more.isVisible())) return;
      await more.click();
      await page.locator(".menu-items").waitFor();
    },
  },
  {
    name: "periodicals-menu",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "More for Feeds" }).click();
      await page.locator(".menu-items").waitFor();
    },
  },
  {
    name: "periodicals-subscribe",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Subscribe…" }).click();
      await page.getByRole("dialog").waitFor();
    },
  },
  {
    name: "periodicals-found",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Subscribe…" }).click();
      await page.getByLabel("Feed or site address").fill("fieldnotes.example.org");
      await page.getByRole("button", { name: "Find feeds" }).click();
      await page.getByRole("group", { name: /^Found at/ }).waitFor();
    },
  },
  {
    // A site with no feed: the offer to make one of the page.
    name: "periodicals-no-feed",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Subscribe…" }).click();
      await page.getByLabel("Feed or site address").fill("no-feed.example.org/notes");
      await page.getByRole("button", { name: "Find feeds" }).click();
      await page.getByRole("button", { name: "Make a feed from this page" }).waitFor();
    },
  },
  {
    // The feed that was made, with its entries, before it is subscribed to.
    name: "periodicals-made",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Subscribe…" }).click();
      await page.getByLabel("Feed or site address").fill("no-feed.example.org/notes");
      await page.getByRole("button", { name: "Find feeds" }).click();
      await page.getByRole("button", { name: "Make a feed from this page" }).click();
      await page.getByRole("group", { name: /^Made from/ }).waitFor();
    },
  },
  {
    name: "periodicals-import",
    path: "/periodicals",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "More for Feeds" }).click();
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Import OPML…" }).click();
      await (await chooser).setFiles({
        name: "feedbin.opml",
        mimeType: "text/x-opml",
        buffer: Buffer.from("<opml/>"),
      });
    },
  },
];

/** The tab's title at each address above (decision 785); a name comes from the demo data. */
export const feedsTitles: Title[] = [
  ["/periodicals", "Feeds · Ink & Wit"],
  ["/periodicals?view=all", "Feeds · Ink & Wit"],
  ["/periodicals?view=all&q=spec", "Feeds · Ink & Wit"],
  ["/periodicals?view=all&q=zeppelin", "Feeds · Ink & Wit"],
  ["/periodicals/folders/Engineering?view=all", "Engineering · Feeds · Ink & Wit"],
  ["/periodicals/sources/src2?view=unread", "Ink & Switch · Feeds · Ink & Wit"],
  [
    "/periodicals/entries/en1?view=unread",
    "Prompt injection is still unsolved · Feeds · Ink & Wit",
  ],
  ["/periodicals/entries/en5?view=all", "How the brain keeps time · Feeds · Ink & Wit"],
  ["/periodicals/entries/en4?view=all", /^[^·]+ · Feeds · Ink & Wit$/],
  ["/periodicals/entries/en6?view=all", /^[^·]+ · Feeds · Ink & Wit$/],
  ["/periodicals/entries/en9?view=all", /^[^·]+ · Feeds · Ink & Wit$/],
];
