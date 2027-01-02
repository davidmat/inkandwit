import { fileURLToPath } from "node:url";
import { logicalStyles } from "@library/i18n/logical";
import { defineConfig } from "vite";
import { addresses, sitemapPlugin } from "./addresses";
import { controllerPlugin } from "./controller";
import { languagesPlugin } from "./languages";

// The deploy pipeline sets VITE_COMMIT to the Git SHA; every page carries it in a meta tag, which
// the post-deploy check reads (scripts/check-deploy.ts).
process.env.VITE_COMMIT ??= "local";
// The environment's own addresses, which the pages name as %VITE_WEB_URL% and the like (decision
// 1484): a page never writes one by hand, or staging's would lead to production.
Object.assign(process.env, addresses(process.env));

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

// A plain multi-page build: no framework and no JavaScript on the pages, only HTML and CSS. The
// one form posts to the API as a browser posts any form.
export default defineConfig({
  plugins: [controllerPlugin(), sitemapPlugin(), languagesPlugin()],
  // Left and right become the start and the end of a line, for Arabic and Hebrew (decision 1917).
  css: { postcss: { plugins: [logicalStyles as never] } },
  build: {
    // Nothing is inlined as a data: URL, which the content security policy in public/_headers
    // would block.
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        index: page("index.html"),
        privacy: page("privacy.html"),
        terms: page("terms.html"),
        support: page("support.html"),
        // The address in the name that other sites see (packages/schema/src/robot.ts).
        bot: page("bot.html"),
        "404": page("404.html"),
        // Where the API sends a browser after the request slip (apps/api/src/invite-requests.ts).
        requested: page("requested.html"),
        "requests-closed": page("requests-closed.html"),
        "request-again": page("request-again.html"),
      },
    },
  },
  server: { port: 5175 },
});
