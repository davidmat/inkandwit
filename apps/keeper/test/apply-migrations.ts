import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(env.KEEPER, env.KEEPER_MIGRATIONS);
await applyD1Migrations(env.LIBRARY_DB, env.LIBRARY_MIGRATIONS);
await applyD1Migrations(env.STORES, env.LIBRARY_MIGRATIONS);
