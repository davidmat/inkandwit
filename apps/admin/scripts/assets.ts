/**
 * Copies the portal's stylesheet, its font and the app's icon into `dist/assets`, the Worker's
 * static assets. Runs before every `wrangler dev` and `wrangler deploy` (wrangler.jsonc, `build`)
 * and before the tests.
 *
 * The icon is the web app's (`scripts/icons.ts` draws it into `apps/web/public`). It is served as
 * a file so that a browser's own request for `/favicon.ico` never reaches the Worker.
 */
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const portal = join(dirname(fileURLToPath(import.meta.url)), "..");
const assets = join(portal, "dist", "assets");
mkdirSync(join(assets, "fonts"), { recursive: true });
for (const file of readdirSync(join(portal, "public")))
  copyFileSync(join(portal, "public", file), join(assets, file));
const font = createRequire(import.meta.url).resolve(
  "@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-opsz-normal.woff2",
);
copyFileSync(font, join(assets, "fonts", "bricolage-grotesque-latin-opsz-normal.woff2"));
for (const icon of ["favicon.svg", "favicon.ico"])
  copyFileSync(join(portal, "..", "web", "public", icon), join(assets, icon));
