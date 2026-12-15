import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The files that drive their own Chromium are the `browser` project, run one at a time by
// `test:browser` (CI runs it in its own step, after every package's other tests); `test` runs
// the rest. While two browsers run at once, Chromium can stop an old service worker
// mid-hand-over and then never activate the waiting one, though nothing is left in flight (the
// decision 601 tests, #335), and the push and outbox tests time out the same way.
const BROWSER = [
  "test/a11y.test.ts",
  "test/drop.test.ts",
  "test/install.test.ts",
  "test/offline.test.ts",
  "test/outbox.test.ts",
  "test/push.test.ts",
  "test/service-worker.test.ts",
  "test/share.test.ts",
  "test/webmcp.test.ts",
];

export default defineConfig({
  plugins: [react()],
  // Slow screens (the Bulletin's cards) pass the default 5 s when CI runs every package at once.
  test: {
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    testTimeout: 15_000,
    projects: [
      { extends: true, test: { name: "web", exclude: ["**/node_modules/**", ...BROWSER] } },
      {
        extends: true,
        test: {
          name: "browser",
          include: BROWSER,
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
