/** The screens of this browser: its notifications, its errors and the tools it gives an assistant (WebMCP). */
import type { Page } from "playwright";
import type { Screen } from "../screen.ts";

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

/** Draws the page again with two changes that wait and none refused. */
async function fillWaiting(page: Page) {
  await fillOutbox(page);
  await page.getByRole("button", { name: "Close the notice" }).first().click();
  await page.locator(".outbox-notice").waitFor({ state: "detached" });
}

/** Draws the page again with an outbox to read, filled as above. */
async function fillOutbox(page: Page) {
  await page.evaluate(() => localStorage.setItem("screens.outbox", "1"));
  await page.evaluate(FILL_OUTBOX);
  await page.reload();
  // The shell is drawn again before anything in it is looked for: the account's button is in
  // it at every size, out of sight on a phone until More is opened.
  await page.locator(".account-button").waitFor({ state: "attached" });
}

export const deviceScreens: Screen[] = [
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
    // Changes that wait are counted in the shell (#958): at once without a network, and with one
    // once they have waited for a moment.
    name: "outbox-waiting",
    path: "/",
    states: ["ready", "offline"],
    act: async (page) => {
      await fillWaiting(page);
      await page
        .getByText(/2 changes wait to be sent/)
        .first()
        .waitFor({ state: "attached" });
    },
  },
  {
    // The same on a device where nobody is signed in any more.
    name: "sign-in-waiting",
    path: "/",
    states: ["signed-out"],
    act: async (page) => {
      await page.evaluate(() => localStorage.setItem("screens.outbox", "1"));
      await page.evaluate(FILL_OUTBOX);
      await page.reload();
      await page
        .locator(".sign-in")
        .getByText(/2 changes wait to be sent from this device/)
        .waitFor();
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
];
