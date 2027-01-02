/**
 * Taking back one change to a page (decision 1591). Undo puts back the page as it was before the
 * change, and only that: a page that says something else by now is left alone, and what it gets is
 * a revision of its own, so its history shows the change and the undo. The earlier text passes
 * through the withdrawal a deletion makes (decision 224), so a sentence resting on something that
 * was deleted since does not come back with it.
 */
import type { UndoStep } from "../activity";
import { EncyclopediaActions } from "./actions";
import type { PageRow } from "./pages";
import { type CitationRef, citationsIn, refKey, sentencesOf, withoutSources } from "./text";

/** Why a page change is not undone: see `UNDO_REFUSED` in `../activity.ts`. */
export type PageUndoRefusal = "revised" | "unsourced";

type Written = Pick<PageRow, "title" | "summary" | "body">;

/** A step that puts a page's text back, and not only its status. */
export const writesPage = (step: UndoStep): step is Extract<UndoStep, { op: "set" }> =>
  step.op === "set" && step.table === "pages" && typeof step.values.body === "string";

const SOURCE_TABLES: Partial<Record<string, CitationRef["type"]>> = {
  items: "item",
  highlights: "highlight",
  notes: "note",
};

/**
 * The statements that put back the pages an activity wrote, for its undo's own batch. A step with
 * `atRevision` is of a page the action only touched on its way (`repointStatements`): that page is
 * left as it is when it cannot be put back, where any other refuses the whole undo.
 */
export async function pageUndoStatements(
  db: D1Database,
  userId: string,
  activity: { id: string; action: string; target_id: string },
  steps: UndoStep[],
  at: number,
): Promise<D1PreparedStatement[] | PageUndoRefusal> {
  const actions = new EncyclopediaActions(db, userId);
  // What the same undo brings back may be cited again, though it is still deleted now.
  const returning = new Set(
    steps.flatMap((step) => {
      const type = step.op === "restore" ? SOURCE_TABLES[step.table] : undefined;
      return type ? [`${type}:${step.id}`] : [];
    }),
  );

  /** Whether the page still says what the activity left it saying. */
  const untouched = async (page: PageRow, otherwise: Written, status: string) => {
    const written = await db
      .prepare(
        "SELECT title, summary, body FROM page_revisions WHERE user_id = ? AND page_id = ? AND activity_id = ? ORDER BY revision DESC LIMIT 1",
      )
      .bind(userId, page.id, activity.id)
      .first<Written>();
    // Retiring writes no revision: the page keeps the text it had. And the words are compared, not
    // the revision's number, so that undoing the change after this one leaves this one undoable.
    const left = written ?? otherwise;
    return (
      page.status === status &&
      page.title === left.title &&
      page.summary === left.summary &&
      page.body === left.body
    );
  };

  const statements: D1PreparedStatement[] = [];
  for (const step of steps) {
    // The parts a split made go again with its undo, unless something was written in them since.
    if (activity.action === "split_page" && step.op === "remove" && step.table === "pages") {
      const part = await actions.pages.row(step.id);
      if (part && !(await untouched(part, part, "active"))) return "revised";
      continue;
    }
    if (!writesPage(step)) continue;
    const before = {
      title: String(step.values.title ?? ""),
      summary: String(step.values.summary ?? ""),
      body: String(step.values.body),
    };
    const optional = step.atRevision !== undefined;
    const retiredByIt =
      activity.action === "retire_page" ||
      (activity.action === "merge_pages" && step.id !== activity.target_id);
    const status = step.values.status === "retired" ? "retired" : "active";
    const page = await actions.pages.row(step.id);
    if (!page || !(await untouched(page, before, retiredByIt ? "retired" : status))) {
      if (optional) continue;
      return "revised";
    }

    const refs = citationsIn(before.body);
    const sources = new Map(await actions.pages.resolve(refs));
    for (const ref of refs)
      if (ref.type === "item" && returning.has(refKey(ref)))
        // Its text is read once it is back; until then nothing can be said against a sentence.
        sources.set(refKey(ref), { ref, text: "", itemId: ref.id });
    const gone = new Set(
      refs.map(refKey).filter((key) => !sources.has(key) && !returning.has(key)),
    );
    const body = gone.size ? withoutSources(before.body, gone) : before.body;
    if (gone.size && !sentencesOf(body).length) {
      if (optional) continue;
      return "unsourced";
    }
    const revision = await actions.revisionStatements(
      page,
      {
        title: before.title,
        summary: before.summary,
        body,
        cause: "restore",
        // Not the undone activity's: that one wrote the revision this takes back.
        activityId: null,
        status,
        mergedInto: (step.values.merged_into as string | null | undefined) ?? null,
      },
      sources,
      at,
    );
    statements.push(...revision.statements);
  }
  return statements;
}
