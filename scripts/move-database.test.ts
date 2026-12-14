import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  changedSinceCopy,
  copyDatabase,
  copyOrder,
  keyOrder,
  plan,
  writtenSinceCopy,
} from "./move-database.ts";
import type { Api } from "./provision.ts";

/** D1's REST API over in-memory SQLite databases, by database ID. */
function fakeD1(databases: Record<string, DatabaseSync>): Api {
  return async (method, path, body) => {
    const match = path.match(/^\/d1\/database\/([^/]+)\/(raw|query)$/);
    if (method !== "POST" || !match) throw new Error(`unexpected ${method} ${path}`);
    const db = databases[match[1] ?? ""] as DatabaseSync;
    const request = body as {
      sql?: string;
      params?: unknown[];
      batch?: { sql: string; params?: unknown[] }[];
    };
    if (match[2] === "raw") {
      const statement = db.prepare(request.sql ?? "");
      const rows = statement.all(...((request.params ?? []) as never[]));
      const columns = Object.keys(rows[0] ?? {});
      return {
        status: 200,
        result: [{ results: { columns, rows: rows.map((row: object) => Object.values(row)) } }],
      };
    }
    db.exec("BEGIN");
    try {
      for (const statement of request.batch ?? [])
        db.prepare(statement.sql).run(...((statement.params ?? []) as never[]));
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return { status: 200, result: [] };
  };
}

function source() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB);
    CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
    CREATE TABLE changes (cursor INTEGER PRIMARY KEY AUTOINCREMENT, what TEXT);
    CREATE TABLE users (id TEXT PRIMARY KEY, public_key BLOB, score REAL, big INTEGER);
    -- Created before the table it points to, as later migrations sometimes do.
    CREATE TABLE notes (id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES items(id), body TEXT);
    CREATE TABLE items (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT);
    CREATE INDEX notes_item ON notes(item_id);
    CREATE VIRTUAL TABLE search_index USING fts5(body, target_id UNINDEXED);
    CREATE TRIGGER notes_search AFTER INSERT ON notes BEGIN
      INSERT INTO search_index (body, target_id) VALUES (new.body, new.id);
    END;
    INSERT INTO _cf_KV VALUES ('internal', x'00');
    INSERT INTO d1_migrations (name) VALUES ('0001_init.sql'), ('0002_items.sql');
    INSERT INTO changes (what) VALUES ('one'), ('two'), ('three');
    DELETE FROM changes WHERE cursor = 3;
    INSERT INTO users VALUES ('u1', 'stored as text', 2.0, 9007199254740993), ('u2', x'DEADBEEF', 0.5, NULL);
    INSERT INTO items VALUES ('i1', 'u1', 'First'), ('i2', 'u2', 'Second');
  `);
  const note = db.prepare("INSERT INTO notes VALUES (?, ?, ?)");
  for (let n = 0; n < 450; n++) note.run(`n${n}`, n % 2 ? "i1" : "i2", `note ${n} about libraries`);
  return db;
}

describe("plan", () => {
  it("leaves out D1's own tables and the shadow tables of full-text indexes", () => {
    const db = source();
    const schema = db
      .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL")
      .all() as never[];
    const { tables, after, virtual } = plan(schema);
    expect(tables.map((t) => t.name)).toEqual([
      "d1_migrations",
      "changes",
      "users",
      "notes",
      "items",
      "search_index",
    ]);
    expect(after.map((t) => t.name)).toEqual(["notes_item", "notes_search"]);
    expect([...virtual]).toEqual(["search_index"]);
  });
});

describe("copyOrder", () => {
  it("puts a table after the tables it references", () => {
    expect(
      copyOrder(["notes", "items", "users", "pages"], {
        notes: ["items"],
        items: ["users"],
        pages: ["pages"],
      }),
    ).toEqual(["users", "items", "notes", "pages"]);
  });
});

describe("keyOrder", () => {
  it("orders by required keys and fills nullable keys into later tables afterwards (#279)", () => {
    expect(
      keyOrder(["invites", "users", "pages"], {
        invites: [{ parent: "users", column: "user_id", required: false }],
        users: [{ parent: "invites", column: "invite_id", required: true }],
        pages: [{ parent: "pages", column: "merged_into", required: false }],
      }),
    ).toEqual({
      order: ["invites", "users", "pages"],
      deferred: { invites: ["user_id"], pages: ["merged_into"] },
    });
    expect(() =>
      keyOrder(["a", "b"], {
        a: [{ parent: "b", column: "b_id", required: true }],
        b: [{ parent: "a", column: "a_id", required: true }],
      }),
    ).toThrow(/cycle of required keys/);
  });
});

describe("copyDatabase", () => {
  it("copies every row with its type, rebuilds the search index once, and keeps keys valid", async () => {
    const from = source();
    const to = new DatabaseSync(":memory:");
    to.exec("PRAGMA foreign_keys = ON");
    const log: string[] = [];
    await copyDatabase(fakeD1({ west: from, europe: to }), "west", "europe", (l) => log.push(l));

    const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all();
    expect(rows(to, "SELECT name FROM d1_migrations ORDER BY id")).toEqual(
      rows(from, "SELECT name FROM d1_migrations ORDER BY id"),
    );
    expect(
      rows(
        to,
        "SELECT id, typeof(public_key) AS t, hex(public_key) AS k, typeof(score) AS s, CAST(big AS TEXT) AS b FROM users ORDER BY id",
      ),
    ).toEqual([
      { id: "u1", t: "text", k: "73746F7265642061732074657874", s: "real", b: "9007199254740993" },
      { id: "u2", t: "blob", k: "DEADBEEF", s: "real", b: null },
    ]);
    expect(rows(to, "SELECT count(*) AS n FROM notes")).toEqual([{ n: 450 }]);
    expect(rows(to, "SELECT count(*) AS n FROM search_index")).toEqual([{ n: 450 }]);
    expect(
      rows(to, "SELECT count(*) AS n FROM search_index WHERE search_index MATCH 'libraries'"),
    ).toEqual([{ n: 450 }]);
    expect(rows(to, "SELECT name FROM sqlite_master WHERE name = '_cf_KV'")).toEqual([]);
    expect(
      rows(
        to,
        "SELECT name FROM sqlite_master WHERE type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY name",
      ),
    ).toEqual([{ name: "notes_item" }, { name: "notes_search" }]);
    // The trigger works in the copy, for rows written after the move.
    to.prepare("INSERT INTO notes VALUES ('n-new', 'i1', 'written in Europe')").run();
    expect(
      rows(to, "SELECT target_id FROM search_index WHERE search_index MATCH 'Europe'"),
    ).toEqual([{ target_id: "n-new" }]);
    // The sync cursor carries on after the highest number it ever gave, not the highest left.
    to.prepare("INSERT INTO changes (what) VALUES ('after the move')").run();
    expect(rows(to, "SELECT max(cursor) AS c FROM changes")).toEqual([{ c: 4 }]);
    expect(log.at(-1)).toBe("Copied 6 tables");
  });

  it("names the tables the old database changed after the copy", async () => {
    const from = source();
    const api = fakeD1({ west: from, europe: new DatabaseSync(":memory:") });
    const copied = await copyDatabase(api, "west", "europe", () => {});
    expect(await changedSinceCopy(api, "west", copied)).toEqual([]);
    from.prepare("UPDATE items SET title = 'Renamed' WHERE id = 'i1'").run();
    from.prepare("INSERT INTO d1_migrations (name) VALUES ('0003_late.sql')").run();
    expect(await changedSinceCopy(api, "west", copied)).toEqual(["d1_migrations", "items"]);
  });

  it("names the tables a copy changed after it was made, not what migrations added", async () => {
    const to = new DatabaseSync(":memory:");
    const api = fakeD1({ west: source(), europe: to, empty: new DatabaseSync(":memory:") });
    await copyDatabase(api, "west", "europe", () => {});
    expect(await writtenSinceCopy(api, "europe")).toEqual([]);
    // The deploy applied a migration to the copy, then failed before the copy went live.
    to.exec(`
      INSERT INTO d1_migrations (name) VALUES ('0004_next.sql');
      CREATE TABLE added (id TEXT PRIMARY KEY);
      INSERT INTO added VALUES ('a1');
      ALTER TABLE items ADD COLUMN added TEXT DEFAULT 'x';
    `);
    expect(await writtenSinceCopy(api, "europe")).toEqual([]);
    // Live, it took writes.
    to.exec("UPDATE items SET title = 'Renamed' WHERE id = 'i1'");
    expect(await writtenSinceCopy(api, "europe")).toEqual(["items"]);
    expect(await writtenSinceCopy(api, "empty")).toBeNull();
  });

  it("stops when the source changed while it copied", async () => {
    const from = source();
    const to = new DatabaseSync(":memory:");
    const api = fakeD1({ west: from, europe: to });
    let writes = 0;
    const racing: Api = async (method, path, body) => {
      const answer = await api(method, path, body);
      if (path.endsWith("/query") && writes++ === 3)
        from.prepare("INSERT INTO users VALUES ('u3', NULL, 1, NULL)").run();
      return answer;
    };
    await expect(copyDatabase(racing, "west", "europe", () => {})).rejects.toThrow(
      /incomplete: users/,
    );
  });
});

describe("copyDatabase with a cycle of keys", () => {
  it("copies invites and users that point to each other, as passkey invites do (#279)", async () => {
    const from = new DatabaseSync(":memory:");
    from.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE invites (id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id));
      CREATE TABLE users (id TEXT PRIMARY KEY, invite_id TEXT NOT NULL REFERENCES invites(id));
      INSERT INTO invites VALUES ('inv1', NULL), ('inv2', NULL);
      INSERT INTO users VALUES ('u1', 'inv1');
      UPDATE invites SET user_id = 'u1' WHERE id = 'inv1';
    `);
    const to = new DatabaseSync(":memory:");
    to.exec("PRAGMA foreign_keys = ON");
    const log: string[] = [];
    await copyDatabase(fakeD1({ west: from, europe: to }), "west", "europe", (l) => log.push(l));
    expect(to.prepare("SELECT id, user_id FROM invites ORDER BY id").all()).toEqual([
      { id: "inv1", user_id: "u1" },
      { id: "inv2", user_id: null },
    ]);
    expect(to.prepare("SELECT id, invite_id FROM users").all()).toEqual([
      { id: "u1", invite_id: "inv1" },
    ]);
    expect(log).toContain("  invites: 1 rows given user_id");
  });
});
