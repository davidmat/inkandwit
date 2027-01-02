/**
 * The owner's comments on pages (decision 216). A comment is on a passage, anchored by its quote
 * and the text around it like a highlight so it is found again after a revision, or on the whole
 * page; a Topic is commented on through its Topic page. The Librarian answers with a revision and
 * a reply, which closes the thread; a reply from the owner reopens it.
 */
import { pageWords } from "@library/reader/page";
import { anchor } from "@library/reader/text";
import type {
  ActivityOrigin,
  CommentKind,
  CommentMark,
  CommentMessage,
  CommentMove,
  CommentState,
  PageComment,
} from "@library/schema";
import { changeRow } from "../changes";
import { dayStart } from "../fair-use";
import { newId, now } from "../util";

interface CommentRow {
  id: string;
  page_id: string;
  kind: CommentKind;
  mark: CommentMark | null;
  quote: string | null;
  prefix: string;
  suffix: string;
  body: string;
  author: "owner" | "assistant";
  origin: string | null;
  state: CommentState;
  tried_at: number | null;
  tries: number;
  rested_at: number | null;
  created_at: number;
  updated_at: number;
}

const COLUMNS =
  "id, page_id, kind, mark, quote, prefix, suffix, body, author, origin, state, tried_at, tries, rested_at, created_at, updated_at";

/** A comment nobody answered is asked about again after this long. */
export const ASK_AGAIN_MS = 3600_000;
/** While fair use holds the Librarian back, once a day is enough to see whether it does still. */
export const REST_MS = 24 * 3600_000;
/** How often the Librarian is asked about one comment before its thread says it did not manage. */
export const MAX_TRIES = 3;
/** A run asked for less than this ago may still be writing its answer. */
const ANSWERING_MS = 15 * 60_000;

/** SQL: when a comment that waits is to be asked about again. */
export const askAgainAt = (alias: string) =>
  `CASE WHEN COALESCE(${alias}.rested_at, 0) > COALESCE(${alias}.tried_at, 0) THEN ${alias}.rested_at + ${REST_MS}
     ELSE COALESCE(${alias}.tried_at, ${alias}.updated_at) + ${ASK_AGAIN_MS} END`;

export interface NewComment {
  kind: CommentKind;
  mark?: CommentMark | undefined;
  body: string;
  passage?: { quote: string; prefix: string; suffix: string } | undefined;
}

/**
 * What outside assistants may comment in a day, all of them together (decision 1816): each comment
 * is a run the owner pays for. The owner's own are not counted.
 */
export const ASSISTANT_COMMENTS_A_DAY = 40;
/** An assistant's comment past that number: nothing of it was written. */
export class EnoughComments extends Error {}

export class Comments {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  async row(id: string): Promise<CommentRow | null> {
    return this.db
      .prepare(
        `SELECT ${COLUMNS} FROM page_comments WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<CommentRow>();
  }

  /** The comments on a page, each re-anchored in the page's current body. */
  async forPage(pageId: string, body: string): Promise<PageComment[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM page_comments WHERE user_id = ? AND page_id = ? AND deleted_at IS NULL ORDER BY created_at`,
      )
      .bind(this.userId, pageId)
      .all<CommentRow>();
    if (!results.length) return [];
    const { results: messages } = await this.db
      .prepare(
        // From the page's comments to their messages: written the other way round, the planner
        // read every member's messages to find this page's (the load rig, decision 993).
        `SELECT m.id, m.comment_id, m.author, m.body, m.revision, m.created_at FROM page_comments c
         CROSS JOIN page_comment_messages m ON m.comment_id = c.id
         WHERE c.user_id = ?1 AND c.page_id = ?2 AND m.user_id = ?1 ORDER BY m.created_at, m.id`,
      )
      .bind(this.userId, pageId)
      .all<{
        id: string;
        comment_id: string;
        author: CommentMessage["author"];
        body: string;
        revision: number | null;
        created_at: number;
      }>();
    const moves = await this.moves(results.map((r) => r.id));
    return results.map((row) =>
      toComment(
        row,
        body,
        messages
          .filter((m) => m.comment_id === row.id)
          .map((m) => ({
            id: m.id,
            author: m.author,
            body: m.body,
            revision: m.revision,
            createdAt: m.created_at,
          })),
        moves.get(row.id) ?? [],
      ),
    );
  }

  /**
   * The moves the Librarian made on items for these comments (its activity records carry the
   * comment as their origin), each with the item as it is now.
   */
  private async moves(commentIds: string[]): Promise<Map<string, CommentMove[]>> {
    const byComment = new Map<string, CommentMove[]>();
    if (!commentIds.length) return byComment;
    const { results } = await this.db
      .prepare(
        // Found by the comment (`activities_comment`), and put in order below: asked for in order,
        // the member's whole activity log is read to find them (issue #505).
        `SELECT a.id, a.action, a.target_id, a.undone_at, a.created_at,
                json_extract(a.origin, '$.commentId') AS comment_id,
                i.title, i.url, i.shelf, i.deleted_at
         FROM activities a JOIN items i ON i.id = a.target_id AND i.user_id = a.user_id
         WHERE a.user_id = ? AND a.target_type = 'item' AND json_extract(a.origin, '$.via') = 'comment'
           AND a.action IN ('archive_item', 'mark_done', 'move_to_deleted')
           AND json_extract(a.origin, '$.commentId') IN (SELECT value FROM json_each(?))`,
      )
      .bind(this.userId, JSON.stringify(commentIds))
      .all<{
        id: string;
        action: CommentMove["action"];
        target_id: string;
        undone_at: number | null;
        created_at: number;
        comment_id: string;
        title: string | null;
        url: string;
        shelf: NonNullable<CommentMove["shelf"]>;
        deleted_at: number | null;
      }>();
    results.sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const r of results) {
      const list = byComment.get(r.comment_id) ?? [];
      list.push({
        activityId: r.id,
        action: r.action,
        itemId: r.target_id,
        title: r.title ?? r.url,
        shelf: r.deleted_at ? null : r.shelf,
        undone: r.undone_at !== null,
      });
      byComment.set(r.comment_id, list);
    }
    return byComment;
  }

  async get(id: string): Promise<PageComment | null> {
    const row = await this.row(id);
    if (!row) return null;
    const page = await this.db
      .prepare("SELECT body FROM pages WHERE user_id = ? AND id = ?")
      .bind(this.userId, row.page_id)
      .first<{ body: string }>();
    return (await this.forPage(row.page_id, page?.body ?? "")).find((c) => c.id === id) ?? null;
  }

  /** Adds a comment from the owner, or from an outside assistant (an MCP client, decision 221). */
  async create(
    pageId: string,
    input: NewComment,
    author: "owner" | "assistant" = "owner",
    origin: ActivityOrigin | null = null,
    extra?: (commentId: string, at: number) => D1PreparedStatement[],
  ): Promise<PageComment | "missing"> {
    const page = await this.db
      .prepare("SELECT id, body FROM pages WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
      .bind(this.userId, pageId)
      .first<{ id: string; body: string }>();
    if (!page) return "missing";
    const at = now();
    const id = newId();
    const mark = input.kind === "mark" ? (input.mark ?? "key") : null;
    const writes = this.db.batch([
      this.db
        .prepare(
          // An assistant's comments are counted in the statement that stores one (decision 1816).
          // Past the day's number the row has no state, which the table refuses, and with it all
          // the batch would write.
          `INSERT INTO page_comments (id, user_id, page_id, kind, mark, quote, prefix, suffix, body, author, origin, state, created_at, updated_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11,
             CASE WHEN ?10 = 'owner' OR (SELECT COUNT(*) FROM page_comments
               WHERE user_id = ?2 AND author = 'assistant' AND created_at >= ?13) < ?14 THEN 'open' END,
             ?12, ?12`,
        )
        .bind(
          id,
          this.userId,
          pageId,
          input.kind,
          mark,
          input.passage?.quote ?? null,
          input.passage?.prefix ?? "",
          input.passage?.suffix ?? "",
          input.body,
          author,
          origin ? JSON.stringify(origin) : null,
          at,
          dayStart(at),
          ASSISTANT_COMMENTS_A_DAY,
        ),
      this.message(id, author, input.body, null, at),
      changeRow(this.db, this.userId, "page_comment", id, {
        pageId,
        kind: input.kind,
        mark,
        quote: input.passage?.quote ?? null,
        body: input.body,
        author,
        state: "open",
        createdAt: at,
        updatedAt: at,
      }),
      ...(extra?.(id, at) ?? []),
    ]);
    try {
      await writes;
    } catch (error) {
      if (/NOT NULL constraint failed: page_comments\.state/.test(String(error)))
        throw new EnoughComments();
      throw error;
    }
    return (await this.get(id)) as PageComment;
  }

  /** The owner's reply: it reopens the thread, and the Librarian answers again. */
  async reply(commentId: string, body: string): Promise<PageComment | "missing"> {
    const row = await this.row(commentId);
    if (!row) return "missing";
    const at = now();
    await this.db.batch([
      this.message(commentId, "owner", body, null, at),
      ...this.setState(commentId, "reopened", at),
    ]);
    return (await this.get(commentId)) as PageComment;
  }

  /** The Librarian's answer: its reply, the revision it answered with, and the thread closes. */
  async answer(commentId: string, reply: string): Promise<PageComment | "missing"> {
    const row = await this.row(commentId);
    if (!row) return "missing";
    const page = await this.db
      .prepare("SELECT revision FROM pages WHERE user_id = ? AND id = ?")
      .bind(this.userId, row.page_id)
      .first<{ revision: number }>();
    const at = now();
    await this.db.batch([
      this.message(commentId, "librarian", reply, page?.revision ?? null, at),
      ...this.setState(commentId, "answered", at),
    ]);
    return (await this.get(commentId)) as PageComment;
  }

  private message(
    commentId: string,
    author: CommentMessage["author"],
    body: string,
    revision: number | null,
    at: number,
  ): D1PreparedStatement {
    return this.db
      .prepare(
        "INSERT INTO page_comment_messages (id, user_id, comment_id, author, body, revision, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(newId(), this.userId, commentId, author, body, revision, at);
  }

  private setState(commentId: string, state: CommentState, at: number): D1PreparedStatement[] {
    return [
      this.db
        .prepare(
          // New words, or an answer: what was tried before them no longer counts.
          "UPDATE page_comments SET state = ?, updated_at = ?, tried_at = NULL, tries = 0, rested_at = NULL WHERE user_id = ? AND id = ?",
        )
        .bind(state, at, this.userId, commentId),
      changeRow(this.db, this.userId, "page_comment", commentId, { state, updatedAt: at }),
    ];
  }

  /** The Librarian was asked about the comment at `at`. A try counted since then is not counted again. */
  async tried(id: string, at = now()): Promise<void> {
    await this.db
      .prepare(
        "UPDATE page_comments SET tried_at = ?, tries = tries + 1 WHERE user_id = ? AND id = ? AND COALESCE(tried_at, -1) < ?",
      )
      .bind(at, this.userId, id, at)
      .run();
  }

  /** Fair use put the answer off, which is no failed try. */
  async rested(id: string, at = now()): Promise<void> {
    await this.db
      .prepare("UPDATE page_comments SET rested_at = ? WHERE user_id = ? AND id = ?")
      .bind(at, this.userId, id)
      .run();
  }

  /** The comments to ask about again, the one that waits longest first (decision 1836). */
  async due(at: number, limit = 5): Promise<{ id: string; tries: number }[]> {
    const { results } = await this.db
      .prepare(
        `SELECT c.id, c.tries FROM page_comments c INDEXED BY page_comments_waiting
         WHERE c.user_id = ? AND c.state <> 'answered' AND c.deleted_at IS NULL AND ${askAgainAt("c")} <= ?
         ORDER BY c.updated_at LIMIT ?`,
      )
      .bind(this.userId, at, limit)
      .all<{ id: string; tries: number }>();
    return results;
  }

  /**
   * Closes a comment whose run ended without answering it, unless somebody wrote in the thread
   * since the run began: those words have a run of their own.
   */
  async closeUnanswered(id: string, since: number, reply: string): Promise<void> {
    const row = await this.row(id);
    if (!row || row.state === "answered") return;
    const newer = await this.db
      .prepare(
        "SELECT 1 FROM page_comment_messages WHERE user_id = ? AND comment_id = ? AND author <> 'librarian' AND created_at > ? LIMIT 1",
      )
      .bind(this.userId, id, since)
      .first();
    if (!newer) await this.answer(id, reply);
  }
}

/** Why a comment still has no answer (decision 1836). */
function waits(row: CommentRow, at: number): PageComment["waits"] {
  if (row.state === "answered") return null;
  if ((row.rested_at ?? 0) > (row.tried_at ?? 0)) return "resting";
  return (row.tried_at ?? row.updated_at) > at - ANSWERING_MS ? "answering" : "again";
}

function toComment(
  row: CommentRow,
  body: string,
  messages: CommentMessage[],
  moves: CommentMove[],
): PageComment {
  const position = row.quote
    ? anchor(body, { quote: row.quote, prefix: row.prefix, suffix: row.suffix, position: null })
    : null;
  return {
    id: row.id,
    pageId: row.page_id,
    kind: row.kind,
    mark: row.mark,
    quote: row.quote,
    // A passage of more than one sentence, or with bold in it, is in the page's words and not in its
    // source, where the citations stand between them.
    anchored: position !== null || (!!row.quote && pageWords(body).includes(row.quote)),
    start: position?.start ?? null,
    end: position?.end ?? null,
    author: row.author,
    origin: row.origin ? (JSON.parse(row.origin) as ActivityOrigin) : null,
    state: row.state,
    waits: waits(row, now()),
    messages,
    moves,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
