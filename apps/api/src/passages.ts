/**
 * The passages of a text by meaning (decision 1855, #1038). An item's own vector holds its title,
 * its summary and the start of its text, so a long text is also embedded whole, one vector for
 * each passage of about 600 tokens. They are in a namespace of the member's own beside the one of
 * everything else: a book's two hundred passages take no place among the nearest items,
 * highlights, notes and pages. Nothing of the text is kept with them: a passage is cut from the
 * item's text again when a result shows it. `items.passages` is how many there are, which is all
 * it takes to delete them, and NULL while they are still to be made.
 */
import { BudgetRefused, type Models } from "@library/ai";
import { describedText } from "@library/reader/text";
import { Library } from "./library";
import { accountOpenIn } from "./members";
import { reembedding } from "./reembed";

/** About 600 tokens of English. */
export const PASSAGE_CHARS = 2_400;
/** A text no longer than this is in its item's own vector whole (`itemEmbeddingText`). */
const IN_ITEM = 2_000;
/** The most passages one text is given: two and a half million characters, longer than any book. */
export const MOST_PASSAGES = 1_000;
/** Texts in one call to the model, and calls to it at once. */
const TEXTS_A_CALL = 24;
const CALLS_AT_ONCE = 4;
/** Vectors written, and deleted, in one call to the index. */
const WRITTEN_A_CALL = 200;
const DELETED_A_CALL = 100;
/** Items whose passages one run of the `summaries` step makes. */
export const PASSAGES_PER_RUN = 20;

const passageId = (itemId: string, n: number) => `passage:${itemId}:${n}`;
/** A member's passages; the member's other vectors are in the namespace that is the id alone. */
const namespaceOf = (userId: string) => `${userId}:passages`;

/** Where to end a piece of `text` that begins at `start` and may be `most` long. */
function cutAt(text: string, start: number, most: number): number {
  if (text.length - start <= most) return text.length;
  const piece = text.slice(start, start + most);
  // In its second half: after a sentence, else after a word, else not through a character.
  let end = 0;
  for (const match of piece.matchAll(/[.!?…。！？]["”’»)]*\s|[。！？]/gu))
    end = match.index + match[0].length;
  if (end < most / 2) end = piece.lastIndexOf(" ") + 1;
  if (end < most / 2) end = /[\uD800-\uDBFF]$/.test(piece) ? most - 1 : most;
  return start + end;
}

/**
 * A text in passages: whole blocks (a line each) until the next does not fit, and a block longer
 * than a passage at the ends of its sentences. None for a text its item's vector holds whole. The
 * same text always gives the same passages, which is how a result finds its words again.
 */
export function passagesOf(text: string): string[] {
  if (text.length <= IN_ITEM) return [];
  const passages: string[] = [];
  let open = "";
  const close = () => {
    if (open.trim()) passages.push(open.trim());
    open = "";
  };
  for (const line of text.split("\n")) {
    if (open && open.length + 1 + line.length > PASSAGE_CHARS) close();
    let at = 0;
    while (line.length - at > PASSAGE_CHARS) {
      const end = cutAt(line, at, PASSAGE_CHARS);
      passages.push(line.slice(at, end).trim());
      at = end;
    }
    open = open ? `${open}\n${line.slice(at)}` : line.slice(at);
  }
  close();
  return passages.filter(Boolean).slice(0, MOST_PASSAGES);
}

async function deletePassages(
  index: VectorizeIndex,
  itemId: string,
  from: number,
  to: number,
): Promise<void> {
  for (let n = from; n < to; n += DELETED_A_CALL)
    await index.deleteByIds(
      Array.from({ length: Math.min(DELETED_A_CALL, to - n) }, (_, i) => passageId(itemId, n + i)),
    );
}

async function countOf(db: D1Database, userId: string, itemId: string): Promise<number> {
  return (
    (await db
      .prepare("SELECT passages FROM items WHERE user_id = ? AND id = ?")
      .bind(userId, itemId)
      .first<number | null>("passages")) ?? 0
  );
}

/**
 * Deletes the passages of an item and says that it has none yet. For an item whose row is about to
 * go, the answer is what deletes them afterwards (`forgetCounted`).
 */
export async function removePassages(
  db: D1Database,
  index: VectorizeIndex,
  userId: string,
  itemId: string,
): Promise<void> {
  const count = await countOf(db, userId, itemId);
  await deletePassages(index, itemId, 0, count);
  await db
    .prepare("UPDATE items SET passages = NULL WHERE user_id = ? AND id = ?")
    .bind(userId, itemId)
    .run();
}

/** How many passages an item has, read before its row goes, and their deletion after it went. */
export const passageCount = countOf;
export const forgetCounted = (index: VectorizeIndex, itemId: string, count: number) =>
  deletePassages(index, itemId, 0, count);

/**
 * Deletes the passages of a whole library that is going, `most` calls to the index at a time.
 * Answers how many calls it made and whether none are left.
 */
export async function removeAllPassages(
  db: D1Database,
  index: VectorizeIndex,
  userId: string,
  most: number,
): Promise<{ calls: number; done: boolean }> {
  for (let calls = 0; ; ) {
    const { results } = await db
      .prepare("SELECT id, passages FROM items WHERE user_id = ? AND passages > 0 LIMIT 50")
      .bind(userId)
      .all<{ id: string; passages: number }>();
    if (!results.length) return { calls, done: true };
    for (const { id, passages } of results) {
      if (calls >= most) return { calls, done: false };
      await removePassages(db, index, userId, id);
      calls += Math.ceil(passages / DELETED_A_CALL);
    }
  }
}

/**
 * Embeds the passages of an item's text and writes them, in place of those it had. All are
 * embedded before any is written, and the row says how many there may be before the index does, so
 * whatever stops it half way, every vector can be found and deleted. An item that was deleted or
 * marked "do not process" meanwhile is given none.
 */
export async function writePassages(
  db: D1Database,
  index: VectorizeIndex,
  models: Models,
  userId: string,
  itemId: string,
  text: string,
): Promise<void> {
  const passages = passagesOf(text);
  const calls: string[][] = [];
  for (let i = 0; i < passages.length; i += TEXTS_A_CALL)
    calls.push(passages.slice(i, i + TEXTS_A_CALL));
  const vectors: number[][] = [];
  for (let i = 0; i < calls.length; i += CALLS_AT_ONCE)
    for (const made of await Promise.all(
      // Ranked as the meaning half of a search is: past its allowance a library waits for them.
      calls.slice(i, i + CALLS_AT_ONCE).map((texts) => models.embed(texts, "standard")),
    ))
      vectors.push(...made);

  const before = await countOf(db, userId, itemId);
  const held = await db
    .prepare(
      `UPDATE items SET passages = ? WHERE user_id = ? AND id = ?
         AND do_not_process = 0 AND deleted_at IS NULL`,
    )
    .bind(Math.max(before, vectors.length), userId, itemId)
    .run();
  if (!held.meta.changes) return;
  const namespace = namespaceOf(userId);
  for (let i = 0; i < vectors.length; i += WRITTEN_A_CALL)
    await index.upsert(
      vectors.slice(i, i + WRITTEN_A_CALL).map((values, n) => ({
        id: passageId(itemId, i + n),
        values,
        namespace,
        metadata: { kind: "passage" },
      })),
    );
  if (before > vectors.length) {
    await deletePassages(index, itemId, vectors.length, before);
    await db
      .prepare("UPDATE items SET passages = ? WHERE user_id = ? AND id = ?")
      .bind(vectors.length, userId, itemId)
      .run();
  }
}

/**
 * The passages of an item that was just enriched. They are no reason for the stage to fail: when
 * they cannot be made now, the item is left with none, and the `summaries` step makes them.
 */
export async function passagesOfEnriched(
  db: D1Database,
  index: VectorizeIndex,
  models: Models,
  userId: string,
  itemId: string,
  text: string,
): Promise<void> {
  try {
    await writePassages(db, index, models, userId, itemId, text);
  } catch (error) {
    if (!(error instanceof BudgetRefused)) console.error("passages not embedded", itemId, error);
    // Those of an older text would be shown as words that are no longer there.
    await removePassages(db, index, userId, itemId);
  }
}

/**
 * Makes the passages of a few items that have none yet: those saved before there were any, and
 * those a model or an allowance left out. From a random place in the order of the ids, so an item
 * that fails, or an account at its allowance, holds up no other. Safe to run twice.
 */
export async function backfillPassages(
  env: Env,
  modelsFor: (userId: string) => Promise<Models>,
  limit = PASSAGES_PER_RUN,
  from = crypto.randomUUID() as string,
): Promise<{ passages: number; passagesFailed: number }> {
  const due = (after: string, most: number) =>
    env.DB.prepare(
      `SELECT i.id, i.user_id FROM items i INDEXED BY items_without_passages
       WHERE i.passages IS NULL AND i.enrichment = 'done' AND i.do_not_process = 0
         AND i.deleted_at IS NULL AND i.id > ? AND ${accountOpenIn(env.DB, "i.user_id")}
       ORDER BY i.id LIMIT ?`,
    )
      .bind(after, most)
      .all<{ id: string; user_id: string }>();
  const { results: items } = await due(from, limit);
  if (items.length < limit) {
    const seen = new Set(items.map((item) => item.id));
    for (const item of (await due("", limit - items.length)).results)
      if (!seen.has(item.id)) items.push(item);
  }
  let passages = 0;
  let passagesFailed = 0;
  const waits = new Set<string>();
  for (const { id, user_id: userId } of items) {
    if (waits.has(userId)) continue;
    try {
      // A run that embeds the library again makes them too, with the model of that run.
      if (await reembedding(env.DB, userId)) {
        waits.add(userId);
        continue;
      }
      await passagesAgain(env, await modelsFor(userId), userId, id);
      passages++;
    } catch (error) {
      if (error instanceof BudgetRefused) {
        waits.add(userId);
        continue;
      }
      console.error("passages not embedded", id, error);
      passagesFailed++;
    }
  }
  return { passages, passagesFailed };
}

/** Embeds an item's passages from the text the library holds of it. */
export async function passagesAgain(
  env: Pick<Env, "DB" | "VECTORS">,
  models: Models,
  userId: string,
  itemId: string,
): Promise<void> {
  const content = await new Library(env.DB, userId).getContent(itemId);
  await writePassages(
    env.DB,
    env.VECTORS,
    models,
    userId,
    itemId,
    content ? describedText(content.blocks) : "",
  );
}

/** The passages nearest to a vector, at most the hundred Vectorize gives, best first. */
export async function nearestPassages(
  index: VectorizeIndex,
  userId: string,
  values: number[],
): Promise<{ itemId: string; n: number; score: number }[]> {
  const { matches } = await index.query(values, { topK: 100, namespace: namespaceOf(userId) });
  return matches.flatMap(({ id, score }) => {
    const [kind, itemId, n] = id.split(":");
    return kind === "passage" && itemId && n ? [{ itemId, n: Number(n), score }] : [];
  });
}

/** The words of passages that are to be shown, by item; none for one whose text has changed. */
export async function passageTexts(
  db: D1Database,
  userId: string,
  wanted: Map<string, number>,
): Promise<Map<string, string>> {
  const library = new Library(db, userId);
  const found = await Promise.all(
    [...wanted].map(async ([itemId, n]) => {
      const content = await library.getContent(itemId);
      const passage = content ? passagesOf(describedText(content.blocks))[n] : undefined;
      return passage ? ([[itemId, passage]] as const) : [];
    }),
  );
  return new Map(found.flat());
}
