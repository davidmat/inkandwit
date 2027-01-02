/**
 * Writes `test/fixtures/filled-store.json`: a whole library as a member's store holds it under
 * today's migrations, which `test/store-migrations.test.ts` applies every later migration to.
 * Run it when the rows of a new table should be among those that are tried:
 * `pnpm --filter @library/api store-pin`. The migrations up to today are then no longer tried, so
 * it goes into a pull request without a migration of its own.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const said = execFileSync(
  "pnpm",
  [
    "exec",
    "vitest",
    "run",
    "test/store-migrations.test.ts",
    "-t",
    "is given a library",
    "--disable-console-intercept",
  ],
  { cwd: root, encoding: "utf8", env: { ...process.env, PIN: "1" }, maxBuffer: 64 * 1024 * 1024 },
);
const line = said.split("\n").find((one) => one.startsWith("PINNED "));
if (!line) throw new Error("the test wrote no library");
const text = Buffer.from(line.slice("PINNED ".length).trim(), "hex").toString("utf8");
const pinned = JSON.parse(text) as { migration: string };
const file = join(root, "test/fixtures/filled-store.json");
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `${JSON.stringify(pinned, null, 1)}\n`);
console.log(`A library under ${pinned.migration} written to test/fixtures/filled-store.json`);
