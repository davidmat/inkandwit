/** The screens of who is signed in, and the ways in and out. */
import type { Page } from "playwright";
import type { Screen, Title } from "../screen.ts";

/** Draws the page again with a message from the admin over it. */
async function showMessage(page: Page) {
  await page.evaluate(() => localStorage.setItem("screens.message", "1"));
  await page.reload();
  await page.getByRole("region", { name: "A message from the admin" }).waitFor();
}

export const sessionScreens: Screen[] = [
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
  // A message from the admin to every member, over whatever page is open (#760).
  { name: "message", path: "/reference", states: ["ready"], act: showMessage },
  // An address the app has no page for, and an item that is not in the library (decision 906).
  { name: "not-found", path: "/nowhere", states: ["ready"] },
  {
    name: "confirm",
    path: `/confirm?continue=${encodeURIComponent("https://api.screens.test/admin-sign-in?state=abcdefghijklmnop0123")}`,
    states: ["ready", "signed-out"],
  },
  // Where the link in a confirmation mail leads, on any device.
  { name: "confirm-email", path: "/confirm-email#token=demo", states: ["ready", "signed-out"] },
  { name: "sign-in", path: "/", states: ["signed-out"] },
  // While nobody can make an account alone: how to ask for an invitation (#941).
  { name: "sign-in-invited-only", path: "/?invited-only", states: ["signed-out"] },
  // The passkey prompt was closed without choosing one.
  {
    name: "sign-in-not-used",
    path: "/",
    states: ["signed-out"],
    act: async (page) => {
      await page.getByRole("button", { name: "Sign in with a passkey" }).click();
      await page.locator(".sign-in").getByRole("status").waitFor();
    },
  },
  // The session ended while an item was open: the card over the page, which stays (decision 1640).
  {
    name: "sign-in-again",
    path: "/items/a1",
    states: ["ready"],
    act: async (page) => {
      await page.evaluate(() => window.dispatchEvent(new Event("screens:end-session")));
      await page.getByRole("dialog", { name: "Sign in again" }).waitFor();
    },
  },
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
  // Opened without its link: the way back to the card.
  { name: "register-no-link", path: "/register", states: ["signed-out"] },
  { name: "register", path: "/register#invite=demo", states: ["signed-out"] },
  // A link that names an account, as a recovery link does: a new passkey for it, and no name.
  { name: "register-account", path: "/register#invite=demo-account", states: ["signed-out"] },
  // An account without an invitation: the address is asked for, and the answer for every address.
  { name: "sign-up", path: "/sign-up", states: ["signed-out"] },
  // The same while new accounts are closed: said before anything is typed (#785).
  { name: "sign-up-closed", path: "/sign-up?closed", states: ["signed-out"] },
  {
    name: "sign-up-sent",
    path: "/sign-up",
    states: ["signed-out"],
    act: async (page) => {
      await page.getByLabel("Your e-mail address").fill("david@example.com");
      await page.getByRole("button", { name: "Send me a link" }).click();
      await page.locator(".sign-in").getByRole("status").waitFor();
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
      await page.locator(".sign-in").getByRole("status").waitFor();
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
      await page.locator(".sign-in").getByRole("status").waitFor();
    },
  },
];

/** The tab's title at each address above (decision 785); a name comes from the demo data. */
export const sessionTitles: Title[] = [
  // Nothing is at the address, and the page says so (decision 906).
  ["/nowhere", "Nothing here · Ink & Wit"],
  [
    `/confirm?continue=${encodeURIComponent("https://api.screens.test/admin-sign-in?state=abcdefghijklmnop0123")}`,
    "Confirm it is you · Ink & Wit",
  ],
  ["/confirm-email#token=demo", "Confirm your e-mail address · Ink & Wit"],
  ["/recover", "Lost your passkey? · Ink & Wit"],
  ["/sign-up", "Create an account · Ink & Wit"],
  ["/sign-up?closed", "Create an account · Ink & Wit"],
  [
    `/sign-up?continue=${encodeURIComponent("https://api.screens.test/app-sign-in?challenge=c&state=s")}`,
    "Create an account · Ink & Wit",
  ],
];
