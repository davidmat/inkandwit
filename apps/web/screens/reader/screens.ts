/** The screens of an open item: its text, its player, its highlights and its notes. */
import type { Screen, Title } from "../screen.ts";

export const readerScreens: Screen[] = [
  {
    // A change the library did not take: the notice stays, with the reason (decision 827).
    name: "reader-refused",
    path: "/items/a1",
    states: ["refused"],
    act: async (page) => {
      await page.getByRole("button", { name: "Mark as read", exact: true }).first().click();
      await page.getByText(/Your library is being moved/).waitFor();
    },
  },
  { name: "reader-article", path: "/items/a1", states: ["ready", "loading", "error", "offline"] },
  {
    name: "reader-link",
    path: "/items/a1",
    states: ["ready"],
    act: async (page) => {
      await page.locator('[data-testid="reader"] a[href^="http"]').first().click();
    },
  },
  {
    name: "reader-highlight",
    path: "/items/a1",
    states: ["ready"],
    act: async (page) => {
      await page.locator('[data-testid="reader"] mark').first().click();
    },
  },
  {
    // Details are closed until asked for (#352): a column on wide screens, a sheet otherwise.
    name: "reader-details",
    path: "/items/a1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Details" }).click();
      await page.getByRole("heading", { name: "Summary" }).waitFor();
    },
  },
  {
    // Why there is no summary, and the way to try again (#1034).
    name: "reader-no-summary",
    path: "/items/ns1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Details" }).click();
      await page.getByRole("button", { name: "Summarise" }).waitFor();
    },
  },
  {
    // A highlight in the details is its words and one More menu (decision 835).
    name: "reader-highlight-menu",
    path: "/items/a1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Details" }).click();
      const more = page.getByRole("button", { name: "More for this highlight" }).first();
      await more.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await more.click();
      await page.locator(".menu-items").waitFor();
    },
  },
  {
    // A library with more Collections than the details show as chips (decision 835): the item's
    // own and the suggested ones are chips, and the field finds the rest by name. Here "ag" was
    // typed: the two that match, and what Enter would make.
    name: "reader-collections",
    path: "/items/a1",
    states: ["ready"],
    act: async (page) => {
      await page.evaluate(() => localStorage.setItem("screens.collections", "many"));
      await page.reload();
      await page.getByRole("button", { name: "Details" }).click();
      const field = page.getByRole("textbox", { name: "Find or name a Collection" });
      await field.fill("ag");
      await page.getByRole("button", { name: "New Collection “ag”" }).waitFor();
      await field.evaluate((element) => element.scrollIntoView({ block: "center" }));
    },
  },
  {
    // The text's size and its lines are chosen under More (decision 834): here Large, in wide
    // lines where the window has room for them, with the menu still open.
    name: "reader-text",
    path: "/items/a1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "More for this item" }).click();
      await page.getByRole("button", { name: "Large", exact: true }).click();
      const wide = page.getByRole("button", { name: "Wide", exact: true });
      if (await wide.isVisible()) await wide.click();
    },
  },
  { name: "reader-video", path: "/items/v1", states: ["ready"] },
  {
    // An episode whose file does not load says so, with the way to its page (#1131).
    name: "reader-not-played",
    path: "/items/mm3",
    states: ["ready"],
    act: async (page) => {
      await page.locator(".media-not-played").waitFor();
    },
  },
  // An article that holds a video file, a YouTube video, a silent clip, two recordings (the long
  // one with the app's moves) and an embed.
  // One of them has a transcript, one is having it made, and one offers to get it.
  { name: "reader-mixed", path: "/items/mm1", states: ["ready"] },
  {
    // The transcript folded under a player, opened.
    name: "reader-mixed-transcript",
    path: "/items/mm1",
    states: ["ready"],
    act: async (page) => {
      await page.locator(".reader-transcript summary").click();
      await page.locator(".reader-timed").first().waitFor();
    },
  },
  {
    // A video in the text that was played offers to capture its moment (decision 1054).
    name: "reader-mixed-played",
    path: "/items/mm1",
    states: ["ready"],
    act: async (page) => {
      // No file loads here, so the player says what one that plays would say.
      await page
        .locator(".reader-video video")
        .first()
        .evaluate((video) => {
          Object.defineProperty(video, "readyState", { value: 4 });
          video.dispatchEvent(new Event("timeupdate"));
        });
      await page.getByRole("button", { name: /^Capture moment/ }).scrollIntoViewIfNeeded();
    },
  },
  {
    // An article that holds a drawing of the page, a diagram drawn from its source, one that
    // cannot be drawn, a quoted post and a gist's code (docs/mixed-media.md, step 4).
    name: "reader-drawn",
    path: "/items/mm2",
    states: ["ready"],
    act: async (page) => {
      await page.locator(".reader-diagram img").waitFor();
    },
  },
  {
    // The diagram's source, in its place.
    name: "reader-drawn-source",
    path: "/items/mm2",
    states: ["ready"],
    act: async (page) => {
      await page.locator(".reader-diagram img").waitFor();
      // Brought to the middle of the screen before it is pressed, as a finger finds it. Under a
      // phone's tab bar the press would scroll to it by itself, which reads as the reader
      // scrolling down and puts the phone's bars away (decision 789).
      const source = page.getByRole("button", { name: "Source" });
      await source.evaluate((button) => button.scrollIntoView({ block: "center" }));
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      await source.click();
    },
  },
  { name: "reader-failed", path: "/items/f1", states: ["ready"] },
  {
    // Report a problem (decision 847): what is shared is said before anything is.
    name: "reader-report",
    path: "/items/f1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Report a problem…" }).click();
      await page.getByRole("dialog", { name: "Report a problem" }).waitFor();
    },
  },
  {
    // A PDF's own pages, wider than a column of text, with a highlight and one that has a note.
    name: "reader-pdf",
    path: "/items/p1",
    states: ["ready"],
    act: async (page) => {
      await page.locator(".pdf-page canvas[width]").first().waitFor();
    },
  },
  {
    // A region of a page, chosen with the keyboard: the frame, and what the keys do.
    name: "reader-pdf-region",
    path: "/items/p1",
    states: ["ready"],
    act: async (page) => {
      await page.locator(".pdf-page canvas[width]").first().waitFor();
      const capture = page.getByRole("button", { name: "Capture a region" });
      if (!(await capture.isVisible()))
        await page.getByRole("button", { name: "More for this item" }).click();
      await capture.click();
      await page.keyboard.press("ArrowDown");
      await page.locator(".pdf-marquee").waitFor();
    },
  },
  {
    // Words selected in a text, with Highlight beside them.
    name: "reader-selection",
    path: "/items/a1",
    states: ["ready"],
    act: async (page) => {
      const words = page.locator('[data-testid="reader"] p').nth(1);
      await words.evaluate((element) => document.getSelection()?.selectAllChildren(element));
      await page.getByRole("toolbar", { name: "Selection" }).waitFor();
    },
  },
  {
    // A picture in a text, chosen with the keyboard: what it offers.
    name: "reader-image",
    path: "/items/e1",
    states: ["ready"],
    act: async (page) => {
      await page.locator(".reader-image img").first().press("Enter");
      await page.getByRole("button", { name: "Capture image" }).first().waitFor();
    },
  },
  {
    // A note that was gone to from its number, with its own way back (decision 1678).
    name: "reader-note",
    path: "/items/e1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("link", { name: "1", exact: true }).click();
      await page.locator(".reader-arrived").waitFor();
    },
  },
  {
    // The end of a text: that it was reached, and the next one of the list it was opened from.
    name: "reader-end",
    path: "/items/a3",
    states: ["ready"],
    act: async (page) => {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.locator(".next-item").waitFor();
    },
  },
  // An episode: its player, and the transcript that plays from its times.
  { name: "reader-audio", path: "/items/au1", states: ["ready"] },
  // A page that is still being read.
  { name: "reader-waiting", path: "/items/q1", states: ["ready"] },
  {
    // Deleted from its own page, with the way back.
    name: "reader-deleted",
    path: "/items/a1",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "More for this item" }).click();
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await page.getByRole("button", { name: "Undo" }).waitFor();
    },
  },
  // A page that is shared with the admin says so under its title, with the way to stop.
  { name: "reader-shared", path: "/items/a2", states: ["ready"] },
  // And one the admin answered says what was found, where it was reported (#758).
  { name: "reader-answered", path: "/items/a3", states: ["ready"] },
  { name: "item-not-found", path: "/items/none", states: ["ready"] },
];

/** The tab's title at each address above (decision 785); a name comes from the demo data. */
export const readerTitles: Title[] = [
  ["/items/a1", "The bitter lesson, revisited · Library · Ink & Wit"],
  ["/items/v1", "Building durable agents on Workers · Library · Ink & Wit"],
  ["/items/mm3", "The last shop that prints on a riso · Library · Ink & Wit"],
  ["/items/mm1", "How a riso print is made · Library · Ink & Wit"],
  ["/items/mm2", "How a page reaches the press · Library · Ink & Wit"],
  ["/items/p1", "Attention is all you need · Library · Ink & Wit"],
  ["/items/a3", "Designing calm technology · Library · Ink & Wit"],
  ["/items/e1", "A Pattern Language · Library · Ink & Wit"],
  ["/items/au1", "The quiet half of a print shop · Library · Ink & Wit"],
  ["/items/q1", "Saving a page from a slow site · Library · Ink & Wit"],
  ["/items/ns1", "Notes from a small print shop · Library · Ink & Wit"],
  // No title was found for it: the reader's heading is the site's name.
  ["/items/f1", /^[^·]+ · Library · Ink & Wit$/],
  [
    "/items/a2",
    "Local-first software: you own your data, in spite of the cloud · Library · Ink & Wit",
  ],
  ["/items/a3", "Designing calm technology · Library · Ink & Wit"],
  // The place is known from the address before anything is known of the item.
  ["/items/none", "Library · Ink & Wit"],
];
