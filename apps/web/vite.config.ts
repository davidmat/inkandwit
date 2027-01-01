import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { appLinksPlugin } from "./app-links";
import { headersPlugin } from "./headers";
import { manifestPlugin } from "./manifest";
import { originTrialPlugin } from "./origin-trial";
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

export default defineConfig(({ mode }) => ({
  plugins: [
    ...(mode === "screens" ? [screens()] : []),
    manifestPlugin(),
    originTrialPlugin(),
    headersPlugin(),
    appLinksPlugin(),
    serviceWorkerPlugin(),
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    ...(mode === "screens" ? [] : [cloudflare()]),
  ],
  server: { port: 5173 },
}));
