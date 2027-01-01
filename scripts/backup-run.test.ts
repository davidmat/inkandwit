import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { resumeSql, run, startOf, TEST_ACCOUNT, TEST_MEMBER_SQL } from "./backup-run.ts";
import type { Api } from "./provision.ts";

const member = "0b2f6b52-3b0c-4f0e-9d2e-0d9f3f1c2a11";

describe("what may be started", () => {
  it("is a backup or a test, without more", () => {
    expect(startOf({ environment: "staging", what: "backup" })).toEqual({
      workflow: "library-backup-staging",
      params: {},
    });
    expect(startOf({ environment: "production", what: "test", backup: "2026-12-22" })).toEqual({
      workflow: "library-restore-production",
      params: { kind: "test", backup: "2026-12-22" },
    });
  });

  it("is a restore only with the words that name where", () => {
    const asked = { environment: "production", what: "member", member, replace: "true" };
    expect(() => startOf(asked)).toThrow("restore production");
    expect(() => startOf({ ...asked, confirm: "restore staging" })).toThrow("restore production");
    // The secret with the id may still be that of the time before.
    for (const confirm of ["restore production", "restore production 0000"])
      expect(() => startOf({ ...asked, confirm })).toThrow("last four characters");
    expect(startOf({ ...asked, confirm: "restore production 2a11" }).params).toEqual({
      kind: "member",
      member,
      replace: true,
    });
    for (const what of ["files", "database", "register"])
      expect(() => startOf({ environment: "staging", what })).toThrow("restore staging");
  });

  it("is nothing half said", () => {
    const confirm = "restore staging";
    const environment = "staging";
    expect(() => startOf({ what: "backup" })).toThrow("environment");
    expect(() => startOf({ environment, what: "all" })).toThrow("no");
    expect(() => startOf({ environment, what: "member", confirm })).toThrow("id");
    expect(() => startOf({ environment, what: "member", confirm, member: "a@b.c" })).toThrow("id");
    expect(() => startOf({ environment, what: "files", confirm, replace: true })).toThrow("Only");
    expect(() => startOf({ environment, what: "files", confirm, deleted: true })).toThrow("Only");
    expect(() => startOf({ environment, what: "register", confirm, deleted: true })).toThrow(
      "Only",
    );
    expect(startOf({ environment, what: "register", confirm }).params).toEqual({
      kind: "register",
    });
    expect(startOf({ environment, what: "database", confirm, deleted: true }).params).toEqual({
      kind: "database",
      deleted: true,
    });
  });
});

describe("a run", () => {
  const answers = (...instances: unknown[]): Api => {
    let n = 0;
    return async (method) =>
      method === "POST"
        ? { status: 200, result: { id: "run-1" } }
        : { status: 200, result: instances[Math.min(n++, instances.length - 1)] };
  };
  const start = startOf({ environment: "staging", what: "test" });
  const now = async () => {};

  it("waits for its end and says the counts", async () => {
    const api = answers({ status: "running" }, { status: "complete", output: { rows: 3 } });
    expect(await run(api, start, () => {}, now)).toBe("rows 3");
  });

  it("fails with the reason", async () => {
    const api = answers({ status: "errored", error: { message: "a part is missing" } });
    await expect(run(api, start, () => {}, now)).rejects.toThrow("a part is missing");
    await expect(run(answers({ status: "running" }), start, () => {}, now, 2)).rejects.toThrow(
      "still running",
    );
  });
});

it("the workflow prints no account's id: it hands no input to a step", () => {
  const text = readFileSync(new URL("../.github/workflows/backups.yml", import.meta.url), "utf8");
  const used = [...text.matchAll(/inputs\.(\w+)/g)].map((m) => m[1]);
  expect(new Set(used)).toEqual(new Set(["environment", "what"]));
});

describe("a rehearsal", () => {
  const MIGRATIONS = new URL("../apps/api/migrations/", import.meta.url);
  /** A database with the API's own tables, an admin and the test account. */
  function database(): DatabaseSync {
    const db = new DatabaseSync(":memory:");
    for (const file of readdirSync(MIGRATIONS).sort())
      if (file.endsWith(".sql")) db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
    db.exec("PRAGMA foreign_keys = OFF");
    const add = db.prepare(
      "INSERT INTO users (id, name, admin, created_at, updated_at, invite_id) VALUES (?, ?, ?, 1, 1, 'none')",
    );
    add.run("owner-00", "Olive", 1);
    add.run(member, TEST_ACCOUNT, 0);
    return db;
  }
  const paused = (db: DatabaseSync) =>
    db.prepare("SELECT id FROM users WHERE paused_at IS NOT NULL ORDER BY id").all();

  it("is a member's restore with replace on, on staging and with its words", () => {
    const asked = { environment: "staging", what: "rehearse", member, deleted: true };
    expect(() => startOf(asked)).toThrow("restore staging");
    // The id was looked up in this run, so no ending is asked for.
    expect(startOf({ ...asked, confirm: "restore staging", backup: "2026-12-26" })).toEqual({
      workflow: "library-restore-staging",
      params: { kind: "member", backup: "2026-12-26", member, replace: true },
    });
    expect(() => startOf({ ...asked, member: "", confirm: "restore staging" })).toThrow(
      TEST_ACCOUNT,
    );
    expect(() =>
      startOf({ ...asked, environment: "production", confirm: "restore production" }),
    ).toThrow("staging only");
  });

  it("finds the test account by its name, and nobody when the name is not one member's", () => {
    const db = database();
    expect(db.prepare(TEST_MEMBER_SQL).all()).toEqual([{ id: member, paused_at: null }]);
    db.exec(`UPDATE users SET admin = 1 WHERE id = '${member}'`);
    expect(db.prepare(TEST_MEMBER_SQL).all()).toEqual([]);
    db.exec(`UPDATE users SET admin = 0 WHERE id = '${member}'`);
    db.exec(
      `INSERT INTO users (id, name, created_at, updated_at, invite_id) VALUES ('other-00', '${TEST_ACCOUNT}', 1, 1, 'none')`,
    );
    expect(db.prepare(TEST_MEMBER_SQL).all()).toEqual([]);
  });

  it("opens the test account again, and no other, and only when this restore paused it", () => {
    const db = database();
    expect(() => resumeSql("production", member, 100)).toThrow("staging only");
    expect(() => resumeSql("staging", "x' OR 1 = 1; --", 100)).toThrow("id");
    expect(() => resumeSql("staging", member, Number.NaN)).toThrow("time");
    db.exec("UPDATE users SET paused_at = 150, paused_by = 'admin'");
    db.exec(resumeSql("staging", "owner-00", 100));
    expect(paused(db)).toHaveLength(2);
    // A pause from before the run began is an admin's own, and stays.
    db.exec(resumeSql("staging", member, 151));
    expect(paused(db)).toHaveLength(2);
    db.exec(resumeSql("staging", member, 100));
    expect(paused(db)).toEqual([{ id: "owner-00" }]);
    // A member who paused their own account stays paused, and so does one who is leaving.
    db.exec(`UPDATE users SET paused_at = 150, paused_by = 'member' WHERE id = '${member}'`);
    db.exec(resumeSql("staging", member, 100));
    db.exec(`UPDATE users SET paused_by = 'admin', removal_at = 900 WHERE id = '${member}'`);
    db.exec(resumeSql("staging", member, 100));
    expect(paused(db)).toHaveLength(2);
  });
});
