/**
 * Draws the screenshots on the landing page (`apps/site`, issue #198) from the screens harness, on the
 * library made to be shown (`show.ts`, #784):
 * `pnpm --filter @library/web site-screenshots`. Commit the files it writes to
 * `apps/site/public/screenshots/`; the site's test checks that every picture the page names exists.
 * Run it after the reader, the Encyclopedia page or the Bulletin changes its look.
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SCREENS, type SIZES, startHarness, toBeShown } from "./harness.ts";

/** Each picture: the harness screen it shows, and the file name it gets on the site. */
const SHOTS: { screen: string; file: string; sizes?: (keyof typeof SIZES)[] }[] = [
  { screen: "encyclopedia-page", file: "encyclopedia-page" },
  // What only the Librarian makes (decision 1958): a contradiction and something to read next.
  { screen: "bulletin", file: "bulletin" },
  // A phone's page has no picture of the reader.
  { screen: "reader-highlight", file: "reader-highlight", sizes: ["desktop"] },
];

const out = fileURLToPath(new URL("../../site/public/screenshots/", import.meta.url));
mkdirSync(out, { recursive: true });

const harness = await startHarness();
try {
  for (const size of ["desktop", "phone"] as (keyof typeof SIZES)[]) {
    for (const theme of ["light", "dark"] as const) {
      for (const shot of SHOTS) {
        if (shot.sizes && !shot.sizes.includes(size)) continue;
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
