/**
 * Draws the screenshots on the landing page (`apps/site`, issue #198) from the screens harness, on the
 * library made to be shown (`show.ts`, #784):
 * `pnpm --filter @library/web site-screenshots`. Commit the files it writes to
 * `apps/site/public/screenshots/`; the site's test checks that every picture the page names exists.
 * Run it after the Library, the reader or the Encyclopedia page changes its look.
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SCREENS, type SIZES, startHarness, toBeShown } from "./harness.ts";

/** Each picture: the harness screen it shows, and the file name it gets on the site. */
const SHOTS: { screen: string; file: string }[] = [
  { screen: "library-reading", file: "library-reading" },
  { screen: "reader-highlight", file: "reader-highlight" },
  // On a phone the highlight's popover scrolls the title away, so the phone shows the article.
  { screen: "reader-article", file: "reader-highlight" },
  { screen: "encyclopedia-page", file: "encyclopedia-page" },
];

const out = fileURLToPath(new URL("../../site/public/screenshots/", import.meta.url));
mkdirSync(out, { recursive: true });

const harness = await startHarness();
try {
  for (const size of ["desktop", "phone"] as (keyof typeof SIZES)[]) {
    for (const theme of ["light", "dark"] as const) {
      for (const shot of SHOTS) {
        if (shot.screen === "reader-highlight" && size === "phone") continue;
        if (shot.screen === "reader-article" && size === "desktop") continue;
        const screen = SCREENS.find((s) => s.name === shot.screen);
        if (!screen) throw new Error(`No screen named ${shot.screen}`);
        const page = await harness.open(screen, size, theme, "ready", toBeShown);
        const path = `${out}${shot.file}--${size}-${theme}.png`;
        await page.screenshot({ path });
        await page.close();
        console.log(path);
      }
    }
  }
} finally {
  await harness.close();
}
