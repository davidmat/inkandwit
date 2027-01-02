/**
 * Every foreign key that is checked on a delete has an index (#829, decision 1517). When a row is
 * deleted SQLite looks for rows that point at it in every table that can, and reads all of a
 * table where no index begins with that column: once for each deleted row.
 */
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it } from "vitest";

/** Tables whose rows may be deleted with a scan of the tables that point at them, and why. */
const SCANNED: Record<string, string> = {
  users: "an account is deleted once, its own rows before it: one scan of each table",
  relation_types: "a member's own are a handful, and go once, with the account",
  concept_pages: "nothing writes it any more, and it is to be dropped (#832)",
};

const MIGRATIONS = new URL("../apps/api/migrations/", import.meta.url);
let db: DatabaseSync;

beforeAll(() => {
  db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = OFF");
  for (const file of readdirSync(MIGRATIONS).sort())
    db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  db.exec("PRAGMA foreign_keys = ON");
});

const rows = <T>(sql: string, ...values: string[]) => db.prepare(sql).all(...values) as T[];
const tables = () =>
  rows<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_index%'",
  ).map(({ name }) => name);

describe("foreign keys", () => {
  it("each have an index that begins with them, or a parent that is listed", () => {
    const without: string[] = [];
    const scanned = new Set<string>();
    for (const table of tables()) {
      const [key] = rows<{ name: string }>(
        "SELECT name FROM pragma_table_info(?) WHERE pk = 1",
        table,
      );
      // A partial index serves the check when what it leaves out is the rows that point nowhere.
      const indexed = rows<{ column: string; sql: string | null; partial: number }>(
        `SELECT c.name AS "column", l.partial, m.sql FROM pragma_index_list(?) l
         JOIN pragma_index_info(l.name) c ON c.seqno = 0
         LEFT JOIN sqlite_master m ON m.name = l.name`,
        table,
      )
        .filter(
          ({ column, sql, partial }) =>
            !partial || new RegExp(`WHERE ${column} IS NOT NULL\\s*$`).test(sql ?? ""),
        )
        .map(({ column }) => column);
      for (const { child, parent } of rows<{ child: string; parent: string }>(
        `SELECT "from" AS child, "table" AS parent FROM pragma_foreign_key_list(?)`,
        table,
      )) {
        if (child === key?.name || indexed.includes(child)) continue;
        scanned.add(parent);
        if (!(parent in SCANNED)) without.push(`${table}.${child} points at ${parent}`);
      }
    }
    expect(without).toEqual([]);
    // A parent whose keys all have an index by now is taken off the list.
    expect(Object.keys(SCANNED).filter((parent) => !scanned.has(parent))).toEqual([]);
  });

  it("are looked up, not read through, where the rows of a library are deleted", () => {
    for (const parent of ["items", "pages", "collections", "pitches", "topics", "x_captures"]) {
      // The plan of a delete does not show its foreign keys' checks: the program does. A look
      // through a whole table is a loop, which goes back to its start with `Next`.
      const program = rows<{ opcode: string }>(`EXPLAIN DELETE FROM ${parent} WHERE rowid = 1`);
      expect(program.length, parent).toBeGreaterThan(5);
      expect(
        program.filter(({ opcode }) => opcode === "Rewind"),
        parent,
      ).toEqual([]);
    }
  });
});
