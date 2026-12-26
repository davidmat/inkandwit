import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The library's database is the API's own, made by the API's migrations: a table added there is in
// these tests, and in the backup, from the day it is made.
export default defineConfig(async () => {
  const [keeper, library] = await Promise.all([
    readD1Migrations("./migrations"),
    readD1Migrations("../api/migrations"),
  ]);
  return {
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: { KEEPER_MIGRATIONS: keeper, LIBRARY_MIGRATIONS: library },
          // Where the tests keep the libraries that are in stores of their own: the API's class
          // cannot be loaded here, so a store is this database, asked as a store is (`useStores`).
          d1Databases: { STORES: "stores-test" },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      isolate: false,
      // The files share the databases, and one of them empties the tables of what was run.
      fileParallelism: false,
      // Each test makes a backup and puts it back, with every table of the library.
      testTimeout: 30_000,
    },
  };
});
