import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// The files that drive their own Chromium run one at a time, after every other file. While two
// browsers run at once, Chromium can stop an old service worker mid-hand-over and then never
// activate the waiting one, though nothing is left in flight (the decision 601 tests), and the
// push and outbox tests time out the same way.
const BROWSER = [
  "test/diagrams.test.ts",
  "test/drop.test.ts",
  "test/headers.test.ts",
  "test/offline.test.ts",
  "test/reader.test.ts",
  "test/outbox.test.ts",
  "test/push.test.ts",
  "test/service-worker.test.ts",
  "test/share.test.ts",
  "test/start.test.ts",
  "test/webmcp.test.ts",
];

const DESIGN = "test/design/*.test.ts";

/** The design tests that take the longest, by the same measure as below (#852). */
const LONG_DESIGN: Record<string, number> = { "every-screen": 24, shell: 15, membership: 9 };

/**
 * How much of a runner a file takes, roughly, measured on 22/12/2026 (#480): a walk over a part
 * of the screens takes minutes, a file that drives its own Chromium tens of seconds, any other a
 * few.
 */
function weight(file: string): number {
  if (/test\/walk-\d+\.test\.ts$/.test(file)) return 60;
  const design = file.match(/test\/design\/([a-z-]+)\.test\.ts$/)?.[1];
  if (design) return LONG_DESIGN[design] ?? 3;
  if (BROWSER.some((browser) => file.endsWith(browser))) return 6;
  return 1;
}

/**
 * Deals the files over CI's runners (`--shard`) by weight, the heaviest first, each to the runner
 * with the least so far. Vitest's own sharding deals by a hash of the path, which can put most of
 * the walks on one runner.
 */
class WeightedShards extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 };
    const load = Array.from({ length: count }, () => 0);
    const mine: TestSpecification[] = [];
    const order = [...files].sort(
      (a, b) => weight(b.moduleId) - weight(a.moduleId) || a.moduleId.localeCompare(b.moduleId),
    );
    for (const file of order) {
      const lightest = load.indexOf(Math.min(...load));
      load[lightest] = (load[lightest] ?? 0) + weight(file.moduleId);
      if (lightest === index - 1) mine.push(file);
    }
    return mine;
  }
}

export default defineConfig({
  plugins: [react()],
  // Slow screens (the Bulletin's cards) pass the default 5 s when CI runs every package at once.
  test: {
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    sequence: { sequencer: WeightedShards },
    testTimeout: 15_000,
    // A poll ends when it is answered, so its limit costs nothing where the page is quick. The
    // default second was too short for a fade of 0.2 s on a runner with every core taken (#1222).
    expect: { poll: { timeout: 8_000 } },
    projects: [
      {
        extends: true,
        test: { name: "web", exclude: ["**/node_modules/**", ...BROWSER, DESIGN] },
      },
      // The design tests each open a page or two and wait on it: one after another they took
      // twelve minutes, the longest file by far (#480). They share no state but the walk they
      // read, so a few run at once.
      {
        extends: true,
        test: {
          name: "design",
          include: [DESIGN],
          sequence: { concurrent: true },
          maxConcurrency: 4,
        },
      },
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
