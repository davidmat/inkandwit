/**
 * What the Librarian can do to one user's library (docs/product-spec.md, "The Librarian"). Every
 * method that changes the library writes its activity record, with the reason and the steps that
 * undo it, in the same transaction as the change. Nothing here deletes a row: removing means
 * setting `deleted_at`, which undo clears again (decision 35).
 */

import { normaliseTag } from "@library/ai";
import { contentText, reanchor, timeAt } from "@library/reader/text";
import type {
  AcquisitionOrigin,
  ActivityOrigin,
  ActivityRole,
  CardRef,
  InterestKind,
  Shelf,
} from "@library/schema";
import { Activities, type UndoStep } from "./activity";
import { Cards, RECOMMENDATIONS_PER_DAY, recommendationsOn } from "./cards";
import { changeRow } from "./changes";
import type { SetBy } from "./filing";
import { Highlights } from "./highlights";
import { Library } from "./library";
import { Members } from "./membership";
import { unindexStatement } from "./search";
import { anchorRefs } from "./specific";
import { newId, now } from "./util";

export type ActionResult = { ok: true; activityId: string; summary: string } | { error: string };

interface ItemState {
  id: string;
  title: string | null;
  url: string;
  shelf: Shelf;
  shelf_changed_at: number;
  shelf_changed_by: string;
  resurfaced_at: number | null;
}

/** How an item is named in activity summaries and the Bulletin. */
export function itemLabel(item: { title: string | null; url: string }): string {
  return item.title?.trim() || item.url;
}

export class LibrarianActions {
  private readonly activities: Activities;

  constructor(
    private readonly db: D1Database,
    readonly userId: string,
    /** The agent run the actions belong to, when there is one. */
    private readonly runId: string | null = null,
    /** Who acts, when it is not the Librarian: an external assistant over MCP (decision 172). */
    private readonly actor: { role: ActivityRole; origin: ActivityOrigin | null } = {
      role: "librarian",
      origin: null,
    },
  ) {
    this.activities = new Activities(db, userId);
  }

  private item(id: string): Promise<ItemState | null> {
    return this.db
      .prepare(
        "SELECT id, title, url, shelf, shelf_changed_at, shelf_changed_by, resurfaced_at FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
      )
      .bind(this.userId, id)
      .first<ItemState>();
  }

  private itemChange(itemId: string, fields: Record<string, unknown>, at: number) {
    return changeRow(this.db, this.userId, "item", itemId, { ...fields, updatedAt: at });
  }

  private async commit(
    statements: D1PreparedStatement[],
    draft: Omit<Parameters<Activities["record"]>[0], "runId">,
    at: number,
  ): Promise<ActionResult> {
    const { id, statements: log } = this.activities.record(
      { role: this.actor.role, origin: this.actor.origin, ...draft, runId: this.runId },
      at,
    );
    await this.db.batch([...statements, ...log]);
    return { ok: true, activityId: id, summary: draft.summary };
  }

  /**
   * Ages a Reading item the owner has not touched for 30 days into the Archive (decision 207): kept
   * and searchable, a weak "not now". The only shelf move the Librarian makes on its own.
   */
  async ageToStacks(itemId: string, reason: string, at = now()): Promise<ActionResult> {
    const item = await this.item(itemId);
    if (!item) return { error: "no such item" };
    if (item.shelf !== "reading") return { error: "only Reading items age into the Archive" };
    return this.commit(
      [
        ...new Library(this.db, this.userId).shelfStatements(itemId, "stacks", "librarian", at),
        this.event("aged", itemId, at),
      ],
      {
        action: "move_to_stacks",
        targetType: "item",
        targetId: itemId,
        summary: `Moved “${itemLabel(item)}” to the Archive`,
        reason,
        undo: [
          {
            op: "set",
            table: "items",
            id: itemId,
            values: {
              shelf: item.shelf,
              shelf_changed_at: item.shelf_changed_at,
              shelf_changed_by: item.shelf_changed_by,
              resurfaced_at: item.resurfaced_at,
            },
          },
        ],
      },
      at,
    );
  }

  /**
   * Brings an archived item back to Up next, because the owner finished or highlighted something
   * closely related (decision 207). It stays in the Archive until the owner opens it.
   */
  async resurface(
    itemId: string,
    reason: string,
    at = now(),
    because: CardRef[] = [],
  ): Promise<ActionResult> {
    const item = await this.item(itemId);
    if (!item) return { error: "no such item" };
    if (item.shelf !== "stacks") return { error: "only archived items are resurfaced" };
    if (item.resurfaced_at !== null) return { error: "the item is already resurfaced" };
    const statements = [
      this.db
        .prepare("UPDATE items SET resurfaced_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, at, this.userId, itemId),
      this.itemChange(itemId, { resurfaced: true }, at),
    ];
    const undo: UndoStep[] = [
      { op: "set", table: "items", id: itemId, values: { resurfaced_at: null } },
    ];
    // An item in the Archive that suddenly matters again is what a recommendation card is for
    // (decision 229); a few a day at most, so the board never becomes a reading list.
    if ((await recommendationsOn(this.db, this.userId, at)) < RECOMMENDATIONS_PER_DAY) {
      const card = new Cards(this.db, this.userId).postStatements(
        {
          kind: "recommendation",
          body: `“${itemLabel(item)}” is worth a second look. ${reason}`,
          refs: [{ type: "item", id: itemId }, ...because],
          data: { itemId },
          subject: { type: "item", id: itemId },
          runId: this.runId,
        },
        at,
      );
      statements.push(...card.statements);
      undo.push({ op: "set", table: "cards", id: card.id, values: { state: "dismissed" } });
    }
    return this.commit(
      statements,
      {
        action: "resurface",
        targetType: "item",
        targetId: itemId,
        summary: `Brought “${itemLabel(item)}” back to Up next`,
        reason,
        undo,
      },
      at,
    );
  }

  private event(kind: string, itemId: string, at: number): D1PreparedStatement {
    return this.db
      .prepare(
        "INSERT INTO events (id, user_id, kind, target_type, target_id, data, created_at) VALUES (?, ?, ?, 'item', ?, NULL, ?)",
      )
      .bind(newId(), this.userId, kind, itemId, at);
  }

  /**
   * Merges a duplicate into the item it duplicates (decision 201): the duplicate's highlights,
   * notes and Collections move over and the duplicate is removed (soft-deleted, so undo brings it
   * back). Refused when a highlight cannot be found in the kept item's content, so nothing the
   * owner marked is lost, and for PDFs, whose highlights are drawn on pages.
   */
  async mergeItems(
    fromId: string,
    intoId: string,
    reason: string,
    at = now(),
  ): Promise<ActionResult> {
    // A page that cites the merged item and is revised meanwhile fails the batch: read again.
    const { retryOnPageChange } = await import("./encyclopedia/actions");
    return retryOnPageChange(() => this.mergeItemsOnce(fromId, intoId, reason, at));
  }

  private async mergeItemsOnce(
    fromId: string,
    intoId: string,
    reason: string,
    at: number,
  ): Promise<ActionResult> {
    if (fromId === intoId) return { error: "an item cannot be merged into itself" };
    const [from, into] = await Promise.all([this.item(fromId), this.item(intoId)]);
    if (!from || !into) return { error: "no such item" };
    const types = await this.db
      .prepare("SELECT id, type, progress FROM items WHERE user_id = ? AND id IN (?, ?)")
      .bind(this.userId, fromId, intoId)
      .all<{ id: string; type: string; progress: string }>();
    if (types.results.some((r) => r.type === "pdf"))
      return { error: "PDFs are not merged: their highlights are drawn on the pages" };
    const library = new Library(this.db, this.userId);
    const highlights = new Highlights(this.db, this.userId);
    const content = await library.getContent(intoId);
    const moving = await highlights.list(fromId);
    if (moving.length && !content)
      return { error: "the kept item has no content yet, so highlights cannot move to it" };
    const text = content ? contentText(content.blocks) : "";
    const statements: D1PreparedStatement[] = [];
    const undo: UndoStep[] = [];
    for (const highlight of moving) {
      const moved = reanchor(text, highlight);
      if (!moved.position)
        return { error: `the highlight “${highlight.quote.slice(0, 60)}” is not in the kept item` };
      const time = content ? timeAt(content.blocks, moved.position) : null;
      statements.push(
        this.db
          .prepare(
            `UPDATE highlights SET item_id = ?, quote = ?, prefix = ?, suffix = ?, start_offset = ?, end_offset = ?,
               time_start = ?, time_end = ?, rects = NULL, updated_at = ? WHERE user_id = ? AND id = ?`,
          )
          .bind(
            intoId,
            moved.quote,
            moved.prefix,
            moved.suffix,
            moved.position.start,
            moved.position.end,
            time?.start ?? null,
            time?.end ?? null,
            at,
            this.userId,
            highlight.id,
          ),
        this.db
          .prepare(
            "UPDATE search_index SET item_id = ? WHERE user_id = ? AND kind = 'highlight' AND target_id = ?",
          )
          .bind(intoId, this.userId, highlight.id),
        changeRow(this.db, this.userId, "highlight", highlight.id, {
          itemId: intoId,
          quote: moved.quote,
          prefix: moved.prefix,
          suffix: moved.suffix,
          position: moved.position,
          time,
          rects: null,
          updatedAt: at,
        }),
      );
      undo.push({
        op: "set",
        table: "highlights",
        id: highlight.id,
        values: {
          item_id: fromId,
          quote: highlight.quote,
          prefix: highlight.prefix,
          suffix: highlight.suffix,
          start_offset: highlight.position?.start ?? null,
          end_offset: highlight.position?.end ?? null,
          time_start: highlight.time?.start ?? null,
          time_end: highlight.time?.end ?? null,
          rects: highlight.rects?.length ? JSON.stringify(highlight.rects) : null,
        },
      });
    }
    for (const note of await highlights.notes(fromId)) {
      const onItem = note.targetType === "item";
      statements.push(
        this.db
          .prepare(
            "UPDATE notes SET item_id = ?, target_id = ?, updated_at = ? WHERE user_id = ? AND id = ?",
          )
          .bind(intoId, onItem ? intoId : note.targetId, at, this.userId, note.id),
        this.db
          .prepare(
            "UPDATE search_index SET item_id = ? WHERE user_id = ? AND kind = 'note' AND target_id = ?",
          )
          .bind(intoId, this.userId, note.id),
        changeRow(this.db, this.userId, "note", note.id, {
          itemId: intoId,
          targetId: onItem ? intoId : note.targetId,
          updatedAt: at,
        }),
      );
      undo.push({
        op: "set",
        table: "notes",
        id: note.id,
        values: { item_id: fromId, target_id: note.targetId },
      });
    }
    const { results: memberships } = await this.db
      .prepare(
        `SELECT collection_id FROM collection_items WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL
         AND collection_id NOT IN (SELECT collection_id FROM collection_items WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL)`,
      )
      .bind(this.userId, fromId, this.userId, intoId)
      .all<{ collection_id: string }>();
    for (const { collection_id } of memberships) {
      const id = newId();
      statements.push(
        this.db
          .prepare(
            "INSERT INTO collection_items (id, user_id, collection_id, item_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(id, this.userId, collection_id, intoId, at, at),
        changeRow(this.db, this.userId, "collection_item", id, {
          collectionId: collection_id,
          itemId: intoId,
          createdAt: at,
          updatedAt: at,
        }),
      );
      undo.push({ op: "remove", table: "collection_items", id });
    }
    // The kept item is as far along as the further of the two.
    const order = ["unread", "in_progress", "done"];
    const progress = (id: string) => types.results.find((r) => r.id === id)?.progress ?? "unread";
    if (order.indexOf(progress(fromId)) > order.indexOf(progress(intoId))) {
      statements.push(
        this.db
          .prepare("UPDATE items SET progress = ?, updated_at = ? WHERE user_id = ? AND id = ?")
          .bind(progress(fromId), at, this.userId, intoId),
        this.itemChange(intoId, { progress: progress(fromId) }, at),
      );
      undo.push({ op: "set", table: "items", id: intoId, values: { progress: progress(intoId) } });
    }
    statements.push(
      this.db
        .prepare("UPDATE items SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, at, this.userId, fromId),
      changeRow(this.db, this.userId, "item", fromId, {}, "delete"),
    );
    undo.push({ op: "restore", table: "items", id: fromId });
    // The Encyclopedia follows (#262). Pages that cite the merged item cite the kept one instead,
    // as revisions of this action that its undo puts back; citations of the moved highlights and
    // notes name the kept item (after those revisions, which wrote them with the merged one); and
    // the merged item's source page is retired with it (undo brings it back).
    const activityId = newId();
    const { repointStatements } = await import("./encyclopedia/lifecycle");
    const repointed = await repointStatements(this.db, this.userId, fromId, intoId, activityId, at);
    statements.push(...repointed.statements);
    undo.push(...repointed.undo);
    statements.push(
      this.db
        .prepare(
          "UPDATE page_citations SET item_id = ? WHERE user_id = ? AND item_id = ? AND target_type IN ('highlight', 'note')",
        )
        .bind(intoId, this.userId, fromId),
    );
    const source = await this.db
      .prepare(
        "SELECT id FROM pages WHERE user_id = ? AND item_id = ? AND kind = 'source' AND status = 'active' AND deleted_at IS NULL",
      )
      .bind(this.userId, fromId)
      .first<{ id: string }>();
    if (source) {
      statements.push(
        this.db
          .prepare(
            "UPDATE pages SET status = 'retired', updated_at = ? WHERE user_id = ? AND id = ?",
          )
          .bind(at, this.userId, source.id),
        changeRow(this.db, this.userId, "page", source.id, { status: "retired", updatedAt: at }),
        unindexStatement(this.db, this.userId, "page", source.id),
      );
      undo.push({ op: "set", table: "pages", id: source.id, values: { status: "active" } });
    }
    return this.commit(
      statements,
      {
        action: "merge_items",
        targetType: "item",
        targetId: intoId,
        summary: `Merged “${itemLabel(from)}” into “${itemLabel(into)}” (${moving.length} highlights)`,
        reason,
        undo,
        id: activityId,
      },
      at,
    );
  }

  /**
   * Adds a relationship type to the owner's catalogue when a pattern recurs (decision 201). New
   * links can use it from then on; undo retires it.
   */
  async addRelationType(
    key: string,
    name: string,
    definition: string,
    reason: string,
    at = now(),
  ): Promise<ActionResult> {
    if (!/^[a-z][a-z_]{2,39}$/.test(key))
      return { error: "the key is 3 to 40 lowercase letters and underscores" };
    const taken = await this.db
      .prepare(
        "SELECT status FROM relation_types WHERE (user_id IS NULL OR user_id = ?) AND (key = ? OR name = ? COLLATE NOCASE)",
      )
      .bind(this.userId, key, name)
      .first<{ status: string }>();
    if (taken) return { error: "the catalogue already has a type with this key or name" };
    const id = newId();
    return this.commit(
      [
        this.db
          .prepare(
            `INSERT INTO relation_types (id, user_id, key, name, definition, added_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'librarian', ?, ?)`,
          )
          .bind(id, this.userId, key, name, definition, at, at),
        changeRow(this.db, this.userId, "relation_type", id, {
          key,
          name,
          definition,
          addedBy: "librarian",
          status: "active",
          createdAt: at,
          updatedAt: at,
        }),
      ],
      {
        action: "add_relation_type",
        targetType: "relation_type",
        targetId: id,
        summary: `Added the link type “${name}”`,
        reason,
        undo: [{ op: "set", table: "relation_types", id, values: { status: "retired" } }],
      },
      at,
    );
  }

  /**
   * Adds and removes an item's tags or Topics, creating tags or Topics that do not exist yet. Each
   * row says whose choice it is, so an enrichment that comes later leaves it alone (decision 1840).
   * A tag is found in any of the ways it may be written, and a new one is kept in small letters
   * with hyphens, as enrichment writes them.
   */
  async setGroups(
    kind: "tag" | "topic",
    itemId: string,
    add: string[],
    remove: string[],
    reason: string,
    at = now(),
  ): Promise<ActionResult> {
    const item = await this.item(itemId);
    if (!item) return { error: "no such item" };
    const table = kind === "tag" ? "tags" : "topics";
    const join = kind === "tag" ? "item_tags" : "item_topics";
    const column = kind === "tag" ? "tag_id" : "topic_id";
    const field = kind === "tag" ? "tagId" : "topicId";
    const entity = kind === "tag" ? "tag" : "topic";
    const joinEntity = kind === "tag" ? "item_tag" : "item_topic";
    const { results: current } = await this.db
      .prepare(
        `SELECT j.id, g.id AS group_id, g.name FROM ${join} j JOIN ${table} g ON g.id = j.${column}
         WHERE j.user_id = ? AND j.item_id = ? AND j.deleted_at IS NULL AND g.deleted_at IS NULL`,
      )
      .bind(this.userId, itemId)
      .all<{ id: string; group_id: string; name: string }>();
    const setBy: SetBy = this.actor.role === "assistant" ? "assistant" : "librarian";
    const plain = (name: string) =>
      kind === "tag" ? normaliseTag(name) || name.trim() : name.trim();
    const key = (name: string) => plain(name).toLowerCase();
    const has = (name: string) => current.find((c) => key(c.name) === key(name));
    const asked = new Set<string>();
    const statements: D1PreparedStatement[] = [];
    const undo: UndoStep[] = [];
    const added: string[] = [];
    const removed: string[] = [];
    for (const raw of new Set(add.map((n) => n.trim()).filter(Boolean))) {
      if (has(raw) || asked.has(key(raw))) continue;
      asked.add(key(raw));
      const name = plain(raw);
      let group = await this.db
        .prepare(
          `SELECT id, name FROM ${table} WHERE user_id = ?1 AND deleted_at IS NULL
             AND name COLLATE NOCASE IN (?2, ?3, ?4) ORDER BY name <> ?2 LIMIT 1`,
        )
        .bind(this.userId, name, raw, kind === "tag" ? name.replace(/-/g, " ") : name)
        .first<{ id: string; name: string }>();
      if (!group) {
        group = { id: newId(), name };
        statements.push(
          this.db
            .prepare(
              `INSERT INTO ${table} (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
            )
            .bind(group.id, this.userId, name, at, at),
          changeRow(this.db, this.userId, entity, group.id, {
            name,
            createdAt: at,
            updatedAt: at,
          }),
        );
        undo.push({ op: "remove", table, id: group.id });
      }
      const id = newId();
      statements.push(
        this.db
          .prepare(
            `INSERT INTO ${join} (id, user_id, item_id, ${column}, set_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, this.userId, itemId, group.id, setBy, at, at),
        changeRow(this.db, this.userId, joinEntity, id, {
          itemId,
          [field]: group.id,
          createdAt: at,
          updatedAt: at,
        }),
      );
      undo.push({ op: "remove", table: join, id });
      added.push(group.name);
    }
    for (const name of new Set(remove.map((n) => n.trim()).filter(Boolean))) {
      const row = has(name);
      if (!row) continue;
      statements.push(
        this.db
          .prepare(
            `UPDATE ${join} SET deleted_at = ?, set_by = ?, updated_at = ? WHERE user_id = ? AND id = ?`,
          )
          .bind(at, setBy, at, this.userId, row.id),
        changeRow(this.db, this.userId, joinEntity, row.id, {}, "delete"),
      );
      undo.push({ op: "restore", table: join, id: row.id });
      removed.push(row.name);
    }
    if (!undo.length) return { error: `nothing to change in the item's ${kind}s` };
    const words = [
      added.length ? `added ${added.map((n) => `“${n}”`).join(", ")}` : "",
      removed.length ? `removed ${removed.map((n) => `“${n}”`).join(", ")}` : "",
    ].filter(Boolean);
    return this.commit(
      statements,
      {
        action: kind === "tag" ? "set_tags" : "set_topics",
        targetType: "item",
        targetId: itemId,
        summary: `${kind === "tag" ? "Tags" : "Topics"} of “${itemLabel(item)}”: ${words.join("; ")}`,
        reason,
        undo,
      },
      at,
    );
  }

  /** Merges one Topic into another: its items join the other Topic and it is removed. */
  async mergeTopics(
    fromId: string,
    intoId: string,
    reason: string,
    at = now(),
  ): Promise<ActionResult> {
    if (fromId === intoId) return { error: "a Topic cannot be merged into itself" };
    const topic = (id: string) =>
      this.db
        .prepare("SELECT id, name FROM topics WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
        .bind(this.userId, id)
        .first<{ id: string; name: string }>();
    const [from, into] = await Promise.all([topic(fromId), topic(intoId)]);
    if (!from || !into) return { error: "no such Topic" };
    const { results } = await this.db
      .prepare(
        `SELECT id, item_id, EXISTS (SELECT 1 FROM item_topics o WHERE o.item_id = it.item_id AND o.topic_id = ?
           AND o.deleted_at IS NULL) AS already
         FROM item_topics it WHERE user_id = ? AND topic_id = ? AND deleted_at IS NULL`,
      )
      .bind(intoId, this.userId, fromId)
      .all<{ id: string; item_id: string; already: number }>();
    const statements: D1PreparedStatement[] = [];
    const undo: UndoStep[] = [];
    for (const row of results) {
      if (row.already) {
        statements.push(
          this.db
            .prepare(
              "UPDATE item_topics SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?",
            )
            .bind(at, at, this.userId, row.id),
          changeRow(this.db, this.userId, "item_topic", row.id, {}, "delete"),
        );
        undo.push({ op: "restore", table: "item_topics", id: row.id });
      } else {
        statements.push(
          this.db
            .prepare(
              "UPDATE item_topics SET topic_id = ?, updated_at = ? WHERE user_id = ? AND id = ?",
            )
            .bind(intoId, at, this.userId, row.id),
          changeRow(this.db, this.userId, "item_topic", row.id, { topicId: intoId, updatedAt: at }),
        );
        undo.push({ op: "set", table: "item_topics", id: row.id, values: { topic_id: fromId } });
      }
    }
    statements.push(
      this.db
        .prepare("UPDATE topics SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, at, this.userId, fromId),
      changeRow(this.db, this.userId, "topic", fromId, {}, "delete"),
    );
    undo.push({ op: "restore", table: "topics", id: fromId });
    return this.commit(
      statements,
      {
        action: "merge_topics",
        targetType: "topic",
        targetId: intoId,
        summary: `Merged Topic “${from.name}” into “${into.name}” (${results.length} items)`,
        reason,
        undo,
      },
      at,
    );
  }

  /** Renames a Topic. */
  async renameTopic(
    topicId: string,
    name: string,
    reason: string,
    at = now(),
  ): Promise<ActionResult> {
    const topic = await this.db
      .prepare("SELECT id, name FROM topics WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
      .bind(this.userId, topicId)
      .first<{ id: string; name: string }>();
    if (!topic) return { error: "no such Topic" };
    const clean = name.trim();
    if (!clean || clean === topic.name) return { error: "give the Topic a new name" };
    const taken = await this.db
      .prepare(
        "SELECT id FROM topics WHERE user_id = ? AND name = ? COLLATE NOCASE AND deleted_at IS NULL AND id != ?",
      )
      .bind(this.userId, clean, topicId)
      .first();
    if (taken) return { error: "another Topic has that name; merge them instead" };
    return this.commit(
      [
        this.db
          .prepare("UPDATE topics SET name = ?, updated_at = ? WHERE user_id = ? AND id = ?")
          .bind(clean, at, this.userId, topicId),
        changeRow(this.db, this.userId, "topic", topicId, { name: clean, updatedAt: at }),
      ],
      {
        action: "rename_topic",
        targetType: "topic",
        targetId: topicId,
        summary: `Renamed Topic “${topic.name}” to “${clean}”`,
        reason,
        undo: [{ op: "set", table: "topics", id: topicId, values: { name: topic.name } }],
      },
      at,
    );
  }

  /**
   * Suggests content for Acquisitions. Refused when the address is already in the library, was
   * suggested before (a declined suggestion is remembered), or matches a Membership exclusion.
   */
  async proposeAcquisition(
    proposal: {
      url: string;
      title: string | null;
      reason: string;
      origin: AcquisitionOrigin;
      entryId?: string | null;
      highlightId?: string | null;
      /** The Chat answer that asked for it, when the owner asked in Chat. */
      chatMessageId?: string | null;
      /** What in the library it builds on, shown on its card (issue #160). */
      because?: readonly { type: string; id: string }[];
    },
    at = now(),
  ): Promise<ActionResult> {
    let url: string;
    try {
      const parsed = new URL(proposal.url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error();
      parsed.hash = "";
      url = parsed.href;
    } catch {
      return { error: "not a web address" };
    }
    const [inLibrary, earlier, membership] = await Promise.all([
      this.db
        .prepare("SELECT id FROM items WHERE user_id = ? AND url = ? AND deleted_at IS NULL")
        .bind(this.userId, url)
        .first(),
      this.db
        .prepare(
          "SELECT state FROM acquisitions WHERE user_id = ? AND url = ? AND state != 'withdrawn'",
        )
        .bind(this.userId, url)
        .first<{ state: string }>(),
      new Members(this.db, this.userId).get(),
    ]);
    if (inLibrary) return { error: "already in the library" };
    if (earlier?.state === "declined") return { error: "the owner declined this before" };
    if (earlier) return { error: "already suggested" };
    const excluded = excludedBy(membership.settings.exclusions, [url, proposal.title ?? ""]);
    if (excluded) return { error: `excluded in Membership (“${excluded}”)` };
    const id = newId();
    const statements: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO acquisitions (id, user_id, url, title, reason, origin, entry_id, highlight_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          this.userId,
          url,
          proposal.title,
          proposal.reason,
          proposal.origin,
          proposal.entryId ?? null,
          proposal.highlightId ?? null,
          at,
          at,
        ),
      changeRow(this.db, this.userId, "acquisition", id, {
        url,
        title: proposal.title,
        reason: proposal.reason,
        origin: proposal.origin,
        entryId: proposal.entryId ?? null,
        highlightId: proposal.highlightId ?? null,
        state: "pending",
        itemId: null,
        decidedAt: null,
        createdAt: at,
      }),
    ];
    // The suggestion is shown as an Acquisition card (decision 212); undo takes it off the board.
    const card = new Cards(this.db, this.userId).postStatements(
      {
        kind: "acquisition",
        body: proposal.reason,
        refs: [
          { type: "acquisition", id },
          ...anchorRefs([
            ...(proposal.highlightId ? [{ type: "highlight", id: proposal.highlightId }] : []),
            ...(proposal.because ?? []),
          ]),
        ],
        subject: { type: "acquisition", id },
        origin: proposal.chatMessageId ? "chat" : "automatic",
        chatMessageId: proposal.chatMessageId ?? null,
        runId: this.runId,
      },
      at,
    );
    statements.push(...card.statements);
    const undo: UndoStep[] = [
      { op: "set", table: "acquisitions", id, values: { state: "withdrawn" } },
      { op: "set", table: "cards", id: card.id, values: { state: "dismissed" } },
    ];
    if (proposal.entryId) {
      const entry = await this.db
        .prepare("SELECT state FROM entries WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
        .bind(this.userId, proposal.entryId)
        .first<{ state: string }>();
      if (!entry) return { error: "no such entry" };
      if (entry.state === "unread" || entry.state === "read") {
        statements.push(
          this.db
            .prepare(
              "UPDATE entries SET state = 'promoted', updated_at = ? WHERE user_id = ? AND id = ?",
            )
            .bind(at, this.userId, proposal.entryId),
          changeRow(this.db, this.userId, "entry", proposal.entryId, {
            state: "promoted",
            updatedAt: at,
          }),
        );
        undo.push({
          op: "set",
          table: "entries",
          id: proposal.entryId,
          values: { state: entry.state },
        });
      }
    }
    return this.commit(
      statements,
      {
        action: "propose_acquisition",
        targetType: "acquisition",
        targetId: id,
        summary: `Suggested “${proposal.title ?? url}” for Acquisitions`,
        reason: proposal.reason,
        undo,
      },
      at,
    );
  }

  /** Shifts the learned weight of an interest, when the owner's words or actions call for it. */
  async adjustInterest(
    kind: InterestKind,
    key: string,
    adjustment: number,
    reason: string,
    at = now(),
  ): Promise<ActionResult> {
    const clean = key.trim();
    if (!clean) return { error: "name the interest" };
    const value = Math.max(-2, Math.min(2, adjustment));
    const members = new Members(this.db, this.userId);
    const { id, created, before, statements } = await members.setInterestStatements(
      kind,
      clean,
      { adjustment: value },
      at,
    );
    return this.commit(
      statements,
      {
        action: "adjust_interest",
        targetType: "interest",
        targetId: id,
        summary: `Interest in ${kind} “${clean}” ${value >= 0 ? "raised" : "lowered"} (${value > 0 ? "+" : ""}${value})`,
        reason,
        undo: [
          {
            op: "set",
            table: "interests",
            id,
            values: { adjustment: created ? 0 : (before.adjustment ?? 0) },
          },
        ],
      },
      at,
    );
  }
}

/** The first Membership exclusion that appears in any of the texts, ignoring case. */
export function excludedBy(exclusions: string[], texts: string[]): string | null {
  const haystack = texts.join("\n").toLowerCase();
  return exclusions.find((e) => e.trim() && haystack.includes(e.trim().toLowerCase())) ?? null;
}
