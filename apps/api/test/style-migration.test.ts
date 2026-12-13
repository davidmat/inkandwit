/**
 * Decision 563: migration 0038 marks every active page other than source and answer pages, with a body, for
 * a rewrite in the house style. An empty database is migrated to the one before, given pages of
 * several kinds and states and one existing mark, then migrated.
 */
import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

const db = () => env.STYLE_MIGRATION_DB;
const T = 1_765_000_000_000;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name.startsWith("0038_"));
  expect(at).toBeGreaterThan(0);
  await applyD1Migrations(db(), migrations.slice(0, at));
  const page = (
    id: string,
    kind: string,
    status: string,
    revision: number,
    deleted: number | null,
  ) =>
    db()
      .prepare(
        `INSERT INTO pages (id, user_id, kind, title, body, revision, status, created_at, updated_at, deleted_at)
         VALUES (?, 'u1', ?, ?, 'Body [item:i1].', ?, ?, ?, ?, ?)`,
      )
      .bind(id, kind, `Page ${id}`, revision, status, T, T, deleted);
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
    page("concept", "concept", "active", 3, null),
    page("topic", "topic", "active", 2, null),
    page("source", "source", "active", 1, null),
    page("answer", "answer", "active", 1, null),
    page("retired", "concept", "retired", 2, null),
    page("blank", "concept", "active", 0, null),
    page("deleted", "concept", "active", 2, T + 1),
    db()
      .prepare(
        `INSERT INTO encyclopedia_pending (id, user_id, target_type, target_id, reason, created_at, taken_at, given_back)
         VALUES ('m1', 'u1', 'page', 'topic', 'migrated Topic', ?, ?, 1)`,
      )
      .bind(T, T + 2),
  ]);
  await applyD1Migrations(db(), migrations.slice(at, at + 1));
});

describe("migration 0038", () => {
  it("marks only active pages with a body, other than source and answer pages, and resets an existing mark", async () => {
    const { results } = await db()
      .prepare(
        "SELECT target_id, reason, taken_at, given_back FROM encyclopedia_pending ORDER BY target_id",
      )
      .all();
    expect(results).toEqual([
      { target_id: "concept", reason: "style", taken_at: null, given_back: 0 },
      { target_id: "topic", reason: "style", taken_at: null, given_back: 0 },
    ]);
  });
});
