/**
 * The Bulletin's cards (docs/product-spec.md, "The Librarian"; decisions 212 and 229). A card is
 * one record: automatic work posts it to the board, and a card the owner asks for in Chat is the
 * same record shown in the answer too. Acting on a card or dismissing it takes it off the board;
 * an untouched card fades after 7 days. All three stay in the card history.
 *
 * Housekeeping and Encyclopedia changes are reported on one changes card a day, with an undo for
 * each action in it (`reportChanges`).
 */

import type {
  Acquisition,
  Card,
  CardActed,
  CardAction,
  CardKind,
  CardLine,
  CardList,
  CardOrigin,
  CardRef,
  CardState,
} from "@library/schema";
import { UNDO_REFUSED } from "@library/schema";
import { acceptAcquisition } from "./acquire";
import { Activities } from "./activity";
import { Acquisitions } from "./bulletin";
import { CHANGED_ROW, changeRow } from "./changes";
import { Collections } from "./collections";
import { Library } from "./library";
import { accountOpenIn } from "./members";
import { Periodicals, sourceAddress } from "./periodicals";
import { dayFull, savingRefused } from "./rate-limits";
import { recordRecall } from "./recall";
import { newId, now } from "./util";

const DAY = 24 * 3600_000;
/** An untouched card fades after this long (decision 229). */
export const CARD_FADE_MS = 7 * DAY;
/** A card the Librarian posts on its own must be judged at least this notable (decision 212). */
export const NOTABILITY_THRESHOLD = 0.6;
/**
 * Discovery and insight cards: optional work, which stops at 80% of the budget (decision 125).
 * Acquisitions and source suggestions come from optional runs (discovery, Feeds).
 */
export const OPTIONAL_KINDS = new Set<CardKind>([
  "recommendation",
  "insight",
  "connection",
  "contradiction",
  "encyclopedia_update",
  "source_suggestion",
]);
/**
 * Contradictions and connections weigh two sources against each other; the board holds at most this
 * many of each kind at once, so they do not crowd out everything else (decision 513).
 */
export const PAIRS_ON_BOARD = 2;
/** A contradiction or connection raised this recently is not raised again (decision 513). */
export const RAISED_WINDOW_MS = 180 * DAY;
export const PAIR_KINDS: ReadonlySet<CardKind> = new Set<CardKind>(["contradiction", "connection"]);
/** Kinds raised once about the same set of things (decision 1822). */
const SAID_ONCE = new Set<CardKind>(["insight", "question", "encyclopedia_update"]);
/** An item that was recommended is not recommended again this soon. */
const RECOMMENDED_WINDOW_MS = 30 * DAY;
/** Most cards an insights run posts, recall questions aside. */
export const CARDS_PER_INSIGHTS_RUN = 2;
/** How far back an insights run is told what the Librarian said, and how many cards of it. */
const SAID_WINDOW_MS = 30 * DAY;
const SAID_SHOWN = 30;
/** The refs that say what a contradiction or connection is about. */
const ANCHOR_TYPES = new Set<CardRef["type"]>(["item", "page", "highlight"]);

/** A changes card lists at most this many actions; the rest are in the activity log. */
const LINES_PER_CARD = 60;
/** Most recommendation cards in one day: recommendations are news, never a reading list. */
export const RECOMMENDATIONS_PER_DAY = 2;

/** What the Librarian's routine housekeeping and Encyclopedia work is called in the log. */
export const HOUSEKEEPING = new Set([
  "move_to_stacks",
  "set_tags",
  "set_topics",
  "merge_topics",
  "rename_topic",
  "merge_items",
  "add_relation_type",
  "create_page",
  "revise_page",
  "split_page",
  "merge_pages",
  "retire_page",
  "link_pages",
  "add_page_kind",
  "withdraw_sources",
]);

const ON_BOARD: CardState[] = ["new", "seen"];
const ALREADY_ANSWERED = "This card was already answered.";
const BEING_ACCEPTED = "That suggestion is being accepted just now.";

/** An earlier card, as a repeat is measured against it. */
type EarlierCard = Pick<CardRow, "id" | "state" | "body" | "refs" | "created_at">;

/** The things a card is about, each once: a card may list the same one twice. */
const anchorKeys = (refs: readonly { type: CardRef["type"]; id: string }[]) =>
  new Set(refs.filter((r) => ANCHOR_TYPES.has(r.type)).map((r) => `${r.type}:${r.id}`));

/** "from 2027-01-01, was dismissed: “…”", for a refusal that names the earlier card. */
function whenAndHow(row: EarlierCard): string {
  const where = ON_BOARD.includes(row.state) ? "is on the board" : `was ${row.state}`;
  return `from ${dayOf(row.created_at)}, ${where}: “${row.body.slice(0, 160)}”`;
}

/** How a card ended, in the words an insights run reads. */
function endOf(state: CardState, actedWith: string | null): string {
  if (ON_BOARD.includes(state)) return "still on the board";
  if (state === "dismissed") return "dismissed";
  if (state === "faded") return "faded unread";
  if (actedWith === "not_useful") return "not useful";
  return actedWith === "noted" ? "noted" : "acted on";
}

const kindAndDay = (card: { kind: CardKind; created_at: number }) =>
  `${card.kind}, ${dayOf(card.created_at)}`;

/** The first line of a card, cut to what a prompt needs of it. */
const clipLine = (body: string) => {
  const line = body.split("\n")[0]?.trim() ?? "";
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
};

/** What a card's actions need, by kind. */
export interface CardData {
  /** recommendation: the item that became more relevant. */
  itemId?: string;
  /** source_suggestion: the connector kind and its fields. */
  source?: { kind: string; settings: Record<string, string>; title?: string | null };
  /** collection_suggestion: the Collection and the items to add to it. */
  collectionId?: string;
  itemIds?: string[];
  /** changes: the actions it reports. */
  lines?: { activityId: string; summary: string }[];
  /** How many more actions the day had than the card lists. */
  more?: number;
  /** recall: the highlight the question is on (decision 328). */
  highlightId?: string;
}

export interface CardDraft {
  kind: CardKind;
  body: string;
  refs?: CardRef[];
  data?: CardData;
  subject?: { type: string; id: string } | null;
  origin?: CardOrigin;
  chatMessageId?: string | null;
  notability?: number | null;
  runId?: string | null;
  day?: string | null;
}

interface CardRow {
  id: string;
  kind: CardKind;
  origin: CardOrigin;
  state: CardState;
  body: string;
  refs: string;
  data: string;
  subject_type: string | null;
  subject_id: string | null;
  chat_message_id: string | null;
  acted_with: string | null;
  acted_at: number | null;
  created_at: number;
  updated_at: number;
}

const COLUMNS =
  "id, kind, origin, state, body, refs, data, subject_type, subject_id, chat_message_id, acted_with, acted_at, created_at, updated_at";

/** The UTC day of a time, as a changes card is keyed. */
export function dayOf(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

const LABELS: Record<CardRef["type"], string> = {
  item: "SELECT COALESCE(NULLIF(TRIM(title), ''), url) AS label FROM items WHERE user_id = ? AND id = ?",
  highlight: "SELECT quote AS label FROM highlights WHERE user_id = ? AND id = ?",
  topic: "SELECT name AS label FROM topics WHERE user_id = ? AND id = ?",
  acquisition:
    "SELECT COALESCE(title, url) AS label FROM acquisitions WHERE user_id = ? AND id = ?",
  activity: "SELECT summary AS label FROM activities WHERE user_id = ? AND id = ?",
  entry: "SELECT COALESCE(title, url) AS label FROM entries WHERE user_id = ? AND id = ?",
  page: "SELECT title AS label FROM pages WHERE user_id = ? AND id = ?",
  collection: "SELECT name AS label FROM collections WHERE user_id = ? AND id = ?",
};

/**
 * The buttons of a card on the board, besides Discuss and Dismiss. A card can wait longer than the
 * history of a library is kept (`retention.ts`), so a line has its Undo while its action is there.
 */
function actionsOf(kind: CardKind, lines: CardLine[], there: ReadonlySet<string>): CardAction[] {
  switch (kind) {
    case "acquisition":
      return [
        { key: "accept", label: "Accept" },
        { key: "decline", label: "Decline" },
      ];
    case "recommendation":
      return [{ key: "read", label: "Back to Reading" }];
    case "source_suggestion":
      return [{ key: "subscribe", label: "Subscribe" }];
    case "collection_suggestion":
      return [{ key: "add", label: "Add to the Collection" }];
    case "changes":
      return [
        ...lines
          .filter((l) => !l.undone && there.has(l.activityId))
          .map((l) => ({ key: `undo:${l.activityId}`, label: "Undo" })),
        { key: "keep", label: "Keep all" },
      ];
    case "recall":
      return [
        { key: "remembered", label: "I remembered" },
        { key: "forgot", label: "I forgot" },
      ];
    default:
      return [
        { key: "noted", label: "Noted" },
        { key: "not_useful", label: "Not useful" },
      ];
  }
}

export type CardActResult =
  | CardActed
  | { error: string; status: 403 | 404 | 409 | 410 | 422 | 429 | 503 };

export class Cards {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  /** Statements that post a card, with its change row. */
  postStatements(draft: CardDraft, at = now()): { id: string; statements: D1PreparedStatement[] } {
    const id = newId();
    const refs = (draft.refs ?? []).map(({ type, id: refId, quote }) => ({
      type,
      id: refId,
      ...(quote?.trim() ? { quote: quote.trim() } : {}),
    }));
    const data = draft.data ?? {};
    const origin = draft.origin ?? "automatic";
    return {
      id,
      statements: [
        this.db
          .prepare(
            `INSERT INTO cards (id, user_id, kind, origin, state, body, refs, data, subject_type, subject_id,
               chat_message_id, day, notability, run_id, fades_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            this.userId,
            draft.kind,
            origin,
            draft.body,
            JSON.stringify(refs),
            JSON.stringify(data),
            draft.subject?.type ?? null,
            draft.subject?.id ?? null,
            draft.chatMessageId ?? null,
            draft.day ?? null,
            draft.notability ?? null,
            draft.runId ?? null,
            at + CARD_FADE_MS,
            at,
            at,
          ),
        changeRow(this.db, this.userId, "card", id, {
          kind: draft.kind,
          origin,
          state: "new",
          body: draft.body,
          refs,
          chatMessageId: draft.chatMessageId ?? null,
          createdAt: at,
        }),
      ],
    };
  }

  async post(draft: CardDraft, at = now()): Promise<string> {
    const { id, statements } = this.postStatements(draft, at);
    await this.db.batch(statements);
    return id;
  }

  /**
   * Why a card would repeat an earlier one of its kind, or null. A contradiction or connection is
   * the same as one raised in the last 180 days, in any state, when the two share a highlight or
   * two of the items and pages they cite; and the board holds at most two of each kind at once
   * (decision 513). An insight, a question or an Encyclopedia update is the same when the two
   * share a highlight or cite the very same things (decision 1822).
   */
  async repeats(
    kind: CardKind,
    refs: readonly { type: CardRef["type"]; id: string }[],
  ): Promise<string | null> {
    const pair = PAIR_KINDS.has(kind);
    if (!pair && !SAID_ONCE.has(kind)) return null;
    const { results } = await this.db
      .prepare(
        `SELECT id, state, body, refs, created_at FROM cards
         WHERE user_id = ? AND kind = ? AND deleted_at IS NULL AND created_at > ?
         ORDER BY created_at DESC LIMIT 500`,
      )
      .bind(this.userId, kind, now() - RAISED_WINDOW_MS)
      .all<EarlierCard>();
    const anchors = anchorKeys(refs);
    for (const row of results) {
      const earlier = anchorKeys(JSON.parse(row.refs) as CardRef[]);
      const shared = [...earlier].filter((key) => anchors.has(key));
      const same = pair
        ? shared.length >= 2
        : shared.length > 0 && shared.length === anchors.size && shared.length === earlier.size;
      if (same || shared.some((key) => key.startsWith("highlight:")))
        return `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind} card about the same things, ${whenAndHow(row)}. Raise ${pair ? `a ${kind}` : "one"} only about something no earlier card covers`;
    }
    const waiting = results.filter((row) => ON_BOARD.includes(row.state)).length;
    if (pair && waiting >= PAIRS_ON_BOARD)
      return `${waiting} ${kind} cards already wait on the board; post another once the owner has dealt with them`;
    return null;
  }

  /** Why an item is not recommended again: one is on the board, or ended in the last 30 days. */
  async recommendedBefore(itemId: string): Promise<string | null> {
    const row = await this.db
      .prepare(
        `SELECT id, state, body, refs, created_at FROM cards
         WHERE user_id = ? AND subject_type = 'item' AND subject_id = ? AND kind = 'recommendation'
           AND deleted_at IS NULL AND (state IN ('new', 'seen') OR updated_at > ?)
         ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(this.userId, itemId, now() - RECOMMENDED_WINDOW_MS)
      .first<EarlierCard>();
    return row ? `a recommendation of the same item, ${whenAndHow(row)}` : null;
  }

  /**
   * How the last suggestion of this source ended, or null when there was none: a source that was
   * dismissed is not suggested again (decision 1822). `address` is the address it is subscribed to
   * under, as `sourceAddress` prepares it.
   */
  async sourceSuggested(kind: string, address: string): Promise<CardState | null> {
    const { results } = await this.db
      .prepare(
        `SELECT state, data FROM cards WHERE user_id = ? AND kind = 'source_suggestion'
           AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 200`,
      )
      .bind(this.userId)
      .all<{ state: CardState; data: string }>();
    for (const row of results) {
      const source = (JSON.parse(row.data) as CardData).source;
      if (source?.kind === kind && sourceAddress(kind, source.settings) === address)
        return row.state;
    }
    return null;
  }

  /**
   * What the Librarian said on the board in the last 30 days and how each card ended, as prompt
   * lines: with it a run knows what it has said, and what the owner made of it (decisions 1822 and
   * 1823, issue #413). Nothing of an item marked "do not process" since is in it.
   */
  async recentlySaid(at = now()): Promise<string> {
    const { results } = await this.db
      .prepare(
        `SELECT kind, state, body, refs, acted_with, created_at FROM cards
         WHERE user_id = ? AND created_at > ? AND deleted_at IS NULL
           AND kind IN (${[...SAID_ONCE, ...PAIR_KINDS, "recommendation"].map((k) => `'${k}'`).join(", ")})
         ORDER BY created_at DESC LIMIT ?`,
      )
      .bind(this.userId, at - SAID_WINDOW_MS, SAID_SHOWN)
      .all<Pick<CardRow, "kind" | "state" | "body" | "refs" | "acted_with" | "created_at">>();
    if (!results.length) return "";
    const cards = results.map((row) => ({ ...row, about: JSON.parse(row.refs) as CardRef[] }));
    const withheld = await this.withheld(cards.flatMap((card) => card.about.map((r) => r.id)));
    const shown = cards.filter((card) => !card.about.some((r) => withheld.has(r.id)));
    if (!shown.length) return "";
    const ends = new Map<string, Map<string, number>>();
    for (const card of shown) {
      const kind = ends.get(card.kind) ?? new Map<string, number>();
      const end = endOf(card.state, card.acted_with);
      ends.set(card.kind, kind.set(end, (kind.get(end) ?? 0) + 1));
    }
    return [
      "On the board and recently said (your cards of the last 30 days; never say the same again, and post less of a kind the owner finds not useful, dismisses or lets fade):",
      ...[...ends].map(
        ([kind, counts]) => `${kind}: ${[...counts].map(([end, n]) => `${n} ${end}`).join(", ")}`,
      ),
      ...shown.map(
        (card) =>
          `- ${kindAndDay(card)}, ${endOf(card.state, card.acted_with)}: “${clipLine(card.body)}”${
            card.about.length ? ` (${card.about.map((r) => `[${r.type}:${r.id}]`).join(" ")})` : ""
          }`,
      ),
    ].join("\n");
  }

  /** Of these ids, the items marked "do not process" and the highlights in such items. */
  private async withheld(ids: string[]): Promise<Set<string>> {
    const { results } = await this.db
      .prepare(
        `SELECT i.id FROM json_each(?2) j CROSS JOIN items i ON i.id = j.value
         WHERE i.user_id = ?1 AND i.do_not_process = 1
         UNION SELECT h.id FROM json_each(?2) j CROSS JOIN highlights h ON h.id = j.value
           JOIN items i ON i.id = h.item_id WHERE h.user_id = ?1 AND i.do_not_process = 1`,
      )
      .bind(this.userId, JSON.stringify([...new Set(ids)]))
      .all<{ id: string }>();
    return new Set(results.map((row) => row.id));
  }

  /** The board (new and seen cards), or the history (acted on, dismissed, faded), newest first. */
  async list(
    options: { history?: boolean; before?: string; limit?: number } = {},
  ): Promise<CardList> {
    await fadeCards(this.db, now(), this.userId);
    const limit = options.limit ?? 30;
    const [at, id] = options.before ? cursorParts(options.before) : [Number.MAX_SAFE_INTEGER, ""];
    const states = options.history ? ["acted", "dismissed", "faded"] : ON_BOARD;
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM cards
         WHERE user_id = ? AND deleted_at IS NULL AND state IN (${states.map(() => "?").join(", ")})
           AND (created_at < ? OR (created_at = ? AND id > ?))
         ORDER BY created_at DESC, id LIMIT ?`,
      )
      .bind(this.userId, ...states, at, at, id, limit + 1)
      .all<CardRow>();
    const page = await Promise.all(results.slice(0, limit).map((row) => this.toCard(row)));
    const last = page.at(-1);
    return {
      cards: page,
      next: results.length > limit && last ? `${last.createdAt}.${last.id}` : null,
    };
  }

  /**
   * The cards an agent from outside reads (an assistant over MCP, the browser's own over WebMCP).
   * One about an item marked "do not process" is left out, as its body can quote the item or name
   * it (decision 734). Pages are read until enough cards are left, at most ten of them.
   */
  async listForAgents(
    options: { history?: boolean | undefined; before?: string | undefined; limit?: number } = {},
  ): Promise<CardList> {
    const limit = options.limit ?? 30;
    const cards: Card[] = [];
    let next = options.before ?? null;
    for (let page = 0; page < 10 && cards.length <= limit; page++) {
      const read = await this.list({
        history: options.history ?? false,
        limit: 50,
        ...(next ? { before: next } : {}),
      });
      const marked = await markedRefs(this.db, this.userId, read.cards);
      cards.push(
        ...read.cards.filter((card) => !card.refs.some((r) => marked.has(`${r.type}:${r.id}`))),
      );
      next = read.next;
      if (!next) break;
    }
    const last = cards[limit - 1];
    return {
      cards: cards.slice(0, limit),
      next: cards.length > limit && last ? `${last.createdAt}.${last.id}` : next,
    };
  }

  async get(id: string): Promise<Card | null> {
    const row = await this.row(id);
    return row ? this.toCard(row) : null;
  }

  private row(id: string): Promise<CardRow | null> {
    return this.db
      .prepare(`SELECT ${COLUMNS} FROM cards WHERE user_id = ? AND id = ? AND deleted_at IS NULL`)
      .bind(this.userId, id)
      .first<CardRow>();
  }

  /** The cards each Chat answer shows: the same records as on the board. */
  async ofMessages(messageIds: string[]): Promise<Map<string, Card[]>> {
    const shown = new Map<string, Card[]>();
    if (!messageIds.length) return shown;
    const { results } = await this.db
      .prepare(
        `SELECT ${COLUMNS} FROM cards WHERE user_id = ? AND deleted_at IS NULL
         AND chat_message_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, id`,
      )
      .bind(this.userId, JSON.stringify(messageIds))
      .all<CardRow>();
    for (const row of results) {
      const card = await this.toCard(row);
      const key = row.chat_message_id ?? "";
      shown.set(key, [...(shown.get(key) ?? []), card]);
    }
    return shown;
  }

  private async toCard(row: CardRow): Promise<Card> {
    const refs = JSON.parse(row.refs) as CardRef[];
    const data = JSON.parse(row.data) as CardData;
    let lines: CardLine[] = [];
    let there: ReadonlySet<string> = new Set();
    if (row.kind === "changes" && data.lines?.length) {
      const { results } = await this.db
        .prepare(
          "SELECT id, undone_at FROM activities WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))",
        )
        .bind(this.userId, JSON.stringify(data.lines.map((l) => l.activityId)))
        .all<{ id: string; undone_at: number | null }>();
      const undone = new Map(results.map((r) => [r.id, r.undone_at !== null]));
      there = new Set(undone.keys());
      lines = data.lines.map((l) => ({ ...l, undone: undone.get(l.activityId) ?? false }));
    }
    let acquisition: Acquisition | null = null;
    if (row.subject_type === "acquisition" && row.subject_id)
      acquisition = await new Acquisitions(this.db, this.userId).get(row.subject_id);
    // A recall card's answer is the owner's highlight, word for word (decision 328).
    const answer =
      row.kind === "recall" && data.highlightId
        ? ((
            await this.db
              .prepare(
                "SELECT quote FROM highlights WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
              )
              .bind(this.userId, data.highlightId)
              .first<{ quote: string }>()
          )?.quote ?? null)
        : null;
    return {
      id: row.id,
      kind: row.kind,
      origin: row.origin,
      state: row.state,
      body: row.body,
      refs: await Promise.all(
        refs.map(async (ref) => ({
          ...ref,
          label: await this.label(ref),
          ...(ref.quote && ref.type === "highlight"
            ? { from: (await this.itemOf(ref.id)) ?? undefined }
            : {}),
        })),
      ),
      actions: ON_BOARD.includes(row.state) ? actionsOf(row.kind, lines, there) : [],
      lines,
      acquisition,
      answer,
      chatMessageId: row.chat_message_id,
      actedWith: row.acted_with,
      actedAt: row.acted_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private async label(ref: CardRef): Promise<string | null> {
    const query = LABELS[ref.type];
    if (!query) return null;
    const row = await this.db
      .prepare(query)
      .bind(this.userId, ref.id)
      .first<{ label: string | null }>();
    return row?.label ?? null;
  }

  /** The item a highlight is in. */
  private itemOf(highlightId: string): Promise<{ itemId: string; title: string } | null> {
    return this.db
      .prepare(
        `SELECT i.id AS itemId, COALESCE(NULLIF(TRIM(i.title), ''), i.url) AS title
         FROM highlights h JOIN items i ON i.id = h.item_id AND i.deleted_at IS NULL
         WHERE h.user_id = ? AND h.id = ? AND h.deleted_at IS NULL`,
      )
      .bind(this.userId, highlightId)
      .first<{ itemId: string; title: string }>();
  }

  /** Statements that move a card to a state, with its change row. */
  stateStatements(
    id: string,
    state: CardState,
    actedWith: string | null,
    at = now(),
  ): D1PreparedStatement[] {
    const acted = state === "acted" || state === "dismissed";
    return [
      this.db
        .prepare(
          `UPDATE cards SET state = ?, acted_with = COALESCE(?, acted_with), acted_at = CASE WHEN ? THEN ? ELSE acted_at END,
           updated_at = ? WHERE user_id = ? AND id = ?`,
        )
        .bind(state, actedWith, acted ? 1 : 0, at, at, this.userId, id),
      changeRow(this.db, this.userId, "card", id, {
        state,
        ...(actedWith ? { actedWith } : {}),
        ...(acted ? { actedAt: at } : {}),
        updatedAt: at,
      }),
    ];
  }

  /**
   * The owner looked at these cards: the board had each on screen for a moment, or Discuss opened
   * it in Chat (decision 823). A new card becomes seen and stays on the board. The write holds
   * only while the card is still new, so a card acted on or dismissed while this was on its way
   * is not put back. Answers how many became seen.
   */
  async markSeen(ids: string[]): Promise<number> {
    const at = now();
    const statements = [...new Set(ids)].flatMap((id) => [
      this.db
        .prepare(
          "UPDATE cards SET state = 'seen', updated_at = ? WHERE user_id = ? AND id = ? AND state = 'new' AND deleted_at IS NULL",
        )
        .bind(at, this.userId, id),
      changeRow(
        this.db,
        this.userId,
        "card",
        id,
        { state: "seen", updatedAt: at },
        "upsert",
        CHANGED_ROW,
      ),
    ]);
    if (!statements.length) return 0;
    const results = await this.db.batch(statements);
    return results.filter((result, i) => i % 2 === 0 && result.meta.changes > 0).length;
  }

  /** The owner dismisses a card: it leaves the board for the card history. */
  async dismiss(id: string): Promise<Card | "missing"> {
    const row = await this.row(id);
    if (!row) return "missing";
    if (ON_BOARD.includes(row.state))
      await this.db.batch(this.stateStatements(id, "dismissed", null));
    return (await this.get(id)) ?? "missing";
  }

  /**
   * Statements that take the cards about a record off the board, because the owner decided it
   * elsewhere (an Acquisition accepted over MCP or on its own route).
   */
  settleSubjectStatements(
    type: string,
    id: string,
    actedWith: string,
    at = now(),
  ): Promise<D1PreparedStatement[]> {
    return this.db
      .prepare(
        "SELECT id FROM cards WHERE user_id = ? AND subject_type = ? AND subject_id = ? AND state IN ('new', 'seen') AND deleted_at IS NULL",
      )
      .bind(this.userId, type, id)
      .all<{ id: string }>()
      .then(({ results }) =>
        results.flatMap((r) => this.stateStatements(r.id, "acted", actedWith, at)),
      );
  }

  /** Takes one of a card's actions. The card leaves the board once it is acted on. */
  async act(env: Env, id: string, action: string): Promise<CardActResult> {
    const row = await this.row(id);
    if (!row) return { error: "not found", status: 404 };
    if (!ON_BOARD.includes(row.state)) return { error: ALREADY_ANSWERED, status: 409 };
    const data = JSON.parse(row.data) as CardData;
    const done = async (extra: { itemId?: string | null; sourceId?: string | null } = {}) => {
      await this.db.batch(this.stateStatements(id, "acted", action));
      return this.answer(id, extra);
    };
    const unknown = { error: "This card does not offer that.", status: 422 as const };

    switch (row.kind) {
      case "acquisition": {
        if (action !== "accept" && action !== "decline") return unknown;
        const acquisitions = new Acquisitions(this.db, this.userId);
        const acquisition = row.subject_id ? await acquisitions.get(row.subject_id) : null;
        if (!acquisition) return { error: "That suggestion is no longer there.", status: 410 };
        if (acquisition.state !== "pending")
          return { error: "That suggestion was already answered.", status: 409 };
        if (action === "decline") {
          const declined = await acquisitions.decide(acquisition.id, "declined", null);
          if (declined === "taken") return { error: BEING_ACCEPTED, status: 409 };
          return this.answer(id);
        }
        // Accepting saves, and a member's saves have a limit whichever door they come through:
        // the minute's here, the day's where the new item is made.
        const refusal = await savingRefused(env, this.userId);
        if (refusal) return refusal;
        let accepted: Awaited<ReturnType<typeof acceptAcquisition>>;
        try {
          accepted = await acceptAcquisition(env, this.userId, acquisition);
        } catch (error) {
          return dayFull(error);
        }
        if (accepted === "taken") return { error: BEING_ACCEPTED, status: 409 };
        if (accepted === "gone") return { error: "That entry is no longer in Feeds.", status: 410 };
        if ("error" in accepted) return { error: accepted.error, status: 503 };
        return this.answer(id, { itemId: accepted.itemId });
      }
      case "recommendation": {
        if (action !== "read") return unknown;
        const library = new Library(this.db, this.userId);
        const item = data.itemId ? await library.getItem(data.itemId) : null;
        if (!item) return { error: "That item is no longer in the library.", status: 410 };
        if (item.shelf !== "reading") await library.moveToShelf(item.id, "reading");
        return done({ itemId: item.id });
      }
      case "source_suggestion": {
        if (action !== "subscribe" || !data.source) return unknown;
        const result = await new Periodicals(this.db, this.userId).subscribe(
          data.source.kind,
          data.source.settings,
        );
        if ("error" in result) return { error: result.error, status: 422 };
        if (result.created)
          await env.INGEST.send({
            stage: "check",
            userId: this.userId,
            sourceId: result.source.id,
          }).catch(() => {});
        return done({ sourceId: result.source.id });
      }
      case "collection_suggestion": {
        if (action !== "add" || !data.collectionId) return unknown;
        const collections = new Collections(this.db, this.userId);
        if (!(await collections.get(data.collectionId)))
          return { error: "That Collection is no longer there.", status: 410 };
        const library = new Library(this.db, this.userId);
        for (const itemId of data.itemIds ?? [])
          if (await library.getItem(itemId)) await collections.addItem(data.collectionId, itemId);
        return done();
      }
      case "changes": {
        if (action === "keep") return done();
        if (!action.startsWith("undo:")) return unknown;
        const activityId = action.slice(5);
        if (!data.lines?.some((l) => l.activityId === activityId)) return unknown;
        const undone = await new Activities(this.db, this.userId).undo(activityId, env);
        if (undone === "missing")
          return { error: "That change is no longer in the log.", status: 410 };
        if (typeof undone === "string") return { error: UNDO_REFUSED[undone], status: 409 };
        // Once every line is undone there is nothing left to decide.
        const card = await this.get(id);
        if (card?.lines.every((l) => l.undone)) return done();
        return this.answer(id);
      }
      case "recall": {
        if ((action !== "remembered" && action !== "forgot") || !data.highlightId) return unknown;
        // Claim the card first, so a double tap or a retry records the answer only once.
        const at = now();
        const claimed = await this.db
          .prepare(
            `UPDATE cards SET state = 'acted', acted_with = ?, acted_at = ?, updated_at = ?
             WHERE user_id = ? AND id = ? AND state IN ('new', 'seen')`,
          )
          .bind(action, at, at, this.userId, id)
          .run();
        if (!claimed.meta.changes) return { error: ALREADY_ANSWERED, status: 409 };
        await recordRecall(this.db, this.userId, data.highlightId, action === "remembered", at);
        return done();
      }
      default:
        // "Not useful" is read by the next insights run (decision 1823).
        if (action !== "noted" && action !== "not_useful") return unknown;
        return done();
    }
  }

  private async answer(
    id: string,
    extra: { itemId?: string | null; sourceId?: string | null } = {},
  ): Promise<CardActed> {
    const card = await this.get(id);
    if (!card) throw new Error("the card vanished");
    return { card, itemId: extra.itemId ?? null, sourceId: extra.sourceId ?? null };
  }
}

/**
 * Fades untouched cards after 7 days (decision 229): they leave the board for the card history.
 * A faded Acquisition is not a decline: its suggestion is withdrawn, so it does not count against
 * its topic and may be suggested again, and an entry it promoted goes back to Feeds.
 */
export async function fadeCards(db: D1Database, at = now(), userId?: string): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id, subject_type, subject_id FROM cards
       WHERE state IN ('new', 'seen') AND deleted_at IS NULL AND fades_at <= ? AND (? IS NULL OR user_id = ?)
       LIMIT 500`,
    )
    .bind(at, userId ?? null, userId ?? null)
    .all<{ id: string; user_id: string; subject_type: string | null; subject_id: string | null }>();
  if (!results.length) return 0;
  const withdrawnNow =
    "EXISTS (SELECT 1 FROM acquisitions WHERE id = ? AND state = 'withdrawn' AND updated_at = ?)";
  const statements: D1PreparedStatement[] = [];
  for (const card of results) {
    // Each write holds only while what was read still stands: a card acted on, or an
    // Acquisition being accepted, in the meantime is left as it is (#263).
    statements.push(
      db
        .prepare(
          "UPDATE cards SET state = 'faded', updated_at = ? WHERE user_id = ? AND id = ? AND state IN ('new', 'seen')",
        )
        .bind(at, card.user_id, card.id),
      changeRow(
        db,
        card.user_id,
        "card",
        card.id,
        { state: "faded", updatedAt: at },
        "upsert",
        CHANGED_ROW,
      ),
    );
    if (card.subject_type !== "acquisition" || !card.subject_id) continue;
    const acquisition = await db
      .prepare("SELECT state, entry_id FROM acquisitions WHERE user_id = ? AND id = ?")
      .bind(card.user_id, card.subject_id)
      .first<{ state: string; entry_id: string | null }>();
    if (acquisition?.state !== "pending") continue;
    statements.push(
      db
        .prepare(
          // Only with the card this sweep faded: an Acquisition whose card was acted on stays.
          `UPDATE acquisitions SET state = 'withdrawn', updated_at = ? WHERE user_id = ? AND id = ? AND state = 'pending' AND claimed_at IS NULL
           AND EXISTS (SELECT 1 FROM cards WHERE id = ? AND state = 'faded' AND updated_at = ?)`,
        )
        .bind(at, card.user_id, card.subject_id, card.id, at),
      changeRow(
        db,
        card.user_id,
        "acquisition",
        card.subject_id,
        { state: "withdrawn" },
        "upsert",
        CHANGED_ROW,
      ),
    );
    if (acquisition.entry_id)
      statements.push(
        db
          .prepare(
            `UPDATE entries SET state = 'read', updated_at = ? WHERE user_id = ? AND id = ? AND state = 'promoted' AND ${withdrawnNow}`,
          )
          .bind(at, card.user_id, acquisition.entry_id, card.subject_id, at),
        changeRow(
          db,
          card.user_id,
          "entry",
          acquisition.entry_id,
          { state: "read", updatedAt: at },
          "upsert",
          CHANGED_ROW,
        ),
      );
  }
  await db.batch(statements);
  return results.length;
}

/**
 * Reports the Librarian's housekeeping and Encyclopedia changes not reported yet on the day's one
 * changes card (decision 212: at most one a day), each with its undo. A card already acted on
 * that day goes back on the board with the new lines. Returns the card, or null when nothing new.
 */
export async function reportChanges(
  db: D1Database,
  userId: string,
  at = now(),
): Promise<string | null> {
  // The cron, the daily review and a delete may report at once (#263): the one that loses the
  // race to post the day's card reads it again and adds its lines to it.
  // One that updates the card after another changed it reads it again too.
  for (let attempt = 0; ; attempt++) {
    try {
      const reported = await reportChangesOnce(db, userId, at);
      if (reported !== RACED) return reported;
    } catch (error) {
      if (!/UNIQUE constraint failed/i.test(String(error))) throw error;
    }
    if (attempt === 3) throw new Error("the day's changes card kept changing");
  }
}

/** The card changed between reading and writing it: read it again. */
const RACED = Symbol("raced");

async function reportChangesOnce(
  db: D1Database,
  userId: string,
  at: number,
): Promise<string | null | typeof RACED> {
  const { results } = await db
    .prepare(
      `SELECT id, summary FROM activities
       WHERE user_id = ? AND card_id IS NULL AND role = 'librarian' AND origin IS NULL AND undone_at IS NULL
         AND action IN (SELECT value FROM json_each(?))
       ORDER BY created_at, id LIMIT 200`,
    )
    .bind(userId, JSON.stringify([...HOUSEKEEPING]))
    .all<{ id: string; summary: string }>();
  if (!results.length) return null;
  const day = dayOf(at);
  const cards = new Cards(db, userId);
  const existing = await db
    .prepare(
      "SELECT id, data, state FROM cards WHERE user_id = ? AND kind = 'changes' AND day = ? AND deleted_at IS NULL",
    )
    .bind(userId, day)
    .first<{ id: string; data: string; state: CardState }>();
  const data: CardData = existing ? (JSON.parse(existing.data) as CardData) : {};
  const lines = [...(data.lines ?? [])];
  let more = data.more ?? 0;
  // A line another report put on the card meanwhile is not added twice.
  const listed = new Set(lines.map((line) => line.activityId));
  for (const r of results) {
    if (listed.has(r.id)) continue;
    if (lines.length < LINES_PER_CARD) lines.push({ activityId: r.id, summary: r.summary });
    else more++;
  }
  const total = lines.length + more;
  const body = `The Librarian made ${total} change${total === 1 ? "" : "s"} to the library today. Each can be undone here or in the activity log.${
    more ? ` ${more} more are in the activity log.` : ""
  }`;
  const statements: D1PreparedStatement[] = [];
  const newData = JSON.stringify({ lines, more });
  let cardId: string;
  if (existing) {
    cardId = existing.id;
    statements.push(
      db
        .prepare(
          `UPDATE cards SET body = ?, data = ?, state = CASE WHEN state IN ('new', 'seen') THEN state ELSE 'new' END,
           acted_with = CASE WHEN state IN ('new', 'seen') THEN acted_with ELSE NULL END,
           acted_at = CASE WHEN state IN ('new', 'seen') THEN acted_at ELSE NULL END,
           fades_at = ?, updated_at = ? WHERE user_id = ? AND id = ? AND data = ?`,
        )
        .bind(body, newData, at + CARD_FADE_MS, at, userId, cardId, existing.data),
      changeRow(
        db,
        userId,
        "card",
        cardId,
        {
          body,
          state: ON_BOARD.includes(existing.state) ? existing.state : "new",
          updatedAt: at,
        },
        "upsert",
        { sql: "EXISTS (SELECT 1 FROM cards WHERE id = ? AND data = ?)", bind: [cardId, newData] },
      ),
    );
  } else {
    const posted = cards.postStatements(
      { kind: "changes", body, data: { lines, more }, day, refs: [] },
      at,
    );
    cardId = posted.id;
    statements.push(...posted.statements);
  }
  statements.push(
    db
      .prepare(
        `UPDATE activities SET card_id = ?1 WHERE user_id = ?2 AND card_id IS NULL
         AND id IN (SELECT value FROM json_each(?3))
         AND EXISTS (SELECT 1 FROM cards WHERE id = ?1 AND data = ?4)`,
      )
      .bind(cardId, userId, JSON.stringify(results.map((r) => r.id)), newData),
  );
  const done = await db.batch(statements);
  // Another report changed the card after it was read: nothing here was written.
  if (existing && !done[0]?.meta.changes) return RACED;
  return cardId;
}

/** How many recommendation cards were posted on the day of `at` (UTC). */
export async function recommendationsOn(
  db: D1Database,
  userId: string,
  at = now(),
): Promise<number> {
  const start = Date.parse(`${dayOf(at)}T00:00:00Z`);
  const row = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM cards WHERE user_id = ? AND kind = 'recommendation' AND created_at >= ? AND created_at < ?",
    )
    .bind(userId, start, start + DAY)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Users with housekeeping not reported yet, for the cron trigger. */
export async function usersWithUnreported(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT user_id FROM activities WHERE card_id IS NULL AND role = 'librarian'
       AND origin IS NULL AND undone_at IS NULL AND action IN (SELECT value FROM json_each(?))
       AND ${accountOpenIn(db, "activities.user_id")} LIMIT 500`,
    )
    .bind(JSON.stringify([...HOUSEKEEPING]))
    .all<{ user_id: string }>();
  return results.map((r) => r.user_id);
}

export function cursorParts(cursor: string): [number, string] {
  const dot = cursor.indexOf(".");
  const at = Number(cursor.slice(0, dot));
  if (dot < 0 || !Number.isFinite(at)) throw new RangeError("invalid cursor");
  return [at, cursor.slice(dot + 1)];
}

/** The refs (`type:id`) of these cards that point at a marked item, or a highlight or note on one. */
async function markedRefs(
  db: D1Database,
  userId: string,
  cards: { refs: { type: string; id: string }[] }[],
): Promise<Set<string>> {
  const refsOf = (type: string) => [
    ...new Set(cards.flatMap((c) => c.refs.filter((r) => r.type === type).map((r) => r.id))),
  ];
  const marked = new Set<string>();
  const lookups = [
    {
      type: "item",
      sql: "SELECT id FROM items WHERE user_id = ? AND do_not_process = 1 AND id IN",
    },
    {
      type: "highlight",
      sql: "SELECT h.id FROM highlights h JOIN items i ON i.id = h.item_id WHERE h.user_id = ? AND i.do_not_process = 1 AND h.id IN",
    },
    {
      type: "note",
      sql: "SELECT n.id FROM notes n JOIN items i ON i.id = n.item_id WHERE n.user_id = ? AND i.do_not_process = 1 AND n.id IN",
    },
  ];
  for (const { type, sql } of lookups) {
    const ids = refsOf(type);
    for (let i = 0; i < ids.length; i += 90) {
      const chunk = ids.slice(i, i + 90);
      const { results } = await db
        .prepare(`${sql} (${chunk.map(() => "?").join(", ")})`)
        .bind(userId, ...chunk)
        .all<{ id: string }>();
      for (const row of results) marked.add(`${type}:${row.id}`);
    }
  }
  return marked;
}
