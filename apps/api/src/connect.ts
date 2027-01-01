/**
 * The connect stage (docs/architecture.md, "Capture and ingestion flow", step 5) for a new
 * highlight: embed it, find related highlights and items by embedding, and decide typed links
 * through the cascade. Linking is optional work: when the budget refuses it, the highlight is still
 * embedded for search. The Encyclopedia takes the highlight in through its compile run (decision
 * 214), not here.
 */
import {
  BudgetRefused,
  type LinkCandidate,
  type Models,
  proposeLinks,
  type RelationType,
} from "@library/ai";
import { changeRow } from "./changes";
import type { Library } from "./library";
import { newId, now } from "./util";
import { deleteVectors, queryVectors, upsertVector, type VectorKind } from "./vectors";

/** Nearest neighbours considered as link candidates. */
const CANDIDATES = 6;

export async function connectHighlight(
  db: D1Database,
  vectors: VectorizeIndex,
  library: Library,
  models: Models,
  itemId: string,
  highlightId: string,
): Promise<void> {
  const userId = library.userId;
  const source = await db
    .prepare(
      `SELECT h.quote, h.description, i.title, i.do_not_process, n.body AS note FROM highlights h
       JOIN items i ON i.id = h.item_id
       LEFT JOIN notes n ON n.target_type = 'highlight' AND n.target_id = h.id AND n.deleted_at IS NULL
       WHERE h.user_id = ? AND h.id = ? AND h.deleted_at IS NULL`,
    )
    .bind(userId, highlightId)
    .first<{
      quote: string;
      description: string | null;
      title: string | null;
      do_not_process: number;
      note: string | null;
    }>();
  const done = () => library.jobDone(itemId, "connect", now(), highlightId).run();
  if (!source || source.do_not_process === 1) return void (await done());

  // A capture is known by its text and its description (decision 217).
  const quote = [source.quote, source.description].filter(Boolean).join("\n\n");
  if (!quote && !source.note) return void (await done());
  const text = source.note ? `${quote}\n\n${source.note}` : quote;
  let vector: number[] | undefined;
  try {
    [vector] = await models.embed([text], "standard");
  } catch (error) {
    if (error instanceof BudgetRefused) return void (await done());
    throw error;
  }
  if (!vector) return void (await done());
  await upsertVector(vectors, userId, "highlight", highlightId, vector, { itemId });

  try {
    const neighbours = (await queryVectors(vectors, userId, vector, 20)).filter(
      (n) =>
        // The embedding model's own floor: below it search calls two texts unrelated too (#1041).
        n.score >= models.minSimilarity &&
        (n.kind === "highlight" || n.kind === "item") &&
        !(n.kind === "highlight" && n.id === highlightId),
    );
    const candidates = await linkCandidates(db, userId, itemId, highlightId, neighbours);
    const relationTypes = await activeRelationTypes(db, userId);
    const { links } = await proposeLinks(
      models,
      { quote, note: source.note, itemTitle: source.title },
      candidates,
      relationTypes,
    );
    const at = now();
    const statements: D1PreparedStatement[] = [];
    for (const link of links) {
      const relation = relationTypes.find((t) => t.key === link.relationType) as
        | (RelationType & { id: string })
        | undefined;
      // A relation the model made up is not one of the library's: no link (#265).
      if (!relation) continue;
      const id = newId();
      statements.push(
        db
          .prepare(
            `INSERT INTO links (id, user_id, source_type, source_id, target_type, target_id, relation_type_id,
               explanation, evidence, confidence, decided_by, created_at, updated_at)
             VALUES (?, ?, 'highlight', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            userId,
            highlightId,
            link.target.kind,
            link.target.id,
            relation.id,
            link.explanation,
            JSON.stringify(link.evidence),
            link.confidence,
            link.decidedBy,
            at,
            at,
          ),
        changeRow(db, userId, "link", id, {
          sourceType: "highlight",
          sourceId: highlightId,
          targetType: link.target.kind,
          targetId: link.target.id,
          relationType: relation.key,
          explanation: link.explanation,
          evidence: link.evidence,
          confidence: link.confidence,
          decidedBy: link.decidedBy,
          dismissed: false,
          createdAt: at,
          updatedAt: at,
        }),
      );
    }
    if (statements.length) await db.batch(statements);
  } catch (error) {
    if (!(error instanceof BudgetRefused)) throw error;
  }
  await done();
}

/**
 * Neighbours as link candidates: not in the highlight's own item, not already linked or dismissed
 * from this highlight, with the text a link may quote.
 */
async function linkCandidates(
  db: D1Database,
  userId: string,
  itemId: string,
  highlightId: string,
  neighbours: { kind: VectorKind; id: string }[],
): Promise<LinkCandidate[]> {
  const { results: existing } = await db
    .prepare(
      "SELECT target_type, target_id FROM links WHERE user_id = ? AND source_type = 'highlight' AND source_id = ? AND deleted_at IS NULL",
    )
    .bind(userId, highlightId)
    .all<{ target_type: string; target_id: string }>();
  const taken = new Set(existing.map((l) => `${l.target_type}:${l.target_id}`));
  const candidates: LinkCandidate[] = [];
  for (const n of neighbours) {
    if (candidates.length >= CANDIDATES) break;
    if (taken.has(`${n.kind}:${n.id}`)) continue;
    if (n.kind === "highlight") {
      const row = await db
        .prepare(
          `SELECT h.item_id, h.quote, i.title FROM highlights h JOIN items i ON i.id = h.item_id
           WHERE h.user_id = ? AND h.id = ? AND h.deleted_at IS NULL AND i.deleted_at IS NULL AND i.do_not_process = 0`,
        )
        .bind(userId, n.id)
        .first<{ item_id: string; quote: string; title: string | null }>();
      if (row && row.item_id !== itemId)
        candidates.push({ kind: "highlight", id: n.id, title: row.title, text: row.quote });
    } else if (n.kind === "item") {
      if (n.id === itemId) continue;
      const row = await db
        .prepare(
          `SELECT i.title, (SELECT data FROM renditions r WHERE r.item_id = i.id AND r.kind = 'summary' AND r.deleted_at IS NULL) AS summary,
             (SELECT data FROM renditions r WHERE r.item_id = i.id AND r.kind = 'key_points' AND r.deleted_at IS NULL) AS points
           FROM items i WHERE i.user_id = ? AND i.id = ? AND i.deleted_at IS NULL AND i.do_not_process = 0`,
        )
        .bind(userId, n.id)
        .first<{ title: string | null; summary: string | null; points: string | null }>();
      if (!row?.summary) continue;
      const points = row.points ? (JSON.parse(row.points) as string[]) : [];
      candidates.push({
        kind: "item",
        id: n.id,
        title: row.title,
        text: [JSON.parse(row.summary) as string, ...points].join("\n"),
      });
    }
  }
  return candidates;
}

export async function activeRelationTypes(
  db: D1Database,
  userId: string,
): Promise<(RelationType & { id: string })[]> {
  const { results } = await db
    .prepare(
      `SELECT id, key, name, definition FROM relation_types
       WHERE (user_id IS NULL OR user_id = ?) AND status = 'active' AND key <> 'links_to'
       ORDER BY created_at, key`,
    )
    .bind(userId)
    .all<RelationType & { id: string }>();
  return results;
}

/** Embeds a note for meaning-based search, or removes its vector when the note is gone. */
export async function indexNote(
  db: D1Database,
  vectors: VectorizeIndex,
  models: Models,
  userId: string,
  noteId: string,
): Promise<void> {
  const note = await db
    .prepare(
      `SELECT n.body, n.item_id, i.do_not_process FROM notes n LEFT JOIN items i ON i.id = n.item_id
       WHERE n.user_id = ? AND n.id = ? AND n.deleted_at IS NULL`,
    )
    .bind(userId, noteId)
    .first<{ body: string; item_id: string | null; do_not_process: number | null }>();
  if (!note || note.do_not_process === 1) {
    await deleteVectors(vectors, [{ kind: "note", id: noteId }]);
    return;
  }
  try {
    const [vector] = await models.embed([note.body], "standard");
    if (vector)
      await upsertVector(
        vectors,
        userId,
        "note",
        noteId,
        vector,
        note.item_id ? { itemId: note.item_id } : {},
      );
  } catch (error) {
    if (!(error instanceof BudgetRefused)) throw error;
  }
}
