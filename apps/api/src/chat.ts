/**
 * Chat: the owner's single, continuing conversation with the Librarian (decisions 211 and 228).
 * Messages are stored here; each one the owner (or an outside assistant) sends starts a Librarian
 * run in the user's Durable Object, which writes its answer back into the answer message as it
 * goes, so the conversation survives a reload and an interrupted run. Messages are kept for 7 days;
 * what must outlive them lives in the Librarian's notes (standing instructions) and in answer
 * pages.
 */

import type {
  Card,
  ChatAuthor,
  ChatHistory,
  ChatMessage,
  ChatStatus,
  Citation,
} from "@library/schema";
import { splitOutside, withCitations } from "./agent/answer";
import { Cards } from "./cards";
import { isClosed } from "./store/moving";
import { newId, now } from "./util";

const DAY = 24 * 3600_000;
/** How long Chat keeps messages (decision 228). */
export const KEEP_DAYS = 7;
export const KEEP_MS = KEEP_DAYS * DAY;
/** An answer still not written after this long is marked failed. */
export const ANSWER_TIMEOUT_MS = 10 * 60_000;
/** The most earlier messages a Chat run is shown. */
export const HISTORY_IN_PROMPT = 30;

interface MessageRow {
  id: string;
  author: ChatAuthor;
  author_name: string | null;
  body: string;
  outside: string | null;
  citations: string;
  steps: string;
  status: ChatStatus;
  reply_to: string | null;
  card_id: string | null;
  page_id: string | null;
  run_id: string | null;
  created_at: number;
}

const COLUMNS =
  "id, author, author_name, body, outside, citations, steps, status, reply_to, card_id, page_id, run_id, created_at";

/** Removes messages older than 7 days, for one user or (from the cron trigger) everyone. */
export async function pruneChat(db: D1Database, at = now(), userId?: string): Promise<number> {
  const result = await db
    .prepare("DELETE FROM chat_messages WHERE created_at < ? AND (? IS NULL OR user_id = ?)")
    .bind(at - KEEP_MS, userId ?? null, userId ?? null)
    .run();
  return result.meta.changes ?? 0;
}

export class Chat {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  /** The last 7 days, oldest first, with the cards each exchange shows. */
  async list(at = now()): Promise<ChatHistory> {
    // The tidying a read does waits while the library is being moved (#560): it is read as it is.
    if (!isClosed(this.db)) {
      await pruneChat(this.db, at, this.userId);
      await this.db
        .prepare(
          "UPDATE chat_messages SET status = 'failed', updated_at = ? WHERE user_id = ? AND status IN ('pending', 'answering') AND updated_at < ?",
        )
        .bind(at, this.userId, at - ANSWER_TIMEOUT_MS)
        .run();
    }
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM chat_messages WHERE user_id = ? ORDER BY created_at, id LIMIT 500`,
      )
      .bind(this.userId)
      .all<MessageRow>();
    return { messages: await this.toMessages(results), keepDays: KEEP_DAYS };
  }

  async message(id: string): Promise<ChatMessage | null> {
    const row = await this.row(id);
    return row ? ((await this.toMessages([row]))[0] ?? null) : null;
  }

  /**
   * A cheap fingerprint of a message as it stands, in one query: `key` changes whenever its
   * steps, status, page or cards change, and `body` is its text. The stream polls this; it reads
   * the whole message (several queries) only when `key` moves, and while only the text grows, as
   * it does word by word (decision 324), it sends the text from this query alone. A long answer
   * so stays well under D1's per-request query limit (decision 291).
   */
  async version(id: string): Promise<{ key: string; body: string } | null> {
    const row = await this.db
      .prepare(
        `SELECT status, length(steps) AS steps, page_id,
           (SELECT COUNT(*) || ':' || COALESCE(MAX(c.updated_at), 0) FROM cards c
            WHERE c.user_id = m.user_id AND c.chat_message_id = m.id AND c.deleted_at IS NULL) AS cards,
           body
         FROM chat_messages m WHERE m.user_id = ? AND m.id = ?`,
      )
      .bind(this.userId, id)
      .first<{
        status: string;
        steps: number;
        page_id: string | null;
        cards: string;
        body: string;
      }>();
    if (!row) return null;
    return { key: [row.status, row.steps, row.page_id, row.cards].join("|"), body: row.body };
  }

  row(id: string): Promise<MessageRow | null> {
    return this.db
      .prepare(`SELECT ${COLUMNS} FROM chat_messages WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<MessageRow>();
  }

  private async toMessages(rows: MessageRow[]): Promise<ChatMessage[]> {
    const cards = new Cards(this.db, this.userId);
    const shown = await cards.ofMessages(
      rows.filter((r) => r.author === "librarian").map((r) => r.id),
    );
    const subjects = new Map<string, Card | null>();
    for (const row of rows)
      if (row.card_id && !subjects.has(row.card_id))
        subjects.set(row.card_id, await cards.get(row.card_id));
    return rows.map((row) => ({
      id: row.id,
      author: row.author,
      authorName: row.author_name,
      body: row.body,
      outside: row.outside,
      citations: JSON.parse(row.citations) as Citation[],
      steps: JSON.parse(row.steps) as string[],
      status: row.status,
      replyTo: row.reply_to,
      subject: row.card_id ? (subjects.get(row.card_id) ?? null) : null,
      cards: shown.get(row.id) ?? [],
      pageId: row.page_id,
      createdAt: row.created_at,
    }));
  }

  /**
   * Stores a message from the owner (or an outside assistant, by name) and the Librarian's answer
   * to come, which starts `pending`.
   */
  async send(
    author: "owner" | "assistant",
    body: string,
    options: { authorName?: string | null; cardId?: string | null } = {},
    at = now(),
  ): Promise<{ message: ChatMessage; answer: ChatMessage }> {
    const messageId = newId();
    const answerId = newId();
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO chat_messages (id, user_id, author, author_name, body, status, card_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'done', ?, ?, ?)`,
        )
        .bind(
          messageId,
          this.userId,
          author,
          options.authorName ?? null,
          body,
          options.cardId ?? null,
          at,
          at,
        ),
      this.db
        .prepare(
          `INSERT INTO chat_messages (id, user_id, author, status, reply_to, created_at, updated_at)
           VALUES (?, ?, 'librarian', 'pending', ?, ?, ?)`,
        )
        // A millisecond later, so the answer always sorts after its question.
        .bind(answerId, this.userId, messageId, at + 1, at + 1),
    ]);
    const [message, answer] = await Promise.all([this.message(messageId), this.message(answerId)]);
    if (!message || !answer) throw new Error("the message was not stored");
    return { message, answer };
  }

  /**
   * The messages before one, newest last, for the run's prompt. The owner's message is shown the
   * whole conversation. An outside assistant's is shown its own exchanges alone, what it asked
   * under that name and what it was answered (decision 1592).
   */
  async before(messageId: string, limit = HISTORY_IN_PROMPT): Promise<MessageRow[]> {
    const row = await this.row(messageId);
    if (!row) return [];
    const own =
      row.author === "owner"
        ? { sql: "", bind: [] }
        : {
            sql: `AND ((author = 'assistant' AND author_name IS ?) OR reply_to IN (
              SELECT q.id FROM chat_messages q WHERE q.user_id = ? AND q.author = 'assistant' AND q.author_name IS ?))`,
            bind: [row.author_name, this.userId, row.author_name],
          };
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM chat_messages WHERE user_id = ? AND created_at < ? AND created_at >= ?
         AND status = 'done' ${own.sql} ORDER BY created_at DESC, id LIMIT ?`,
      )
      .bind(this.userId, row.created_at, now() - KEEP_MS, ...own.bind, limit)
      .all<MessageRow>();
    return results.reverse();
  }

  async started(answerId: string, runId: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE chat_messages SET run_id = ?, status = CASE WHEN status = 'pending' THEN 'answering' ELSE status END, updated_at = ? WHERE user_id = ? AND id = ?",
      )
      .bind(runId, now(), this.userId, answerId)
      .run();
  }

  /**
   * Writes the answer as it is being generated, word by word (decision 324): the part from the
   * library so far, without citation marks (they become citations when the answer is finished)
   * and without what comes from outside the library. Only while the answer is still being written.
   */
  async writePartial(answerId: string, text: string): Promise<void> {
    const shown = partialText(text);
    if (!shown) return;
    await this.db
      .prepare(
        "UPDATE chat_messages SET body = ?, status = 'answering', updated_at = ? WHERE user_id = ? AND id = ? AND status IN ('pending', 'answering')",
      )
      .bind(shown, now(), this.userId, answerId)
      .run();
  }

  /**
   * Takes back what a model turn wrote before it called a tool ("the search failed, let me try
   * again"): that turn was the Librarian thinking aloud, not the answer (acceptance round 1).
   */
  async clearPartial(answerId: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE chat_messages SET body = '', updated_at = ? WHERE user_id = ? AND id = ? AND status IN ('pending', 'answering') AND body != ''",
      )
      .bind(now(), this.userId, answerId)
      .run();
  }

  /** Adds what the Librarian is doing, while it works. */
  async addSteps(answerId: string, steps: string[]): Promise<void> {
    if (!steps.length) return;
    const row = await this.row(answerId);
    if (!row || row.status === "done" || row.status === "failed") return;
    const all = [...(JSON.parse(row.steps) as string[]), ...steps].slice(-40);
    await this.db
      .prepare(
        "UPDATE chat_messages SET steps = ?, status = 'answering', updated_at = ? WHERE user_id = ? AND id = ?",
      )
      .bind(JSON.stringify(all), now(), this.userId, answerId)
      .run();
  }

  /**
   * Writes the answer: the part from the library with its citations, and what came from outside
   * the library, kept apart. Writing it again changes nothing.
   */
  async finish(answerId: string, text: string): Promise<void> {
    const row = await this.row(answerId);
    if (!row || row.status === "done") return;
    const answer = await withCitations(this.db, this.userId, text);
    await this.db
      .prepare(
        "UPDATE chat_messages SET body = ?, outside = ?, citations = ?, status = 'done', updated_at = ? WHERE user_id = ? AND id = ?",
      )
      .bind(
        answer.answer,
        answer.outside,
        JSON.stringify(answer.citations),
        now(),
        this.userId,
        answerId,
      )
      .run();
  }

  async fail(answerId: string, reason: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE chat_messages SET body = CASE WHEN body = '' THEN ? ELSE body END, status = 'failed', updated_at = ? WHERE user_id = ? AND id = ? AND status <> 'done'",
      )
      .bind(reason, now(), this.userId, answerId)
      .run();
  }

  /** Records the page an answer was saved as; false when another save recorded one first. */
  async savedAs(answerId: string, pageId: string): Promise<boolean> {
    const result = await this.db
      .prepare(
        "UPDATE chat_messages SET page_id = ?, updated_at = ? WHERE user_id = ? AND id = ? AND page_id IS NULL",
      )
      .bind(pageId, now(), this.userId, answerId)
      .run();
    return result.meta.changes > 0;
  }
}

/**
 * What of an answer being written is shown: the part from the library, without citation marks
 * and without a mark or an outside-the-library line still being written at its end.
 */
export function partialText(text: string): string {
  const { library } = splitOutside(text);
  return library
    .replace(/\[(?:item|highlight|page):[A-Za-z0-9-]*\]/g, "")
    .replace(/\[[^\]]*$/, "")
    .replace(/\n[^\n]*$/, (line) =>
      "outside the library:".startsWith(
        line
          .trim()
          .replace(/^[*#\s]+/, "")
          .toLowerCase(),
      ) && line.trim()
        ? ""
        : line,
    )
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trimEnd();
}
