import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { LEAVING, PLACE, PLACES, SEEDED, tablesOf } from "../src/store/places";
import { batches, statements } from "./statements";

/**
 * The inventory for the move to each member's own store (#553, decisions 998 and 1004). Every
 * table has a place, and every statement that reaches a library's table together with one of the
 * register or of what is shared is listed here with how it comes apart: after the move such a
 * statement cannot be written, since the two are no longer one database.
 */

/** How a statement that reads two places comes apart. */
const SPLITS = {
  alarm:
    "a schedule's step that chooses accounts by what their library holds: the store wakes itself for this work (#557), and asks the register only whether its account is open",
  portal:
    "the admin's list of shared pages: the register keeps which accounts have an open share, and each of those stores answers for its own (#558)",
  statistics:
    "a day's counts over every account: each store counts its own day, and the register adds what the stores hand it (#558)",
  mover:
    "the mover's last batch, which is the move itself (#560): it turns the flag and takes the library's rows out of the database in one go, and goes with those tables (#561)",
  audited:
    "an admin opens a shared page: the audit record is written in the register first, and the store then marks the share as opened (#558)",
} as const;

/**
 * Helpers that put a condition on `users` into a statement. They are functions, so the statement's
 * text does not name the table until it runs.
 */
const NAMES_USERS = /\$\{(accountOpenSql|seenSql)\(/;

/** Helpers that hand a batch a statement on a table of the register. */
const WRITES: Record<string, string> = { auditRecord: "admin_audit" };

function reached(sql: string): string[] {
  const tables = new Set(
    [...sql.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+(\w+)/g)]
      .map((m) => m[1] as string)
      .filter((table) => table in PLACE),
  );
  if (NAMES_USERS.test(sql)) tables.add("users");
  return [...tables].sort();
}

/** The statements that reach a store's table and a table of another place. */
function across(): string[] {
  return statements()
    .filter((statement) => {
      const places = new Set(reached(statement.sql).map((table) => PLACE[table]));
      return places.has("store") && places.size > 1;
    })
    .map((statement) => statement.name);
}

const ACROSS: Record<string, keyof typeof SPLITS> = {
  "store/moves.ts: INSERT OR REPLACE INTO report_marks (id, user_id, expires_at) SELECT id, user_id, expires_ #cf271a06":
    "mover",
  'agent/schedule.ts: SELECT u.id FROM users u WHERE u.paused_at IS NULL AND ${seenSql("u")} AND u.store = \'shar #d7b8d72f':
    "alarm",
  "agent/schedule.ts: SELECT u.id FROM users u WHERE u.paused_at IS NULL AND COALESCE(u.encyclopedia_activity_at #4b274011":
    "alarm",
  "agent/schedule.ts: SELECT u.id FROM users u WHERE u.paused_at IS NULL AND COALESCE(u.encyclopedia_upkeep_at,  #13295afd":
    "alarm",
  "agent/schedule.ts: SELECT DISTINCT u.id FROM page_comments c INDEXED BY page_comments_waiting CROSS JOIN user #4bc2e39e":
    "alarm",
  "reports.ts: SELECT COUNT(*) AS n FROM reports r JOIN users u ON u.id = r.user_id AND u.removal_at IS N #8fca0bf2":
    "portal",
  "reports.ts: SELECT r.id, r.user_id, r.item_id, u.name AS member_name, r.note, r.created_at, r.expires_ #c24f7722":
    "portal",
  "reports.ts: SELECT r.id, r.user_id, r.item_id, u.name AS member_name, r.note, r.created_at, r.expires_ #6782fe64":
    "portal",
  "reports.ts: SELECT r.id, r.user_id, r.item_id, u.name AS member_name, r.note, r.created_at, r.expires_ #a162eaf7":
    "portal",
  'statistics.ts: SELECT (SELECT COUNT(*) FROM users WHERE ${IN_DAY("created_at")}) AS joined, (SELECT COUNT #4a6de66e':
    "statistics",
  "statistics.ts: SELECT (SELECT COUNT(*) FROM users WHERE created_at < ?2) AS members, (SELECT COUNT(*) FRO #aa1d3b06":
    "statistics",
  "statistics.ts: SELECT j.stage AS stage, j.status AS status, COUNT(*) AS n, COALESCE(SUM(CASE WHEN j.updat #99d6d142":
    "statistics",
  "statistics.ts: SELECT CASE ${FAILURE_WORDS.map( ([kind, words]) => AS kind, COUNT(*) AS n FROM users u CR #2ab2a2ba":
    "statistics",
};

/** The batches that change a store's table and a table of another place in one go. */
function acrossBatches(): string[] {
  const found = new Set<string>();
  for (const batch of batches()) {
    const tables = new Set(reached(batch.text));
    for (const [helper, table] of Object.entries(WRITES))
      if (new RegExp(`\\b${helper}\\(`).test(batch.text)) tables.add(table);
    const places = new Set([...tables].map((table) => PLACE[table]));
    if (places.has("store") && places.size > 1)
      found.add(`${batch.file}: ${[...tables].sort().join(", ")}`);
  }
  return [...found];
}

/**
 * A batch is all or nothing in one database, and cannot be across two. So each of these becomes
 * two steps, and its line says which goes first and what happens when the second fails.
 */
const ACROSS_BATCHES: Record<string, keyof typeof SPLITS> = {
  "encyclopedia/pending.ts: encyclopedia_pending, users": "alarm",
  "store/moves.ts: report_marks, reports, store_moves, users": "mover",
};

describe("where each table lives", () => {
  it("gives every table of the database a place, and no other", async () => {
    const { results } = await env.DB.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
         AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' AND name NOT LIKE 'search_index_%'`,
    ).all<{ name: string }>();
    expect([...Object.keys(PLACE), ...LEAVING].sort()).toEqual(
      results.map((row) => row.name).sort(),
    );
    expect(LEAVING.filter((table) => table in PLACE)).toEqual([]);
  });

  it("names no table that is about to be dropped, and holds nothing in one", async () => {
    const named = statements().filter((s) => LEAVING.some((table) => s.sql.includes(table)));
    expect(named).toEqual([]);
    for (const table of LEAVING)
      expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first(), table).toEqual({
        n: 0,
      });
  });

  it("knows no other place", () => {
    expect(Object.values(PLACE).filter((place) => !PLACES.includes(place))).toEqual([]);
  });

  it("puts nothing in a member's store that does not name its member", async () => {
    const { results } = await env.DB.prepare(
      `SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c
       WHERE m.type = 'table' AND c.name = 'user_id'`,
    ).all<{ name: string }>();
    const personal = new Set(results.map((row) => row.name));
    expect(tablesOf("store").filter((table) => !personal.has(table))).toEqual([]);
    // What is kept once for everybody names nobody.
    expect(tablesOf("shared").filter((table) => personal.has(table))).toEqual([]);
  });

  it("lets a store's row name nobody only in the seeded catalogue", async () => {
    const { results } = await env.DB.prepare(
      `SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c
       WHERE m.type = 'table' AND c.name = 'user_id' AND c."notnull" = 0`,
    ).all<{ name: string }>();
    const may = results.map((row) => row.name).filter((table) => PLACE[table] === "store");
    expect(may.sort()).toEqual(
      [
        ...SEEDED,
        // The member is this table's key, which SQLite does not report as required.
        "memberships",
        // A full-text table declares no column as required.
        "search_index",
      ].sort(),
    );
    for (const table of ["memberships", "search_index"]) {
      const none = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM ${table} WHERE user_id IS NULL`,
      ).first<{ n: number }>();
      expect(none?.n).toBe(0);
    }
    // The seeded rows are there, so the list is not an empty promise.
    for (const table of SEEDED) {
      const seeded = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM ${table} WHERE user_id IS NULL`,
      ).first<{ n: number }>();
      expect(seeded?.n).toBeGreaterThan(0);
    }
  });

  it("lists every statement that reads a library with the register, with how it comes apart", () => {
    const found = across();
    expect(found.filter((statement) => !(statement in ACROSS))).toEqual([]);
    // A line whose statement is gone or changed is removed, so the list stays true.
    expect(Object.keys(ACROSS).filter((statement) => !found.includes(statement))).toEqual([]);
  });

  it("lists every batch that changes a library and the register in one go", () => {
    const found = acrossBatches();
    expect(found.filter((batch) => !(batch in ACROSS_BATCHES))).toEqual([]);
    expect(Object.keys(ACROSS_BATCHES).filter((batch) => !found.includes(batch))).toEqual([]);
  });
});
