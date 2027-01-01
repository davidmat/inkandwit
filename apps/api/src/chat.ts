/**
 * Chat: the owner's single, continuing conversation with the Librarian (decisions 211 and 228).
 * Messages are stored here; each one the owner (or an outside assistant) sends starts a Librarian
 * run in the user's Durable Object, which writes its answer back into the answer message as it
 * goes, so the conversation survives a reload and an interrupted run. Messages are kept for 7 days;
 * what must outlive them lives in the Librarian's notes (standing instructions) and in answer
 * pages.
 */

import type {
  Activity,
  Card,
  ChatAuthor,
  ChatHistory,
  ChatMessage,
  ChatStatus,
  Citation,
  OutsideSource,
} from "@library/schema";
import { Activities } from "./activity";
import { OUTSIDE_MARK, splitOutside, withCitations, withOutsideSources } from "./agent/answer";
import { Cards } from "./cards";
import { dayStart } from "./fair-use";
import { isClosed } from "./store/moving";
import { newId, now } from "./util";

const DAY = 24 * 3600_000;
/** How long Chat keeps messages (decision 228). */
export const KEEP_DAYS = 7;
export const KEEP_MS = KEEP_DAYS * DAY;
/**
 * An answer nothing was written to for this long is marked failed, unless the Librarian says that
 * its run is still going (`expireAnswers` in `agent/answering.ts`).
 */
export const ANSWER_TIMEOUT_MS = 10 * 60_000;
/** What a member reads under an answer whose run was lost. */
const LOST = "The Librarian could not answer just now. Try again.";
/** The most messages Chat shows: the newest of the 7 days. */
export const MESSAGES_SHOWN = 500;
/** The longest conversation a Chat run is shown, in characters (decision 1815). */
export const HISTORY_CHARACTERS = 24_000;
/**
 * What outside assistants may ask in a day, all of them together (decision 1816). Each question is
 * a run the owner pays for; the owner's own are not counted.
 */
export const ASSISTANT_QUESTIONS_A_DAY = 40;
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
  failure: string | null;
  cut: number;
  outside_sources: string;
  author_client: string | null;
  created_at: number;
}

/** An outside assistant: the name it goes by, and the connection it asks through. */
export interface Asker {
  name: string;
  /** Null for the browser's own agent, which has none. */
  client: string | null;
}

const COLUMNS =
  "id, author, author_name, body, outside, citations, steps, status, reply_to, card_id, page_id, run_id, failure, cut, outside_sources, author_client, created_at";

/** SQL: a question came from this assistant: its connection, or its name where it has none. */
const SAME_ASKER = (table: string, client: number, name: number) =>
  `${table}.author_client IS ?${client} AND (?${client} IS NOT NULL OR ${table}.author_name IS ?${name})`;

/** SQL: an answer to an outside assistant is being written for the member. */
const underWay = (member: string) =>
  `SELECT 1 FROM chat_messages a JOIN chat_messages q ON q.id = a.reply_to
   WHERE a.user_id = ${member} AND q.user_id = ${member} AND q.author = 'assistant' AND a.status IN ('pending', 'answering')`;
const UNDER_WAY = underWay("?2");
const UNDER_WAY_NOW = underWay("?1");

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

  /** The last 7 days, the newest 500 messages, oldest first, with the cards each exchange shows. */
  async list(at = now()): Promise<ChatHistory> {
    // The tidying a read does waits while the library is being moved (#560): it is read as it is.
    if (!isClosed(this.db)) await pruneChat(this.db, at, this.userId);
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM chat_messages WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ${MESSAGES_SHOWN}`,
      )
      .bind(this.userId)
      .all<MessageRow>();
    return { messages: await this.toMessages(results.reverse()), keepDays: KEEP_DAYS };
  }

  /** The answers nothing was written to for `ANSWER_TIMEOUT_MS`, or the one asked about if so. */
  async overdue(at = now(), id?: string): Promise<string[]> {
    if (isClosed(this.db)) return [];
    const { results } = await this.db
      .prepare(
        "SELECT id FROM chat_messages WHERE user_id = ? AND status IN ('pending', 'answering') AND updated_at < ? AND (?3 IS NULL OR id = ?3)",
      )
      .bind(this.userId, at - ANSWER_TIMEOUT_MS, id ?? null)
      .all<{ id: string }>();
    return results.map((row) => row.id);
  }

  /** Marks an answer whose run was lost: nobody is writing it any more. */
  lost(answerId: string): Promise<void> {
    return this.fail(answerId, LOST);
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
  async version(id: string): Promise<{ key: string; body: string; updatedAt: number } | null> {
    const row = await this.db
      .prepare(
        `SELECT status, length(steps) AS steps, page_id,
           (SELECT COUNT(*) || ':' || COALESCE(MAX(c.updated_at), 0) FROM cards c
            WHERE c.user_id = m.user_id AND c.chat_message_id = m.id AND c.deleted_at IS NULL) AS cards,
           body, updated_at
         FROM chat_messages m WHERE m.user_id = ? AND m.id = ?`,
      )
      .bind(this.userId, id)
      .first<{
        status: string;
        steps: number;
        page_id: string | null;
        cards: string;
        body: string;
        updated_at: number;
      }>();
    if (!row) return null;
    return {
      key: [row.status, row.steps, row.page_id, row.cards].join("|"),
      body: row.body,
      updatedAt: row.updated_at,
    };
  }

  row(id: string): Promise<MessageRow | null> {
    return this.db
      .prepare(`SELECT ${COLUMNS} FROM chat_messages WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<MessageRow>();
  }

  private async toMessages(rows: MessageRow[]): Promise<ChatMessage[]> {
    const cards = new Cards(this.db, this.userId);
    const answers = rows.filter((r) => r.author === "librarian");
    const [shown, changes] = await Promise.all([
      cards.ofMessages(answers.map((r) => r.id)),
      new Activities(this.db, this.userId).ofRuns(
        answers.flatMap((r) => (r.run_id && r.status !== "pending" ? [r.run_id] : [])),
      ),
    ]);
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
      failure: row.failure,
      cut: row.cut === 1,
      outsideSources: JSON.parse(row.outside_sources) as OutsideSource[],
      changes: ((row.run_id && changes.get(row.run_id)) || []) as Activity[],
      createdAt: row.created_at,
    }));
  }

  /** Stores the owner's message and the Librarian's answer to come, which starts `pending`. */
  async send(
    body: string,
    options: { cardId?: string | null } = {},
    at = now(),
  ): Promise<{ message: ChatMessage; answer: ChatMessage }> {
    const messageId = newId();
    const answerId = newId();
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO chat_messages (id, user_id, author, body, status, card_id, created_at, updated_at)
           VALUES (?, ?, 'owner', ?, 'done', ?, ?, ?)`,
        )
        .bind(messageId, this.userId, body, options.cardId ?? null, at, at),
      this.answerTo(messageId, answerId, at),
    ]);
    const [message, answer] = await Promise.all([this.message(messageId), this.message(answerId)]);
    if (!message || !answer) throw new Error("the message was not stored");
    return { message, answer };
  }

  /**
   * Stores an outside assistant's question, with the answer to come, and gives the answer's id.
   * Nothing is stored past the day's number, or while another assistant's question is being
   * answered (decision 1816): both are held in the statement that stores it, so questions asked at
   * once cannot pass them between them.
   */
  async sendFor(
    asker: Asker,
    question: string,
    at = now(),
  ): Promise<{ answerId: string } | { refused: "busy" | "day" }> {
    const messageId = newId();
    const answerId = newId();
    const [stored] = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO chat_messages (id, user_id, author, author_name, author_client, body, status, created_at, updated_at)
           SELECT ?1, ?2, 'assistant', ?3, ?4, ?5, 'done', ?6, ?6
           WHERE (SELECT COUNT(*) FROM chat_messages WHERE user_id = ?2 AND author = 'assistant' AND created_at >= ?7) < ?8
             AND NOT EXISTS (${UNDER_WAY})`,
        )
        .bind(
          messageId,
          this.userId,
          asker.name,
          asker.client,
          question,
          at,
          dayStart(at),
          ASSISTANT_QUESTIONS_A_DAY,
        ),
      this.answerTo(messageId, answerId, at),
    ]);
    if (stored?.meta.changes) return { answerId };
    const busy = await this.db.prepare(UNDER_WAY_NOW).bind(this.userId).first();
    return { refused: busy ? "busy" : "day" };
  }

  /** The answer to come, stored only when its question was. */
  private answerTo(messageId: string, answerId: string, at: number): D1PreparedStatement {
    return (
      this.db
        .prepare(
          `INSERT INTO chat_messages (id, user_id, author, status, reply_to, created_at, updated_at)
           SELECT ?1, ?2, 'librarian', 'pending', ?3, ?4, ?4
           WHERE EXISTS (SELECT 1 FROM chat_messages WHERE user_id = ?2 AND id = ?3)`,
        )
        // A millisecond later, so the answer always sorts after its question.
        .bind(answerId, this.userId, messageId, at + 1)
    );
  }

  /** The answer being written to the same question from the same assistant, if there is one. */
  async sameUnderWay(asker: Asker, question: string): Promise<string | null> {
    return await this.db
      .prepare(
        `SELECT a.id FROM chat_messages a JOIN chat_messages q ON q.id = a.reply_to
         WHERE a.user_id = ?1 AND q.user_id = ?1 AND a.status IN ('pending', 'answering')
           AND q.author = 'assistant' AND ${SAME_ASKER("q", 2, 3)} AND q.body = ?4 LIMIT 1`,
      )
      .bind(this.userId, asker.client, asker.name, question)
      .first<string>("id");
  }

  /** An answer, when this assistant asked for it: another's, or the owner's, is not there. */
  async answerFor(asker: Asker, answerId: string): Promise<MessageRow | null> {
    const answer = await this.row(answerId);
    const question = answer?.reply_to ? await this.row(answer.reply_to) : null;
    return question?.author === "assistant" &&
      question.author_client === asker.client &&
      (asker.client !== null || question.author_name === asker.name)
      ? answer
      : null;
  }

  /**
   * The messages before one, newest last, for the run's prompt. The owner's message is shown the
   * whole conversation. An outside assistant's is shown its own exchanges alone, what it asked
   * through its connection and what it was answered (decisions 1592 and 1816).
   */
  async before(messageId: string, limit = HISTORY_IN_PROMPT): Promise<MessageRow[]> {
    const row = await this.row(messageId);
    if (!row) return [];
    const own =
      row.author === "owner"
        ? { sql: "", bind: [] }
        : {
            sql: `AND ((author = 'assistant' AND ${SAME_ASKER("chat_messages", 5, 6)}) OR reply_to IN (
              SELECT q.id FROM chat_messages q WHERE q.user_id = ?1 AND q.author = 'assistant' AND ${SAME_ASKER("q", 5, 6)}))`,
            bind: [row.author_client, row.author_name],
          };
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM chat_messages WHERE user_id = ?1 AND created_at < ?2 AND created_at >= ?3
         AND status = 'done' ${own.sql} ORDER BY created_at DESC, id LIMIT ?4`,
      )
      .bind(this.userId, row.created_at, now() - KEEP_MS, limit, ...own.bind)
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
   * the library, kept apart, with the pages of its run's web searches that it refers to. `cut`:
   * it stopped at its length limit. Writing it again changes nothing.
   */
  async finish(
    answerId: string,
    text: string,
    end: { cut?: boolean; found?: OutsideSource[] } = {},
  ): Promise<void> {
    const row = await this.row(answerId);
    if (!row || row.status === "done") return;
    const answer = await withCitations(this.db, this.userId, text);
    const outside = withOutsideSources(answer.outside, end.found ?? []);
    await this.db
      .prepare(
        "UPDATE chat_messages SET body = ?, outside = ?, outside_sources = ?, citations = ?, cut = ?, failure = NULL, status = 'done', updated_at = ? WHERE user_id = ? AND id = ?",
      )
      .bind(
        answer.answer,
        outside.text,
        JSON.stringify(outside.sources),
        JSON.stringify(answer.citations),
        end.cut ? 1 : 0,
        now(),
        this.userId,
        answerId,
      )
      .run();
  }

  /**
   * Ends an answer that was not written, with the app's sentence why. What was written before it
   * broke off is kept, and where nothing was, the sentence stands in its place as well: an iPhone
   * app from before `failure` shows the body alone.
   */
  async fail(answerId: string, reason: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE chat_messages SET body = CASE WHEN body = '' THEN ? ELSE body END, failure = ?, status = 'failed', updated_at = ? WHERE user_id = ? AND id = ? AND status IN ('pending', 'answering')",
      )
      .bind(reason, reason, now(), this.userId, answerId)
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

const firstParagraph = (text: string): string => text.split(/\n\s*\n/)[0] ?? "";

/**
 * A conversation as a run is shown it, within a length (decision 1815). The newest exchanges stand
 * whole. Once half the room is taken, an older answer is cut to its first paragraph, which keeps
 * its citation marks, and loses its part from outside the library. What still does not fit is left
 * out from the oldest on, an answer before the question above it.
 */
export function history(
  messages: MessageRow[],
  who: (message: MessageRow, body: string) => string,
  room = HISTORY_CHARACTERS,
): string {
  const whole = (m: MessageRow) =>
    who(m, `${m.body}${m.outside ? `\n${OUTSIDE_MARK} ${m.outside}` : ""}`);
  const all = messages.map(whole);
  if (all.join("\n\n").length <= room) return all.join("\n\n");
  const kept: string[] = [];
  let left = room;
  const take = (line: string): boolean => {
    if (line.length + 2 > left) return false;
    kept.push(line);
    left -= line.length + 2;
    return true;
  };
  for (const [index, m] of messages.toReversed().entries()) {
    const line = whole(m);
    // The latest exchange is never cut short of the room there is.
    if ((index < 2 || left - line.length > room / 2 || m.author !== "librarian") && take(line))
      continue;
    const short = who(m, `${firstParagraph(m.body)} […]`);
    // An answer that does not fit gives way to the words before it, which the owner wrote.
    if (!take(short) && m.author !== "librarian") break;
  }
  return kept.reverse().join("\n\n");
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
