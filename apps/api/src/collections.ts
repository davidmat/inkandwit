/**
 * Collections: manual, many-to-many groupings of items (docs/product-spec.md): create, rename,
 * mark "not for publication", remove, add and remove items, and browse (decisions 120 and 131).
 *
 * Every query filters on the user, and every write is in a D1 batch with its change-log row.
 */
import type { Collection, CollectionUpdate, Item, ListedCollection } from "@library/schema";
import { CHANGED_ROW, changeRow } from "./changes";
import { ITEM_COLUMNS, type ItemRow, toItem } from "./library";
import { touchStatements } from "./touch";
import { newId, now } from "./util";

/**
 * How far apart two changes of one phone may seem to be in the wrong order: when each was made is
 * told by its age on arrival, so one that took longer on its way looks later than it was. Within
 * this, the order they arrive in counts.
 */
const ON_ITS_WAY_MS = 10_000;

/** What `toCollection` reads. */
export const COLLECTION_COLUMNS = "id, name, not_for_publication, created_at, updated_at";

export interface CollectionRow {
  id: string;
  name: string;
  not_for_publication: number;
  created_at: number;
  updated_at: number;
}

export function toCollection(row: CollectionRow): Collection {
  return {
    id: row.id,
    name: row.name,
    notForPublication: row.not_for_publication === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class Collections {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  /**
   * Most recently used first, then by name. This is the list every save and every tool of the
   * Librarian and the assistants asks for, so it counts nothing.
   */
  async list(): Promise<Collection[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id, name, not_for_publication, created_at, updated_at FROM collections
         WHERE user_id = ? AND deleted_at IS NULL ORDER BY used_at DESC, name COLLATE NOCASE`,
      )
      .bind(this.userId)
      .all<CollectionRow>();
    return results.map(toCollection);
  }

  /**
   * The same list in the same order, each with how many items it holds, for the pages that show
   * the number. An item in Deleted is not counted: the Collection's page does not show it either.
   */
  async listWithCounts(): Promise<ListedCollection[]> {
    const { results } = await this.db
      .prepare(
        `SELECT c.id, c.name, c.not_for_publication, c.created_at, c.updated_at,
           (SELECT COUNT(*) FROM collection_items ci
            JOIN items i ON i.id = ci.item_id AND i.user_id = ci.user_id AND i.deleted_at IS NULL
            WHERE ci.user_id = c.user_id AND ci.collection_id = c.id AND ci.deleted_at IS NULL)
           AS item_count
         FROM collections c
         WHERE c.user_id = ? AND c.deleted_at IS NULL
         ORDER BY c.used_at DESC, c.name COLLATE NOCASE`,
      )
      .bind(this.userId)
      .all<CollectionRow & { item_count: number }>();
    return results.map((row) => ({ ...toCollection(row), itemCount: row.item_count }));
  }

  /**
   * Collections that fit an item, best first, at most three (decision 200). A Collection scores
   * two points for each Topic its items share with the item, one for each of its items from the
   * same site (at most three), and three when a word of its name is in the item's title. Those
   * scoring under two, and those holding the item already, are left out. No model is asked: this
   * runs on every save, before the item is extracted, when only its address and the page's title
   * are known.
   */
  async suggest(itemId: string, pageTitle = ""): Promise<string[]> {
    const item = await this.db
      .prepare("SELECT site, title FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
      .bind(this.userId, itemId)
      .first<{ site: string | null; title: string | null }>();
    if (!item) return [];
    const [collections, bySite, byTopic, member] = await Promise.all([
      this.list(),
      this.db
        .prepare(
          `SELECT ci.collection_id AS id, COUNT(*) AS n FROM collection_items ci
           JOIN items i ON i.id = ci.item_id AND i.deleted_at IS NULL
           WHERE ci.user_id = ? AND ci.deleted_at IS NULL AND i.site = ? AND i.id <> ?
           GROUP BY ci.collection_id`,
        )
        .bind(this.userId, item.site ?? "", itemId)
        .all<{ id: string; n: number }>(),
      this.db
        .prepare(
          `SELECT ci.collection_id AS id, COUNT(DISTINCT t.topic_id) AS n FROM collection_items ci
           JOIN items i ON i.id = ci.item_id AND i.deleted_at IS NULL
           JOIN item_topics t ON t.item_id = ci.item_id AND t.deleted_at IS NULL
           WHERE ci.user_id = ? AND ci.deleted_at IS NULL AND ci.item_id <> ?
             AND t.topic_id IN (SELECT topic_id FROM item_topics WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL)
           GROUP BY ci.collection_id`,
        )
        .bind(this.userId, itemId, this.userId, itemId)
        .all<{ id: string; n: number }>(),
      this.db
        .prepare(
          "SELECT collection_id AS id FROM collection_items WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL",
        )
        .bind(this.userId, itemId)
        .all<{ id: string }>(),
    ]);
    const words = (text: string) =>
      new Set(
        (text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((w) => w.replace(/s$/, "")),
      );
    const title = words(`${item.title ?? ""} ${pageTitle}`);
    const site = new Map(bySite.results.map((r) => [r.id, Math.min(r.n, 3)]));
    const topics = new Map(byTopic.results.map((r) => [r.id, r.n]));
    const already = new Set(member.results.map((r) => r.id));
    return collections
      .filter((c) => !already.has(c.id))
      .map((c, order) => {
        const named = [...words(c.name)].some((w) => title.has(w)) ? 3 : 0;
        return {
          id: c.id,
          order,
          score: 2 * (topics.get(c.id) ?? 0) + (site.get(c.id) ?? 0) + named,
        };
      })
      .filter((c) => c.score >= 2)
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .slice(0, 3)
      .map((c) => c.id);
  }

  /** Creates a Collection, or returns the existing one with the same name (any letter case). */
  async create(name: string): Promise<{ collection: Collection; created: boolean }> {
    const existing = await this.db
      .prepare(
        `SELECT id, name, not_for_publication, created_at, updated_at FROM collections
         WHERE user_id = ? AND name = ? COLLATE NOCASE AND deleted_at IS NULL`,
      )
      .bind(this.userId, name)
      .first<CollectionRow>();
    if (existing) return { collection: toCollection(existing), created: false };
    const { collection, statements } = this.createStatements(name);
    await this.db.batch(statements);
    return { collection, created: true };
  }

  /** The statements that create a Collection, for a caller that batches them with others. */
  createStatements(
    name: string,
    at = now(),
  ): { collection: Collection; statements: D1PreparedStatement[] } {
    const collection: Collection = {
      id: newId(),
      name,
      notForPublication: false,
      createdAt: at,
      updatedAt: at,
    };
    return {
      collection,
      statements: [
        this.db
          .prepare(
            "INSERT INTO collections (id, user_id, name, used_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(collection.id, this.userId, name, at, at, at),
        changeRow(this.db, this.userId, "collection", collection.id, {
          name,
          notForPublication: false,
          createdAt: at,
          updatedAt: at,
        }),
      ],
    };
  }

  /**
   * The statements that put an item in a Collection; the membership's ID is returned with them.
   * `made` is when it was asked for, which for a change made offline is before now: one taken out
   * since then stays out (decision 1581).
   */
  addStatements(
    collectionId: string,
    itemId: string,
    at = now(),
    made = at,
  ): { id: string; statements: D1PreparedStatement[] } {
    const id = newId();
    return {
      id,
      statements: [
        // Only when the item is not in the Collection already: two adds at once make one row,
        // not a constraint failure (#263).
        this.db
          .prepare(
            `INSERT INTO collection_items (id, user_id, collection_id, item_id, created_at, updated_at)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (
               SELECT 1 FROM collection_items WHERE user_id = ?2 AND collection_id = ?3 AND item_id = ?4
                 AND (deleted_at IS NULL OR deleted_at > ?7))`,
          )
          .bind(id, this.userId, collectionId, itemId, made, at, made + ON_ITS_WAY_MS),
        this.db
          .prepare(
            "UPDATE collections SET used_at = ? WHERE user_id = ? AND id = ? AND used_at < ?",
          )
          .bind(made, this.userId, collectionId, made),
        changeRow(
          this.db,
          this.userId,
          "collection_item",
          id,
          { collectionId, itemId, createdAt: made, updatedAt: at },
          "upsert",
          { sql: "EXISTS (SELECT 1 FROM collection_items WHERE id = ?)", bind: [id] },
        ),
        ...touchStatements(this.db, this.userId, itemId, at),
      ],
    };
  }

  /** The IDs of the Collections an item is in. */
  async ofItem(itemId: string): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        `SELECT collection_id FROM collection_items WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL
         ORDER BY created_at`,
      )
      .bind(this.userId, itemId)
      .all<{ collection_id: string }>();
    return results.map((row) => row.collection_id);
  }

  /**
   * Puts an item in exactly these Collections: adds the missing memberships and removes (softly)
   * the others. Returns null when a Collection is not the user's.
   */
  async setForItem(itemId: string, collectionIds: string[]): Promise<string[] | null> {
    const wanted = [...new Set(collectionIds)];
    const owned = await this.list();
    const ownedIds = new Set(owned.map((collection) => collection.id));
    if (wanted.some((id) => !ownedIds.has(id))) return null;

    const { results: current } = await this.db
      .prepare(
        "SELECT id, collection_id FROM collection_items WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL",
      )
      .bind(this.userId, itemId)
      .all<{ id: string; collection_id: string }>();
    const have = new Set(current.map((row) => row.collection_id));
    const at = now();
    const statements: D1PreparedStatement[] = [];
    for (const collectionId of wanted.filter((id) => !have.has(id)))
      statements.push(...this.addStatements(collectionId, itemId, at).statements);
    for (const row of current.filter((row) => !wanted.includes(row.collection_id)))
      statements.push(
        this.db
          .prepare(
            "UPDATE collection_items SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
          )
          .bind(at, at, this.userId, row.id),
        // Only when this call removed it (#263): one another call removed first keeps its own.
        changeRow(this.db, this.userId, "collection_item", row.id, {}, "delete", CHANGED_ROW),
      );
    if (statements.length) await this.db.batch(statements);
    return wanted;
  }

  async get(id: string): Promise<Collection | null> {
    const row = await this.db
      .prepare(
        `SELECT id, name, not_for_publication, created_at, updated_at FROM collections
         WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<CollectionRow>();
    return row ? toCollection(row) : null;
  }

  /**
   * Renames a Collection or sets its "not for publication" flag. "missing" if there is no such
   * Collection, "taken" if another one already has the name. Each of the two is compared with when
   * it was last set, so one made offline and sent late does not undo a later one (decision 1581).
   */
  async update(
    id: string,
    update: CollectionUpdate,
    made = now(),
  ): Promise<Collection | "missing" | "taken"> {
    const collection = await this.get(id);
    if (!collection) return "missing";
    const at = now();
    const set = (column: "name" | "not_for_publication", value: unknown, field: object) => [
      this.db
        .prepare(
          `UPDATE collections SET ${column} = ?1, ${column}_set_at = ?2, updated_at = ?3
           WHERE user_id = ?4 AND id = ?5 AND deleted_at IS NULL AND COALESCE(${column}_set_at, 0) <= ?6`,
        )
        .bind(value, made, at, this.userId, id, made + ON_ITS_WAY_MS),
      changeRow(
        this.db,
        this.userId,
        "collection",
        id,
        { ...field, updatedAt: at },
        "upsert",
        CHANGED_ROW,
      ),
    ];
    const statements: D1PreparedStatement[] = [];
    const { name, notForPublication } = update;
    if (name !== undefined) {
      const other = await this.db
        .prepare(
          "SELECT id FROM collections WHERE user_id = ? AND name = ? COLLATE NOCASE AND id <> ? AND deleted_at IS NULL",
        )
        .bind(this.userId, name, id)
        .first();
      if (other) return "taken";
      statements.push(...set("name", name, { name }));
    }
    if (notForPublication !== undefined)
      statements.push(
        ...set("not_for_publication", notForPublication ? 1 : 0, { notForPublication }),
      );
    if (statements.length) await this.db.batch(statements);
    return (await this.get(id)) ?? "missing";
  }

  /** Removes a Collection (softly) and its memberships. Its items stay in the library. */
  async remove(id: string): Promise<boolean> {
    if (!(await this.get(id))) return false;
    const at = now();
    const members = "user_id = ? AND collection_id = ? AND deleted_at IS NULL";
    await this.db.batch([
      this.db
        .prepare(
          "UPDATE collections SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?",
        )
        .bind(at, at, this.userId, id),
      changeRow(this.db, this.userId, "collection", id, {}, "delete"),
      // As many statements whatever its size (#827). The change rows first: they select the rows
      // before these are marked.
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT user_id, 'collection_item', id, 'delete', '{}', ? FROM collection_items WHERE ${members}`,
        )
        .bind(at, this.userId, id),
      this.db
        .prepare(`UPDATE collection_items SET deleted_at = ?, updated_at = ? WHERE ${members}`)
        .bind(at, at, this.userId, id),
    ]);
    return true;
  }

  /**
   * Brings back a Collection that was removed, with the memberships that went with it: those of
   * the same moment, and not one taken out before (#876). "missing" when there is no removed
   * Collection of that id, "taken" when another one has its name by now. Every statement holds
   * only while the Collection is still removed as it was read, so two presses restore it once.
   */
  async restore(id: string): Promise<Collection | "missing" | "taken"> {
    const row = await this.db
      .prepare(
        `SELECT id, name, not_for_publication, created_at, updated_at, deleted_at FROM collections
         WHERE user_id = ? AND id = ? AND deleted_at IS NOT NULL`,
      )
      .bind(this.userId, id)
      .first<CollectionRow & { deleted_at: number }>();
    if (!row) return "missing";
    const named = await this.db
      .prepare(
        "SELECT id FROM collections WHERE user_id = ? AND name = ? COLLATE NOCASE AND deleted_at IS NULL",
      )
      .bind(this.userId, row.name)
      .first();
    if (named) return "taken";
    const at = now();
    const back: Collection = { ...toCollection(row), updatedAt: at };
    const removed =
      "EXISTS (SELECT 1 FROM collections WHERE user_id = ?1 AND id = ?2 AND deleted_at = ?3)";
    const results = await this.db.batch([
      // The change rows first: they choose the rows by the time they were removed at.
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT ?1, 'collection_item', id, 'upsert', json_object(
             'collectionId', collection_id, 'itemId', item_id, 'createdAt', created_at, 'updatedAt', ?4), ?4
           FROM collection_items WHERE user_id = ?1 AND collection_id = ?2 AND deleted_at = ?3 AND ${removed}`,
        )
        .bind(this.userId, id, row.deleted_at, at),
      this.db
        .prepare(
          `UPDATE collection_items SET deleted_at = NULL, updated_at = ?4
           WHERE user_id = ?1 AND collection_id = ?2 AND deleted_at = ?3 AND ${removed}`,
        )
        .bind(this.userId, id, row.deleted_at, at),
      this.db
        .prepare(
          `UPDATE collections SET deleted_at = NULL, updated_at = ?4
           WHERE user_id = ?1 AND id = ?2 AND deleted_at = ?3`,
        )
        .bind(this.userId, id, row.deleted_at, at),
      changeRow(
        this.db,
        this.userId,
        "collection",
        id,
        {
          name: back.name,
          notForPublication: back.notForPublication,
          createdAt: back.createdAt,
          updatedAt: at,
        },
        "upsert",
        CHANGED_ROW,
      ),
    ]);
    return results[2]?.meta.changes ? back : "missing";
  }

  /** The items in a Collection, most recently added first. */
  async items(id: string): Promise<Item[]> {
    const columns = ITEM_COLUMNS.split(", ")
      .map((c) => `i.${c}`)
      .join(", ");
    const { results } = await this.db
      .prepare(
        `SELECT ${columns} FROM collection_items ci JOIN items i ON i.id = ci.item_id
         WHERE ci.user_id = ? AND ci.collection_id = ? AND ci.deleted_at IS NULL AND i.deleted_at IS NULL
         ORDER BY ci.created_at DESC, i.id`,
      )
      .bind(this.userId, id)
      .all<ItemRow>();
    return results.map(toItem);
  }

  /**
   * Adds an item to a Collection; adding it again changes nothing. Only this membership is
   * written, so adds to two Collections at once both stay (#263). One that is in it already is
   * named in the change log once more: a phone that took it out and put it back hears that it is.
   */
  async addItem(id: string, itemId: string, made?: number): Promise<void> {
    if (!(await this.get(id))) return;
    const there = await this.filed(id, itemId);
    if (there) return this.sayAgain(id, itemId, there);
    await this.db.batch(this.addStatements(id, itemId, now(), made).statements);
  }

  /**
   * Takes an item out of a Collection, touching no other membership. False if it was not in it.
   * One that was put in after this was asked for stays in (decision 1581), and is named in the
   * change log once more, so that the phone that took it out shows it again.
   */
  async removeItem(id: string, itemId: string, made = now()): Promise<boolean> {
    const row = await this.filed(id, itemId);
    if (!row) return false;
    if (row.created_at > made + ON_ITS_WAY_MS) {
      await this.sayAgain(id, itemId, row);
      return true;
    }
    const at = now();
    await this.db.batch([
      this.db
        .prepare(
          "UPDATE collection_items SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
        )
        .bind(at, at, this.userId, row.id),
      changeRow(this.db, this.userId, "collection_item", row.id, {}, "delete", CHANGED_ROW),
    ]);
    return true;
  }

  /** The membership of an item that is in a Collection. */
  private filed(id: string, itemId: string): Promise<{ id: string; created_at: number } | null> {
    return this.db
      .prepare(
        "SELECT id, created_at FROM collection_items WHERE user_id = ? AND collection_id = ? AND item_id = ? AND deleted_at IS NULL",
      )
      .bind(this.userId, id, itemId)
      .first();
  }

  private async sayAgain(id: string, itemId: string, there: { id: string; created_at: number }) {
    const fields = { collectionId: id, itemId, createdAt: there.created_at };
    await changeRow(this.db, this.userId, "collection_item", there.id, fields).run();
  }
}
