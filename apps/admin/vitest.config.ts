import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The Worker's tests: offline, with no API Worker. Each test passes a stand-in for the LIBRARY
// binding (test/library.ts); the real AdminService is tested in apps/api.
export default defineConfig({
  plugins: [
    cloudflareTest({
      remoteBindings: false,
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        serviceBindings: { LIBRARY: () => new Response("no API in tests", { status: 503 }) },
      },
    }),
  ],
  test: { include: ["test/*.test.ts", "test/*.test.tsx"] },
});
