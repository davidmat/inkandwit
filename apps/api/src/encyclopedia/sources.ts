/**
 * Source pages (decision 214): every item has one from the moment it is saved, and the
 * enrichment stage writes its body from the item's summary and key points, every sentence citing
 * the item. No model is asked, so a source page is written even when the monthly budget is spent.
 * It is in its summary's language: English since decision 550, the item's own for summaries an
 * older prompt wrote that the `summaries` job has not rewritten yet (decisions 256 and 551).
 */
import { plainLine } from "@library/ai";
import { accountOpenIn } from "../members";
import { EncyclopediaActions, retryOnPageChange } from "./actions";
import { sourcePageInsert } from "./pending";
import { problemCount, splitSentences } from "./text";

/** A text with the citation mark after each of its sentences. */
export function citeEach(text: string, mark: string): string {
  return splitSentences(text.trim())
    .map((s) => `${s} ${mark}`)
    .join(" ");
}

/**
 * A source page's body: the item's summary and key points, each sentence citing the item. They are
 * a model's words, so each is one plain line here: a mark of emphasis or a line break in one would
 * otherwise leave a sentence without its citation (#1033).
 */
export function sourcePageBody(
  itemId: string,
  summary: string | null,
  keyPoints: string[],
): string {
  const mark = `[item:${itemId}]`;
  const parts: string[] = [];
  const lead = plainLine(summary ?? "");
  if (lead) parts.push(`## Summary\n\n${citeEach(lead, mark)}`);
  const points = keyPoints.map(plainLine).filter(Boolean);
  if (points.length)
    parts.push(`## Key points\n\n${points.map((p) => `- ${citeEach(p, mark)}`).join("\n")}`);
  return parts.join("\n\n");
}

/**
 * Writes an item's source page from what enrichment produced, creating the page if the item has
 * none yet. A new revision is written only when the body or title changed.
 */
export function writeSourcePage(db: D1Database, userId: string, itemId: string): Promise<void> {
  // A revision saved between the read and the write is read again and the page written over it.
  return retryOnPageChange(() => writeSourcePageOnce(db, userId, itemId));
}

async function writeSourcePageOnce(db: D1Database, userId: string, itemId: string): Promise<void> {
  const item = await db
    .prepare(
      `SELECT i.id, i.title, i.url, i.created_at,
         (SELECT data FROM renditions r WHERE r.item_id = i.id AND r.kind = 'summary' AND r.deleted_at IS NULL) AS summary,
         (SELECT data FROM renditions r WHERE r.item_id = i.id AND r.kind = 'key_points' AND r.deleted_at IS NULL) AS points
       FROM items i WHERE i.user_id = ? AND i.id = ? AND i.deleted_at IS NULL`,
    )
    .bind(userId, itemId)
    .first<{
      id: string;
      title: string | null;
      url: string;
      created_at: number;
      summary: string | null;
      points: string | null;
    }>();
  if (!item) return;
  const title = item.title?.trim() || item.url;
  const actions = new EncyclopediaActions(db, userId);
  let page = await actions.pages.sourcePageOf(itemId);
  if (!page) {
    await db.batch(sourcePageInsert(db, userId, itemId, title, item.created_at));
    page = await actions.pages.sourcePageOf(itemId);
    if (!page) return;
  }
  const body = sourcePageBody(
    itemId,
    item.summary ? (JSON.parse(item.summary) as string) : null,
    item.points ? (JSON.parse(item.points) as string[]) : [],
  );
  // An item without a summary has no source page (decision 1842): the row made at save waits.
  if (body === page.body && (!body || title === page.title)) return;
  const { problems, sources } = await actions.check(body, { english: false, style: false });
  // The body is built to pass; anything else is a bug worth failing the stage for.
  if (problemCount(problems))
    throw new Error(`source page for ${itemId} failed its check: ${JSON.stringify(problems)}`);
  const at = Date.now();
  const { statements } = await actions.revisionStatements(
    page,
    {
      title,
      summary: "",
      body,
      cause: "source",
      activityId: null,
      status: page.status,
    },
    sources,
    at,
  );
  await db.batch(statements);
}

/**
 * Source pages that were created before their item was enriched, or migrated without a body, are
 * written here a batch at a time (the cron calls it), so the Encyclopedia fills in without a
 * model call.
 */
export async function backfillSourcePages(db: D1Database, limit = 100): Promise<number> {
  const { results } = await db
    .prepare(
      // Through the index of the source pages that have no body yet, which is those few: left
      // to choose, the planner read every page of every library at every run (the load rig).
      `SELECT p.user_id, p.item_id FROM pages p INDEXED BY pages_unwritten
       JOIN items i ON i.id = p.item_id
       WHERE p.kind = 'source' AND p.revision = 0 AND p.deleted_at IS NULL AND p.status = 'active'
         AND i.deleted_at IS NULL AND ${accountOpenIn(db, "p.user_id")}
         AND EXISTS (SELECT 1 FROM renditions r WHERE r.item_id = i.id AND r.kind = 'summary' AND r.deleted_at IS NULL)
       LIMIT ?`,
    )
    .bind(limit)
    .all<{ user_id: string; item_id: string }>();
  let written = 0;
  for (const row of results)
    try {
      await writeSourcePage(db, row.user_id, row.item_id);
      written++;
    } catch (error) {
      // One page that cannot be written does not hold up the rest (#1033).
      console.error("a source page could not be written", error);
    }
  return written;
}
