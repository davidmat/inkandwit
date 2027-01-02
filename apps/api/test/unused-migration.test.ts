/**
 * Migrations 0097, 0098 and 0102 (decisions 1910 and 1911): the four tables from before December 2026
 * are emptied and then dropped, and the search index's entries get their numbers again after the
 * minutes in which the release before 0093 still wrote them.
 */
import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";

const db = () => env.UNUSED_MIGRATION_DB;
const GONE = [
  "bulletin_entries",
  "concept_page_highlights",
  "concept_page_versions",
  "concept_pages",
];
const T = 1_767_000_000_000;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name.startsWith("0097_"));
  expect(at).toBeGreaterThan(0);
  await applyD1Migrations(db(), migrations.slice(0, at));
  const run = (sql: string) => db().prepare(sql);
  const highlight = (id: string, item: string, deleted: number | null = null) =>
    run(
      `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, start_offset, end_offset, created_at, updated_at, deleted_at)
       VALUES ('${id}', 'u1', '${item}', 'q', '', '', 0, 1, ${T}, ${T}, ${deleted})`,
    );
  const entry = (row: number, kind: string, id: string, title: string, item = "") =>
    run(
      `INSERT INTO search_index (rowid, title, body, user_id, kind, target_id, item_id)
       VALUES (${row}, '${title}', '', 'u1', '${kind}', '${id}', '${item}')`,
    );
  const number = (row: number, kind: string, id: string) =>
    run(
      `INSERT INTO search_entries (entry, user_id, kind, target_id) VALUES (${row}, 'u1', '${kind}', '${id}')`,
    );
  await db().batch([
    run(
      `INSERT INTO invites (id, token_hash, created_at, expires_at) VALUES ('inv', 'hash', ${T}, ${T})`,
    ),
    run(
      `INSERT INTO users (id, name, invite_id, created_at, updated_at) VALUES ('u1', 'Owner', 'inv', ${T}, ${T})`,
    ),
    ...["i1", "i2"].map((id) =>
      run(
        `INSERT INTO items (id, user_id, url, title, type, status, created_at, updated_at, deleted_at)
         VALUES ('${id}', 'u1', 'https://a.example/${id}', '${id}', 'article', 'ready', ${T}, ${T}, ${id === "i2" ? T + 5 : null})`,
      ),
    ),
    highlight("h1", "i1"),
    highlight("with-item", "i2", T + 5),
    highlight("by-itself", "i1", T + 1),

    run(
      `INSERT INTO concept_pages (id, user_id, title, description, body, version, generated_at, created_at, updated_at)
       VALUES ('c1', 'u1', 'Old', '', '', 1, ${T}, ${T}, ${T})`,
    ),
    run(
      `INSERT INTO concept_page_versions (id, user_id, concept_page_id, version, body, created_at) VALUES ('v1', 'u1', 'c1', 1, '', ${T})`,
    ),
    run(
      `INSERT INTO concept_page_highlights (id, user_id, concept_page_id, highlight_id, created_at) VALUES ('m1', 'u1', 'c1', 'h1', ${T})`,
    ),
    run(
      `INSERT INTO bulletin_entries (id, user_id, kind, body, refs, created_at, updated_at) VALUES ('b1', 'u1', 'insight', 'Old', '[]', ${T}, ${T})`,
    ),

    // Numbered, and left alone since.
    entry(1, "highlight", "h1", "kept", "i1"),
    number(1, "highlight", "h1"),
    // Written again by the older release: its first entry went, and the number still names it.
    number(2, "item", "i1"),
    entry(3, "item", "i1", "again", "i1"),
    // And then by the newer one, which did not find that entry.
    entry(4, "item", "i1", "newest", "i1"),
    // Entries whose thing is gone, or was deleted by itself.
    entry(5, "item", "gone", "gone"),
    entry(6, "note", "gone", "gone"),
    entry(7, "page", "gone", "gone"),
    entry(8, "highlight", "by-itself", "gone", "i1"),
    // In Deleted with its item, which a restore brings back.
    entry(9, "highlight", "with-item", "waits", "i2"),
    entry(10, "item", "i2", "waits", "i2"),
  ]);
  const last = migrations.findIndex((m) => m.name.startsWith("0102_"));
  await applyD1Migrations(db(), migrations.slice(at, last + 1));
});

describe("migrations 0097, 0098 and 0102", () => {
  it("drops the tables nothing uses, and nothing that they pointed to", async () => {
    const { results } = await db()
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (SELECT value FROM json_each(?))",
      )
      .bind(JSON.stringify([...GONE, "highlights"]))
      .all();
    expect(results).toEqual([{ name: "highlights" }]);
    expect(await db().prepare("SELECT COUNT(*) AS n FROM highlights").first()).toEqual({ n: 3 });
  });

  it("numbers every entry of the search index, one for each thing that is there", async () => {
    const entries = await db()
      .prepare("SELECT rowid AS entry, kind, target_id, title FROM search_index ORDER BY rowid")
      .all();
    expect(entries.results).toEqual([
      { entry: 1, kind: "highlight", target_id: "h1", title: "kept" },
      { entry: 4, kind: "item", target_id: "i1", title: "newest" },
      { entry: 9, kind: "highlight", target_id: "with-item", title: "waits" },
      { entry: 10, kind: "item", target_id: "i2", title: "waits" },
    ]);
    const numbers = await db()
      .prepare("SELECT entry, item_id FROM search_entries ORDER BY entry")
      .all();
    expect(numbers.results).toEqual([
      { entry: 1, item_id: "i1" },
      { entry: 4, item_id: "i1" },
      { entry: 9, item_id: "i2" },
      { entry: 10, item_id: "i2" },
    ]);
  });
});
