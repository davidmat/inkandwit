/**
 * Draws the screenshots the web app manifest names (Chrome's install dialog shows them) from the
 * screens harness: `pnpm --filter @library/web manifest-screenshots`. Commit the files it writes
 * to `public/screenshots/`; `test/manifest.test.ts` checks that they exist at their sizes.
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SCREENSHOTS } from "../manifest.ts";
import { SCREENS, startHarness, toBeShown } from "./harness.ts";

const harness = await startHarness();
try {
  for (const shot of SCREENSHOTS) {
    const screen = SCREENS.find((s) => s.name === shot.screen);
    if (!screen) throw new Error(`No screen named ${shot.screen}`);
    const page = await harness.open(screen, shot.size, "light", "ready", toBeShown);
    const path = fileURLToPath(new URL(`../public${shot.src}`, import.meta.url));
    mkdirSync(fileURLToPath(new URL("../public/screenshots/", import.meta.url)), {
      recursive: true,
    });
    await page.screenshot({ path });
    await page.close();
    console.log(path);
  }
} finally {
  await harness.close();
}
