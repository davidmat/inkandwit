import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  accountOf,
  firstInviteSql,
  isTokenHash,
  memberInviteSql,
  newToken,
  passkeyInviteSql,
  webOrigin,
} from "./create-invite.ts";

const config = readFileSync(new URL("../apps/api/wrangler.jsonc", import.meta.url), "utf8");

describe("first invite", () => {
  it("links to each environment's web app", () => {
    expect(webOrigin(config, "staging")).toBe("https://members.stage.inkandwit.app");
    expect(webOrigin(config, "production")).toBe("https://members.inkandwit.app");
    expect(() => webOrigin(config, "nowhere")).toThrow();
  });

  it("makes the token locally and puts it only in the link's fragment", () => {
    const made = newToken("https://members.inkandwit.app");
    expect(made.tokenHash).toBe(createHash("sha256").update(made.token).digest("hex"));
    expect(made.link).toBe(`https://members.inkandwit.app/register#invite=${made.token}`);
    expect(newToken("https://x").token).not.toBe(newToken("https://x").token);
  });

  it("stores only the hash, for one day, and only while the environment has no account", () => {
    const { token, tokenHash } = newToken("https://x");
    const sql = firstInviteSql(tokenHash, 1_000);
    expect(sql).toContain(tokenHash);
    expect(sql).not.toContain(token);
    expect(sql).toContain(String(1_000 + 86_400_000));
    expect(sql).toContain("WHERE NOT EXISTS (SELECT 1 FROM users)");
  });

  it("accepts only a SHA-256 hash, so nothing else reaches the statement", () => {
    expect(isTokenHash("a".repeat(64))).toBe(true);
    expect(() => firstInviteSql("'; DROP TABLE users; --", 0)).toThrow();
    expect(() => firstInviteSql("A".repeat(64), 0)).toThrow();
  });
});

describe("passkey link", () => {
  it("names the admin's account when no account is given, and only one live account", () => {
    const { token, tokenHash } = newToken("https://x");
    const sql = passkeyInviteSql(tokenHash, 1_000);
    expect(sql).toContain(tokenHash);
    expect(sql).not.toContain(token);
    expect(sql).toContain("u.paused_at IS NULL AND u.admin = 1");
    expect(sql).toContain(") = 1;");
  });

  it("names another account by its id, and takes nothing else for one", () => {
    const sql = passkeyInviteSql("a".repeat(64), 0, "0b0e7a52-1111-4222-8333-444455552a11");
    expect(sql).toContain("u.paused_at IS NULL AND u.id = '0b0e7a52-1111-4222-8333-444455552a11'");
    for (const account of ["", "O'Brien", "x'); DROP TABLE users; --"])
      expect(() => passkeyInviteSql("a".repeat(64), 0, account)).toThrow("no account id");
    expect(() => passkeyInviteSql("nope", 0)).toThrow();
  });

  it("takes the id from the secret only with its last four characters typed", () => {
    expect(accountOf(" account-2a11\n", "2a11 ")).toBe("account-2a11");
    expect(() => accountOf("", "2a11")).toThrow("INVITE_ACCOUNT");
    for (const ending of ["", "a11", "2a12"])
      expect(() => accountOf("account-2a11", ending)).toThrow("last four characters");
  });
});

describe("member invite (the staging test account)", () => {
  it("is made for staging only, never makes an admin, and once per open account of the name", () => {
    const { token, tokenHash } = newToken("https://x");
    const sql = memberInviteSql("staging", tokenHash, 1_000, "Claude (test)");
    expect(sql).toContain(tokenHash);
    expect(sql).not.toContain(token);
    expect(sql).not.toContain("user_id");
    expect(sql).toContain("WHERE EXISTS (SELECT 1 FROM users WHERE admin = 1)");
    expect(sql).toContain("NOT EXISTS (SELECT 1 FROM users WHERE name = 'Claude (test)')");
    expect(() => memberInviteSql("production", tokenHash, 0, "Claude (test)")).toThrow(
      /staging only/,
    );
    expect(() => memberInviteSql("staging", tokenHash, 0, " ")).toThrow();
    expect(() => memberInviteSql("staging", "nope", 0, "Claude (test)")).toThrow();
  });

  it("stores one invite at a time, only beside an admin, and none once the account exists", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE users (id TEXT, name TEXT, admin INTEGER, paused_at INTEGER);
      CREATE TABLE invites (id TEXT, token_hash TEXT, note TEXT, created_at INTEGER,
        expires_at INTEGER, used_at INTEGER, revoked_at INTEGER);`);
    const store = (now: number) =>
      Number(
        db
          .prepare(
            memberInviteSql("staging", newToken("https://x").tokenHash, now, "Claude (test)"),
          )
          .run().changes,
      );
    expect(store(1_000), "no admin yet").toBe(0);
    db.exec("INSERT INTO users VALUES ('a', 'Owner', 1, NULL)");
    expect(store(1_000)).toBe(1);
    expect(store(2_000), "the first invite can still be used").toBe(0);
    expect(store(1_000 + 86_400_000), "the first invite has run out").toBe(1);
    db.exec("UPDATE invites SET used_at = 1");
    db.exec("INSERT INTO users VALUES ('t', 'Claude (test)', 0, NULL)");
    expect(store(9_000_000_000), "the account exists").toBe(0);
    db.exec("UPDATE users SET paused_at = 1 WHERE id = 't'");
    expect(store(9_000_000_000), "the account is paused or leaving, and may come back").toBe(0);
    db.exec("DELETE FROM users WHERE id = 't'");
    expect(store(9_000_000_000), "the account was removed").toBe(1);
  });
});
