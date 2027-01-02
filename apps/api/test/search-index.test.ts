/**
 * The search index is written by row number (#830, decision 1518): each entry has a row in
 * `search_entries` with its number in the full-text table, and every change finds its rows there.
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  appendToItemIndex,
  indexStatements,
  moveInIndexStatements,
  reindexPageStatements,
  unindexStatements,
} from "../src/search";
import { createUser } from "./helpers";
import { constants, filled, literals, SOURCES } from "./statements";

const db = env.DB;
/** A member's entries as the index holds them, each only while its row says the same. */
const entries = async (userId: string) =>
  (
    await db
      .prepare(
        `SELECT s.kind, s.target_id AS target, s.item_id AS item, s.title, s.body FROM search_entries e
         JOIN search_index s ON s.rowid = e.entry AND s.user_id = e.user_id AND s.kind = e.kind
           AND s.target_id = e.target_id AND s.item_id = e.item_id
         WHERE e.user_id = ? ORDER BY s.kind, s.target_id`,
      )
      .bind(userId)
      .all()
  ).results;
const count = (table: string, userId: string) =>
  db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).bind(userId).first("n");

describe("the search index", () => {
  it("is never read through for a change", () => {
    const through: string[] = [];
    for (const [path, source] of Object.entries(SOURCES)) {
      const named = constants(source);
      for (const literal of literals(source)) {
        const sql = filled(literal.text, named);
        if (!/\b(FROM|UPDATE)\s+search_index\b/.test(sql)) continue;
        if (!/\bMATCH\b|\browid\b|\$\{entriesWhere\(/.test(sql)) through.push(`${path}: ${sql}`);
      }
    }
    expect(through).toEqual([]);
  });

  it("keeps one entry for a thing, and its number beside it", async () => {
    const { id } = await createUser("Indexed");
    await db.batch(indexStatements(db, id, "item", "i1", "i1", "First", "body"));
    await db.batch(indexStatements(db, id, "note", "n1", null, "", "a note"));
    await db.batch(indexStatements(db, id, "item", "i1", "i1", "Second", "body"));
    await appendToItemIndex(db, id, "i1", "and more").run();
    expect(await entries(id)).toEqual([
      { kind: "item", target: "i1", item: "i1", title: "Second", body: "body\n\nand more" },
      { kind: "note", target: "n1", item: "", title: "", body: "a note" },
    ]);
    await db.batch(unindexStatements(db, id, "item", "i1"));
    expect(await count("search_index", id)).toBe(1);
    expect(await count("search_entries", id)).toBe(1);
  });

  it("is not stopped by an entry of the release before, which wrote no number", async () => {
    const { id } = await createUser("Indexed before");
    await db
      .prepare(
        "INSERT INTO search_index (title, body, user_id, kind, target_id, item_id) VALUES ('', 'old', ?, 'note', 'n0', '')",
      )
      .bind(id)
      .run();
    await db.batch(indexStatements(db, id, "note", "n1", null, "", "new"));
    expect(await entries(id)).toMatchObject([{ target: "n1", body: "new" }]);
    expect(await count("search_index", id)).toBe(2);
    await db.prepare("DELETE FROM search_index WHERE user_id = ?").bind(id).run();
  });

  it("leaves another thing's entry alone that was given a number twice", async () => {
    const { id } = await createUser("Numbered twice");
    await db.batch(indexStatements(db, id, "note", "gone", null, "", "gone"));
    // The release before takes an entry out and leaves its number; the next one written gets it.
    await db.prepare("DELETE FROM search_index WHERE user_id = ?").bind(id).run();
    await db
      .prepare(
        `INSERT INTO search_index (rowid, title, body, user_id, kind, target_id, item_id)
         SELECT entry, '', 'live', user_id, 'note', 'live', '' FROM search_entries WHERE user_id = ?`,
      )
      .bind(id)
      .run();
    await db.batch(unindexStatements(db, id, "note", "gone"));
    expect(await count("search_entries", id)).toBe(0);
    expect(
      await db.prepare("SELECT body FROM search_index WHERE user_id = ?").bind(id).first("body"),
    ).toBe("live");
    await db.prepare("DELETE FROM search_index WHERE user_id = ?").bind(id).run();
  });

  it("moves a highlight's entry with it, and drops a page that is not active", async () => {
    const { id } = await createUser("Moved in the index");
    const at = Date.now();
    await db.batch([
      ...["a", "b"].map((n) =>
        db
          .prepare(
            "INSERT INTO items (id, user_id, url, status, created_at, updated_at) VALUES (?, ?, ?, 'ready', ?, ?)",
          )
          .bind(`${id}-${n}`, id, `https://example.com/${id}/${n}`, at, at),
      ),
      db
        .prepare(
          "INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at) VALUES (?, ?, ?, 'q', '', '', ?, ?)",
        )
        .bind(`${id}-h`, id, `${id}-b`, at, at),
      db
        .prepare(
          "INSERT INTO pages (id, user_id, kind, title, summary, body, revision, created_at, updated_at) VALUES (?, ?, 'concept', 'T', 'S', 'B', 1, ?, ?)",
        )
        .bind(`${id}-p`, id, at, at),
      ...indexStatements(db, id, "highlight", `${id}-h`, `${id}-a`, "", "q"),
    ]);
    await db.batch([
      ...moveInIndexStatements(db, id, "highlight", `${id}-h`),
      ...reindexPageStatements(db, id, `${id}-p`),
    ]);
    expect(await entries(id)).toMatchObject([
      { kind: "highlight", item: `${id}-b`, body: "q" },
      { kind: "page", title: "T", body: "S\nB", item: "" },
    ]);
    await db.prepare("UPDATE pages SET deleted_at = 1 WHERE id = ?").bind(`${id}-p`).run();
    await db.batch(reindexPageStatements(db, id, `${id}-p`));
    expect(await count("search_index", id)).toBe(1);
    expect(await count("search_entries", id)).toBe(1);
  });
});
