/**
 * The activity log (docs/data-model.md, "Agent roles"; decision 35). Every action an agent role
 * takes on the library is written here in the same transaction as the action, with its reason and
 * the steps that undo it. Undo is generic: it puts back column values, soft-deletes rows the action
 * created and restores rows it soft-deleted. Nothing here, or in any agent tool, deletes a row.
 * The one line that is the owner's own, a page shared with the admin (decision 847), is undone by
 * marking the share as stopped.
 */
import {
  ACTIVITY_TARGETS,
  type Activity,
  type ActivityAbout,
  type ActivityList,
  type ActivityOrigin,
  type ActivityRole,
  type SyncedEntity,
  type UNDO_REFUSED,
} from "@library/schema";
import { changeRow } from "./changes";
import { type ItemRow, rowItem } from "./library";
import { reindexPageStatements, unindexStatement } from "./search";
import { newId, now } from "./util";

/** Tables an undo may write, with the synced entity each holds. */
const UNDO_TABLES = {
  items: "item",
  tags: "tag",
  item_tags: "item_tag",
  topics: "topic",
  item_topics: "item_topic",
  acquisitions: "acquisition",
  entries: "entry",
  interests: "interest",
  memberships: "membership",
  bulletin_entries: "bulletin_entry",
  cards: "card",
  pitches: "pitch",
  drafts: "draft",
  highlights: "highlight",
  notes: "note",
  collections: "collection",
  collection_items: "collection_item",
  relation_types: "relation_type",
  pages: "page",
  page_kinds: "page_kind",
  page_links: "page_link",
  page_comments: "page_comment",
  sources: "source",
  owner_memories: "memory",
} as const satisfies Record<string, SyncedEntity>;
export type UndoTable = keyof typeof UNDO_TABLES;

/** Tables with a `deleted_at` column, which `remove` and `restore` use. */
const SOFT_DELETE = new Set<UndoTable>([
  "items",
  "tags",
  "item_tags",
  "topics",
  "item_topics",
  "acquisitions",
  "entries",
  "bulletin_entries",
  "cards",
  "pitches",
  "drafts",
  "highlights",
  "notes",
  "collections",
  "collection_items",
  "pages",
  "page_comments",
  "sources",
  "page_kinds",
  "page_links",
  "owner_memories",
]);

export type UndoStep =
  /** Put back the values columns had before the action (column names as in the table). */
  | {
      op: "set";
      table: UndoTable;
      id: string;
      values: Record<string, string | number | null>;
      /**
       * The revision an item merge wrote in a page it re-pointed (#262): when that page was written
       * again since, it alone is left as it is, and the rest of the merge is undone.
       */
      atRevision?: number;
    }
  /** Soft-delete a row the action created. */
  | { op: "remove"; table: UndoTable; id: string }
  /** Undelete a row the action soft-deleted. */
  | { op: "restore"; table: UndoTable; id: string }
  /**
   * Bring an item back from Deleted with everything that went with it, as the owner's Restore
   * does (an item the Librarian moved to Deleted on the owner's instruction, decision 227).
   */
  | { op: "restore_item"; table: "items"; id: string }
  /**
   * Take one line the action added out of a text column, leaving the rest as it is now: the owner
   * may have edited the text since (a standing instruction in the Notes to the Librarian).
   */
  | { op: "remove_line"; table: "memberships"; id: string; column: "notes"; line: string }
  /**
   * Stop sharing a page with the admin (Report a problem, decision 847): the one line of the log
   * that is the owner's own. The share is marked as stopped; the schedule deletes its row.
   */
  | { op: "end_share"; table: "reports"; id: string };

export interface ActivityDraft {
  role?: ActivityRole;
  /** How the action arrived when it did not come from an agent run (an MCP client). */
  origin?: ActivityOrigin | null;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  reason: string;
  undo: UndoStep[];
  runId?: string | null;
  /** The action's id, when statements in its batch must name it before it is recorded. */
  id?: string;
}

interface ActivityRow {
  id: string;
  role: ActivityRole;
  origin: string | null;
  action: string;
  target_type: string;
  target_id: string;
  summary: string;
  reason: string;
  undo: string;
  undone_at: number | null;
  created_at: number;
}

/** What the log leads to, by the kind of thing (`targetType`), and where each is kept. */
const OPENED = { item: "items", page: "pages", draft: "drafts" } as const;

function toActivity(row: ActivityRow): Activity {
  return {
    id: row.id,
    role: row.role,
    origin: row.origin ? (JSON.parse(row.origin) as ActivityOrigin) : null,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    summary: row.summary,
    reason: row.reason,
    undoneAt: row.undone_at,
    createdAt: row.created_at,
  };
}

/** The text without the first line that is exactly `line` (ignoring surrounding spaces). */
export function withoutLine(text: string, line: string): string {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l.trim() === line.trim());
  if (at < 0) return text;
  lines.splice(at, 1);
  return lines.join("\n");
}

/** Why an action was not undone. */
export type UndoRefusal = Exclude<keyof typeof UNDO_REFUSED, "already">;

/** In the error a second undo of the same activity raises inside its batch. */
const ALREADY_UNDONE = "already undone";

const camel = (column: string) => column.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

export class Activities {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  /** The statements that record an action; run them in the same batch as the action. */
  record(draft: ActivityDraft, at = now()): { id: string; statements: D1PreparedStatement[] } {
    if (!draft.reason.trim()) throw new Error("an agent action needs a reason");
    const id = draft.id ?? newId();
    const role = draft.role ?? "librarian";
    const origin = draft.origin ?? null;
    return {
      id,
      statements: [
        this.db
          .prepare(
            `INSERT INTO activities (id, user_id, role, origin, action, target_type, target_id, summary, reason, undo, run_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            this.userId,
            role,
            origin ? JSON.stringify(origin) : null,
            draft.action,
            draft.targetType,
            draft.targetId,
            draft.summary,
            draft.reason,
            JSON.stringify(draft.undo),
            draft.runId ?? null,
            at,
            at,
          ),
        changeRow(this.db, this.userId, "activity", id, {
          role,
          origin,
          action: draft.action,
          targetType: draft.targetType,
          targetId: draft.targetId,
          summary: draft.summary,
          reason: draft.reason,
          undoneAt: null,
          createdAt: at,
        }),
      ],
    };
  }

  /**
   * Newest first: all of it, or only what was done to one place (`about`) or by one role, so a
   * change to an item is found without paging past the Encyclopedia's upkeep (decision 824).
   */
  async list(
    limit = 50,
    before?: string,
    only: { about?: ActivityAbout | undefined; role?: ActivityRole | undefined } = {},
  ): Promise<ActivityList> {
    const [at, id] = before ? splitCursor(before) : [Number.MAX_SAFE_INTEGER, ""];
    const where: string[] = [];
    const bind: string[] = [];
    if (only.about) {
      // The Library is whatever no other place holds, so no kind of change is left unfindable.
      const targets =
        only.about === "library"
          ? Object.values(ACTIVITY_TARGETS).flat()
          : ACTIVITY_TARGETS[only.about];
      where.push(
        `target_type ${only.about === "library" ? "NOT IN" : "IN"} (${targets.map(() => "?").join(", ")})`,
      );
      bind.push(...targets);
    }
    if (only.role) {
      where.push("role = ?");
      bind.push(only.role);
    }
    const { results } = await this.db
      .prepare(
        `SELECT id, role, origin, action, target_type, target_id, summary, reason, undo, undone_at, created_at
         FROM activities WHERE user_id = ? AND (created_at < ? OR (created_at = ? AND id > ?))
         ${where.map((condition) => `AND ${condition}`).join(" ")}
         ORDER BY created_at DESC, id LIMIT ?`,
      )
      .bind(this.userId, at, at, id, ...bind, limit + 1)
      .all<ActivityRow>();
    const page = await this.withThere(results.slice(0, limit).map(toActivity));
    const last = page.at(-1);
    return {
      activities: page,
      next: results.length > limit && last ? `${last.createdAt}.${last.id}` : null,
    };
  }

  /**
   * What each of these runs changed, oldest first, by run. A suggestion is left out: it is a card,
   * which its answer shows as one.
   */
  async ofRuns(runs: string[]): Promise<Map<string, Activity[]>> {
    const changes = new Map<string, Activity[]>();
    if (!runs.length) return changes;
    const { results } = await this.db
      .prepare(
        // From the runs to what they did, through the index made for it (decision 997).
        `SELECT a.id, a.role, a.origin, a.action, a.target_type, a.target_id, a.summary, a.reason, a.undo, a.undone_at, a.created_at, a.run_id
         FROM json_each(?2) j CROSS JOIN activities a INDEXED BY activities_run
           ON a.user_id = ?1 AND a.run_id = j.value
         WHERE a.user_id = ?1 AND a.run_id IS NOT NULL AND a.action <> 'propose_acquisition'
         ORDER BY a.created_at, a.id`,
      )
      .bind(this.userId, JSON.stringify(runs))
      .all<ActivityRow & { run_id: string }>();
    const activities = await this.withThere(results.map(toActivity));
    for (const [i, { run_id: run }] of results.entries())
      changes.set(run, [...(changes.get(run) ?? []), ...activities.slice(i, i + 1)]);
    return changes;
  }

  /** Says of each change to an item, a page or a draft whether that can still be opened (#926). */
  private async withThere(activities: Activity[]): Promise<Activity[]> {
    const there = new Set<string>();
    for (const [type, table] of Object.entries(OPENED)) {
      const ids = [
        ...new Set(activities.filter((a) => a.targetType === type).map((a) => a.targetId)),
      ];
      if (!ids.length) continue;
      const { results } = await this.db
        .prepare(
          `SELECT t.id FROM json_each(?) j CROSS JOIN ${table} t ON t.id = j.value
           WHERE t.user_id = ? AND t.deleted_at IS NULL`,
        )
        .bind(JSON.stringify(ids), this.userId)
        .all<{ id: string }>();
      for (const { id } of results) there.add(`${type}:${id}`);
    }
    return activities.map((a) =>
      a.targetType in OPENED ? { ...a, there: there.has(`${a.targetType}:${a.targetId}`) } : a,
    );
  }

  async get(id: string): Promise<Activity | null> {
    const row = await this.row(id);
    return row ? toActivity(row) : null;
  }

  private row(id: string): Promise<ActivityRow | null> {
    return this.db
      .prepare(
        `SELECT id, role, origin, action, target_type, target_id, summary, reason, undo, undone_at, created_at
         FROM activities WHERE user_id = ? AND id = ?`,
      )
      .bind(this.userId, id)
      .first<ActivityRow>();
  }

  /**
   * Undoes an action with one tap: applies its undo steps in reverse order and marks it undone,
   * in one transaction, writing change rows for every synced row it touches. With `env`, the pages
   * it touches are embedded again or lose their vectors to match their status.
   */
  async undo(id: string, env?: Env): Promise<Activity | "missing" | "already" | UndoRefusal> {
    const row = await this.row(id);
    if (!row) return "missing";
    if (row.undone_at !== null) return "already";
    // Pages revised because an item was deleted come back when the item is restored, not before:
    // a page must not cite something in Deleted (decision 224).
    if (row.action === "withdraw_sources") return "restore";
    const all = JSON.parse(row.undo) as UndoStep[];
    // What was deleted for good since (`retention.ts`, an item deleted from Deleted) cannot come
    // back. The rest of what the action did still can, unless it hung on what is gone.
    const gone = new Set<string>();
    for (const step of all) {
      if (step.op !== "restore" && step.op !== "restore_item") continue;
      if (!(step.table in UNDO_TABLES)) throw new Error(`cannot undo writes to ${step.table}`);
      const there = await this.db
        .prepare(`SELECT 1 FROM ${step.table} WHERE user_id = ? AND id = ?`)
        .bind(this.userId, step.id)
        .first();
      if (!there) gone.add(step.id);
    }
    const steps = all.filter(
      (step) => !((step.op === "restore" || step.op === "restore_item") && gone.has(step.id)),
    );
    const points = steps.some(
      (step) => step.op === "set" && Object.values(step.values).some((v) => gone.has(String(v))),
    );
    if (gone.size && (points || steps.length === 0)) return "gone";
    const restoreItems = steps.filter((s) => s.op === "restore_item").map((s) => s.id);
    // An item an agent added is moved to Deleted the way the owner deletes one (#261): with its
    // highlights and notes, and out of the Encyclopedia. It writes its own change rows.
    const removeItems = steps
      .filter((s) => s.op === "remove" && s.table === "items")
      .map((s) => s.id);
    const at = now();
    // A page is put back as a revision of its own, if nothing was written in it since.
    const { pageUndoStatements, writesPage } = await import("./encyclopedia/undo");
    const { pageChanged } = await import("./encyclopedia/actions");
    const pageRevisions = await pageUndoStatements(this.db, this.userId, row, steps, at);
    if (typeof pageRevisions === "string") return pageRevisions;
    // One batch, the claim first: of two undos at once, the second one's claim finds the activity
    // undone and fails (a JSON error SQLite raises only then), which rolls its whole batch back
    // (#263). Claim and steps commit together, so a crash between them cannot strand an activity.
    const statements: D1PreparedStatement[] = [
      this.db
        .prepare(
          `UPDATE activities SET undone_at = CASE WHEN undone_at IS NULL THEN ? ELSE json('${ALREADY_UNDONE} ' || undone_at) END,
           updated_at = ? WHERE user_id = ? AND id = ?`,
        )
        .bind(at, at, this.userId, id),
      ...pageRevisions,
    ];
    const touched = new Map<string, { table: UndoTable; id: string }>();
    for (const step of [...steps].reverse()) {
      if (step.op === "end_share") {
        statements.push(
          this.db
            .prepare(
              "UPDATE reports SET ended_at = ?, note = '', updated_at = ? WHERE user_id = ? AND id = ? AND ended_at IS NULL",
            )
            .bind(at, at, this.userId, step.id),
        );
        continue;
      }
      if (!(step.table in UNDO_TABLES)) throw new Error(`cannot undo writes to ${step.table}`);
      if (step.op === "restore_item") continue;
      if (step.op === "remove" && step.table === "items") continue;
      touched.set(`${step.table}:${step.id}`, step);
      const putBack: boolean = writesPage(step);
      if (putBack) continue;
      const scope = step.table === "memberships" ? "user_id = ?" : "user_id = ? AND id = ?";
      const keys = step.table === "memberships" ? [this.userId] : [this.userId, step.id];
      if (step.op === "remove_line") {
        const current = await this.db
          .prepare("SELECT notes FROM memberships WHERE user_id = ?")
          .bind(this.userId)
          .first<{ notes: string }>();
        if (!current) continue;
        statements.push(
          this.db
            .prepare("UPDATE memberships SET notes = ?, updated_at = ? WHERE user_id = ?")
            .bind(withoutLine(current.notes, step.line), at, this.userId),
        );
      } else if (step.op === "set") {
        const columns = Object.keys(step.values).filter((c) => /^[a-z_]+$/.test(c));
        if (!columns.length) continue;
        statements.push(
          this.db
            .prepare(
              `UPDATE ${step.table} SET ${columns.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE ${scope}`,
            )
            .bind(...columns.map((c) => step.values[c] ?? null), at, ...keys),
        );
      } else if (SOFT_DELETE.has(step.table)) {
        statements.push(
          this.db
            .prepare(`UPDATE ${step.table} SET deleted_at = ?, updated_at = ? WHERE ${scope}`)
            .bind(step.op === "remove" ? at : null, at, ...keys),
        );
        // A removed highlight or note leaves keyword search with it (#261).
        if (step.op === "remove" && (step.table === "highlights" || step.table === "notes"))
          statements.push(
            unindexStatement(
              this.db,
              this.userId,
              step.table === "highlights" ? "highlight" : "note",
              step.id,
            ),
          );
        // And a removed highlight's links go with it, as when the owner deletes it (#261).
        if (step.op === "remove" && step.table === "highlights") {
          const { results: links } = await this.db
            .prepare(
              `SELECT id FROM links WHERE user_id = ?1 AND deleted_at IS NULL
               AND ((source_type = 'highlight' AND source_id = ?2) OR (target_type = 'highlight' AND target_id = ?2))`,
            )
            .bind(this.userId, step.id)
            .all<{ id: string }>();
          for (const link of links)
            statements.push(
              this.db
                .prepare(
                  "UPDATE links SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
                )
                .bind(at, at, this.userId, link.id),
              changeRow(this.db, this.userId, "link", link.id, {}, "delete"),
            );
        }
      }
    }
    statements.push(changeRow(this.db, this.userId, "activity", id, { undoneAt: at }));
    const lostClaim = async (error: unknown) =>
      String(error).includes("malformed JSON") && (await this.row(id))?.undone_at !== null;
    if (removeItems.length) {
      // Deleting an item writes outside the batch (its change rows, its pages), so here the claim
      // goes first on its own: only the undo that wins it deletes anything. A failure after it
      // gives the claim back, so the action can be undone again.
      const [claim, ...rest] = statements;
      if (!claim) throw new Error("no claim");
      try {
        await claim.run();
      } catch (error) {
        if (await lostClaim(error)) return "already";
        throw error;
      }
      try {
        const { deleteItem } = await import("./encyclopedia/items");
        for (const itemId of removeItems) await deleteItem(this.db, this.userId, itemId);
        await this.db.batch(rest);
      } catch (error) {
        await this.db
          .prepare(
            "UPDATE activities SET undone_at = NULL, updated_at = ? WHERE user_id = ? AND id = ? AND undone_at = ?",
          )
          .bind(now(), this.userId, id, at)
          .run();
        throw error;
      }
    } else {
      try {
        await this.db.batch(statements);
      } catch (error) {
        if (await lostClaim(error)) return "already";
        // The page was written again between reading it and putting it back: nothing was done.
        if (pageChanged(error)) return "revised";
        throw error;
      }
    }
    // A share that was stopped is no longer marked in the register (a library in a store).
    const ended = steps.flatMap((step) => (step.op === "end_share" ? [step.id] : []));
    if (ended.length) {
      const { unmark } = await import("./reports");
      for (const share of ended) await unmark(this.db, this.userId, share);
    }
    if (restoreItems.length) {
      const { restoreItem } = await import("./encyclopedia/items");
      for (const itemId of restoreItems) await restoreItem(this.db, this.userId, itemId);
    }
    // A highlight or note moved back to its item (an undone merge) is searched under it again.
    const moved = [...touched.values()].filter(
      (t) => t.table === "highlights" || t.table === "notes",
    );
    if (moved.length)
      await this.db.batch(
        moved.map((t) =>
          this.db
            .prepare(
              `UPDATE search_index SET item_id = (SELECT item_id FROM ${t.table} WHERE user_id = ?1 AND id = ?2)
               WHERE user_id = ?1 AND kind = ?3 AND target_id = ?2`,
            )
            .bind(this.userId, t.id, t.table === "highlights" ? "highlight" : "note"),
        ),
      );
    // And page citations of it name its item again (#262).
    if (moved.length)
      await this.db.batch(
        moved.map((t) =>
          this.db
            .prepare(
              `UPDATE page_citations SET item_id = (SELECT item_id FROM ${t.table} WHERE user_id = ?1 AND id = ?2)
               WHERE user_id = ?1 AND target_type = ?3 AND target_id = ?2`,
            )
            .bind(this.userId, t.id, t.table === "highlights" ? "highlight" : "note"),
        ),
      );
    // Pages are searched by their current revision: put the index back in step with it.
    const pages = [...touched.values()].filter((t) => t.table === "pages").map((t) => t.id);
    if (pages.length)
      await this.db.batch(
        pages.flatMap((pageId) => reindexPageStatements(this.db, this.userId, pageId)),
      );
    // A page retired or merged away lost its vectors; one undo brings back is embedded again,
    // and one undo retires loses them (#261).
    if (pages.length && env) {
      const { embedPage } = await import("./encyclopedia/embed");
      // Best effort: the undo is done either way, and a page left without its vector is found
      // again by meaning when it is next revised.
      for (const pageId of pages)
        await embedPage(env, this.userId, pageId).catch((error) =>
          console.error("undo: re-embedding a page failed", pageId, error),
        );
    }
    // A highlight or note the undo removed leaves meaning-based search too (#261).
    const removed = steps
      .filter((s) => s.op === "remove" && (s.table === "highlights" || s.table === "notes"))
      .map((s) => ({
        kind: s.table === "highlights" ? ("highlight" as const) : ("note" as const),
        id: s.id,
      }));
    if (removed.length && env) {
      const { deleteVectors } = await import("./vectors");
      await deleteVectors(env.VECTORS, removed).catch((error) =>
        console.error("undo: deleting vectors failed", error),
      );
    }
    // The change log gets each touched row as it is now.
    const changes: D1PreparedStatement[] = [];
    for (const { table, id: rowId } of touched.values()) {
      const key = table === "memberships" ? "user_id" : "id";
      const current = await this.db
        .prepare(`SELECT * FROM ${table} WHERE user_id = ? AND ${key} = ?`)
        .bind(this.userId, rowId)
        .first<Record<string, unknown>>();
      if (!current) continue;
      const entity = UNDO_TABLES[table];
      if (current.deleted_at) {
        changes.push(changeRow(this.db, this.userId, entity, rowId, {}, "delete"));
        continue;
      }
      const fields =
        table === "items"
          ? (({ id: _id, ...rest }) => rest)(rowItem(current as unknown as ItemRow))
          : Object.fromEntries(
              Object.entries(current)
                .filter(([c]) => c !== "user_id" && c !== "id" && c !== "deleted_at")
                .map(([c, v]) => [camel(c), v]),
            );
      changes.push(changeRow(this.db, this.userId, entity, rowId, fields));
    }
    if (changes.length) await this.db.batch(changes);
    return toActivity({ ...row, undone_at: at });
  }
}

function splitCursor(cursor: string): [number, string] {
  const dot = cursor.indexOf(".");
  const at = Number(cursor.slice(0, dot));
  if (dot < 0 || !Number.isFinite(at)) throw new RangeError("invalid cursor");
  return [at, cursor.slice(dot + 1)];
}
