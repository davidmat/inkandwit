/**
 * Shelf upkeep and Up next (decisions 207 and 208). The daily review relearns the interest profile
 * and ages Reading items the owner has not touched for 30 days into the Archive, logged with undo.
 * Up next ranks the Reading shelf when it is asked for, so it always reflects the Library as it is
 * and writes nothing: no activity record and no Bulletin entry. All of it is plain code, needs no
 * model and so runs whatever the budget.
 */

import { type Item, STARTED_FRACTION, type UpNextEntry } from "@library/schema";
import { reportChanges } from "./cards";
import { itemLabel, LibrarianActions } from "./librarian";
import { ITEM_COLUMNS, type ItemRow, toItem } from "./library";
import { authorKey, interestWeight, Members, siteOf } from "./membership";
import { registerOf } from "./store/database";
import { now } from "./util";

const DAY = 24 * 3600_000;
/** A Reading item the owner has not touched this long ages into the Archive. */
export const AGE_AFTER_MS = 30 * DAY;
/**
 * Items aged in one review. Each move takes a few D1 queries, and one Worker invocation may make
 * at most 1,000; after a long gap the rest move on the next scheduled check (issue #88).
 */
export const AGE_PER_REVIEW = 100;
/** How many items Up next shows at most. */
export const UP_NEXT_SIZE = 5;
/**
 * Up next is a choice from the Reading shelf, never the shelf again: it takes at most this share
 * of the shelf's items, so a shelf of four gets two and a shelf of one gets none (decision 821).
 */
const UP_NEXT_SHARE = 0.5;
/** From this share on, a started item's reason says that its end is near. */
const NEARLY_FINISHED = 0.75;
/** At most this many of them are archived items the Librarian resurfaced. */
const RESURFACED_IN_UP_NEXT = 1;
/** How many related archived items one finish or highlight may bring back. */
const RESURFACE_PER_SIGNAL = 2;
/** Links weaker than this do not resurface anything. */
const RESURFACE_CONFIDENCE = 0.6;

export interface ReviewResult {
  moved: { itemId: string; title: string }[];
  /** The changes card that reports the moves, when anything moved. */
  cardId: string | null;
}

/**
 * The daily review: relearns the interest profile, then moves every Reading item untouched for 30
 * days (started or not) to the Archive. Reference items never age. The moves are housekeeping:
 * one grouped Bulletin entry lists them when there are any.
 */
export async function dailyReview(
  db: D1Database,
  userId: string,
  options: { at?: number; runId?: string | null } = {},
): Promise<ReviewResult> {
  const at = options.at ?? now();
  await new Members(db, userId).relearn(at);
  const actions = new LibrarianActions(db, userId, options.runId ?? null);
  const { results } = await db
    .prepare(
      `SELECT id, title, url, touched_at FROM items WHERE user_id = ? AND shelf = 'reading'
       AND deleted_at IS NULL AND touched_at <= ? ORDER BY touched_at LIMIT ?`,
    )
    .bind(userId, at - AGE_AFTER_MS, AGE_PER_REVIEW)
    .all<{ id: string; title: string | null; url: string; touched_at: number }>();

  const moved: ReviewResult["moved"] = [];
  for (const item of results) {
    const days = Math.floor((at - item.touched_at) / DAY);
    const result = await actions.ageToStacks(
      item.id,
      `Untouched for ${days} days: Reading items you have not opened, read further, highlighted, noted or added to a Collection for 30 days move to the Archive (kept and searchable).`,
      at,
    );
    if ("ok" in result) moved.push({ itemId: item.id, title: itemLabel(item) });
  }

  // Aging is housekeeping: it is reported on the day's one changes card, each move with its undo.
  const cardId = moved.length ? await reportChanges(db, userId, at) : null;
  // The account's row is the register's, wherever the library is.
  await registerOf(db)
    .prepare("UPDATE users SET librarian_review_at = ? WHERE id = ?")
    // A batch that fully moved may leave more behind: come back on the next scheduled check, not
    // tomorrow. Items that failed to move would match again, so a batch with failures waits a day.
    .bind(moved.length === AGE_PER_REVIEW ? at : at + DAY, userId)
    .run();
  return { moved, cardId };
}

/** SQL: the names of an item's Topics, joined by a character no name holds. */
const TOPICS_OF = `(SELECT group_concat(t.name, char(31)) FROM item_topics it JOIN topics t ON t.id = it.topic_id
  WHERE it.item_id = i.id AND it.deleted_at IS NULL AND t.deleted_at IS NULL)`;

interface Candidate extends ItemRow {
  topics: string | null;
}

/**
 * Up next: the highest-ranked Reading items, five at most and never more than half the shelf,
 * each with a one-line reason. An item scores on its triage score, how well its Topics, author
 * and site match the interest profile, whether the owner has started it, and how new it is. A
 * archived item the Librarian resurfaced may take one place. Ranking is computed on every request,
 * so it follows every change to the Library, and it writes nothing.
 */
export async function upNext(
  db: D1Database,
  userId: string,
  at = now(),
  size = UP_NEXT_SIZE,
): Promise<UpNextEntry[]> {
  const columns = ITEM_COLUMNS.split(", ")
    .map((c) => `i.${c}`)
    .join(", ");
  const [{ results }, interests] = await Promise.all([
    db
      .prepare(
        // Two reads of an index each: asked as one condition with an OR, every item of the
        // library was read to find the Reading shelf and the few resurfaced ones (issue #505).
        // The second names its index, which is those few: left to choose, the planner reads the
        // whole of the Archive through the index of the shelves.
        `SELECT ${columns}, ${TOPICS_OF} AS topics FROM items i
         WHERE i.user_id = ?1 AND i.shelf = 'reading' AND i.deleted_at IS NULL
         UNION ALL
         SELECT ${columns}, ${TOPICS_OF} AS topics FROM items i INDEXED BY items_resurfaced
         WHERE i.user_id = ?1 AND i.shelf = 'stacks' AND i.resurfaced_at IS NOT NULL
           AND i.deleted_at IS NULL`,
      )
      .bind(userId)
      .all<Candidate>(),
    new Members(db, userId).interests(),
  ]);
  const weights = new Map(
    interests.map((i) => [`${i.kind}:${i.key.toLowerCase()}`, interestWeight(i)]),
  );
  const scored = results.map((row) => score(row, weights, at));
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.item.createdAt - a.item.createdAt ||
      a.item.id.localeCompare(b.item.id),
  );
  // The list beside it holds the whole shelf, so Up next takes at most half of it: a block that
  // named every item again would choose nothing. A resurfaced item is not on that list.
  const shelf = results.filter((row) => row.shelf === "reading").length;
  const room = Math.floor(shelf * UP_NEXT_SHARE);
  const chosen: typeof scored = [];
  let resurfaced = 0;
  let fromShelf = 0;
  for (const entry of scored) {
    if (chosen.length >= size) break;
    if (entry.item.shelf === "stacks") {
      if (resurfaced >= RESURFACED_IN_UP_NEXT) continue;
      resurfaced++;
    } else {
      if (fromShelf >= room) continue;
      fromShelf++;
    }
    chosen.push(entry);
  }
  return chosen.map((entry, index) => ({
    rank: index + 1,
    reason: entry.reason,
    item: entry.item,
  }));
}

function score(
  row: Candidate,
  weights: Map<string, number>,
  at: number,
): { item: Item; score: number; reason: string } {
  const item = toItem(row);
  const weight = (kind: string, key: string | null) =>
    key ? weights.get(`${kind}:${key.toLowerCase()}`) : undefined;
  const topics = row.topics?.split("\u001f") ?? [];
  const signals = [
    ...topics.map((t) => ({ label: `your Topic ${t}`, w: weight("topic", t) })),
    {
      label: item.author ? `${item.author}'s writing` : "",
      w: weight("author", authorKey(item.author)),
    },
    { label: `what you read on ${siteOf(item.url)}`, w: weight("site", siteOf(item.url)) },
  ].filter((s): s is { label: string; w: number } => s.w !== undefined);
  const interest = signals.length ? signals.reduce((a, s) => a + s.w, 0) / signals.length : 0;
  const age = Math.max(0, at - item.createdAt) / DAY;
  // Opening an item leaves a few per cent: it is started from a tenth on, as on its row.
  const started = item.progress === "in_progress" && item.readingFraction >= STARTED_FRACTION;
  const value =
    0.45 * (item.triageScore ?? 0.5) +
    0.3 * ((interest + 1) / 2) +
    0.15 * (started ? 1 : 0) +
    0.1 * Math.exp(-age / 30) +
    (item.shelf === "stacks" ? 0.2 : 0);
  const best = signals.filter((s) => s.w > 0).sort((a, b) => b.w - a.w)[0];
  const relevant = (item.triageScore ?? 0) >= 0.75;
  let reason: string;
  if (item.shelf === "stacks") {
    reason = "Back from the Archive: related to what you just read.";
  } else if (started) {
    // The bar beside the reason already shows how far the owner is, so the reason says what the
    // bar cannot: why this one, of everything started (#365).
    const share = `${Math.round(item.readingFraction * 100)}% in`;
    reason = best
      ? `${share}, and it matches ${best.label}.`
      : relevant
        ? `${share}, and rated highly relevant when you saved it.`
        : item.readingFraction >= NEARLY_FINISHED
          ? `${share}: nearly finished.`
          : `You are ${Math.round(item.readingFraction * 100)}% through it.`;
  } else {
    reason = best
      ? `Matches ${best.label}.`
      : relevant
        ? "Rated highly relevant when you saved it."
        : age < 2
          ? "Saved recently."
          : "Next on your Reading shelf.";
  }
  return { item, score: value, reason };
}

/**
 * After the owner marks an item as read or highlights in it, the Librarian may bring back closely
 * related archived items: those linked to it with confidence. Each is logged with undo.
 */
export async function resurfaceRelated(
  db: D1Database,
  userId: string,
  itemId: string,
  why: "finished" | "highlighted",
  at = now(),
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT i.id, i.title, i.url FROM links l
       JOIN items i ON i.user_id = l.user_id AND i.deleted_at IS NULL AND i.shelf = 'stacks'
         AND i.resurfaced_at IS NULL
         AND i.id = CASE WHEN l.source_id = ?2 THEN l.target_id ELSE l.source_id END
       WHERE l.user_id = ?1 AND l.deleted_at IS NULL AND l.dismissed_at IS NULL
         AND l.source_type = 'item' AND l.target_type = 'item' AND l.confidence >= ?3
         AND (l.source_id = ?2 OR l.target_id = ?2)
       ORDER BY l.confidence DESC LIMIT ?4`,
    )
    .bind(userId, itemId, RESURFACE_CONFIDENCE, RESURFACE_PER_SIGNAL)
    .all<{ id: string; title: string | null; url: string }>();
  if (!results.length) return [];
  const source = await db
    .prepare("SELECT title, url FROM items WHERE user_id = ? AND id = ?")
    .bind(userId, itemId)
    .first<{ title: string | null; url: string }>();
  const actions = new LibrarianActions(db, userId);
  const done: string[] = [];
  for (const row of results) {
    const result = await actions.resurface(
      row.id,
      `Closely related to “${source ? itemLabel(source) : itemId}”, which you just ${why === "finished" ? "finished" : "highlighted in"}.`,
      at,
      [{ type: "item", id: itemId }],
    );
    if ("ok" in result) done.push(row.id);
  }
  return done;
}
