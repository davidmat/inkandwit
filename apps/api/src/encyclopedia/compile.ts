/**
 * What the Librarian's compile and upkeep runs are shown (decisions 214 and 215). Nothing reads an
 * index of everything: a compile run is given the new material (a bounded number of items, each
 * with a bounded amount of evidence) and the pages it touches, found through the citations index,
 * the item's Topics and keyword search; upkeep looks at what changed plus a rotating slice of the
 * rest. Every bound here is fixed, so the work for one new item does not grow with the library.
 */
import type { CitationAsOf, Shelf } from "@library/schema";
import { material } from "../agent/prompts";
import { changeRow } from "../changes";
import { reembedding } from "../reembed";
import { ftsQuery, reindexPageStatements, unindexStatements } from "../search";
import { newId } from "../util";
import { deleteVectors, pagesNear } from "../vectors";
import { asOfLabel, asOfOf, SPREAD_DAYS, spread } from "./dates";
import { Encyclopedia, evidenceWeight, type PageRow, pageColumns } from "./pages";
import { citationsIn, type Doubt, doubtsIn, doubtsOf, openDoubts, sections } from "./text";

/** Items with new material one compile run takes in. */
export const ITEMS_PER_COMPILE = 6;
/** Pages one compile run is shown, at most, whatever the size of the library. */
export const PAGES_PER_COMPILE = 12;
/** House-style rewrites taken per compile run, so new items still get through. */
export const STYLE_PER_COMPILE = 2;
/** Pages one run may read in full with read_page. */
export const PAGE_READS_PER_RUN = 16;
/** Pages one upkeep run looks at: what changed since the last one, then the rotating slice. */
export const CHANGED_PER_UPKEEP = 10;
export const SLICE_PER_UPKEEP = 10;
/** A Topic's page longer than this holds what belongs on pages of its subjects (decision 1594). */
export const TOPIC_CHARS = 3_000;
/** How many of those one upkeep run is asked to turn into an overview, and one compile run. */
export const TOPICS_PER_UPKEEP = 2;
const TOPICS_PER_COMPILE = 1;
const HIGHLIGHTS_PER_ITEM = 15;
const NOTES_PER_ITEM = 5;
const PAGES_PER_ITEM = 4;

/** One piece of evidence, with its weight (decision 214). */
export interface Evidence {
  ref: string;
  weight: number;
  label: string;
  text: string;
  /** The pages whose current revision cites it (decision 1833). None: it is on no page yet. */
  pages: string[];
  /** It is a note whose words changed after those pages were written. */
  changed?: true;
}

export interface CompileItem {
  id: string;
  title: string;
  shelf: Shelf;
  progress: string;
  /** When what it says was true (decision 327). */
  asOf: CitationAsOf | null;
  /** Why it is here: the reason of its mark. */
  reason: string;
  topics: string[];
  sourcePageId: string | null;
  evidence: Evidence[];
}

export interface CompilePlan {
  pendingIds: string[];
  items: CompileItem[];
  pages: PageRow[];
  /** Pages marked for a rewrite of their own (a migrated concept page or Topic, or the house style). */
  rewrite: string[];
  /** The reason each page in `rewrite` was marked with. */
  rewriteReasons: Record<string, string>;
}

/** Topic pages follow their Topics: one per Topic, named as it is, retired with it. */
export async function syncTopicPages(
  db: D1Database,
  userId: string,
  /** When given, a page retired with its Topic leaves meaning-based search too (#261). */
  vectors?: VectorizeIndex,
  at = Date.now(),
): Promise<void> {
  const retired: string[] = [];
  const { results } = await db
    .prepare(
      `SELECT t.id, t.name, t.description, t.deleted_at, p.id AS page_id, p.title, p.status FROM topics t
       LEFT JOIN pages p ON p.user_id = t.user_id AND p.topic_id = t.id AND p.deleted_at IS NULL
       WHERE t.user_id = ? AND (
         (t.deleted_at IS NULL AND (p.id IS NULL OR p.title <> t.name))
         OR (t.deleted_at IS NOT NULL AND p.status = 'active'))
       LIMIT 200`,
    )
    .bind(userId)
    .all<{
      id: string;
      name: string;
      description: string;
      deleted_at: number | null;
      page_id: string | null;
      title: string | null;
      status: string | null;
    }>();
  const statements: D1PreparedStatement[] = [];
  for (const topic of results) {
    if (!topic.page_id) {
      const id = newId();
      statements.push(
        db
          .prepare(
            `INSERT INTO pages (id, user_id, kind, title, summary, topic_id, created_at, updated_at)
             VALUES (?, ?, 'topic', ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
          )
          .bind(id, userId, topic.name, topic.description, topic.id, at, at),
        // Only when the insert took: a page another run made first is not announced (#262).
        changeRow(
          db,
          userId,
          "page",
          id,
          {
            kind: "topic",
            title: topic.name,
            topicId: topic.id,
            status: "active",
            revision: 0,
            createdAt: at,
            updatedAt: at,
          },
          "upsert",
          { sql: "EXISTS (SELECT 1 FROM pages WHERE id = ?)", bind: [id] },
        ),
        // Found by its name from the start, before anything is written on it (#932).
        ...reindexPageStatements(db, userId, id),
      );
    } else if (topic.deleted_at !== null) {
      statements.push(
        db
          .prepare(
            "UPDATE pages SET status = 'retired', updated_at = ? WHERE user_id = ? AND id = ?",
          )
          .bind(at, userId, topic.page_id),
        changeRow(db, userId, "page", topic.page_id, { status: "retired", updatedAt: at }),
        ...unindexStatements(db, userId, "page", topic.page_id),
      );
      retired.push(topic.page_id);
    } else {
      statements.push(
        db
          .prepare("UPDATE pages SET title = ?, updated_at = ? WHERE user_id = ? AND id = ?")
          .bind(topic.name, at, userId, topic.page_id),
        changeRow(db, userId, "page", topic.page_id, { title: topic.name, updatedAt: at }),
        ...reindexPageStatements(db, userId, topic.page_id),
      );
    }
  }
  if (statements.length) await db.batch(statements);
  // Best effort: a stale vector only takes a place among the nearest; results skip the page.
  if (vectors && retired.length)
    await deleteVectors(
      vectors,
      retired.flatMap((id) => [
        { kind: "page" as const, id },
        { kind: "concept_page" as const, id },
      ]),
    ).catch((error) => console.error("deleting a retired Topic page's vectors failed", error));
}

const CAPTURE_LABEL: Record<string, string> = {
  image: "an image",
  pdf_region: "a region of a PDF page",
  video_moment: "a moment in the video",
};

/** Citations of one item read at once: what a page cites of it, and when that was written. */
const CITED_PER_ITEM = 400;

/**
 * The evidence one item offers: what is on no page yet first, then the strongest first
 * (highlights and notes, then its key points). Only so many highlights fit, so the ones no page
 * cites take the places before the ones a page does: an early highlight of a long book gets its
 * turn once the newer ones are written about (decision 1833).
 */
async function itemEvidence(
  db: D1Database,
  userId: string,
  item: { id: string; shelf: Shelf; progress: string },
): Promise<{ evidence: Evidence[]; cited: boolean }> {
  const { results: citing } = await db
    .prepare(
      `SELECT c.target_type, c.target_id, c.page_id, c.created_at FROM page_citations c
       JOIN pages p ON p.id = c.page_id AND p.revision = c.revision
       WHERE c.user_id = ? AND c.item_id = ? AND p.deleted_at IS NULL AND p.status = 'active'
         AND p.kind <> 'source' LIMIT ?`,
    )
    .bind(userId, item.id, CITED_PER_ITEM)
    .all<{ target_type: string; target_id: string; page_id: string; created_at: number }>();
  const on = new Map<string, { pages: string[]; since: number }>();
  for (const c of citing) {
    const key = `${c.target_type}:${c.target_id}`;
    const at = on.get(key);
    on.set(key, {
      pages: [...new Set([...(at?.pages ?? []), c.page_id])],
      since: Math.min(at?.since ?? Number.POSITIVE_INFINITY, c.created_at),
    });
  }
  const placed = (ref: string) => ({ ref, pages: on.get(ref)?.pages ?? [] });
  const reworded = (ref: string, updatedAt: number) =>
    updatedAt > (on.get(ref)?.since ?? Number.POSITIVE_INFINITY) ? { changed: true as const } : {};
  const citedOf = (type: string) =>
    JSON.stringify(citing.filter((c) => c.target_type === type).map((c) => c.target_id));
  const [highlights, notes, points] = await Promise.all([
    db
      .prepare(
        `SELECT h.id, h.kind, h.quote, h.description, n.id AS note_id, n.body AS note, n.updated_at AS note_at FROM highlights h
         LEFT JOIN notes n ON n.target_type = 'highlight' AND n.target_id = h.id AND n.deleted_at IS NULL
         WHERE h.user_id = ? AND h.item_id = ? AND h.deleted_at IS NULL
         ORDER BY h.id IN (SELECT value FROM json_each(?)), h.created_at DESC LIMIT ?`,
      )
      .bind(userId, item.id, citedOf("highlight"), HIGHLIGHTS_PER_ITEM)
      .all<{
        id: string;
        kind: string;
        quote: string;
        description: string | null;
        note_id: string | null;
        note: string | null;
        note_at: number | null;
      }>(),
    db
      .prepare(
        `SELECT id, body, updated_at FROM notes WHERE user_id = ? AND item_id = ? AND target_type = 'item' AND deleted_at IS NULL
         ORDER BY id IN (SELECT value FROM json_each(?)), created_at DESC LIMIT ?`,
      )
      .bind(userId, item.id, citedOf("note"), NOTES_PER_ITEM)
      .all<{ id: string; body: string; updated_at: number }>(),
    db
      .prepare(
        `SELECT (SELECT data FROM renditions r WHERE r.item_id = ? AND r.kind = 'key_points' AND r.deleted_at IS NULL) AS points,
           (SELECT data FROM renditions r WHERE r.item_id = ? AND r.kind = 'summary' AND r.deleted_at IS NULL) AS summary`,
      )
      .bind(item.id, item.id)
      .first<{ points: string | null; summary: string | null }>(),
  ]);
  const evidence: Evidence[] = [];
  for (const h of highlights.results) {
    const captured = h.kind !== "text";
    evidence.push({
      ...placed(`highlight:${h.id}`),
      weight: evidenceWeight("highlight", item),
      // A capture can be shown on a page as a figure (decision 281).
      label: captured
        ? `the owner's capture (${CAPTURE_LABEL[h.kind] ?? "media"}; may be shown as [figure:${h.id}])`
        : "the owner's highlight",
      text: captured
        ? [
            h.description ? `Shows: ${h.description}` : null,
            h.quote ? `Text with it: ${h.quote}` : null,
          ]
            .filter(Boolean)
            .join("\n")
            .slice(0, 800) || "(not described)"
        : h.quote.slice(0, 800),
    });
    if (h.note_id && h.note)
      evidence.push({
        ...placed(`note:${h.note_id}`),
        ...reworded(`note:${h.note_id}`, h.note_at ?? 0),
        weight: evidenceWeight("note", item),
        label: "the owner's note on that highlight",
        text: h.note.slice(0, 800),
      });
  }
  for (const n of notes.results)
    evidence.push({
      ...placed(`note:${n.id}`),
      ...reworded(`note:${n.id}`, n.updated_at),
      weight: evidenceWeight("note", item),
      label: "the owner's note on the item",
      text: n.body.slice(0, 800),
    });
  const keyPoints = points?.points ? (JSON.parse(points.points) as string[]) : [];
  const summary = points?.summary ? (JSON.parse(points.summary) as string) : null;
  if (keyPoints.length || summary)
    evidence.push({
      ...placed(`item:${item.id}`),
      weight: evidenceWeight("item", item),
      label: `the item's key points (${weightLabel(item)})`,
      text: [summary, ...keyPoints.map((p) => `- ${p}`)].filter(Boolean).join("\n").slice(0, 1600),
    });
  const waits = (e: Evidence) => (e.changed || !e.pages.length ? 1 : 0);
  return {
    evidence: evidence.sort((a, b) => waits(b) - waits(a) || b.weight - a.weight),
    // Its key points count as taken in once any page cites anything of it.
    cited:
      citing.length > 0 &&
      evidence.every((e) => !e.changed && (e.pages.length > 0 || e.ref.startsWith("item:"))),
  };
}

/** Marks that bring no new words: the item went to another shelf, or was read. */
const ONLY_MOVED = /^(?:moved to |marked as read)/;

function weightLabel(item: { shelf: Shelf; progress: string }): string {
  if (item.shelf === "done") return "read: full weight";
  if (item.shelf === "reference") return "Reference: middle weight";
  if (item.shelf === "stacks") return "in the Archive: low weight";
  return item.progress === "unread" ? "unread: low weight" : "being read: low weight";
}

/**
 * What one compile run takes in: the oldest pending marks, their items' evidence, and the pages
 * that material touches. Items marked "do not process" are left out entirely: nothing of them
 * reaches a model.
 */
export async function planCompile(
  db: D1Database,
  userId: string,
  vectors?: VectorizeIndex,
  /** How near in meaning a page must be to be shown (`Models.minSimilarity`). */
  minSimilarity = 0.5,
): Promise<CompilePlan> {
  // Old and new vectors cannot be compared while the library is embedded again.
  const meaning = vectors && !(await reembedding(db, userId)) ? vectors : undefined;
  await syncTopicPages(db, userId, vectors);
  type Mark = { id: string; target_type: "item" | "page"; target_id: string; reason: string };
  // House-style marks (decision 563) all date from one migration, so they would sort ahead of
  // every new item; a few per run keep the rest of the queue moving.
  const [style, rest] = await Promise.all([
    db
      .prepare(
        `SELECT id, target_type, target_id, reason FROM encyclopedia_pending
         WHERE user_id = ? AND taken_at IS NULL AND reason = 'style' ORDER BY created_at, id LIMIT ?`,
      )
      .bind(userId, STYLE_PER_COMPILE)
      .all<Mark>(),
    db
      .prepare(
        `SELECT id, target_type, target_id, reason FROM encyclopedia_pending
         WHERE user_id = ? AND taken_at IS NULL AND reason <> 'style' ORDER BY created_at, id LIMIT ?`,
      )
      .bind(userId, ITEMS_PER_COMPILE)
      .all<Mark>(),
  ]);
  const pending = [
    ...style.results,
    ...rest.results.slice(0, ITEMS_PER_COMPILE - style.results.length),
  ];
  const pages = new Encyclopedia(db, userId);
  const items: CompileItem[] = [];
  const candidates: string[] = [];
  const rewrite: string[] = [];
  const rewriteReasons: Record<string, string> = {};
  for (const mark of pending) {
    if (mark.target_type === "page") {
      rewrite.push(mark.target_id);
      rewriteReasons[mark.target_id] = mark.reason;
      continue;
    }
    const item = await db
      .prepare(
        `SELECT id, COALESCE(NULLIF(TRIM(title), ''), url) AS title, shelf, progress, published_on, created_at FROM items
         WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND do_not_process = 0`,
      )
      .bind(userId, mark.target_id)
      .first<{
        id: string;
        title: string;
        shelf: Shelf;
        progress: string;
        published_on: string | null;
        created_at: number;
      }>();
    if (!item) continue;
    const [{ evidence, cited }, topics, source] = await Promise.all([
      itemEvidence(db, userId, item),
      db
        .prepare(
          `SELECT t.name, p.id AS page_id FROM item_topics it JOIN topics t ON t.id = it.topic_id
           LEFT JOIN pages p ON p.topic_id = t.id AND p.deleted_at IS NULL AND p.status = 'active'
           WHERE it.user_id = ? AND it.item_id = ? AND it.deleted_at IS NULL AND t.deleted_at IS NULL LIMIT 3`,
        )
        .bind(userId, item.id)
        .all<{ name: string; page_id: string | null }>(),
      pages.sourcePageOf(item.id),
    ]);
    // A shelf or a reading state changes what a source weighs, which is read where it is shown, and
    // not what it says: with every piece of it on a page, the mark is taken and nothing is asked.
    if (!evidence.length || (cited && ONLY_MOVED.test(mark.reason))) continue;
    items.push({
      id: item.id,
      title: item.title,
      shelf: item.shelf,
      progress: item.progress,
      asOf: asOfOf({ publishedOn: item.published_on, savedAt: item.created_at }),
      reason: mark.reason,
      topics: topics.results.map((t) => t.name),
      sourcePageId: source?.id ?? null,
      evidence,
    });
    candidates.push(...(await pages.pagesCiting([item.id], PAGES_PER_ITEM)));
    candidates.push(
      ...topics.results.map((t) => t.page_id).filter((id): id is string => Boolean(id)),
    );
    const [byWords, byMeaning] = await Promise.all([
      keywordPages(db, userId, item.title, PAGES_PER_ITEM),
      meaning
        ? nearPages(db, userId, meaning, item.id, minSimilarity, PAGES_PER_ITEM)
        : Promise.resolve([]),
    ]);
    // One of each in turn, so that neither takes the other's places.
    for (let i = 0; i < PAGES_PER_ITEM; i++)
      candidates.push(...[byMeaning[i], byWords[i]].filter((id): id is string => Boolean(id)));
  }
  const seen = new Set<string>();
  const chosen: PageRow[] = [];
  // A page mark whose page did not fit stays pending for the next run.
  const left = new Set<string>();
  for (const id of [...rewrite, ...candidates]) {
    if (seen.has(id)) continue;
    if (chosen.length >= PAGES_PER_COMPILE && !rewrite.includes(id)) continue;
    seen.add(id);
    const row = await pages.row(id);
    if (row?.status !== "active" || row.kind === "source") continue;
    if (chosen.length >= PAGES_PER_COMPILE) left.add(id);
    else chosen.push(row);
  }
  return {
    pendingIds: pending
      .filter((m) => !(m.target_type === "page" && left.has(m.target_id)))
      .map((m) => m.id),
    items,
    pages: chosen,
    rewrite: rewrite.filter((id) => chosen.some((p) => p.id === id)),
    rewriteReasons,
  };
}

/** Pages (not source pages) whose title or text shares the words of a title, best first. */
async function keywordPages(
  db: D1Database,
  userId: string,
  title: string,
  limit: number,
): Promise<string[]> {
  const words = (title.match(/[\p{L}\p{N}]{4,}/gu) ?? []).slice(0, 6);
  if (!words.length) return [];
  const match = words.map((w) => `"${w}"`).join(" OR ");
  if (!ftsQuery(title)) return [];
  const { results } = await db
    .prepare(
      `SELECT s.target_id FROM search_index s JOIN pages p ON p.id = s.target_id
       WHERE search_index MATCH ? AND s.user_id = ? AND s.kind = 'page' AND p.kind <> 'source'
       ORDER BY rank LIMIT ?`,
    )
    .bind(match, userId, limit)
    .all<{ target_id: string }>();
  return results.map((r) => r.target_id);
}

/**
 * Pages (not source pages) nearest in meaning to an item (decision 1834): a title that is a
 * metaphor, or in another language than the page, shares no word with it. Best effort: the plan
 * stands without them.
 */
async function nearPages(
  db: D1Database,
  userId: string,
  vectors: VectorizeIndex,
  itemId: string,
  minSimilarity: number,
  limit: number,
): Promise<string[]> {
  const near = await pagesNear(vectors, userId, itemId, minSimilarity).catch((error) => {
    console.error("looking for pages near an item failed", error);
    return [];
  });
  if (!near.length) return [];
  const { results } = await db
    .prepare(
      `SELECT p.id FROM json_each(?) j CROSS JOIN pages p ON p.id = j.value
       WHERE p.user_id = ? AND p.kind <> 'source' AND p.status = 'active' AND p.deleted_at IS NULL
       ORDER BY j.key LIMIT ?`,
    )
    .bind(JSON.stringify(near), userId, limit)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

/** A page as a compile or upkeep run is first shown it: an outline, not its body. */
export function outline(page: PageRow, extra = ""): string {
  const heads = sections(page.body)
    .filter((s) => s.heading)
    .map((s) => `${s.heading} (${s.text.length})`);
  return `- [page:${page.id}] ${page.kind} “${page.title}”: ${page.summary || "no summary yet, give it one"} (revision ${page.revision}, ${page.body.length} characters${heads.length ? `; sections: ${heads.join(" | ")}` : page.body ? "" : "; no body yet"})${extra}`;
}

/** The prompt of a compile run. */
/**
 * How a page reads (decision 560): like a good encyclopedia entry, about its subject and never
 * about the library. The revision check refuses the plainest breaches (`aboutLibrary` in text.ts).
 */
export const PAGE_STYLE = `House style for every page, its title and its summary:
- Write like a good encyclopedia entry: about the subject, never about the library. State each point directly, once, in plain words. Short sentences; no filler, hedging, throat-clearing or recaps.
- The summary is one line that says what the subject is or claims, not what the sources are. The lead (the text before the first heading) does the same in one to three sentences.
- Never mention the owner, "you", highlights, notes, captures, key points, summaries, items, saving, the library, or a source's reading state (unread, being read, read, Reference, Archive). Not "the owner highlighted", "a saved post covers", "known only from key points", "the library holds". Citations already say where each claim comes from.
- Headings name the subject matter, never a source or its state: "Careers and teams", not "Careers (owner's highlights)" or "Harness engineering (unread)". A section is never repeated under a second heading.
- Attribute an opinion to its author ("Huntley argues that ..."), a fact to no one. Quote only when the wording itself matters.
- Prefer a short list to a long paragraph when listing things. A page is as long as its material needs and no longer.`;

/** What the page of a Topic is, and when a subject gets a page of its own (decision 1594). */
export const TOPIC_PAGE = `A Topic page is an overview, under ${TOPIC_CHARS.toLocaleString("en")} characters:
- A lead that defines the subject, then the subjects under it by theme: one or two sentences on each, which name it by the exact title of its page. Never retell a source's points there.
- What there is to say about a subject stands on that subject's page, filed under the Topic (part_of). A fact is written on one page only; the same sentence never stands on two.`;

/** What a run is told about a Topic page that outgrew an overview. */
const OVERGROWN =
  " — longer than an overview: read it whole, then move each subject to a page of its own with split_page (or write_section where its page exists), keeping facts and citations, and leave the overview described below";

const overgrown = (page: PageRow) => page.kind === "topic" && page.body.length > TOPIC_CHARS;

/** What a compile is told about a page marked for a rewrite of its own, by the mark's reason. */
const REWRITE_REASONS: Record<string, string> = {
  style:
    "it was written before the house style; keep its facts and citations, and rewrite every section, its title and summary in the house style below (write_section with the lead first)",
  default: "its body predates citations per sentence",
};

/** Where a piece of evidence stands: on no page yet, or on which. */
function standing(e: Evidence): string {
  const on = e.pages
    .slice(0, 3)
    .map((id) => `[page:${id}]`)
    .join(", ");
  if (!on) return "NEW";
  return e.changed ? `CHANGED since it was cited on ${on}` : `already cited on ${on}`;
}

export function compilePrompt(plan: CompilePlan): string {
  const given = plan.items
    .map(
      (item) =>
        `[item:${item.id}] “${item.title}” (${item.reason}; ${weightLabel(item)}${item.asOf && item.asOf.basis !== "saved" ? `; ${asOfLabel(item.asOf)}` : ""}${item.topics.length ? `; Topics: ${item.topics.join(", ")}` : ""})\n${item.evidence
          .map(
            (e) =>
              `  - [${e.ref}] ${standing(e)}; ${e.label}, weight ${e.weight}: ${e.text.replace(/\n/g, "\n    ")}`,
          )
          .join("\n")}`,
    )
    .join("\n\n");
  const toSplit = plan.pages.filter(overgrown).slice(0, TOPICS_PER_COMPILE);
  const pageLines = plan.pages
    .map((p) =>
      outline(
        p,
        `${
          plan.rewrite.includes(p.id)
            ? ` — rewrite this whole page: ${REWRITE_REASONS[plan.rewriteReasons[p.id] ?? ""] ?? REWRITE_REASONS.default}`
            : ""
        }${toSplit.includes(p) ? OVERGROWN : ""}`,
      ),
    )
    .join("\n");
  return `Compile the Encyclopedia: take in new material.

New material: what is on no page yet first, then the strongest evidence first. After each title stands why it is here:
${given ? material(given, "the library") : "(none: only the pages below need attention)"}

Pages this material touches, each section with its length:
${pageLines || "(none yet)"}

Work like this:
- Write about what is NEW. What is already cited is there so you can tell what the pages say; leave it alone unless the new material changes it. For a note that CHANGED, rewrite the sentences that cite it to what it says now. If nothing new belongs on a page, change nothing.
- Before you change a section, read it with read_page and its heading as section: you get that section and the sources it cites. Without a section you get the lead and the list of sections; ask for the whole page (whole) only to split, merge or rewrite all of it.
- Fold the material into the pages it bears on, rewriting only the sections it changes, with write_section. Leave every other page and section as it is.
- Look first for a page on the same subject under another name among the pages above, and write there. A named subject that an item is mainly about (a technique, a project, a product, a person) gets a page of its own (create_page), even from one source, when that source says enough to fill it. A subject that is only mentioned gets none until several sources say something about it, and an author's byline is never a reason for one. Then give it its one or two sentences on the Topic page. File a new page under its Topic or parent pages (parents; several are fine) with part_of, and link makers with made_by.
- Every sentence ends with the citation it rests on: [highlight:<id>], [note:<id>] or [item:<id>] from the material above or from pages you read. Write only what those sources say: nothing from your own knowledge and nothing from the web. Prefer highlights and notes, then items the owner has read, then Reference, then unread items, but never say which is which on the page: the page already shows its sources and whether they are read.
- Write in English whatever the sources' language; quote word for word, in the original language.
- Date a claim that can change (a version, price, count, what is "latest") from its source's day, if shown: "As of March 2025, ...". If sources from different times disagree, keep both with their days.
- A capture (an image, a PDF region, a video moment) can be shown as a figure: put [figure:<highlight id>] alone on its own line, next to the sentences that cite it. Show one only where it helps the reader.
- Split a page that would pass the size limit (split_page); merge pages that cover the same thing (merge_pages); retire a page nothing supports (retire_page).
- Post a card (post_card, kind contradiction or encyclopedia_update, with an honest notability) only when a change is notable: a contradiction between sources, a new page worth reading. Your edits are listed on the day's changes card without your doing anything. Otherwise say nothing.

${TOPIC_PAGE}

${PAGE_STYLE}`;
}

export interface UpkeepPlan {
  pages: (PageRow & {
    orphan: boolean;
    oversize: boolean;
    /** A Topic's page this run is asked to turn into an overview (decision 1594). */
    overgrown: boolean;
    /** The days of its oldest and newest sources, when they are over a year apart. */
    dated: { oldest: string; newest: string } | null;
    /** Sentences code found reason to check against their sources (decision 1832). */
    doubts: Doubt[];
  })[];
  /** Counts the looks at those doubts: run once the run has the prompt that holds them. */
  looked: D1PreparedStatement[];
}

/**
 * The pages one upkeep run checks: those changed since the last run, then the ones checked
 * longest ago. They are marked checked now, so the slice rotates through the whole Encyclopedia.
 */
export async function planUpkeep(
  db: D1Database,
  userId: string,
  since: number,
  at = Date.now(),
): Promise<UpkeepPlan> {
  const [changed, slice] = await Promise.all([
    db
      .prepare(
        `SELECT ${pageColumns("p")} FROM pages p WHERE p.user_id = ? AND p.deleted_at IS NULL AND p.status = 'active'
           AND p.kind <> 'source' AND p.updated_at > ? ORDER BY p.updated_at DESC LIMIT ?`,
      )
      .bind(userId, since, CHANGED_PER_UPKEEP)
      .all<PageRow>(),
    db
      .prepare(
        `SELECT ${pageColumns("p")} FROM pages p WHERE p.user_id = ? AND p.deleted_at IS NULL AND p.status = 'active'
           AND p.kind <> 'source' ORDER BY COALESCE(p.checked_at, 0), p.id LIMIT ?`,
      )
      .bind(userId, SLICE_PER_UPKEEP + CHANGED_PER_UPKEEP)
      .all<PageRow>(),
  ]);
  const chosen = new Map<string, PageRow>();
  for (const page of changed.results) chosen.set(page.id, page);
  let added = 0;
  for (const page of slice.results) {
    if (added >= SLICE_PER_UPKEEP) break;
    if (chosen.has(page.id)) continue;
    chosen.set(page.id, page);
    added++;
  }
  // Topic pages to turn into overviews, a few a run (decision 1594). Which ones is left to chance, so
  // that one the Librarian leaves as it is does not keep the others waiting.
  const { results: long } = await db
    .prepare(
      `SELECT ${pageColumns("p")} FROM pages p WHERE p.user_id = ? AND p.deleted_at IS NULL AND p.status = 'active'
         AND p.kind = 'topic' AND LENGTH(p.body) > ? ORDER BY p.id LIMIT 50`,
    )
    .bind(userId, TOPIC_CHARS)
    .all<PageRow>();
  const from = long.length ? Math.floor(Math.random() * long.length) : 0;
  const toSplit = [...long.slice(from), ...long.slice(0, from)].slice(0, TOPICS_PER_UPKEEP);
  for (const page of toSplit) chosen.set(page.id, page);
  const split = new Set(toSplit.map((p) => p.id));
  const ids = [...chosen.keys()];
  if (!ids.length) return { pages: [], looked: [] };
  const marks = ids.map(() => "?").join(", ");
  const { results: linked } = await db
    .prepare(
      // A link counts only when the page at its other end is still active (#262): a link from a
      // part page that was undone or retired does not keep a page from being an orphan.
      `SELECT l.source_page_id AS id FROM page_links l
         JOIN pages o ON o.id = l.target_page_id AND o.deleted_at IS NULL AND o.status = 'active'
         WHERE l.user_id = ? AND l.deleted_at IS NULL AND l.source_page_id IN (${marks})
       UNION SELECT l.target_page_id AS id FROM page_links l
         JOIN pages o ON o.id = l.source_page_id AND o.deleted_at IS NULL AND o.status = 'active'
         WHERE l.user_id = ? AND l.deleted_at IS NULL AND l.target_page_id IN (${marks})`,
    )
    .bind(userId, ...ids, userId, ...ids)
    .all<{ id: string }>();
  const hasLinks = new Set(linked.map((l) => l.id));
  // The publication days of each page's current sources (decision 327). A saved day says nothing
  // about when a claim was true, so an undated source does not count.
  const { results: days } = await db
    .prepare(
      `SELECT c.page_id, i.published_on AS day
       FROM page_citations c JOIN pages p ON p.id = c.page_id AND p.revision = c.revision
       JOIN items i ON i.id = c.item_id AND i.deleted_at IS NULL
       WHERE c.user_id = ? AND c.target_type <> 'note' AND c.page_id IN (${marks})`,
    )
    .bind(userId, ...ids)
    .all<{ page_id: string; day: string | null }>();
  const { doubts, looked } = await doubtsToCheck(db, userId, [...chosen.values()]);
  await db.batch(
    ids.map((id) =>
      db
        .prepare("UPDATE pages SET checked_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, userId, id),
    ),
  );
  return {
    looked,
    pages: [...chosen.values()].map((p) => ({
      ...p,
      orphan: p.kind !== "topic" && !hasLinks.has(p.id),
      oversize: p.body.length > 0.9 * 12_000,
      overgrown: split.has(p.id),
      doubts: doubts.get(p.id) ?? [],
      dated: (() => {
        const range = spread(days.filter((d) => d.page_id === p.id).map((d) => d.day));
        return range && range.days > SPREAD_DAYS
          ? { oldest: range.oldest, newest: range.newest }
          : null;
      })(),
    })),
  };
}

/** Doubted sentences of one page handed to one upkeep run, and how much of each. */
const DOUBTS_PER_PAGE = 5;
const DOUBT_CHARS = 300;

/**
 * The sentences of these pages an upkeep run is handed to check (decision 1832). A revision written
 * before sentences were checked is checked now. Each is handed over at most `LOOKS_PER_DOUBT`
 * times: one that is left standing then has been held against its sources by a model, which knows
 * more than the words the two share. The looks are counted by the statements this returns, so a run
 * that could not start uses up none.
 */
async function doubtsToCheck(
  db: D1Database,
  userId: string,
  pages: PageRow[],
): Promise<{ doubts: Map<string, Doubt[]>; looked: D1PreparedStatement[] }> {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.page_id, r.doubts FROM json_each(?1) j CROSS JOIN pages p ON p.id = j.value
       JOIN page_revisions r ON r.page_id = p.id AND r.revision = p.revision
       WHERE p.user_id = ?2 AND r.user_id = ?2`,
    )
    .bind(JSON.stringify(pages.map((p) => p.id)), userId)
    .all<{ id: string; page_id: string; doubts: string | null }>();
  const reader = new Encyclopedia(db, userId);
  const out = new Map<string, Doubt[]>();
  const statements: D1PreparedStatement[] = [];
  for (const row of results) {
    const body = pages.find((p) => p.id === row.page_id)?.body ?? "";
    const all =
      row.doubts === null
        ? doubtsIn(body, await reader.resolve(citationsIn(body)))
        : doubtsOf(row.doubts);
    const handed = openDoubts(all).slice(0, DOUBTS_PER_PAGE);
    if (handed.length) out.set(row.page_id, handed);
    if (!handed.length && row.doubts !== null) continue;
    statements.push(
      db
        .prepare("UPDATE page_revisions SET doubts = ? WHERE user_id = ? AND id = ?")
        .bind(
          JSON.stringify(all.map((d) => (handed.includes(d) ? { ...d, looked: d.looked + 1 } : d))),
          userId,
          row.id,
        ),
    );
  }
  return { doubts: out, looked: statements };
}

const DOUBT_WORDS: Record<Doubt["why"], string> = {
  figure: "a figure its sources do not give",
  name: "a name its sources do not give",
  wording: "little of it is in its sources",
};

const doubtLines = (doubts: Doubt[]) =>
  doubts
    .map((d) => `\n  - check (${DOUBT_WORDS[d.why]}): “${d.sentence.slice(0, DOUBT_CHARS)}”`)
    .join("");

export function upkeepPrompt(plan: UpkeepPlan, searches: number): string {
  return `Encyclopedia upkeep. Check these pages (read each with read_page, whole):
${plan.pages
  .map((p) =>
    outline(
      p,
      `${p.orphan ? " — orphan: no page links to it or from it" : ""}${p.overgrown ? OVERGROWN : p.oversize ? " — near the size limit: split it" : ""}${p.dated ? ` — its sources run from ${p.dated.oldest} to ${p.dated.newest}: check for claims a newer source supersedes` : ""}${p.body && !p.summary.trim() ? " — no summary: write it one" : ""}${doubtLines(p.doubts)}`,
    ),
  )
  .join("\n")}

Look for:
- Sentences marked “check” above: hold each against the sources it cites, as read_page shows them (read_item for more of an item). Write it nearer to what they say, or cut it; leave it as it is only when a source really says it.
- Pages without a summary: give one with write_section.
- The same fact on two pages: keep it on the page of its subject and take it off the other.
- Writing that breaks the house style below: rewrite those sections with write_section.
- Contradictions: pages or sources that disagree. Say so on the page (citing both sides) and post a contradiction card (post_card).
- Stale claims: a claim from an older source that a newer source in the library supersedes. Each source in read_page shows its day. Revise the section to say what was true when ("As of 2023, ...; a 2025 source says ..."), citing both, rather than dropping the older one; date any claim that can change and has no date yet.
- Orphans: link the page under its Topic or parent with link_pages, merge it into the page it duplicates, or retire it if nothing supports it.
- Topics that mean the same under two names: merge one into the other, rather than filing items under both.
- Gaps: a subject the pages keep mentioning that the library has too little on. Search the web for it (search_web, at most ${searches} searches) and suggest the best results with propose_acquisition, with because naming the pages that keep mentioning it and a reason that says what each fills in (never an overview or encyclopedia article); they count only once the owner accepts them. Never write web results into a page.
Post each finding worth the owner's attention as one short card (post_card) that names the page (type page in refs), with an honest notability. If everything holds up, say nothing.

${TOPIC_PAGE}

${PAGE_STYLE}`;
}
