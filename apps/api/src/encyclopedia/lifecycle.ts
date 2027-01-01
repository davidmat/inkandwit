/**
 * What deleting and restoring do to the Encyclopedia (decision 224). Deleting an item retires its
 * source page, removes every citation of it (and of its highlights and notes), and revises the
 * pages that cited it: a sentence resting only on it is dropped and a page left without evidence
 * is retired. The day's changes card lists it, with the revised pages. Restoring the item puts
 * back every page the deletion changed and has not changed since, and the item is compiled again.
 * Deleting one highlight or note withdraws just that source the same way.
 */
import { Activities, type UndoStep } from "../activity";
import { reportChanges } from "../cards";
import { changeRow } from "../changes";
import { itemLabel } from "../librarian";
import { indexStatements, unindexStatement } from "../search";
import { now } from "../util";
import { EncyclopediaActions, pageState, retryOnPageChange } from "./actions";
import { type PageRow, pageColumns } from "./pages";
import { pendingStatements } from "./pending";
import { citationsIn, sentencesOf, withoutSources } from "./text";

export interface Withdrawal {
  revised: { id: string; title: string }[];
  retired: { id: string; title: string }[];
  activityId: string | null;
}

/** The sources an item is: the item, and every highlight and note in it, deleted or not. */
async function sourcesOfItem(db: D1Database, userId: string, itemId: string): Promise<Set<string>> {
  const [highlights, notes] = await Promise.all([
    db
      .prepare("SELECT id FROM highlights WHERE user_id = ? AND item_id = ?")
      .bind(userId, itemId)
      .all<{ id: string }>(),
    db
      .prepare("SELECT id FROM notes WHERE user_id = ? AND item_id = ?")
      .bind(userId, itemId)
      .all<{ id: string }>(),
  ]);
  return new Set([
    `item:${itemId}`,
    ...highlights.results.map((h) => `highlight:${h.id}`),
    ...notes.results.map((n) => `note:${n.id}`),
  ]);
}

/**
 * Removes sources from the Encyclopedia: the item's source page is retired, and every page whose
 * current revision cites them is revised without them, in one activity record whose undo puts
 * the pages back. `label` names what was deleted, for the record and the changes card.
 */
export function withdrawSources(
  db: D1Database,
  userId: string,
  gone: Set<string>,
  subject: { type: "item" | "highlight" | "note"; id: string; label: string },
): Promise<Withdrawal> {
  // A page the Librarian revised meanwhile is read again and revised from what it says now.
  return retryOnPageChange(() => withdrawOnce(db, userId, gone, subject));
}

async function withdrawOnce(
  db: D1Database,
  userId: string,
  gone: Set<string>,
  subject: { type: "item" | "highlight" | "note"; id: string; label: string },
  /** What deletes the source itself, run first in the same batch. */
  first: D1PreparedStatement[] = [],
): Promise<Withdrawal> {
  const at = now();
  const actions = new EncyclopediaActions(db, userId);
  const refs = [...gone].map((key) => key.split(":") as [string, string]);
  const { results: pages } = refs.length
    ? await db
        .prepare(
          `SELECT DISTINCT ${pageColumns("p")} FROM page_citations c
           JOIN pages p ON p.id = c.page_id AND p.revision = c.revision
           WHERE c.user_id = ? AND p.deleted_at IS NULL AND p.status = 'active' AND p.kind <> 'source'
             AND (c.target_type, c.target_id) IN (
               SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?))
           LIMIT 200`,
        )
        // One JSON list of [type, id] pairs, not two parameters per source: D1 allows 100 (#254).
        .bind(userId, JSON.stringify(refs))
        .all<PageRow>()
    : { results: [] as PageRow[] };
  const source =
    subject.type === "item"
      ? await db
          .prepare(
            `SELECT ${pageColumns("p")} FROM pages p WHERE p.user_id = ? AND p.item_id = ? AND p.kind = 'source'
             AND p.deleted_at IS NULL AND p.status = 'active'`,
          )
          .bind(userId, subject.id)
          .first<PageRow>()
      : null;
  const statements: D1PreparedStatement[] = [...first];
  if (source)
    statements.push(
      db
        .prepare("UPDATE pages SET status = 'retired', updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, userId, source.id),
      changeRow(db, userId, "page", source.id, { status: "retired", updatedAt: at }),
      unindexStatement(db, userId, "page", source.id),
    );
  if (!pages.length) {
    if (statements.length) await db.batch(statements);
    return { revised: [], retired: [], activityId: null };
  }

  const undo: UndoStep[] = pages.map((p) => ({
    op: "set",
    table: "pages",
    id: p.id,
    values: {
      title: p.title,
      summary: p.summary,
      body: p.body,
      revision: p.revision,
      status: p.status,
      merged_into: p.merged_into,
      generated_at: p.generated_at,
    },
  }));
  const revised: Withdrawal["revised"] = [];
  const retired: Withdrawal["retired"] = [];
  const { id: activityId, statements: log } = new Activities(db, userId).record(
    {
      role: "librarian",
      action: "withdraw_sources",
      targetType: subject.type,
      targetId: subject.id,
      summary: `Revised ${pages.length} page${pages.length === 1 ? "" : "s"} after “${subject.label}” was deleted`,
      reason: `The owner deleted “${subject.label}”, so nothing in the Encyclopedia may cite it any more.`,
      undo,
    },
    at,
  );
  for (const page of pages) {
    const body = withoutSources(page.body, gone);
    const empty = sentencesOf(body).length === 0;
    (empty ? retired : revised).push({ id: page.id, title: page.title });
    const sources = await actions.pages.resolve(citationsIn(body));
    statements.push(
      ...(
        await actions.revisionStatements(
          page,
          {
            title: page.title,
            summary: page.summary,
            body,
            cause: "deletion",
            activityId,
            status: empty ? "retired" : "active",
          },
          sources,
          at,
        )
      ).statements,
    );
  }
  await db.batch([...statements, ...log]);
  // Reported on the day's one changes card (decision 224, decision 212). The pages are changed by
  // now, so a card that could not be written is no reason to say the deletion failed.
  await reportChanges(db, userId, at).catch((error) =>
    console.error("the day's changes card was not written", error),
  );
  return { revised, retired, activityId };
}

/** The Encyclopedia side of moving an item to Deleted. */
export async function withdrawItem(
  db: D1Database,
  userId: string,
  item: { id: string; title: string | null; url: string },
  /** What moves the item itself (`Deletion.softDeletion`): the caller tries again as a whole. */
  first: D1PreparedStatement[],
): Promise<Withdrawal> {
  return withdrawOnce(
    db,
    userId,
    await sourcesOfItem(db, userId, item.id),
    { type: "item", id: item.id, label: itemLabel(item) },
    first,
  );
}

/**
 * The Encyclopedia side of restoring an item: its source page comes back, every page the deletion
 * revised and nothing has changed since is put back as it was, and the item is marked so the
 * next compile run takes it in again.
 */
export async function restoreItemPages(
  db: D1Database,
  userId: string,
  itemId: string,
  /** What restores the item itself (`Deletion.restoration`), run first in the same batch. */
  first: D1PreparedStatement[],
): Promise<void> {
  const at = now();
  const statements: D1PreparedStatement[] = [...first];
  const source = await db
    .prepare(
      `SELECT ${pageColumns("p")} FROM pages p WHERE p.user_id = ? AND p.item_id = ? AND p.kind = 'source' AND p.deleted_at IS NULL`,
    )
    .bind(userId, itemId)
    .first<PageRow>();
  if (source && source.status === "retired")
    statements.push(
      db
        .prepare("UPDATE pages SET status = 'active', updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, userId, source.id),
      changeRow(db, userId, "page", source.id, { status: "active", updatedAt: at }),
      ...indexStatements(
        db,
        userId,
        "page",
        source.id,
        itemId,
        source.title,
        `${source.summary}\n${source.body}`,
      ),
    );
  const activity = await db
    .prepare(
      `SELECT id, undo FROM activities WHERE user_id = ? AND action = 'withdraw_sources' AND target_type = 'item'
         AND target_id = ? AND undone_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(userId, itemId)
    .first<{ id: string; undo: string }>();
  if (activity) {
    const { results: made } = await db
      .prepare(
        "SELECT page_id, revision FROM page_revisions WHERE user_id = ? AND activity_id = ? AND cause = 'deletion'",
      )
      .bind(userId, activity.id)
      .all<{ page_id: string; revision: number }>();
    const steps = JSON.parse(activity.undo) as UndoStep[];
    for (const step of steps) {
      if (step.op !== "set" || step.table !== "pages") continue;
      const current = await db
        .prepare(
          `SELECT ${pageColumns("p")} FROM pages p WHERE p.user_id = ? AND p.id = ? AND p.deleted_at IS NULL`,
        )
        .bind(userId, step.id)
        .first<PageRow>();
      const deletionRevision = made.find((m) => m.page_id === step.id)?.revision;
      // A page revised again since the deletion keeps its newer revision; the compile run that
      // follows the restore brings the item back into it.
      if (!current || current.revision !== deletionRevision) continue;
      const values = step.values as Record<string, string | number | null>;
      statements.push(
        db
          .prepare(
            `UPDATE pages SET title = ?, summary = ?, body = ?, revision = ?, status = ?, merged_into = ?,
               generated_at = ?, updated_at = ? WHERE user_id = ? AND id = ?`,
          )
          .bind(
            values.title ?? current.title,
            values.summary ?? "",
            values.body ?? "",
            values.revision ?? current.revision,
            values.status ?? "active",
            values.merged_into ?? null,
            values.generated_at ?? null,
            at,
            userId,
            step.id,
          ),
        changeRow(db, userId, "page", step.id, {
          revision: values.revision,
          status: values.status,
          updatedAt: at,
        }),
        ...indexStatements(
          db,
          userId,
          "page",
          step.id,
          current.item_id,
          String(values.title ?? current.title),
          `${values.summary ?? ""}\n${values.body ?? ""}`,
        ),
      );
    }
    statements.push(
      db
        .prepare("UPDATE activities SET undone_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, at, userId, activity.id),
      changeRow(db, userId, "activity", activity.id, { undoneAt: at }),
    );
  }
  statements.push(...pendingStatements(db, userId, "item", itemId, "restored from Deleted", at));
  await db.batch(statements);
}

/** The Encyclopedia side of deleting one highlight or note. */
export async function withdrawMark(
  db: D1Database,
  userId: string,
  mark: { type: "highlight" | "note"; id: string; label: string; noteId?: string | null },
): Promise<Withdrawal> {
  const gone = new Set([`${mark.type}:${mark.id}`]);
  if (mark.noteId) gone.add(`note:${mark.noteId}`);
  return withdrawSources(db, userId, gone, {
    type: mark.type,
    id: mark.id,
    label: mark.label,
  });
}

/**
 * The revisions that make pages citing a merged item cite the kept one (#262), with the undo steps
 * that put each page back. They run in the merge's own batch, so the merge and its re-pointed pages
 * are one action that one undo reverses, except on a page revised since; a page revised meanwhile
 * fails the batch (`PageChanged`).
 */
export async function repointStatements(
  db: D1Database,
  userId: string,
  fromId: string,
  intoId: string,
  activityId: string,
  at: number,
): Promise<{ statements: D1PreparedStatement[]; undo: UndoStep[] }> {
  const actions = new EncyclopediaActions(db, userId);
  const { results: pages } = await db
    .prepare(
      `SELECT DISTINCT ${pageColumns("p")} FROM page_citations c
       JOIN pages p ON p.id = c.page_id AND p.revision = c.revision
       WHERE c.user_id = ? AND c.target_type = 'item' AND c.target_id = ?
         AND p.deleted_at IS NULL AND p.kind <> 'source'`,
    )
    .bind(userId, fromId)
    .all<PageRow>();
  const statements: D1PreparedStatement[] = [];
  const undo: UndoStep[] = [];
  for (const page of pages) {
    const body = page.body.split(`[item:${fromId}]`).join(`[item:${intoId}]`);
    if (body === page.body) continue;
    const sources = await actions.pages.resolve(citationsIn(body));
    const revised = await actions.revisionStatements(
      page,
      {
        title: page.title,
        summary: page.summary,
        body,
        cause: "merge",
        activityId,
        status: page.status,
      },
      sources,
      at,
    );
    statements.push(...revised.statements);
    // A page revised after the merge keeps that revision: it cites the kept item, which stays.
    undo.push({
      op: "set",
      table: "pages",
      id: page.id,
      values: pageState(page),
      atRevision: revised.revision,
    });
  }
  return { statements, undo };
}
