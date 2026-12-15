import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The service worker's hand-over tests run on their own, after every other file: while another
// file drives its own Chromium (the push test's especially), Chromium can stop the old version's
// worker mid-hand-over and then never activate the new one, though nothing is left in flight.
const ALONE = ["test/service-worker.test.ts"];

export default defineConfig({
  plugins: [react()],
  // Slow screens (the Bulletin's cards) pass the default 5 s when CI runs every package at once.
  test: {
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    testTimeout: 15_000,
    projects: [
      { extends: true, test: { name: "web", exclude: ["**/node_modules/**", ...ALONE] } },
      {
        extends: true,
        test: { name: "service-worker", include: ALONE, sequence: { groupOrder: 1 } },
      },
    ],
  },
});
