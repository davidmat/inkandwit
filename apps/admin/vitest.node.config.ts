import { defineConfig } from "vitest/config";

// The portal in a real browser (test/node/browser.test.ts): what only a browser decides, such as
// which cookies and which Origin it sends, cannot be seen from inside the Workers runtime. The
// Worker's own tests are vitest.config.ts.
export default defineConfig({
  test: { include: ["test/node/**/*.test.ts"], testTimeout: 30_000 },
});
