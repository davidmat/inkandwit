/**
 * Milestone 19, decision 847: migration 0055 rebuilds the activity log's table so that it takes a
 * fourth role, the library's owner, who shares a page with the admin (Report a problem). An empty
 * database is migrated to the one before, given a line of every role with every column filled,
 * and then migrated: the log must be as it was, to the column.
 */
import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

const db = () => env.REPORTS_MIGRATION_DB;
const T = 1_765_000_000_000;

const columns = async () => (await db().prepare("PRAGMA table_info(activities)").all()).results;
const indexes = async () =>
  (
    await db()
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'activities' AND sql IS NOT NULL ORDER BY name",
      )
      .all()
  ).results;
const lines = async () =>
  (await db().prepare("SELECT * FROM activities ORDER BY created_at, id").all()).results;

const line = (id: string, role: string, at: number) =>
  db()
    .prepare(
      `INSERT INTO activities (id, user_id, role, action, target_type, target_id, summary, reason,
         undo, run_id, origin, undone_at, created_at, updated_at, card_id)
       VALUES (?, 'u1', ?, 'tag', 'item', 'i1', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      role,
      `Summary of ${id}`,
      `Reason of ${id}`,
      JSON.stringify([{ op: "delete", table: "item_tags", id: `tag-${id}` }]),
      `run-${id}`,
      role === "assistant"
        ? JSON.stringify({ via: "mcp", clientId: "c1", clientName: "Client" })
        : null,
      role === "publicist" ? at + 5 : null,
      at,
      at + 1,
      role === "librarian" ? "card-1" : "",
    );

let before: { columns: unknown[]; indexes: unknown[]; lines: unknown[] };

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name.startsWith("0055_"));
  expect(at).toBeGreaterThan(0);
  await applyD1Migrations(db(), migrations.slice(0, at));
  await db().batch([
    db()
      .prepare(
        "INSERT INTO invites (id, token_hash, created_at, expires_at) VALUES ('inv', 'hash', ?, ?)",
      )
      .bind(T, T + 1),
    db()
      .prepare(
        "INSERT INTO users (id, name, invite_id, created_at, updated_at) VALUES ('u1', 'Owner', 'inv', ?, ?)",
      )
      .bind(T, T),
    line("a-librarian", "librarian", T),
    line("a-publicist", "publicist", T + 10),
    line("a-assistant", "assistant", T + 20),
    // A line as old rows have it: nothing in the columns that may be empty.
    db()
      .prepare(
        `INSERT INTO activities (id, user_id, role, action, target_type, target_id, summary, reason, undo, created_at, updated_at)
         VALUES ('a-bare', 'u1', 'librarian', 'tag', 'item', 'i1', 'Bare', 'Bare', '[]', ?, ?)`,
      )
      .bind(T + 30, T + 30),
  ]);
  before = { columns: await columns(), indexes: await indexes(), lines: await lines() };
  await applyD1Migrations(db(), migrations.slice(at, at + 1));
});

describe("migration 0055", () => {
  it("keeps every line of the activity log, every column and the index as they were", async () => {
    expect(before.lines).toHaveLength(4);
    expect(await lines()).toEqual(before.lines);
    expect(await columns()).toEqual(before.columns);
    expect(await indexes()).toEqual(before.indexes);
    expect(before.indexes).toHaveLength(1);
    // Nothing of the rebuild is left behind.
    const left = await db()
      .prepare("SELECT name FROM sqlite_master WHERE name LIKE 'activities_%' AND type = 'table'")
      .all();
    expect(left.results).toEqual([]);
  });

  it("takes a line by the library's owner, and still no other role", async () => {
    await line("a-owner", "owner", T + 40).run();
    expect(
      await db().prepare("SELECT role FROM activities WHERE id = 'a-owner'").first("role"),
    ).toBe("owner");
    await expect(line("a-admin", "admin", T + 50).run()).rejects.toThrow(/CHECK/);
  });

  it("makes the table of shares, one open share a page", async () => {
    const share = (id: string, ended: number | null) =>
      db()
        .prepare(
          `INSERT INTO reports (id, user_id, item_id, activity_id, created_at, updated_at, expires_at, ended_at)
           VALUES (?, 'u1', 'i1', 'a-owner', ?, ?, ?, ?)`,
        )
        .bind(id, T, T, T + 1, ended);
    await db()
      .prepare(
        `INSERT INTO items (id, user_id, url, status, created_at, updated_at)
         VALUES ('i1', 'u1', 'https://example.com/a', 'ready', ?, ?)`,
      )
      .bind(T, T)
      .run();
    await share("r-ended", T).run();
    await share("r-open", null).run();
    await expect(share("r-second", null).run()).rejects.toThrow(/UNIQUE/);
    // A share that was stopped is no bar to the next one, however many there were.
    await share("r-ended-too", T).run();
    expect(
      await db().prepare("SELECT note, opened_at FROM reports WHERE id = 'r-open'").first(),
    ).toEqual({ note: "", opened_at: null });
  });
});
