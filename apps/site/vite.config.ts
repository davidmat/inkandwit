import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// The deploy pipeline sets VITE_COMMIT to the Git SHA; every page carries it in a meta tag, which
// the post-deploy check reads (scripts/check-deploy.ts).
process.env.VITE_COMMIT ??= "local";

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

// A plain multi-page build: no framework and no JavaScript on the pages, only HTML and CSS.
export default defineConfig({
  build: {
    // Nothing is inlined as a data: URL, which the content security policy in public/_headers
    // would block.
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        index: page("index.html"),
        privacy: page("privacy.html"),
        "404": page("404.html"),
      },
    },
  },
  server: { port: 5175 },
});
