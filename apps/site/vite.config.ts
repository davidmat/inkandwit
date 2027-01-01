import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { controllerPlugin } from "./controller";

// The deploy pipeline sets VITE_COMMIT to the Git SHA; every page carries it in a meta tag, which
// the post-deploy check reads (scripts/check-deploy.ts).
process.env.VITE_COMMIT ??= "local";
// The request slip on the cover posts to the API (decision 810). The deploy sets VITE_API_URL to
// the environment's API, the same address the web app is built with; a local build posts to a
// local API.
process.env.VITE_API_URL ??= "http://localhost:8787";

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

// A plain multi-page build: no framework and no JavaScript on the pages, only HTML and CSS. The
// one form posts to the API as a browser posts any form.
export default defineConfig({
  plugins: [controllerPlugin()],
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
