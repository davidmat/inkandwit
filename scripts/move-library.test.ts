import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { ASKED_ANEW, askSql, LOOK_SQL, PRODUCTION_CONFIRM } from "./move-library.ts";

const MIGRATIONS = new URL("../apps/api/migrations/", import.meta.url);

/** A database with the API's own tables, and three accounts. */
function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync(MIGRATIONS).sort())
    if (file.endsWith(".sql")) db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  db.exec("PRAGMA foreign_keys = OFF");
  const add = db.prepare(
    "INSERT INTO users (id, name, created_at, updated_at, invite_id) VALUES (?, ?, 1, 1, 'none')",
  );
  add.run("a", "Ann");
  add.run("b", "O'Brien");
  add.run("c", "Cy");
  return db;
}

const moves = (db: DatabaseSync) =>
  db.prepare("SELECT user_id, state, touched_at FROM store_moves ORDER BY user_id").all();

describe("asking for a move", () => {
  it("names somebody, and an environment there is", () => {
    expect(() => askSql("staging", "  ", 1)).toThrow();
    expect(() => askSql("elsewhere", "all", 1)).toThrow();
  });

  it("asks on production for the admin's own library alone, with the confirmation typed", () => {
    expect(() => askSql("production", "all", 1, PRODUCTION_CONFIRM)).toThrow("say admin");
    expect(() => askSql("production", "Ann", 1, PRODUCTION_CONFIRM)).toThrow("say admin");
    expect(() => askSql("production", "admin", 1)).toThrow("to confirm");
    expect(() => askSql("production", "admin", 1, "move staging")).toThrow("to confirm");
    const db = database();
    // An account that carries the name "admin" is not what is meant.
    db.exec("UPDATE users SET name = 'admin' WHERE id = 'c'");
    db.exec("UPDATE users SET admin = 1 WHERE id = 'b'");
    db.exec(askSql("production", "admin", 5, PRODUCTION_CONFIRM));
    expect(moves(db)).toEqual([{ user_id: "b", state: "asked", touched_at: 0 }]);
  });

  it("asks for nobody on production when two accounts are an admin's", () => {
    const db = database();
    db.exec("UPDATE users SET admin = 1 WHERE id IN ('a', 'b')");
    db.exec(askSql("production", "admin", 5, PRODUCTION_CONFIRM));
    expect(moves(db)).toEqual([]);
  });

  it("asks for one account by its name, as a row the schedule's step sends", () => {
    const db = database();
    db.exec(askSql("staging", "Ann", 5));
    expect(moves(db)).toEqual([{ user_id: "a", state: "asked", touched_at: 0 }]);
    // A name cannot end the string.
    db.exec(askSql("staging", "O'Brien", 5));
    db.exec(askSql("staging", "x' OR 1 = 1; --", 5));
    expect(moves(db).map((row) => row.user_id)).toEqual(["a", "b"]);
  });

  it("asks for nobody when two accounts carry the name", () => {
    const db = database();
    db.exec("UPDATE users SET name = 'Cy' WHERE id = 'a'");
    db.exec(askSql("staging", "Cy", 5));
    expect(moves(db)).toEqual([]);
  });

  it("asks for every library still in the database, and leaves the others be", () => {
    const db = database();
    db.exec("UPDATE users SET store = 'own' WHERE id = 'a'");
    db.exec("UPDATE users SET removal_at = 9 WHERE id = 'b'");
    db.exec(askSql("staging", "all", 5));
    expect(moves(db).map((row) => row.user_id)).toEqual(["c"]);
  });

  it("changes nothing for a move under way, and begins one that ended anew", () => {
    const db = database();
    db.exec(askSql("staging", "all", 5));
    db.exec("UPDATE store_moves SET state = 'copying', touched_at = 7, rows = 3");
    db.exec("UPDATE users SET store = 'moving'");
    db.exec(
      "UPDATE store_moves SET state = 'failed', ended_at = 8, reason = 'differs' WHERE user_id = 'c'",
    );
    db.exec("UPDATE users SET store = 'shared' WHERE id = 'c'");
    db.exec(askSql("staging", "all", 9));
    expect(
      db.prepare("SELECT user_id, state, rows, asked_at, ended_at FROM store_moves").all(),
    ).toEqual([
      { user_id: "a", state: "copying", rows: 3, asked_at: 5, ended_at: null },
      { user_id: "b", state: "copying", rows: 3, asked_at: 5, ended_at: null },
      { user_id: "c", state: "asked", rows: 0, asked_at: 9, ended_at: null },
    ]);
  });

  it("sets anew what the API's own asking sets anew", () => {
    const source = readFileSync(new URL("../apps/api/src/store/moves.ts", import.meta.url), "utf8");
    const own = /DO UPDATE SET ([^`]*?)\s+WHERE store_moves\.ended_at IS NOT NULL/.exec(source);
    const columns = (set: string) =>
      set
        .split(",")
        .map((part) => part.trim().split(" ")[0])
        .sort();
    expect(columns(own?.[1] ?? "")).toEqual(columns(ASKED_ANEW));
  });
});

describe("looking at the moves", () => {
  it("prints counts and the app's own words, and nothing of an account", () => {
    const db = database();
    db.exec(askSql("staging", "all", 5));
    db.exec(
      "UPDATE store_moves SET state = 'failed', ended_at = 8, reason = 'differs' WHERE user_id = 'c'",
    );
    expect(db.prepare(LOOK_SQL).all()).toEqual([
      { what: "accounts", word: "shared", n: 3 },
      { what: "moves", word: "asked", n: 2 },
      { what: "moves", word: "failed (differs)", n: 1 },
    ]);
  });
});
