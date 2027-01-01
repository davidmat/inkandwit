/**
 * The screen harness (decision 293): every screen of the web app with its states, served on the
 * fixtures by Vite in the `screens` mode and opened in Playwright's Chromium. `shoot.ts` saves
 * pictures of them; `test/walk.ts` checks them for contrast, keyboard use, touch sizes and a way out.
 */

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
export type State =
  | "ready"
  | "empty"
  | "loading"
  | "error"
  | "signed-out"
  | "offline"
  /** Signed in to an account that is not an admin's. */
  | "member"
  /** Signed out, and signing in finds an account its member deleted and can still keep. */
  | "leaving"
  /** Signed in to a member's account that signs in with Google alone. */
  | "google"
  /** The Reading shelf is read through, and the library holds the rest. */
  | "nothing-to-read";

export interface Screen {
  name: string;
  path: string;
  states: State[];
  /** Something to do once the page is drawn, such as opening a dialog. */
  act?: (page: Page) => Promise<void>;
}

/** Feeds' sources: with fewer than three panes they open from the list's title (#357). */
async function showSources(page: Page) {
  const title = page.getByRole("button", { name: /^Sources: / });
  if (await title.count()) await title.click();
}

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

/**
 * Fills the outbox as a member's changes made offline fill it (decision 484): two that wait,
 * and one the API refused for good. The changes go in through the app's own module, so its
 * stores are the ones the app opens. It is a string because it is the page that imports that
 * module, by the address the page itself loads it from: as a function, the test runner would
 * rewrite the import for its own process.
 */
const FILL_OUTBOX = `
  import("/src/outbox.ts").then(async (outbox) => {
    const change = { user: "u1", method: "POST", body: {}, createdAt: Date.now() };
    await outbox.add({
      ...change,
      key: "screens-1",
      path: "/items/a1/highlights",
      label: "Highlight “general methods that use computation”",
      kind: "highlight",
      subject: "a1",
    });
    await outbox.add({
      ...change,
      key: "screens-2",
      path: "/items/a1/notes",
      label: "Note “For the talk: lead with the undo log.”",
      kind: "note",
      subject: "a1",
    });
    const base = await new Promise((resolve, reject) => {
      const open = indexedDB.open("library-outbox");
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise((resolve, reject) => {
      const write = base.transaction("refused", "readwrite");
      write.objectStore("refused").add({
        user: "u1",
        key: "screens-3",
        label: "Note “Still missing: anything on agents working together.”",
        error: "This item is in Deleted.",
        status: 404,
        at: Date.now(),
      });
      write.oncomplete = () => resolve(undefined);
      write.onerror = () => reject(write.error);
    });
    base.close();
  })
`;

/** Draws the page again with an outbox to read, filled as above. */
async function fillOutbox(page: Page) {
  await page.evaluate(() => localStorage.setItem("screens.outbox", "1"));
  await page.evaluate(FILL_OUTBOX);
  await page.reload();
  // The shell is drawn again before anything in it is looked for: the account's button is in
  // it at every size, out of sight on a phone until More is opened.
  await page.locator(".account-button").waitFor({ state: "attached" });
}

/** Writes a sentence in the draft while its saves are answered as `answers` says. */
async function writeInDraft(page: Page, answers: "fails" | "elsewhere") {
  await page.evaluate((how) => localStorage.setItem("screens.draft", how), answers);
  const editor = page.getByRole("textbox", { name: "Draft" });
  await editor.evaluate((field: HTMLTextAreaElement) => {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
  await editor.pressSequentially(" I have not turned one on since.");
  await editor.blur();
}

export const SCREENS: Screen[] = [
  {
    // `empty` is a library that holds nothing, which welcomes its member (decision 848);
    // `nothing-to-read` is an empty shelf of a library that holds something (#382).
    name: "library-reading",
    path: "/",
    states: ["ready", "empty", "nothing-to-read", "loading", "error", "offline"],
  },
  { name: "library-reference", path: "/reference", states: ["ready"] },
  { name: "library-stacks", path: "/?shelf=stacks", states: ["ready"] },
  { name: "library-all", path: "/?shelf=all", states: ["ready"] },
  {
    name: "add-dialog",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: /^Add/ }).first().click();
    },
  },
  {
    name: "add-links",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: /^Add/ }).first().click();
      await page
        .getByRole("textbox")
        .first()
        .fill(
          [
            "https://example.com/essays/local-first",
            "https://github.com/example/tool",
            "https://example.org/feed.xml",
          ].join("\n"),
        );
      await page.getByRole("list", { name: "What Save does with each link" }).waitFor();
    },
  },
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
    // A change made offline that the API refused for good is said in the app's place for
    // notices until it is closed (decisions 484 and 827).
    name: "outbox-refused",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await fillOutbox(page);
      await page.locator(".outbox-notice").waitFor();
    },
  },
  {
    // Signing out while changes wait asks first what to do with them (decision 484).
    name: "sign-out-waiting",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      await fillOutbox(page);
      const more = page.getByRole("button", { name: "More", exact: true });
      if (await more.isVisible()) await more.click();
      await page.locator(".account-button").click();
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.getByRole("dialog", { name: "2 changes have not been sent" }).waitFor();
    },
  },
  {
    name: "account-menu",
    path: "/",
    states: ["ready"],
    act: async (page) => {
      // On a phone the account button is in the More drawer.
      const more = page.getByRole("button", { name: "More", exact: true });
      if (await more.isVisible()) await more.click();
      await page.locator(".account-button").click();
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
  // A page that is shared with the admin says so under its title, with the way to stop.
  { name: "reader-shared", path: "/items/a2", states: ["ready"] },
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
  { name: "chat", path: "/chat", states: ["ready", "empty", "error"] },
  { name: "bulletin", path: "/bulletin", states: ["ready", "empty", "error"] },
  { name: "bulletin-history", path: "/bulletin?history=true", states: ["ready"] },
  {
    name: "bulletin-recall-answer",
    path: "/bulletin",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Show the answer" }).click();
    },
  },
  {
    name: "chat-working",
    path: "/chat",
    states: ["ready"],
    act: async (page) => {
      await page.getByLabel("Message the Librarian").fill("When is my talk in Ghent?");
      await page.getByRole("button", { name: "Send" }).click();
      await page.getByText("Writing…").waitFor();
    },
  },
  { name: "desk", path: "/desk", states: ["ready", "empty"] },
  { name: "draft", path: "/desk/drafts/dr1", states: ["ready"] },
  {
    // A save that failed (decision 1540): the page says it at its top, where it says Saved, and a
    // notice says where the words are meanwhile.
    name: "draft-not-saved",
    path: "/desk/drafts/dr1",
    states: ["ready"],
    act: async (page) => {
      await writeInDraft(page, "fails");
      await page.getByText("Not saved", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Try again" }).waitFor();
    },
  },
  {
    // The draft was changed on another device meanwhile: what was written here is one of its own.
    name: "draft-elsewhere",
    path: "/desk/drafts/dr1",
    states: ["ready"],
    act: async (page) => {
      await writeInDraft(page, "elsewhere");
      await page.getByRole("link", { name: "Open the other one" }).waitFor();
      await page.waitForURL("**/desk/drafts/dr9");
    },
  },
  {
    name: "desk-new-draft",
    path: "/desk",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "New draft…" }).click();
      await page.getByRole("dialog").waitFor();
    },
  },
  {
    name: "search",
    path: "/search",
    states: ["ready", "empty"],
    act: async (page) => {
      const box = page.getByRole("searchbox").or(page.getByRole("textbox")).first();
      await box.fill("agent undo");
      await box.press("Enter");
    },
  },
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
  // Membership shows one part at a time, named in the address (decision 826): the card first.
  { name: "membership", path: "/membership", states: ["ready"] },
  { name: "membership-librarian", path: "/membership?section=librarian", states: ["ready"] },
  {
    // The one line a member sees while the Librarian rests (decision 840).
    name: "membership-resting",
    path: "/membership?section=librarian",
    states: ["member"],
  },
  { name: "membership-publicist", path: "/membership?section=publicist", states: ["ready"] },
  {
    // What the Librarian knows about the member, then the interest profile.
    name: "membership-memories",
    path: "/membership?section=about-you",
    states: ["ready", "empty"],
  },
  {
    // What the Librarian's runs did, with no cost (decision 840).
    name: "membership-runs",
    path: "/membership?section=runs",
    states: ["ready", "empty"],
  },
  { name: "membership-device", path: "/membership?section=device", states: ["ready"] },
  {
    // Invitations left and sent (`ready`), and a new member's three (`empty`).
    name: "membership-invitations",
    path: "/membership?section=invitations",
    states: ["ready", "empty"],
  },
  {
    name: "membership-connections",
    path: "/membership?section=connections",
    states: ["ready"],
  },
  {
    // The archives of a library, shown once they are asked for.
    name: "membership-data",
    path: "/membership?section=data",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("button", { name: "Show my archives" }).click();
      await page.getByRole("list", { name: "Your archives" }).waitFor();
    },
  },
  {
    // A confirmed address (`ready`), one waiting for its link (`member`), none yet (`empty`).
    name: "membership-email",
    path: "/membership?section=account",
    states: ["ready", "member", "empty"],
  },
  {
    // Two passkeys and the admin's note (`ready`), a member's passkeys and Google account
    // (`member`), a new member's only passkey (`empty`), a member who signs in with Google
    // alone (`google`).
    name: "membership-ways",
    path: "/membership?section=account",
    states: ["ready", "member", "empty", "google"],
    act: async (page) => {
      await page.evaluate(() =>
        document.querySelector("#ways-section")?.scrollIntoView({ block: "start" }),
      );
    },
  },
  {
    // Removing a passkey asks first, in its row.
    name: "membership-ways-remove",
    path: "/membership?section=account",
    states: ["ready"],
    act: async (page) => {
      await page.evaluate(() =>
        document.querySelector("#ways-section")?.scrollIntoView({ block: "start" }),
      );
      await page.getByRole("button", { name: /^Remove passkey 2/ }).click();
      await page.getByRole("button", { name: "Keep it" }).waitFor();
    },
  },
  {
    // A member who signs in with Google alone is asked to continue with Google before a change.
    name: "membership-ways-confirm",
    path: "/membership?section=account",
    states: ["google"],
    act: async (page) => {
      await page.evaluate(() =>
        document.querySelector("#ways-section")?.scrollIntoView({ block: "start" }),
      );
      await page.getByRole("button", { name: "Add a passkey" }).click();
      await page.getByRole("button", { name: "Continue with Google" }).waitFor();
    },
  },
  {
    // An admin's account cannot be deleted (`ready`); a member's asks for its name (`member`).
    name: "membership-delete",
    path: "/membership?section=account",
    states: ["ready", "member"],
    act: async (page) => {
      await page.evaluate(() =>
        document.querySelector("#delete-account-section")?.scrollIntoView({ block: "start" }),
      );
    },
  },
  {
    name: "add-shortcut",
    path: "/share",
    states: ["ready"],
    act: async (page) => {
      await page.getByRole("dialog").waitFor();
    },
  },
  // An address the app has no page for, and an item that is not in the library (decision 906).
  { name: "not-found", path: "/nowhere", states: ["ready"] },
  { name: "item-not-found", path: "/items/none", states: ["ready"] },
  { name: "activity", path: "/activity", states: ["ready", "empty"] },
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
  {
    name: "confirm",
    path: `/confirm?continue=${encodeURIComponent("https://api.screens.test/admin-sign-in?state=abcdefghijklmnop0123")}`,
    states: ["ready", "signed-out"],
  },
  // Where the link in a confirmation mail leads, on any device.
  { name: "confirm-email", path: "/confirm-email#token=demo", states: ["ready", "signed-out"] },
  { name: "sign-in", path: "/", states: ["signed-out"] },
  // Back from Google with an account that opens nothing here.
  { name: "sign-in-google", path: "/?google=unknown", states: ["signed-out"] },
  // While the App Store's reviewer has a way in: the form for the demo account, opened.
  {
    name: "sign-in-password",
    path: "/?review",
    states: ["signed-out"],
    act: async (page) => {
      await page.getByText("Sign in with a password").click();
      await page.getByLabel("Password", { exact: true }).waitFor();
    },
  },
  // Where the app lands once a member has deleted their account.
  { name: "sign-in-closed", path: "/?closed=2027-01-08", states: ["signed-out"] },
  {
    name: "sign-in-keep",
    path: "/",
    states: ["leaving"],
    act: async (page) => {
      await page.getByRole("button", { name: "Sign in with a passkey" }).click();
      await page.getByRole("button", { name: "Keep my account" }).waitFor();
    },
  },
  { name: "register", path: "/register#invite=demo", states: ["signed-out"] },
  // A link that names an account, as a recovery link does: a new passkey for it, and no name.
  { name: "register-account", path: "/register#invite=demo-account", states: ["signed-out"] },
  // An account without an invitation: the address is asked for, and the answer for every address.
  { name: "sign-up", path: "/sign-up", states: ["signed-out"] },
  {
    name: "sign-up-sent",
    path: "/sign-up",
    states: ["signed-out"],
    act: async (page) => {
      await page.getByLabel("Your e-mail address").fill("david@example.com");
      await page.getByRole("button", { name: "Send me a link" }).click();
      await page.getByRole("status").waitFor();
    },
  },
  {
    // The same for somebody who came from the iPhone app, with the way on once they are back.
    name: "sign-up-sent-app",
    path: `/sign-up?continue=${encodeURIComponent("https://api.screens.test/app-sign-in?challenge=c&state=s")}`,
    states: ["signed-out"],
    act: async (page) => {
      await page.getByLabel("Your e-mail address").fill("david@example.com");
      await page.getByRole("button", { name: "Send me a link" }).click();
      await page.getByRole("status").waitFor();
    },
  },
  // "Lost your passkey?", from the sign-in card, and its answer, the same for every address.
  { name: "recover", path: "/recover", states: ["signed-out"] },
  {
    name: "recover-sent",
    path: "/recover",
    states: ["signed-out"],
    act: async (page) => {
      await page.getByLabel("Your e-mail address").fill("david@example.com");
      await page.getByRole("button", { name: "Send me a link" }).click();
      await page.getByRole("status").waitFor();
    },
  },
];

/** A screen with a state that has nobody signed in, so it is drawn without the app's shell. */
export const hasSignedOutState = (screen: Screen) =>
  screen.states.some((state) => state === "signed-out" || state === "leaving");

export const SIZES = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
  // iPad Air, both ways up: the reader felt busy there (#352).
  tablet: { width: 820, height: 1180 },
  "tablet-landscape": { width: 1180, height: 820 },
} as const;

/** Starts the fixture server and Chromium; `open` draws one screen and gives its page. */
export async function startHarness(port = 5199) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const server: ViteDevServer = await createServer({
    root,
    mode: "screens",
    configFile: join(root, "vite.config.ts"),
    server: { port, strictPort: true },
    // Each harness keeps its own dependency cache: the tests start several at once, and one
    // re-optimising the shared cache left another's page without its modules, blank (#209).
    cacheDir: join(root, "node_modules", `.vite-screens-${port}`),
    logLevel: "error",
  });
  await server.listen();
  const browser: Browser = await chromium.launch(
    process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {},
  );
  return {
    async open(
      screen: Screen,
      size: keyof typeof SIZES,
      theme: "light" | "dark",
      state: State,
      /** Runs before the page loads, such as an init script or an emulated media feature. */
      before?: (page: Page) => Promise<void>,
    ): Promise<Page> {
      const page = await browser.newPage({
        viewport: SIZES[size],
        colorScheme: theme,
        deviceScaleFactor: 1,
        // A phone and an iPad are touched, not pointed at: `pointer: coarse` and `hover: none`
        // match there, so the pictures show the touch sizes (decision 788).
        hasTouch: size !== "desktop",
      });
      await page.clock.setFixedTime(new Date("2026-12-09T09:00:00Z"));
      await page.addInitScript((s) => {
        localStorage.setItem("screens.state", s);
        // Offline: the browser says so, and the stand-in API answers as the service worker does.
        if (s === "offline") Object.defineProperty(navigator, "onLine", { get: () => false });
      }, state);
      await before?.(page);
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(error.message));
      page.on("response", (response) => {
        if (response.status() >= 500) problems.push(`${response.status()} ${response.url()}`);
      });
      await page.goto(`http://localhost:${port}${screen.path}`);
      await page.waitForLoadState("networkidle");
      // The app has drawn something; a blank page fails here, with what went wrong (#209).
      await page
        .waitForFunction(
          () => (document.getElementById("root")?.childElementCount ?? 0) > 0,
          null,
          {
            timeout: 10_000,
          },
        )
        .catch(() => {
          throw new Error(
            `${screen.name} (${size}) drew nothing: ${problems.join("; ") || "no error seen"}`,
          );
        });
      // …and it waits for nothing more: the shell has its account and no list is still loading.
      // On a busy machine the rows came after the pause below, and a test measured a page
      // without them: deploys stopped on a column of 0 pixels and on no progress bar at all
      // (#357, #358). A screen drawn in its `loading` state waits on purpose.
      if (state !== "loading") {
        await page
          .waitForFunction(() => !document.querySelector(".app-pending, .loading"), null, {
            timeout: 30_000,
          })
          .catch(() => {
            throw new Error(
              `${screen.name} (${size}, ${state}) was still loading after 30 seconds: ${problems.join("; ") || "no error seen"}`,
            );
          });
      }
      await screen.act?.(page);
      await page.waitForTimeout(400);
      return page;
    },
    async close() {
      await browser.close();
      await server.close();
    },
  };
}
