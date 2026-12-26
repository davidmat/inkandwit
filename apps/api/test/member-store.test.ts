import { env } from "cloudflare:test";
import { SaveResponse } from "@library/schema";
import { describe, expect, it } from "vitest";
import { ARTICLE, call, createUser, drainQueue, noFetch, queued } from "./helpers";
import { inStore } from "./store";

/**
 * The trial of decision 998 (#552): a member's store answers the library's statements as D1 does.
 * Each statement here is put to both, so a difference between them fails with the two answers.
 */

// Under `STORE=1` every file already runs inside one store, and one object cannot open another.
describe.skipIf(Boolean(env.STORE))("a member's store, spoken to as D1", () => {
  /** What a statement's answer says besides its timing and size. */
  const told = (result: D1Result<unknown>) => ({
    results: result.results,
    changes: result.meta.changes,
    lastRowId: result.meta.last_row_id,
    changed: result.meta.changed_db,
  });

  const both = async (name: string, during: (db: D1Database) => Promise<unknown>) => {
    let inStoreAnswer: unknown;
    await inStore(name, async (store) => {
      inStoreAnswer = await during(store);
    });
    return { d1: await during(env.DB), store: inStoreAnswer };
  };

  it("counts what a statement changed, and gives the row it made", async () => {
    const { d1, store } = await both("changes", async (db) => {
      await db.exec("DROP TABLE IF EXISTS store_trial");
      await db.exec(
        "CREATE TABLE store_trial (id INTEGER PRIMARY KEY, word TEXT UNIQUE, n INTEGER)",
      );
      const answers = [
        await db
          .prepare("INSERT INTO store_trial (word, n) VALUES (?, ?), (?, ?)")
          .bind("a", 1, "b", 2)
          .run(),
        // Nothing written: the count of the statement before must not be given again.
        await db
          .prepare("INSERT OR IGNORE INTO store_trial (word, n) VALUES (?, ?)")
          .bind("a", 9)
          .run(),
        await db.prepare("UPDATE store_trial SET n = n + 1 WHERE n > ?").bind(100).run(),
        await db.prepare("UPDATE store_trial SET n = n + 1").run(),
        await db.prepare("SELECT word, n FROM store_trial ORDER BY word").all(),
        await db.prepare("DELETE FROM store_trial WHERE word = ? RETURNING n").bind("a").all(),
      ].map(told);
      const first = [
        await db.prepare("SELECT word, n FROM store_trial").first(),
        await db.prepare("SELECT word, n FROM store_trial").first("n"),
        await db.prepare("SELECT word FROM store_trial WHERE n = ?").bind(-1).first(),
        await db.prepare("SELECT word, n FROM store_trial").raw(),
        await db.prepare("SELECT word, n FROM store_trial").raw({ columnNames: true }),
      ];
      await db.exec("DROP TABLE store_trial");
      return { answers, first };
    });
    expect(store).toEqual(d1);
    expect((store as { answers: { changes: number }[] }).answers.map((a) => a.changes)).toEqual([
      2, 0, 0, 2, 0, 1,
    ]);
  });

  it("makes a batch whole or not at all", async () => {
    const { d1, store } = await both("batch", async (db) => {
      await db.exec("DROP TABLE IF EXISTS store_trial");
      await db.exec("CREATE TABLE store_trial (id INTEGER PRIMARY KEY, word TEXT UNIQUE)");
      const insert = (word: string) =>
        db.prepare("INSERT INTO store_trial (word) VALUES (?)").bind(word);
      const done = (await db.batch([insert("a"), insert("b")])).map(told);
      let refused = "";
      try {
        await db.batch([insert("c"), insert("a"), insert("d")]);
      } catch (error) {
        refused = String(error).includes("UNIQUE constraint failed") ? "unique" : String(error);
      }
      const kept = await db.prepare("SELECT word FROM store_trial ORDER BY word").all();
      await db.exec("DROP TABLE store_trial");
      return { done, refused, kept: kept.results };
    });
    expect(store).toEqual(d1);
    expect(store).toMatchObject({ refused: "unique", kept: [{ word: "a" }, { word: "b" }] });
  });

  it("binds and reads the kinds of value the library keeps", async () => {
    const { d1, store } = await both("values", async (db) => {
      await db.exec("DROP TABLE IF EXISTS store_trial");
      await db.exec(
        "CREATE TABLE store_trial (id INTEGER PRIMARY KEY, flag INTEGER, bytes BLOB, t TEXT, r REAL)",
      );
      await db
        .prepare("INSERT INTO store_trial (flag, bytes, t, r) VALUES (?, ?, ?, ?)")
        .bind(true, new Uint8Array([1, 2, 255]), null, 0.5)
        .run();
      const row = await db.prepare("SELECT flag, bytes, t, r FROM store_trial").first();
      let missing = "taken";
      try {
        await db.prepare("SELECT ? AS v").bind(undefined).first();
      } catch {
        missing = "refused";
      }
      await db.exec("DROP TABLE store_trial");
      return { row, missing };
    });
    expect(store).toEqual(d1);
    expect(store).toEqual({
      row: { flag: 1, bytes: [1, 2, 255], t: null, r: 0.5 },
      missing: "refused",
    });
  });

  it("holds the library's own tables, and a save is found by search there", async () => {
    await inStore("library", async (db) => {
      // A store applies every migration D1 has when it wakes (decision 1005), the search index's
      // virtual tables and triggers among them.
      const tables = await db
        .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'")
        .first<number>("n");
      expect(tables).toBeGreaterThan(50);

      const { cookie } = await createUser();
      queued.length = 0;
      const saved = await call("/items", {
        method: "POST",
        cookie,
        body: JSON.stringify({ url: "https://example.com/in-a-store", html: ARTICLE }),
      });
      expect(saved.status).toBe(202);
      const { id } = SaveResponse.parse(await saved.json());
      await drainQueue(noFetch);

      const found = await call("/search?q=saving", { cookie });
      expect(found.status).toBe(200);
      const { results } = (await found.json()) as { results: { id: string }[] };
      expect(results.map((result) => result.id)).toContain(id);

      // The rows are in the store, and D1 was told nothing.
      expect(await db.prepare("SELECT id FROM items WHERE id = ?").bind(id).first("id")).toBe(id);
    });
    // Outside the store the tests' own database is back.
    expect(await env.DB.prepare("SELECT count(*) AS n FROM users").first("n")).toBeTypeOf("number");
  });
});
