/**
 * What the Librarian knows about the owner (decision 325): facts, dated events and tasks, kept from
 * the owner's own words in Chat or a comment (`InstructedActions.remember`) or written by the owner
 * in Membership. Current ones are in the prompt of Chat and comment runs that answer the owner; a replaced fact and a done
 * task stay, listed apart, until the owner deletes them. Standing instructions are kept in the
 * Notes to the Librarian instead (decision 228).
 */
import type {
  NewOwnerMemory,
  OwnerMemory,
  OwnerMemoryKind,
  OwnerMemoryState,
  OwnerMemoryUpdate,
} from "@library/schema";
import { changeRow } from "./changes";
import { newId, now } from "./util";

export interface MemoryRow {
  id: string;
  kind: OwnerMemoryKind;
  body: string;
  on_date: string | null;
  state: OwnerMemoryState;
  superseded_by: string | null;
  source_type: "chat" | "comment" | "owner";
  source_id: string | null;
  quote: string | null;
  created_at: number;
  updated_at: number;
}

/** Current memories of each kind in a prompt at most, so a long life story does not crowd out the library. */
export const PROMPT_MEMORIES_PER_KIND = 20;

/** What the Librarian's log says of a memory the owner has since forgotten. */
const FORGOTTEN_SUMMARY = "Kept something about the owner, since forgotten";
const FORGOTTEN_REASON = "Asked by the owner (forgotten since)";

const COLUMNS =
  "id, kind, body, on_date, state, superseded_by, source_type, source_id, quote, created_at, updated_at";

export function memoryOf(row: MemoryRow): OwnerMemory {
  return {
    id: row.id,
    kind: row.kind,
    body: row.body,
    onDate: row.on_date,
    state: row.state,
    supersededBy: row.superseded_by,
    source: row.source_type,
    sourceId: row.source_id,
    quote: row.quote,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The fields a change row carries for a memory: its columns, as undo writes them too. */
export function memoryFields(row: MemoryRow): Record<string, unknown> {
  const { id: _id, ...columns } = row;
  return Object.fromEntries(
    Object.entries(columns).map(([c, v]) => [c.replace(/_([a-z])/g, (_, l) => l.toUpperCase()), v]),
  );
}

/** The most current memories an owner keeps, so the list and the checks stay small. */
export const MAX_CURRENT_MEMORIES = 200;

export class OwnerMemories {
  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
  ) {}

  /** The current ones only, for the Librarian's checks. */
  async current(): Promise<OwnerMemory[]> {
    const rows = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM owner_memories WHERE user_id = ? AND deleted_at IS NULL AND state = 'current'`,
      )
      .bind(this.userId)
      .all<MemoryRow>();
    return rows.results.map(memoryOf);
  }

  async list(): Promise<OwnerMemory[]> {
    const rows = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM owner_memories WHERE user_id = ? AND deleted_at IS NULL
         ORDER BY CASE state WHEN 'current' THEN 0 ELSE 1 END, kind, COALESCE(on_date, ''), created_at DESC, rowid DESC`,
      )
      .bind(this.userId)
      .all<MemoryRow>();
    return rows.results.map(memoryOf);
  }

  async row(id: string): Promise<MemoryRow | null> {
    return this.db
      .prepare(
        `SELECT ${COLUMNS} FROM owner_memories WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<MemoryRow>();
  }

  /** The statements that keep a new memory, and its row. */
  insert(
    draft: Pick<MemoryRow, "kind" | "body" | "on_date" | "source_type" | "source_id" | "quote">,
    at = now(),
  ): { row: MemoryRow; statements: D1PreparedStatement[] } {
    const row: MemoryRow = {
      id: newId(),
      ...draft,
      state: "current",
      superseded_by: null,
      created_at: at,
      updated_at: at,
    };
    return {
      row,
      statements: [
        this.db
          .prepare(
            "INSERT INTO owner_memories (id, user_id, kind, body, on_date, state, source_type, source_id, quote, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'current', ?, ?, ?, ?, ?)",
          )
          .bind(
            row.id,
            this.userId,
            row.kind,
            row.body,
            row.on_date,
            row.source_type,
            row.source_id,
            row.quote,
            at,
            at,
          ),
        changeRow(this.db, this.userId, "memory", row.id, memoryFields(row)),
      ],
    };
  }

  /** The statements that change a memory's columns. */
  set(
    id: string,
    values: Partial<
      Pick<
        MemoryRow,
        "body" | "on_date" | "state" | "superseded_by" | "source_type" | "source_id" | "quote"
      >
    >,
    at = now(),
  ): D1PreparedStatement[] {
    const columns = Object.keys(values) as (keyof typeof values)[];
    const fields = { ...memoryFields({ ...values, id } as MemoryRow), updatedAt: at };
    return [
      this.db
        .prepare(
          `UPDATE owner_memories SET ${columns.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE user_id = ? AND id = ?`,
        )
        .bind(...columns.map((c) => values[c] ?? null), at, this.userId, id),
      changeRow(this.db, this.userId, "memory", id, fields),
    ];
  }

  /** Whether the owner keeps as many current memories as they may. */
  async full(): Promise<boolean> {
    const count = await this.db
      .prepare(
        "SELECT COUNT(*) AS n FROM owner_memories WHERE user_id = ? AND deleted_at IS NULL AND state = 'current'",
      )
      .bind(this.userId)
      .first<{ n: number }>();
    return (count?.n ?? 0) >= MAX_CURRENT_MEMORIES;
  }

  /** The owner writes one down in Membership. */
  async add(draft: NewOwnerMemory): Promise<OwnerMemory> {
    const { row, statements } = this.insert({
      kind: draft.kind,
      body: draft.body.replace(/\s+/g, " "),
      on_date: draft.onDate ?? null,
      source_type: "owner",
      source_id: null,
      quote: null,
    });
    await this.db.batch(statements);
    return memoryOf(row);
  }

  /**
   * The owner corrects one, or marks a task done or open again. A replaced memory stays as it was
   * (bringing it back would put it in the prompt beside its replacement), and only a task can be
   * done or open.
   */
  async update(
    id: string,
    update: OwnerMemoryUpdate,
  ): Promise<OwnerMemory | null | "replaced" | "not a task" | "a fact has no date" | "full"> {
    const row = await this.row(id);
    if (!row) return null;
    if (row.state === "superseded") return "replaced";
    if (update.state !== undefined && row.kind !== "task") return "not a task";
    if (update.onDate && row.kind === "fact") return "a fact has no date";
    if (update.state === "current" && row.state !== "current" && (await this.full())) return "full";
    const values: Parameters<OwnerMemories["set"]>[1] = {};
    if (update.body !== undefined) {
      values.body = update.body.replace(/\s+/g, " ");
      // Reworded by the owner, it no longer stands on the words it was checked against.
      if (values.body !== row.body) {
        values.source_type = "owner";
        values.source_id = null;
        values.quote = null;
      }
    }
    if (update.onDate !== undefined) values.on_date = update.onDate;
    if (update.state !== undefined) {
      values.state = update.state;
      if (update.state === "current") values.superseded_by = null;
    }
    const at = now();
    await this.db.batch(this.set(id, values, at));
    return memoryOf({ ...row, ...values, updated_at: at });
  }

  /**
   * The owner deletes one: the Librarian no longer knows it. What it had replaced is current again,
   * so deleting a wrong correction does not lose the fact it corrected.
   */
  async remove(id: string): Promise<boolean> {
    const row = await this.row(id);
    if (!row) return false;
    const at = now();
    const replaced = await this.db
      .prepare(
        "SELECT id FROM owner_memories WHERE user_id = ? AND superseded_by = ? AND deleted_at IS NULL",
      )
      .bind(this.userId, id)
      .all<{ id: string }>();
    const logged = await this.db
      .prepare(
        "SELECT id FROM activities WHERE user_id = ? AND target_type = 'memory' AND target_id = ?",
      )
      .bind(this.userId, id)
      .all<{ id: string }>();
    await this.db.batch([
      ...replaced.results.flatMap((r) =>
        this.set(r.id, { state: "current", superseded_by: null }, at),
      ),
      this.db
        .prepare(
          // Forgotten means forgotten: the words go, only the row's id stays for sync.
          "UPDATE owner_memories SET deleted_at = ?, updated_at = ?, body = '', quote = NULL WHERE user_id = ? AND id = ?",
        )
        .bind(at, at, this.userId, id),
      // Nor do the copies: what sync replays, and the Librarian's log lines that quoted it.
      this.db
        .prepare(
          "UPDATE changes SET fields = '{}' WHERE user_id = ? AND entity = 'memory' AND entity_id = ?",
        )
        .bind(this.userId, id),
      this.db
        .prepare(
          `UPDATE changes SET fields = json_set(fields, '$.summary', ?, '$.reason', ?)
           WHERE user_id = ? AND entity = 'activity' AND entity_id IN (
             SELECT id FROM activities WHERE user_id = ? AND target_type = 'memory' AND target_id = ?)`,
        )
        .bind(FORGOTTEN_SUMMARY, FORGOTTEN_REASON, this.userId, this.userId, id),
      ...logged.results.map((a) =>
        changeRow(this.db, this.userId, "activity", a.id, {
          summary: FORGOTTEN_SUMMARY,
          reason: FORGOTTEN_REASON,
        }),
      ),
      this.db
        .prepare(
          // The undo steps go too: they hold the words, and undoing would bring them back (#263).
          "UPDATE activities SET summary = ?, reason = ?, undo = '[]', updated_at = ? WHERE user_id = ? AND target_type = 'memory' AND target_id = ?",
        )
        .bind(FORGOTTEN_SUMMARY, FORGOTTEN_REASON, at, this.userId, id),
      changeRow(this.db, this.userId, "memory", id, {}, "delete"),
    ]);
    return true;
  }

  /**
   * The prompt section: current facts, events by date and open tasks by due date, each with its
   * id so a later message can replace one or mark a task done. Today's date is given so the
   * Librarian can tell what is past, near or overdue.
   */
  async promptSection(today = new Date().toISOString().slice(0, 10)): Promise<string> {
    // Each kind is capped on its own, so many facts never crowd out tasks: tasks by due date (overdue
    // first), events coming up first and then the latest past ones.
    const rows = await this.db
      .prepare(
        `SELECT * FROM (
           SELECT ${COLUMNS},
             ROW_NUMBER() OVER (PARTITION BY kind ORDER BY
               CASE WHEN kind = 'event' AND on_date < ?1 THEN 1 ELSE 0 END,
               CASE WHEN kind = 'event' AND on_date < ?1 THEN NULL ELSE COALESCE(on_date, '9999') END,
               on_date DESC, created_at DESC, rowid DESC) AS place,
             COUNT(*) OVER (PARTITION BY kind) AS of_kind
           FROM owner_memories WHERE user_id = ?2 AND deleted_at IS NULL AND state = 'current'
         ) WHERE place <= ?3 ORDER BY kind, place`,
      )
      .bind(today, this.userId, PROMPT_MEMORIES_PER_KIND)
      .all<MemoryRow & { of_kind: number }>();
    if (!rows.results.length) return `Today is ${today} (UTC). (Nothing kept about the owner yet.)`;
    const group = (kind: OwnerMemoryKind, title: string) => {
      const lines = rows.results
        .filter((r) => r.kind === kind)
        .map((r) => {
          const when = r.on_date
            ? kind === "task"
              ? ` (due ${r.on_date}${r.on_date < today ? ", overdue" : ""})`
              : ` (${r.on_date}${r.on_date < today ? ", past" : ""})`
            : "";
          return `- [memory:${r.id}] ${r.body}${when}`;
        });
      if (!lines.length) return null;
      const all = rows.results.find((r) => r.kind === kind)?.of_kind ?? lines.length;
      const more = all > lines.length ? `\n(${all - lines.length} more not shown.)` : "";
      return `${title}:\n${lines.join("\n")}${more}`;
    };
    return [
      `Today is ${today} (UTC).`,
      group("fact", "Facts"),
      group("event", "Events"),
      group("task", "Open tasks"),
    ]
      .filter(Boolean)
      .join("\n");
  }
}
