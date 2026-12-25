import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        // Tests run offline: AI and Browser Rendering are not reached (repair is injected).
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // `LOAD=<members>x<items>` turns the load rig's test into its report (test/load, issue #438).
          // `STORE=1` runs the tests on a member's store in place of D1 (test/apply-migrations.ts, #552).
          bindings: {
            TEST_MIGRATIONS: migrations,
            LOAD: process.env.LOAD ?? "",
            STORE: process.env.STORE ?? "",
          },
          // Tests put a stand-in in its place (`useFeeds`).
          serviceBindings: {
            FEEDS: () => new Response("no feeds Worker", { status: 503 }),
            // Likewise (`useSharedWork`); a test that does not ask for it has no shared work.
            SHARED: () => new Response("no shared work Worker", { status: 503 }),
            // Likewise (`useKeeper`).
            KEEPER: () => new Response("no keeper", { status: 503 }),
          },
          // The trial's store (#552): bound in tests only, so no deploy makes the class.
          durableObjects: { MEMBER_STORE: { className: "MemberStore", useSQLite: true } },
          // Empty databases the data-migration tests build up one migration at a time.
          d1Databases: {
            MIGRATION_DB: "migration-test",
            CARDS_MIGRATION_DB: "cards-migration-test",
            RETAKE_MIGRATION_DB: "retake-migration-test",
            RECALL_MIGRATION_DB: "recall-migration-test",
            STYLE_MIGRATION_DB: "style-migration-test",
            FAIR_USE_MIGRATION_DB: "fair-use-migration-test",
            REPORTS_MIGRATION_DB: "reports-migration-test",
            // The load rig's own database, where it runs the schedule's steps (test/load).
            LOAD_DB: "load-test",
          },
        },
      }),
    ],
    test: {
      setupFiles: [
        "./test/apply-migrations.ts",
        "./test/agent.ts",
        "./test/mail.ts",
        "./test/feeds.ts",
        "./test/shared.ts",
      ],
      isolate: false,
      // The files share one Workers runtime, and a busy CI runner pushes the slow ones (re-embedding,
      // PDF captures) just past the 5-second default.
      testTimeout: 15_000,
    },
  };
});
