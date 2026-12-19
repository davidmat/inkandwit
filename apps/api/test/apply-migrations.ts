import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Every test file makes accounts in this one database, so the ceiling on members (25 by default)
// is put out of the way. A test about the ceiling sets it, and puts this back.
await env.DB.prepare(
  "INSERT OR IGNORE INTO portal_settings (key, value, updated_at) VALUES ('member_ceiling', '10000', 0)",
).run();
