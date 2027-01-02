import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { translationsPlugin } from "@library/i18n/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { appLinksPlugin } from "./app-links";
import { headersPlugin } from "./headers";
import { manifestPlugin } from "./manifest";
import { originTrialPlugin } from "./origin-trial";
import { pdfPlugin } from "./pdf-plugin";
import { serviceWorkerPlugin } from "./sw-plugin";

// The deploy pipeline sets VITE_COMMIT to the Git SHA; index.html and the app both read it.
process.env.VITE_COMMIT ??= "local";

/**
 * `vite --mode screens` draws the app on the fixtures in `screens/` instead of the API, for the
 * screenshots of every screen and state (`pnpm --filter @library/web screens`).
 */
function screens(): Plugin {
  const stand = fileURLToPath(new URL("./screens/config.ts", import.meta.url));
  return {
    name: "library-screens",
    enforce: "pre",
    resolveId(source, importer) {
      if (importer?.includes("/src/") && /(^|\/)config(\.ts)?$/.test(source)) return stand;
      return null;
    },
  };
}

/**
 * The libraries of others in files of their own (#952). The app's own files all get a new name when
 * one of them changes, since they name each other; these name none of the app's, so a deploy that
 * only changed the app leaves their names, and the service worker takes them from what it keeps.
 */
const VENDORS = [
  // What looks a sentence up in the page's language.
  { name: "say", test: /\/packages\/i18n\/src\/|virtual:library-words$/ },
  {
    name: "framework",
    test: /\/node_modules\/(?:react|react-dom|scheduler|zod|openapi-fetch|@tanstack\/[^/]+)\//,
  },
  { name: "katex", test: /\/node_modules\/katex\// },
  { name: "highlight", test: /\/node_modules\/(?:highlight\.js|lowlight)\// },
];

export default defineConfig(({ mode }) => ({
  plugins: [
    ...(mode === "screens" ? [screens()] : []),
    translationsPlugin(),
    manifestPlugin(),
    originTrialPlugin(),
    headersPlugin(),
    appLinksPlugin(),
    pdfPlugin(),
    serviceWorkerPlugin(),
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    ...(mode === "screens" ? [] : [cloudflare()]),
  ],
  build: { rolldownOptions: { output: { codeSplitting: { groups: VENDORS } } } },
  server: { port: 5173 },
}));
