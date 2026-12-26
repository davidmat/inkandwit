import { applyD1Migrations, env } from "cloudflare:test";
import { aroundAll } from "vitest";

async function prepare(db: D1Database, migrate = true) {
  if (migrate) await applyD1Migrations(db, env.TEST_MIGRATIONS);

  // Every test file makes accounts in this one database, so the ceiling on members (25 by default)
  // is put out of the way. A test about the ceiling sets it, and puts this back.
  await db
    .prepare(
      "INSERT OR IGNORE INTO portal_settings (key, value, updated_at) VALUES ('member_ceiling', '10000', 0)",
    )
    .run();
  // The ceiling on what everyone spends in a month (150 euros by default) likewise: every file's
  // accounts spend in this database. A test about the ceiling sets it, and puts this back.
  await db
    .prepare(
      "INSERT OR IGNORE INTO portal_settings (key, value, updated_at) VALUES ('spend_ceiling_eur', '100000', 0)",
    )
    .run();
}

if (!env.STORE) {
  await prepare(env.DB);
} else {
  // The trial of decision 998 (#552), `pnpm --filter @library/api store`: the same tests, with a
  // Durable Object's SQLite where D1 was. Each file's tests run inside the store (`inStore`), so
  // the files that hand work to the Librarian's object fail there, and only for that.
  const { inStore } = await import("./store");
  aroundAll(async (runSuite) => {
    await inStore("trial", async (db) => {
      // A store has brought its own tables up to date by the time it answers (decision 1005).
      await prepare(db, false);
      await runSuite();
    });
  });
}
