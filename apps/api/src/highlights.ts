/**
 * Highlights and notes for one user's library. Every query filters on the user, and every write
 * is in a D1 batch with its change-log row (docs/data-model.md, "Rules").
 */
import { rectsFor } from "@library/reader/layout";
import { reanchor, type Selector, timeAt } from "@library/reader/text";
import type {
  Block,
  Capture,
  Highlight,
  HighlightKind,
  Note,
  NoteTarget,
  PageRect,
  PdfLayout,
  Position,
  TimeRange,
} from "@library/schema";
import { changeRow } from "./changes";
import { pendingStatements } from "./encyclopedia/pending";
import { indexStatements, unindexStatements } from "./search";
import { touchStatements } from "./touch";
import { newId, now } from "./util";

export interface HighlightRow {
  id: string;
  item_id: string;
  quote: string;
  prefix: string;
  suffix: string;
  start_offset: number | null;
  end_offset: number | null;
  time_start: number | null;
  time_end: number | null;
  rects: string | null;
  kind: HighlightKind;
  source: string | null;
  media_type: string | null;
  moment: number | null;
  description: string | null;
  description_status: Capture["descriptionStatus"] | null;
  created_at: number;
  updated_at: number;
}

export interface NoteRow {
  id: string;
  item_id: string | null;
  /** Notes on a page are stored as 'concept_page', the name the table allows (decision 257). */
  target_type: NoteTarget | "concept_page";
  target_id: string;
  body: string;
  created_at: number;
  updated_at: number;
}

export const HIGHLIGHT_COLUMNS =
  "id, item_id, quote, prefix, suffix, start_offset, end_offset, time_start, time_end, rects, kind, source, media_type, moment, description, description_status, created_at, updated_at";
export const NOTE_COLUMNS = "id, item_id, target_type, target_id, body, created_at, updated_at";

export function toHighlight(row: HighlightRow): Highlight {
  return {
    id: row.id,
    itemId: row.item_id,
    kind: row.kind,
    quote: row.quote,
    prefix: row.prefix,
    suffix: row.suffix,
    position:
      row.start_offset === null || row.end_offset === null
        ? null
        : { start: row.start_offset, end: row.end_offset },
    time:
      row.time_start === null || row.time_end === null
        ? null
        : { start: row.time_start, end: row.time_end },
    rects: row.rects ? (JSON.parse(row.rects) as PageRect[]) : null,
    capture:
      row.kind === "text"
        ? null
        : {
            source: row.source,
            mediaType: row.media_type,
            at: row.moment,
            description: row.description,
            descriptionStatus: row.description_status ?? "pending",
          },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toNote(row: NoteRow): Note {
  return {
    id: row.id,
    itemId: row.item_id,
    targetType: row.target_type === "concept_page" ? "page" : row.target_type,
    targetId: row.target_id,
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function fields<T extends { id: string }>(entity: T): Record<string, unknown> {
  const { id: _id, ...rest } = entity;
  return rest;
}

/** Links that touch highlight `?2` of user `?1` and are not deleted. */
const HIGHLIGHT_LINKS = `user_id = ?1 AND deleted_at IS NULL
  AND ((source_type = 'highlight' AND source_id = ?2) OR (target_type = 'highlight' AND target_id = ?2))`;

export class Highlights {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  /** An item's highlights in reading order (those that could not be re-anchored last). */
  async list(itemId: string): Promise<Highlight[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${HIGHLIGHT_COLUMNS} FROM highlights WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL
         ORDER BY start_offset IS NULL, start_offset, created_at`,
      )
      .bind(this.userId, itemId)
      .all<HighlightRow>();
    return results.map(toHighlight);
  }

  async get(id: string): Promise<Highlight | null> {
    const row = await this.db
      .prepare(
        `SELECT ${HIGHLIGHT_COLUMNS} FROM highlights WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<HighlightRow>();
    return row ? toHighlight(row) : null;
  }

  /**
   * Creates a highlight at a selector already found in the content, with an optional note.
   * `place` is where the passage is in the media (a transcript) or on the pages (a PDF).
   */
  async create(
    itemId: string,
    selector: Selector & { position: Position },
    noteBody?: string,
    place: { time?: TimeRange | null; rects?: PageRect[] | null } = {},
    /** More statements for the same transaction, such as an activity record (decision 172). */
    extra: (highlight: Highlight, note: Note | null) => D1PreparedStatement[] = () => [],
  ): Promise<{ highlight: Highlight; note: Note | null }> {
    const at = now();
    const highlight: Highlight = {
      id: newId(),
      itemId,
      quote: selector.quote,
      prefix: selector.prefix,
      suffix: selector.suffix,
      position: selector.position,
      kind: "text",
      time: place.time ?? null,
      rects: place.rects?.length ? place.rects : null,
      capture: null,
      createdAt: at,
      updatedAt: at,
    };
    const note: Note | null = noteBody
      ? {
          id: newId(),
          itemId,
          targetType: "highlight",
          targetId: highlight.id,
          body: noteBody,
          createdAt: at,
          updatedAt: at,
        }
      : null;
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, start_offset, end_offset, time_start, time_end, rects, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          highlight.id,
          this.userId,
          itemId,
          highlight.quote,
          highlight.prefix,
          highlight.suffix,
          selector.position.start,
          selector.position.end,
          highlight.time?.start ?? null,
          highlight.time?.end ?? null,
          highlight.rects ? JSON.stringify(highlight.rects) : null,
          at,
          at,
        ),
      changeRow(this.db, this.userId, "highlight", highlight.id, fields(highlight)),
      ...indexStatements(
        this.db,
        this.userId,
        "highlight",
        highlight.id,
        itemId,
        "",
        highlight.quote,
      ),
      // The connect stage links the highlight; the Encyclopedia takes it in once activity settles.
      this.db
        .prepare(
          `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, created_at, updated_at)
           VALUES (?, ?, ?, 'connect', ?, 'queued', ?, ?)`,
        )
        .bind(newId(), this.userId, itemId, highlight.id, at, at),
      ...(note ? this.noteInsert(note) : []),
      this.db
        .prepare(
          "INSERT INTO events (id, user_id, kind, target_type, target_id, created_at) VALUES (?, ?, 'highlighted', 'highlight', ?, ?)",
        )
        .bind(newId(), this.userId, highlight.id, at),
      ...touchStatements(this.db, this.userId, itemId, at),
      ...pendingStatements(this.db, this.userId, "item", itemId, "highlighted", at),
      ...extra(highlight, note),
    ]);
    return { highlight, note };
  }

  /**
   * Creates a capture (decision 217) whose media is already stored at `mediaKey` (or is still to be
   * made, for a video frame). Like a highlight it is a synced entity, searchable by its text, and
   * goes to the connect stage, which writes its description first.
   */
  async createCapture(
    id: string,
    itemId: string,
    input: {
      kind: Exclude<HighlightKind, "text">;
      quote: string;
      time: TimeRange | null;
      rects: PageRect[] | null;
      capture: Capture;
      mediaKey: string | null;
    },
    noteBody?: string,
  ): Promise<{ highlight: Highlight; note: Note | null }> {
    const at = now();
    const highlight: Highlight = {
      id,
      itemId,
      kind: input.kind,
      quote: input.quote,
      prefix: "",
      suffix: "",
      position: null,
      time: input.time,
      rects: input.rects?.length ? input.rects : null,
      capture: input.capture,
      createdAt: at,
      updatedAt: at,
    };
    const note: Note | null = noteBody
      ? {
          id: newId(),
          itemId,
          targetType: "highlight",
          targetId: id,
          body: noteBody,
          createdAt: at,
          updatedAt: at,
        }
      : null;
    const { capture } = input;
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO highlights (id, user_id, item_id, kind, quote, prefix, suffix, time_start, time_end, rects,
             source, media_key, media_type, moment, description, description_status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          this.userId,
          itemId,
          input.kind,
          input.quote,
          highlight.time?.start ?? null,
          highlight.time?.end ?? null,
          highlight.rects ? JSON.stringify(highlight.rects) : null,
          capture.source,
          input.mediaKey,
          capture.mediaType,
          capture.at,
          capture.description,
          capture.descriptionStatus,
          at,
          at,
        ),
      changeRow(this.db, this.userId, "highlight", id, fields(highlight)),
      ...indexStatements(this.db, this.userId, "highlight", id, itemId, "", input.quote),
      ...(capture.descriptionStatus === "pending"
        ? [
            this.db
              .prepare(
                `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, created_at, updated_at)
                 VALUES (?, ?, ?, 'connect', ?, 'queued', ?, ?)`,
              )
              .bind(newId(), this.userId, itemId, id, at, at),
          ]
        : []),
      ...(note ? this.noteInsert(note) : []),
      this.db
        .prepare(
          "INSERT INTO events (id, user_id, kind, target_type, target_id, created_at) VALUES (?, ?, 'highlighted', 'highlight', ?, ?)",
        )
        .bind(newId(), this.userId, id, at),
      ...touchStatements(this.db, this.userId, itemId, at),
      ...pendingStatements(this.db, this.userId, "item", itemId, "captured", at),
    ]);
    return { highlight, note };
  }

  /** Where a capture's media is stored, if it has any. */
  async mediaOf(id: string): Promise<{ key: string; mediaType: string } | null> {
    const row = await this.db
      .prepare(
        "SELECT media_key, media_type FROM highlights WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
      )
      .bind(this.userId, id)
      .first<{ media_key: string | null; media_type: string | null }>();
    return row?.media_key && row.media_type
      ? { key: row.media_key, mediaType: row.media_type }
      : null;
  }

  /**
   * Statements that record a capture's media and description, and put its search entry in step:
   * its text and its description are both searchable.
   */
  /**
   * Writes a capture's media or description, unless the capture was deleted meanwhile (a slow
   * describe can finish after the owner deleted it). False when nothing was written, so no change
   * row or search entry brings a deleted capture back.
   */
  async updateCapture(
    highlight: Highlight,
    change: Parameters<Highlights["captureUpdate"]>[1],
  ): Promise<boolean> {
    if (!(await this.get(highlight.id))) return false;
    await this.db.batch(this.captureUpdate(highlight, change));
    return true;
  }

  private captureUpdate(
    highlight: Highlight,
    change: {
      mediaKey?: string;
      mediaType?: string;
      description?: string | null;
      descriptionStatus: Capture["descriptionStatus"];
    },
  ): D1PreparedStatement[] {
    const at = now();
    const capture: Capture = {
      ...(highlight.capture as Capture),
      ...(change.mediaType ? { mediaType: change.mediaType } : {}),
      ...(change.description !== undefined ? { description: change.description } : {}),
      descriptionStatus: change.descriptionStatus,
    };
    return [
      this.db
        .prepare(
          `UPDATE highlights SET media_key = COALESCE(?, media_key), media_type = ?, description = ?,
             description_status = ?, updated_at = ? WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
        )
        .bind(
          change.mediaKey ?? null,
          capture.mediaType,
          capture.description,
          capture.descriptionStatus,
          at,
          this.userId,
          highlight.id,
        ),
      changeRow(this.db, this.userId, "highlight", highlight.id, { capture, updatedAt: at }),
      ...indexStatements(
        this.db,
        this.userId,
        "highlight",
        highlight.id,
        highlight.itemId,
        "",
        [highlight.quote, capture.description ?? ""].filter(Boolean).join("\n\n"),
      ),
    ];
  }

  /** Removes a highlight and its note (soft delete). False if there is no such highlight. */
  async remove(id: string): Promise<boolean> {
    const highlight = await this.get(id);
    if (!highlight) return false;
    const note = await this.noteOn("highlight", id);
    const { results: links } = await this.db
      .prepare(`SELECT id FROM links WHERE ${HIGHLIGHT_LINKS}`)
      .bind(this.userId, id)
      .all<{ id: string }>();
    const at = now();
    await this.db.batch([
      this.db
        .prepare(
          "UPDATE highlights SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?",
        )
        .bind(at, at, this.userId, id),
      changeRow(this.db, this.userId, "highlight", id, {}, "delete"),
      ...unindexStatements(this.db, this.userId, "highlight", id),
      ...(note ? this.noteDelete(note.id, at) : []),
      // Its links go with it (#261).
      ...links.map((link) => changeRow(this.db, this.userId, "link", link.id, {}, "delete")),
      this.db
        .prepare(`UPDATE links SET deleted_at = ?3, updated_at = ?3 WHERE ${HIGHLIGHT_LINKS}`)
        .bind(this.userId, id, at),
    ]);
    return true;
  }

  /**
   * Statements that move an item's highlights onto regenerated content, given its new text
   * model and blocks. Highlights whose passage is gone keep their quote and lose their position.
   * Their time follows the blocks (transcripts); their rectangles follow `layout` (PDFs), or stay
   * as they were when there is none.
   */
  async reanchorStatements(
    itemId: string,
    text: string,
    at: number,
    blocks: Block[] = [],
    layout: PdfLayout | null = null,
  ) {
    const statements: D1PreparedStatement[] = [];
    for (const highlight of await this.list(itemId)) {
      // A capture keeps its media, source and place: re-extraction never moves or loses it.
      if (highlight.kind !== "text") continue;
      const moved = reanchor(text, highlight);
      const time = moved.position ? timeAt(blocks, moved.position) : null;
      const rects = layout
        ? moved.position
          ? rectsFor(layout, moved.position)
          : null
        : highlight.rects;
      const same =
        moved.quote === highlight.quote &&
        moved.prefix === highlight.prefix &&
        moved.suffix === highlight.suffix &&
        moved.position?.start === highlight.position?.start &&
        moved.position?.end === highlight.position?.end &&
        JSON.stringify(time) === JSON.stringify(highlight.time) &&
        JSON.stringify(rects) === JSON.stringify(highlight.rects);
      if (same) continue;
      statements.push(
        this.db
          .prepare(
            `UPDATE highlights SET quote = ?, prefix = ?, suffix = ?, start_offset = ?, end_offset = ?,
               time_start = ?, time_end = ?, rects = ?, updated_at = ?
             WHERE user_id = ? AND id = ?`,
          )
          .bind(
            moved.quote,
            moved.prefix,
            moved.suffix,
            moved.position?.start ?? null,
            moved.position?.end ?? null,
            time?.start ?? null,
            time?.end ?? null,
            rects?.length ? JSON.stringify(rects) : null,
            at,
            this.userId,
            highlight.id,
          ),
        ...indexStatements(
          this.db,
          this.userId,
          "highlight",
          highlight.id,
          itemId,
          "",
          moved.quote,
        ),
        changeRow(this.db, this.userId, "highlight", highlight.id, {
          quote: moved.quote,
          prefix: moved.prefix,
          suffix: moved.suffix,
          position: moved.position,
          time,
          rects: rects?.length ? rects : null,
          updatedAt: at,
        }),
      );
    }
    return statements;
  }

  /** Every note on an item or on one of its highlights. */
  async notes(itemId: string): Promise<Note[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${NOTE_COLUMNS} FROM notes WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL ORDER BY created_at`,
      )
      .bind(this.userId, itemId)
      .all<NoteRow>();
    return results.map(toNote);
  }

  async getNote(id: string): Promise<Note | null> {
    const row = await this.db
      .prepare(
        `SELECT ${NOTE_COLUMNS} FROM notes WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<NoteRow>();
    return row ? toNote(row) : null;
  }

  /** The note on a highlight, if it has one. */
  noteOf(highlightId: string): Promise<Note | null> {
    return this.noteOn("highlight", highlightId);
  }

  private async noteOn(targetType: NoteTarget, targetId: string): Promise<Note | null> {
    const row = await this.db
      .prepare(
        `SELECT ${NOTE_COLUMNS} FROM notes WHERE user_id = ? AND target_type = ? AND target_id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, targetType, targetId)
      .first<NoteRow>();
    return row ? toNote(row) : null;
  }

  /**
   * Adds a note to an item or highlight of this user. "missing" if the target is not found,
   * "exists" if the highlight already has a note.
   */
  async addNote(
    targetType: NoteTarget,
    targetId: string,
    body: string,
    itemExists: (id: string) => Promise<boolean>,
    /** More statements for the same transaction, such as an activity record (decision 172). */
    extra: (note: Note) => D1PreparedStatement[] = () => [],
  ): Promise<Note | "missing" | "exists"> {
    let itemId: string | null;
    if (targetType === "highlight") {
      const highlight = await this.get(targetId);
      if (!highlight) return "missing";
      if (await this.noteOn("highlight", targetId)) return "exists";
      itemId = highlight.itemId;
    } else if (targetType === "page") {
      const page = await this.db
        .prepare("SELECT id FROM pages WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
        .bind(this.userId, targetId)
        .first();
      if (!page) return "missing";
      itemId = null;
    } else {
      if (!(await itemExists(targetId))) return "missing";
      itemId = targetId;
    }
    const at = now();
    const note: Note = {
      id: newId(),
      itemId,
      targetType,
      targetId,
      body,
      createdAt: at,
      updatedAt: at,
    };
    try {
      await this.db.batch([
        ...this.noteInsert(note),
        ...(itemId ? touchStatements(this.db, this.userId, itemId, at) : []),
        ...(itemId
          ? pendingStatements(this.db, this.userId, "item", itemId, "note added", at)
          : []),
        ...extra(note),
      ]);
    } catch (error) {
      // A concurrent request added the highlight's note first (unique index).
      if (/UNIQUE/i.test((error as Error).message)) return "exists";
      throw error;
    }
    return note;
  }

  /**
   * `made` is when the member wrote it: a note edited since then stays as it is (decision 1106).
   * One that was only added is never later than its edit, even when both were made offline and the
   * API saw the first of them after the second was written.
   */
  async editNote(id: string, body: string, made?: number): Promise<Note | null> {
    const note = await this.getNote(id);
    if (!note) return null;
    const at = made ?? now();
    if (note.updatedAt > at && note.updatedAt !== note.createdAt) return note;
    await this.db.batch([
      this.db
        .prepare("UPDATE notes SET body = ?, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(body, at, this.userId, id),
      changeRow(this.db, this.userId, "note", id, { body, updatedAt: at }),
      ...indexStatements(this.db, this.userId, "note", id, note.itemId, "", body),
      ...(note.itemId
        ? pendingStatements(this.db, this.userId, "item", note.itemId, "note changed", at)
        : []),
    ]);
    return { ...note, body, updatedAt: at };
  }

  async removeNote(id: string): Promise<boolean> {
    if (!(await this.getNote(id))) return false;
    await this.db.batch(this.noteDelete(id, now()));
    return true;
  }

  private noteInsert(note: Note): D1PreparedStatement[] {
    return [
      this.db
        .prepare(
          `INSERT INTO notes (id, user_id, item_id, target_type, target_id, body, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          note.id,
          this.userId,
          note.itemId,
          note.targetType === "page" ? "concept_page" : note.targetType,
          note.targetId,
          note.body,
          note.createdAt,
          note.updatedAt,
        ),
      changeRow(this.db, this.userId, "note", note.id, fields(note)),
      ...indexStatements(this.db, this.userId, "note", note.id, note.itemId, "", note.body),
    ];
  }

  private noteDelete(id: string, at: number): D1PreparedStatement[] {
    return [
      this.db
        .prepare("UPDATE notes SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, at, this.userId, id),
      changeRow(this.db, this.userId, "note", id, {}, "delete"),
      ...unindexStatements(this.db, this.userId, "note", id),
    ];
  }

  /** The owner's notes on a page, oldest first. */
  async pageNotes(pageId: string): Promise<Note[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${NOTE_COLUMNS} FROM notes WHERE user_id = ? AND target_type = 'concept_page' AND target_id = ? AND deleted_at IS NULL ORDER BY created_at`,
      )
      .bind(this.userId, pageId)
      .all<NoteRow>();
    return results.map(toNote);
  }
}
