/**
 * Writes `src/store/schema.gen.ts`: the migrations of `migrations/`, as text the Worker carries,
 * so a member's store can bring its own tables up to date when it wakes (decision 1005).
 * Run it after adding a migration: `pnpm --filter @library/api store-schema`. A test fails while
 * the file and the directory differ (`test/store-schema.test.ts`).
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const names = readdirSync(join(root, "migrations"))
  .filter((name) => name.endsWith(".sql"))
  .sort();

const lines = [
  "// Written by `pnpm --filter @library/api store-schema` from `migrations/`. Do not edit.",
  "",
  "/** Every migration of the database, oldest first, as a member's store applies them. */",
  "export const STORE_MIGRATIONS: readonly { name: string; sql: string }[] = [",
  ...names.map(
    (name) =>
      `  { name: ${JSON.stringify(name)}, sql: ${JSON.stringify(readFileSync(join(root, "migrations", name), "utf8"))} },`,
  ),
  "];",
  "",
];
writeFileSync(join(root, "src/store/schema.gen.ts"), lines.join("\n"));
console.log(`${names.length} migrations written to src/store/schema.gen.ts`);
