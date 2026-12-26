/**
 * Migrations run before the new code goes live, so for a while the old code meets the new schema
 * (docs/architecture.md, "Changing the database"). Taking something away or giving it another
 * name breaks that code, and a rollback after it, so a migration that does either names the
 * decision that allows it (decision 1089).
 */
import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** From before the rule. Each builds a table again under its own name, for a looser CHECK. */
const BEFORE_THE_RULE = [
  "apps/api/migrations/0005_enrichment_search_links.sql",
  "apps/api/migrations/0006_media_and_documents.sql",
  "apps/api/migrations/0010_mcp.sql",
  "apps/api/migrations/0013_capture_links.sql",
  "apps/api/migrations/0036_recall.sql",
  "apps/api/migrations/0055_reports.sql",
];

const decisions = new Set(
  [...readFileSync(`${ROOT}/docs/decisions.md`, "utf8").matchAll(/^\| (\d+) \|/gm)].map(
    ([, number]) => number,
  ),
);

/** What is wrong with a migration, or null. */
function refused(sql: string): string | null {
  const statements = sql.replace(/--.*$/gm, "").replace(/'(?:[^']|'')*'/g, "''");
  const found = statements.match(/\b(?:DROP|RENAME)\b/i)?.[0].toUpperCase();
  if (!found) return null;
  // A table made under another name and renamed leaves every row that points to it counted as
  // pointing to nothing, and the migration fails where such rows are (decision 1161).
  if (/\bRENAME\s+TO\b/i.test(statements))
    return "a table is renamed: set its rows aside, drop it and make it under its own name";
  const allowed = sql.match(/^-- Allowed by decision (\d+)\b/m)?.[1];
  if (!allowed) return `${found} without a line "-- Allowed by decision <number>"`;
  return decisions.has(allowed) ? null : `there is no decision ${allowed}`;
}

describe("migrations", () => {
  const files = globSync("apps/*/migrations/*.sql", { cwd: ROOT });

  it("take nothing away and rename nothing without a decision", () => {
    expect(files.length).toBeGreaterThan(60);
    const wrong = files
      .filter((file) => !BEFORE_THE_RULE.includes(file))
      .map((file) => [file, refused(readFileSync(`${ROOT}/${file}`, "utf8"))])
      .filter(([, why]) => why);
    expect(wrong).toEqual([]);
  });

  it("are read as they are meant", () => {
    expect(refused("ALTER TABLE items ADD COLUMN a TEXT; -- drop it later")).toBeNull();
    expect(refused("INSERT INTO words VALUES ('drop')")).toBeNull();
    expect(refused("ALTER TABLE items\n  drop column a;")).toContain("DROP");
    expect(refused("ALTER TABLE items RENAME COLUMN a TO b;")).toContain("RENAME");
    expect(refused("-- Allowed by decision 1089.\nDROP TABLE old;")).toBeNull();
    expect(refused("-- Allowed by decision 1089.\nALTER TABLE a_new RENAME TO a;")).toContain(
      "under its own name",
    );
    expect(refused("-- Allowed by decision 99999.\nDROP TABLE old;")).toContain("no decision");
  });
});
