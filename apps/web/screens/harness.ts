/**
 * The screen harness (decision 293): every screen of the web app with its states, served on the
 * fixtures by Vite in the `screens` mode and opened in Playwright's Chromium. `shoot.ts` saves
 * pictures of them; `test/walk.ts` checks them for contrast, keyboard use, touch sizes and a way out.
 * Each area of the app keeps its screens, their data and the demo API's answers in a folder here; a
 * new area is a line in the lists below.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { addScreens, addTitles } from "./add/screens.ts";
import { deskScreens, deskTitles } from "./desk/screens.ts";
import { deviceScreens } from "./device/screens.ts";
import { encyclopediaScreens, encyclopediaTitles } from "./encyclopedia/screens.ts";
import { feedsScreens, feedsTitles } from "./feeds/screens.ts";
import { librarianScreens, librarianTitles } from "./librarian/screens.ts";
import { libraryScreens, libraryTitles } from "./library/screens.ts";
import { membershipScreens, membershipTitles } from "./membership/screens.ts";
import { readerScreens, readerTitles } from "./reader/screens.ts";
import type { Screen, State, Title } from "./screen.ts";
import { sessionScreens, sessionTitles } from "./session/screens.ts";

export { markDone } from "./library/screens.ts";
export { hasSignedOutState, type Screen, type State } from "./screen.ts";

export const SCREENS: Screen[] = [
  ...sessionScreens,
  ...libraryScreens,
  ...addScreens,
  ...readerScreens,
  ...encyclopediaScreens,
  ...deskScreens,
  ...librarianScreens,
  ...feedsScreens,
  ...membershipScreens,
  ...deviceScreens,
];

/** The title each address of the harness gets. */
export const TITLES: Title[] = [
  ...sessionTitles,
  ...libraryTitles,
  ...addTitles,
  ...readerTitles,
  ...encyclopediaTitles,
  ...deskTitles,
  ...librarianTitles,
  ...feedsTitles,
  ...membershipTitles,
];

export const SIZES = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
  // iPad Air, both ways up: the reader felt busy there (#352).
  tablet: { width: 820, height: 1180 },
  "tablet-landscape": { width: 1180, height: 820 },
} as const;

/**
 * Draws a screen on the library made to be shown (`show.ts`, #784) in place of the fixtures, which
 * hold a failed save on purpose: for a picture a visitor sees. Given to `open` as its `before`.
 */
export const toBeShown = async (page: Page) => {
  await page.addInitScript(() => localStorage.setItem("screens.show", "1"));
};

/** The size of text in a browser whose member never changed it. */
const USUAL_TEXT = 16;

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
  const launch = (args: string[] = []): Promise<Browser> =>
    chromium.launch({
      args,
      ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
        : {}),
    });
  const usual = await launch();
  // The size of text is set for a whole browser, so each other size has one of its own.
  const resized = new Map<number, Promise<Browser>>();
  const browserAt = (textSize: number) => {
    if (textSize === USUAL_TEXT) return usual;
    const known = resized.get(textSize);
    if (known) return known;
    // The flag replaces the one Playwright gives a mouse with, so that is said again.
    const mouse =
      "primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4";
    const started = launch([`--blink-settings=${mouse},defaultFontSize=${textSize}`]);
    resized.set(textSize, started);
    return started;
  };
  return {
    async open(
      screen: Screen,
      size: keyof typeof SIZES,
      theme: "light" | "dark",
      state: State,
      /** Runs before the page loads, such as an init script or an emulated media feature. */
      before?: (page: Page) => Promise<void>,
      /** The size of text its member set in the browser (decision 1653). */
      textSize = USUAL_TEXT,
    ): Promise<Page> {
      const page = await (await browserAt(textSize)).newPage({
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
      await usual.close();
      for (const browser of resized.values()) await (await browser).close();
      await server.close();
    },
  };
}
