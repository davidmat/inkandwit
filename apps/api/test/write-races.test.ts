/**
 * Writes that check, then act, in separate calls (#263): each holds only while what it read
 * still stands, so two at once neither lose nor repeat a change.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { Activities } from "../src/activity";
import { fadeCards, reportChanges } from "../src/cards";
import { Collections } from "../src/collections";
import { Deletion } from "../src/deletion";
import { restoreItem } from "../src/encyclopedia/items";
import { OwnerMemories } from "../src/memories";
import { now } from "../src/util";
import { call, createUser, resetModels, testEnv, vectors } from "./helpers";
import { article, clearQueue, saveAndProcess } from "./intelligence";

beforeEach(() => {
  resetModels();
  clearQueue();
});

/**
 * The database, running `before` once just ahead of the first batch, or of the first statement
 * run by itself that matches `at`.
 */
function racing(before: () => Promise<unknown>, at?: RegExp): D1Database {
  let ran = false;
  return new Proxy(env.DB, {
    get(target, key) {
      if (at && key === "prepare")
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!at.test(sql)) return statement;
          return {
            bind: (...values: unknown[]) => ({
              run: async () => {
                if (!ran) {
                  ran = true;
                  await before();
                }
                return statement.bind(...values).run();
              },
            }),
          };
        };
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          if (!ran) {
            ran = true;
            await before();
          }
          return target.batch(statements);
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** A database whose batches all fail, as when D1 is briefly unavailable. */
function failingBatches(db: D1Database): D1Database {
  return new Proxy(db, {
    get(target, key) {
      if (key === "batch")
        return async () => {
          throw new Error("D1 is unavailable");
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function savedItem(cookie: string, name: string) {
  return saveAndProcess(
    cookie,
    `https://example.com/${name}`,
    article(name, [`A paragraph about ${name}, long enough to be kept as the item's text.`]),
  );
}

describe("writes at the same time", () => {
  it("answers a restore that another one came before, and not a fault, as not deleted", async () => {
    const { id, cookie } = await createUser();
    const itemId = await savedItem(cookie, "restored-twice");
    await call(`/items/${itemId}`, { method: "DELETE", cookie });
    const db = racing(() => restoreItem(env.DB, id, itemId));
    expect(await restoreItem(db, id, itemId)).toBe("not deleted");
  });

  it("does not purge an item restored between the check and the purge", async () => {
    const { id: user, cookie } = await createUser();
    const itemId = await savedItem(cookie, "restored-meanwhile");
    await call(`/items/${itemId}`, { method: "DELETE", cookie });
    const files = () => env.SNAPSHOTS.list({ prefix: `snapshots/${user}/${itemId}/` });
    const before = (await files()).objects.length;
    expect(before).toBeGreaterThan(0);
    const purge = new Deletion(
      racing(() => new Deletion(env.DB, user).restore(itemId), /SET purging_at/),
      user,
    ).purge(testEnv, itemId);
    expect(await purge).toBe("not deleted");
    // Its files and its vector are still there.
    expect((await files()).objects).toHaveLength(before);
    expect([...vectors.vectors.keys()].some((key) => key.endsWith(`|item:${itemId}`))).toBe(true);
    const row = await env.DB.prepare("SELECT deleted_at FROM items WHERE id = ?")
      .bind(itemId)
      .first<{ deleted_at: number | null }>();
    expect(row).toEqual({ deleted_at: null });

    // Once it is on its way out it is the restore that comes too late (decision 1516).
    await call(`/items/${itemId}`, { method: "DELETE", cookie });
    let restored: unknown;
    const second = new Deletion(
      racing(async () => {
        restored = await new Deletion(env.DB, user).restore(itemId);
      }),
      user,
    ).purge(testEnv, itemId);
    expect(await second).toBe("done");
    expect(restored).toBe("missing");
  });

  it("applies an undo once when two arrive together", async () => {
    const { id: user } = await createUser();
    const collections = new Collections(env.DB, user);
    const { collection } = await collections.create("Once");
    const activities = new Activities(env.DB, user);
    const recorded = activities.record({
      action: "rename_collection",
      targetType: "collection",
      targetId: collection.id,
      summary: "Renamed a Collection",
      reason: "test",
      undo: [{ op: "set", table: "collections", id: collection.id, values: { name: "Before" } }],
    });
    await env.DB.batch(recorded.statements);
    const both = await Promise.all([activities.undo(recorded.id), activities.undo(recorded.id)]);
    expect(both.filter((r) => r === "already")).toHaveLength(1);
    const changes = await env.DB.prepare(
      "SELECT count(*) AS n FROM changes WHERE user_id = ? AND entity = 'activity' AND entity_id = ? AND json_extract(fields, '$.undoneAt') IS NOT NULL",
    )
      .bind(user, recorded.id)
      .first<{ n: number }>();
    expect(changes?.n).toBe(1);
  });

  it("moves an agent's item to Deleted once when two undos arrive together, and gives the claim back when deleting fails (#261)", async () => {
    const { id: user, cookie } = await createUser();
    const itemId = await savedItem(cookie, "undo-twice");
    const activities = new Activities(env.DB, user);
    const recorded = activities.record({
      action: "save_item",
      targetType: "item",
      targetId: itemId,
      summary: "Saved an item",
      reason: "test",
      undo: [{ op: "remove", table: "items", id: itemId }],
    });
    await env.DB.batch(recorded.statements);
    const both = await Promise.all([activities.undo(recorded.id), activities.undo(recorded.id)]);
    expect(both.filter((r) => r === "already")).toHaveLength(1);
    const item = await env.DB.prepare("SELECT deleted_at FROM items WHERE id = ?")
      .bind(itemId)
      .first<{ deleted_at: number | null }>();
    expect(item?.deleted_at).not.toBeNull();

    // Deleting fails after the claim: the action can be undone again.
    const other = await savedItem(cookie, "undo-fails");
    const failing = activities.record({
      action: "save_item",
      targetType: "item",
      targetId: other,
      summary: "Saved an item",
      reason: "test",
      undo: [{ op: "remove", table: "items", id: other }],
    });
    await env.DB.batch(failing.statements);
    const broken = new Activities(failingBatches(env.DB), user);
    await expect(broken.undo(failing.id)).rejects.toThrow();
    const row = await env.DB.prepare("SELECT undone_at FROM activities WHERE id = ?")
      .bind(failing.id)
      .first<{ undone_at: number | null }>();
    expect(row?.undone_at).toBeNull();
  });

  it("keeps both Collections when an item is added to two at once", async () => {
    const { id: user, cookie } = await createUser();
    const itemId = await savedItem(cookie, "two-collections");
    const collections = new Collections(env.DB, user);
    const a = (await collections.create("A")).collection.id;
    const b = (await collections.create("B")).collection.id;
    await Promise.all([collections.addItem(a, itemId), collections.addItem(b, itemId)]);
    await Promise.all([collections.addItem(a, itemId), collections.addItem(a, itemId)]);
    expect((await collections.ofItem(itemId)).sort()).toEqual([a, b].sort());
    await collections.removeItem(a, itemId);
    expect(await collections.ofItem(itemId)).toEqual([b]);
  });

  it("does not fade a card acted on in the meantime", async () => {
    const { id: user } = await createUser();
    const at = now();
    const cardId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO cards (id, user_id, kind, body, data, state, fades_at, created_at, updated_at)
       VALUES (?, ?, 'recommendation', 'Read this', '{}', 'new', ?, ?, ?)`,
    )
      .bind(cardId, user, at - 1, at - 10, at - 10)
      .run();
    const act = () =>
      env.DB.prepare("UPDATE cards SET state = 'acted' WHERE id = ?").bind(cardId).run();
    await fadeCards(racing(act), at, user);
    const card = await env.DB.prepare("SELECT state FROM cards WHERE id = ?")
      .bind(cardId)
      .first<{ state: string }>();
    expect(card?.state).toBe("acted");
  });

  it("does not withdraw an Acquisition whose card was acted on in the meantime", async () => {
    const { id: user } = await createUser();
    const at = now();
    const acquisitionId = crypto.randomUUID();
    const cardId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO acquisitions (id, user_id, url, reason, origin, state, created_at, updated_at)
         VALUES (?, ?, 'https://example.com/acquired-meanwhile', 'Worth reading', 'web_search', 'pending', ?, ?)`,
      ).bind(acquisitionId, user, at - 10, at - 10),
      env.DB.prepare(
        `INSERT INTO cards (id, user_id, kind, body, data, state, subject_type, subject_id, fades_at, created_at, updated_at)
         VALUES (?, ?, 'acquisition', 'Read this', '{}', 'new', 'acquisition', ?, ?, ?, ?)`,
      ).bind(cardId, user, acquisitionId, at - 1, at - 10, at - 10),
    ]);
    const act = () =>
      env.DB.prepare("UPDATE cards SET state = 'acted' WHERE id = ?").bind(cardId).run();
    await fadeCards(racing(act), at, user);
    const acquisition = await env.DB.prepare("SELECT state FROM acquisitions WHERE id = ?")
      .bind(acquisitionId)
      .first<{ state: string }>();
    expect(acquisition?.state).toBe("pending");
  });

  it("reports the day's changes on one card when two reports race", async () => {
    const { id: user } = await createUser();
    const activities = new Activities(env.DB, user);
    const recorded = activities.record({
      action: "set_tags",
      targetType: "item",
      targetId: "x",
      summary: "Tagged something",
      reason: "test",
      undo: [],
    });
    await env.DB.batch(recorded.statements);
    const both = await Promise.all([reportChanges(env.DB, user), reportChanges(env.DB, user)]);
    expect(new Set(both.filter(Boolean)).size).toBe(1);
    const cards = await env.DB.prepare(
      "SELECT data FROM cards WHERE user_id = ? AND kind = 'changes'",
    )
      .bind(user)
      .all<{ data: string }>();
    expect(cards.results).toHaveLength(1);
    expect((JSON.parse(cards.results[0]?.data ?? "{}") as { lines: unknown[] }).lines).toHaveLength(
      1,
    );
  });

  it("keeps another report's lines when the day's card already exists", async () => {
    const { id: user } = await createUser();
    const activities = new Activities(env.DB, user);
    const record = async (summary: string) => {
      const recorded = activities.record({
        action: "set_tags",
        targetType: "item",
        targetId: summary,
        summary,
        reason: "test",
        undo: [],
      });
      await env.DB.batch(recorded.statements);
    };
    await record("First");
    await reportChanges(env.DB, user);
    await record("Second");
    // Another report runs between this one's reading the card and writing it.
    const db = racing(async () => {
      await record("Third");
      await reportChanges(env.DB, user);
    });
    await reportChanges(db, user);
    const card = await env.DB.prepare(
      "SELECT id, data FROM cards WHERE user_id = ? AND kind = 'changes'",
    )
      .bind(user)
      .first<{ id: string; data: string }>();
    const lines = (JSON.parse(card?.data ?? "{}") as { lines: { summary: string }[] }).lines;
    expect(lines.map((l) => l.summary).sort()).toEqual(["First", "Second", "Third"]);
    const unreported = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM activities WHERE user_id = ? AND card_id IS NULL",
    )
      .bind(user)
      .first<{ n: number }>();
    expect(unreported?.n).toBe(0);
  });

  it("logs one removal when setting an item's Collections races a removal", async () => {
    const { id: user, cookie } = await createUser();
    const itemId = await savedItem(cookie, "set-race");
    const collections = new Collections(env.DB, user);
    const a = (await collections.create("A")).collection.id;
    const b = (await collections.create("B")).collection.id;
    await collections.addItem(a, itemId);
    await collections.addItem(b, itemId);
    const db = racing(() => collections.removeItem(b, itemId));
    await new Collections(db, user).setForItem(itemId, [a]);
    expect(await collections.ofItem(itemId)).toEqual([a]);
    const removals = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM changes WHERE user_id = ? AND entity = 'collection_item' AND op = 'delete'
       AND entity_id IN (SELECT id FROM collection_items WHERE item_id = ? AND collection_id = ?)`,
    )
      .bind(user, itemId, b)
      .first<{ n: number }>();
    expect(removals?.n).toBe(1);
  });

  it("brings back no words of a forgotten memory when its activity is undone", async () => {
    const { id: user } = await createUser();
    const store = new OwnerMemories(env.DB, user);
    const memory = await store.add({ kind: "fact", body: "The owner lives in Bruges." });
    const activities = new Activities(env.DB, user);
    const recorded = activities.record({
      action: "remember_about_owner",
      targetType: "memory",
      targetId: memory.id,
      summary: "Corrected a memory",
      reason: "test",
      undo: [
        {
          op: "set",
          table: "owner_memories",
          id: memory.id,
          values: { body: "The owner lives in Ghent." },
        },
      ],
    });
    await env.DB.batch(recorded.statements);
    await store.remove(memory.id);
    await activities.undo(recorded.id);
    const row = await env.DB.prepare("SELECT body FROM owner_memories WHERE id = ?")
      .bind(memory.id)
      .first<{ body: string }>();
    expect(row?.body).toBe("");
  });
});
