/**
 * The Publicist's side of the library (docs/product-spec.md, "The Publicist"): what may be
 * published, how many pitches a period of reading earns, pitches and their grounding check, and
 * drafts on the Writing desk. Every action an agent role takes here writes its activity record
 * with the steps that undo it, in the same transaction (decision 35). Nothing here talks to the
 * network: drafts leave only by the owner's copy (decision 47).
 */
import {
  type ClaimVerdict,
  citationMarks,
  type Draft,
  type DraftCitation,
  type DraftUpdate,
  type Pitch,
  type PitchFormat,
  type PitchState,
  type PublicistSettings,
  type ResolvedSource,
  type SourceRef,
} from "@library/schema";
import { Activities, type ActivityDraft } from "./activity";
import { CHANGED_ROW, changeRow } from "./changes";
import { accountOpenIn } from "./members";
import { newId, now } from "./util";

const DAY = 24 * 3600_000;

/** The window pitch volume is measured over (decision 51). */
export const ACTIVITY_WINDOW_MS = 7 * DAY;
/** Activity points that earn one pitch. */
export const POINTS_PER_PITCH = 5;
/** How far back the Publicist looks for material. */
export const MATERIAL_WINDOW_MS = 30 * DAY;
/** A pitch on the same topic is not repeated within this time (published topics: never). */
export const REPEAT_WINDOW_MS = 90 * DAY;

/**
 * SQL that is true when the item `alias` may be used by the Publicist: not marked "not for
 * publication", in no Collection so marked, and not deleted (decision 50).
 */
export function publishableItemSql(alias: string): string {
  // "Do not process" keeps an item from every model, the Publicist's grounding and drafts too
  // (decision 701).
  return `(${alias}.deleted_at IS NULL AND ${alias}.not_for_publication = 0 AND ${alias}.do_not_process = 0 AND NOT EXISTS (
    SELECT 1 FROM collection_items ci JOIN collections c ON c.id = ci.collection_id
    WHERE ci.item_id = ${alias}.id AND ci.deleted_at IS NULL AND c.deleted_at IS NULL AND c.not_for_publication = 1))`;
}

/** How much the owner read and highlighted in the window, and the pitches it earns. */
export interface PitchQuota {
  highlights: number;
  notes: number;
  finished: number;
  points: number;
  /** Pitches the period earns, capped by Membership. */
  earned: number;
  /** Pitches already written in the window. */
  written: number;
  remaining: number;
}

/**
 * Pitch volume follows reading and highlighting (decision 51): over the last seven days, each
 * highlight and each note is a point and each item read to the end two; every five points earn a
 * pitch, up to the Membership cap. A week with no reading and no highlighting earns none. What
 * was deleted since does not count (#262).
 */
export async function pitchQuota(
  db: D1Database,
  userId: string,
  settings: PublicistSettings,
  at = now(),
): Promise<PitchQuota> {
  const since = at - ACTIVITY_WINDOW_MS;
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM highlights WHERE user_id = ?1 AND created_at > ?2 AND created_at <= ?3
            AND deleted_at IS NULL) AS highlights,
         (SELECT COUNT(*) FROM notes WHERE user_id = ?1 AND created_at > ?2 AND created_at <= ?3
            AND deleted_at IS NULL) AS notes,
         (SELECT COUNT(DISTINCT target_id) FROM events WHERE user_id = ?1 AND kind = 'progress'
            AND created_at > ?2 AND created_at <= ?3 AND json_extract(data, '$.to') = 'done') AS finished,
         (SELECT COUNT(*) FROM pitches WHERE user_id = ?1 AND created_at > ?2 AND deleted_at IS NULL) AS written`,
    )
    .bind(userId, since, at)
    .first<{ highlights: number; notes: number; finished: number; written: number }>();
  const highlights = row?.highlights ?? 0;
  const notes = row?.notes ?? 0;
  const finished = row?.finished ?? 0;
  const written = row?.written ?? 0;
  const points = highlights + notes + 2 * finished;
  const earned = Math.min(settings.pitchesPerWeek, Math.floor(points / POINTS_PER_PITCH));
  return {
    highlights,
    notes,
    finished,
    points,
    earned,
    written,
    remaining: Math.max(0, earned - written),
  };
}

const STOPWORDS = new Set(
  "a an and are as at be by for from how in into is it of on or the to vs what when why with your you".split(
    " ",
  ),
);

/** The words that name a topic, for comparing topics. */
export function topicWords(topic: string): Set<string> {
  return new Set(
    topic
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .split(/[^\p{L}\p{N}]+/u)
      .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w))
      .filter((w) => w && !STOPWORDS.has(w)),
  );
}

/** Two topics are the same when most of their words are (Jaccard similarity 0.6 or more). */
export function sameTopic(a: string, b: string): boolean {
  const x = topicWords(a);
  const y = topicWords(b);
  if (!x.size || !y.size) return false;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared) >= 0.6;
}

interface SourceRow {
  type: "highlight" | "note" | "item";
  id: string;
  item_id: string;
  title: string | null;
  url: string;
  quote: string | null;
  note: string | null;
  publishable: number;
}

/** A source with whether it may be published today. */
export type CheckedSource = ResolvedSource & { publishable: boolean };

/**
 * Resolves references to highlights, notes and items of this user. References to anything
 * missing or deleted are left out of the answer.
 */
export async function resolveSources(
  db: D1Database,
  userId: string,
  refs: readonly SourceRef[],
): Promise<Map<string, CheckedSource>> {
  const found = new Map<string, CheckedSource>();
  const ids = (type: SourceRef["type"]) => [
    ...new Set(refs.filter((r) => r.type === type).map((r) => r.id)),
  ];
  const queries: Promise<D1Result<SourceRow>>[] = [];
  // One JSON list per kind, not a parameter per id: D1 allows 100 (#254).
  const list = "SELECT value FROM json_each(?)";
  const highlightIds = ids("highlight");
  if (highlightIds.length)
    queries.push(
      db
        .prepare(
          `SELECT 'highlight' AS type, h.id, h.item_id, i.title, i.url, h.quote,
             (SELECT n.body FROM notes n WHERE n.target_type = 'highlight' AND n.target_id = h.id AND n.deleted_at IS NULL) AS note,
             ${publishableItemSql("i")} AS publishable
           FROM highlights h JOIN items i ON i.id = h.item_id
           WHERE h.user_id = ? AND h.deleted_at IS NULL AND i.deleted_at IS NULL AND h.id IN (${list})`,
        )
        .bind(userId, JSON.stringify(highlightIds))
        .all<SourceRow>(),
    );
  const noteIds = ids("note");
  if (noteIds.length)
    queries.push(
      db
        .prepare(
          `SELECT 'note' AS type, n.id, n.item_id, i.title, i.url,
             (SELECT h.quote FROM highlights h WHERE n.target_type = 'highlight' AND h.id = n.target_id AND h.deleted_at IS NULL) AS quote,
             n.body AS note, ${publishableItemSql("i")} AS publishable
           FROM notes n JOIN items i ON i.id = n.item_id
           WHERE n.user_id = ? AND n.deleted_at IS NULL AND i.deleted_at IS NULL AND n.id IN (${list})`,
        )
        .bind(userId, JSON.stringify(noteIds))
        .all<SourceRow>(),
    );
  const itemIds = ids("item");
  if (itemIds.length)
    queries.push(
      db
        .prepare(
          `SELECT 'item' AS type, i.id, i.id AS item_id, i.title, i.url, NULL AS quote, NULL AS note,
             ${publishableItemSql("i")} AS publishable
           FROM items i WHERE i.user_id = ? AND i.deleted_at IS NULL AND i.id IN (${list})`,
        )
        .bind(userId, JSON.stringify(itemIds))
        .all<SourceRow>(),
    );
  for (const { results } of await Promise.all(queries))
    for (const row of results)
      found.set(`${row.type}:${row.id}`, {
        type: row.type,
        id: row.id,
        itemId: row.item_id,
        title: row.title?.trim() || row.url,
        url: row.url,
        quote: row.quote,
        note: row.note,
        publishable: row.publishable === 1,
      });
  return found;
}

/** What is wrong with a set of references for publication, or null when they may all be used. */
export function sourceProblem(
  refs: readonly SourceRef[],
  sources: Map<string, CheckedSource>,
): string | null {
  for (const ref of refs) {
    const source = sources.get(`${ref.type}:${ref.id}`);
    if (!source) return `${ref.type}:${ref.id} is not in the library`;
    if (!source.publishable)
      return `${ref.type}:${ref.id} is marked "not for publication" (the item or one of its Collections) or "do not process" and may not be used`;
  }
  return null;
}

interface PitchRow {
  id: string;
  angle: string;
  why_now: string;
  format: PitchFormat;
  topic: string;
  claims: string;
  support: string;
  state: PitchState;
  verdicts: string;
  checks: number;
  checked_at: number | null;
  withheld_reason: string | null;
  draft_id: string | null;
  created_at: number;
}

/** A pitch as stored: its references not yet resolved. */
export interface StoredPitch {
  id: string;
  angle: string;
  whyNow: string;
  format: PitchFormat;
  topic: string;
  claims: { text: string; refs: SourceRef[] }[];
  support: SourceRef[];
  state: PitchState;
  verdicts: ClaimVerdict[];
  checks: number;
  checkedAt: number | null;
  withheldReason: string | null;
  draftId: string | null;
  createdAt: number;
}

const PITCH_COLUMNS = `p.id, p.angle, p.why_now, p.format, p.topic, p.claims, p.support, p.state, p.verdicts,
  p.checks, p.checked_at, p.withheld_reason, p.created_at,
  (SELECT d.id FROM drafts d WHERE d.pitch_id = p.id AND d.deleted_at IS NULL) AS draft_id`;

function toStored(row: PitchRow): StoredPitch {
  return {
    id: row.id,
    angle: row.angle,
    whyNow: row.why_now,
    format: row.format,
    topic: row.topic,
    claims: JSON.parse(row.claims),
    support: JSON.parse(row.support),
    state: row.state,
    verdicts: JSON.parse(row.verdicts),
    checks: row.checks,
    checkedAt: row.checked_at,
    withheldReason: row.withheld_reason,
    draftId: row.draft_id,
    createdAt: row.created_at,
  };
}

/** Every reference a pitch makes, its claims' and its support. */
export function pitchRefs(pitch: Pick<StoredPitch, "claims" | "support">): SourceRef[] {
  return [...pitch.support, ...pitch.claims.flatMap((c) => c.refs)];
}

interface DraftRow {
  id: string;
  pitch_id: string | null;
  format: PitchFormat;
  topic: string;
  title: string;
  body: string;
  published_at: number | null;
  published_url: string | null;
  created_at: number;
  updated_at: number;
}

const DRAFT_COLUMNS =
  "id, pitch_id, format, topic, title, body, published_at, published_url, created_at, updated_at";

/** The fields of a draft in the change log. */
function draftFields(row: DraftRow) {
  return {
    pitchId: row.pitch_id,
    format: row.format,
    topic: row.topic,
    title: row.title,
    body: row.body,
    publishedAt: row.published_at,
    publishedUrl: row.published_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Pitches the owner can see: written, checked and shown. */
const SHOWN: PitchState[] = ["ready", "drafted", "published"];

/** The Writing desk: pitches and drafts, as the owner sees and edits them. */
export class WritingDesk {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  async storedPitch(id: string): Promise<StoredPitch | null> {
    const row = await this.db
      .prepare(
        `SELECT ${PITCH_COLUMNS} FROM pitches p WHERE p.user_id = ? AND p.id = ? AND p.deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<PitchRow>();
    return row ? toStored(row) : null;
  }

  /** Resolves stored pitches for the owner; one that now uses unpublishable material is left out. */
  private async resolvePitches(stored: StoredPitch[]): Promise<Pitch[]> {
    const sources = await resolveSources(this.db, this.userId, stored.flatMap(pitchRefs));
    const pitches: Pitch[] = [];
    for (const pitch of stored) {
      // Material marked "not for publication" after the pitch was written hides it (decision 50).
      if (sourceProblem(pitchRefs(pitch), sources)) continue;
      const resolve = (refs: SourceRef[]) =>
        refs.flatMap((r) => {
          const source = sources.get(`${r.type}:${r.id}`);
          if (!source) return [];
          const { publishable: _p, ...shown } = source;
          return [shown];
        });
      pitches.push({
        id: pitch.id,
        angle: pitch.angle,
        whyNow: pitch.whyNow,
        format: pitch.format,
        topic: pitch.topic,
        claims: pitch.claims.map((c) => ({ text: c.text, sources: resolve(c.refs) })),
        support: resolve(pitch.support),
        state: pitch.state,
        verdicts: pitch.verdicts,
        checkedAt: pitch.checkedAt,
        withheldReason: pitch.withheldReason,
        draftId: pitch.draftId,
        createdAt: pitch.createdAt,
      });
    }
    return pitches;
  }

  /** Pitches on the Writing desk, newest first. Unchecked and withheld pitches are never shown. */
  async pitches(): Promise<Pitch[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${PITCH_COLUMNS} FROM pitches p WHERE p.user_id = ? AND p.deleted_at IS NULL
         AND p.state IN (${SHOWN.map(() => "?").join(", ")}) ORDER BY p.created_at DESC LIMIT 100`,
      )
      .bind(this.userId, ...SHOWN)
      .all<PitchRow>();
    return this.resolvePitches(results.map(toStored));
  }

  /** One pitch as the owner sees it, or null when it is not shown. */
  async pitch(id: string): Promise<Pitch | null> {
    const stored = await this.storedPitch(id);
    if (!stored || !SHOWN.includes(stored.state)) return null;
    return (await this.resolvePitches([stored]))[0] ?? null;
  }

  /** The owner sets a pitch aside. */
  async dismissPitch(id: string, at = now()): Promise<Pitch | "missing" | "conflict"> {
    const stored = await this.storedPitch(id);
    if (!stored || !SHOWN.includes(stored.state)) return "missing";
    if (stored.state !== "ready") return "conflict";
    await this.db.batch([
      this.db
        .prepare(
          "UPDATE pitches SET state = 'dismissed', updated_at = ? WHERE user_id = ? AND id = ?",
        )
        .bind(at, this.userId, id),
      changeRow(this.db, this.userId, "pitch", id, { state: "dismissed", updatedAt: at }),
    ]);
    const [shown] = await this.resolvePitches([{ ...stored, state: "dismissed" }]);
    if (!shown) return "missing";
    return {
      ...shown,
      state: "dismissed",
    };
  }

  /** Topics of published drafts: never pitched again (decision 52). */
  async publishedTopics(): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        "SELECT topic FROM drafts WHERE user_id = ? AND published_at IS NOT NULL AND deleted_at IS NULL ORDER BY published_at DESC",
      )
      .bind(this.userId)
      .all<{ topic: string }>();
    return results.map((r) => r.topic);
  }

  /** Topics of recent pitches, which are not repeated either. */
  async recentPitchTopics(at = now()): Promise<{ topic: string; state: PitchState }[]> {
    const { results } = await this.db
      .prepare(
        "SELECT topic, state FROM pitches WHERE user_id = ? AND deleted_at IS NULL AND created_at > ? ORDER BY created_at DESC LIMIT 100",
      )
      .bind(this.userId, at - REPEAT_WINDOW_MS)
      .all<{ topic: string; state: PitchState }>();
    return results;
  }

  private async draftRow(id: string): Promise<DraftRow | null> {
    return this.db
      .prepare(
        `SELECT ${DRAFT_COLUMNS} FROM drafts WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<DraftRow>();
  }

  private async toDrafts(rows: DraftRow[]): Promise<Draft[]> {
    const marks = rows.map((r) => citationMarks(r.body));
    const sources = await resolveSources(this.db, this.userId, marks.flat());
    return rows.map((row, i) => ({
      id: row.id,
      pitchId: row.pitch_id,
      format: row.format,
      topic: row.topic,
      title: row.title,
      body: row.body,
      citations: (marks[i] ?? []).map((ref): DraftCitation => {
        const source = sources.get(`${ref.type}:${ref.id}`);
        if (!source)
          return {
            ...ref,
            itemId: "",
            title: "Not in the library",
            url: "",
            quote: null,
            note: null,
            owner: ref.type === "note",
            publishable: false,
          };
        return { ...source, owner: ref.type === "note" };
      }),
      publishedAt: row.published_at,
      publishedUrl: row.published_url,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  async drafts(): Promise<Draft[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${DRAFT_COLUMNS} FROM drafts WHERE user_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 200`,
      )
      .bind(this.userId)
      .all<DraftRow>();
    return this.toDrafts(results);
  }

  async draft(id: string): Promise<Draft | null> {
    const row = await this.draftRow(id);
    return row ? ((await this.toDrafts([row]))[0] ?? null) : null;
  }

  /** The draft written for a pitch, if there is one. */
  async draftOfPitch(pitchId: string): Promise<Draft | null> {
    const row = await this.db
      .prepare(
        `SELECT ${DRAFT_COLUMNS} FROM drafts WHERE user_id = ? AND pitch_id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, pitchId)
      .first<DraftRow>();
    return row ? ((await this.toDrafts([row]))[0] ?? null) : null;
  }

  /** A draft of the owner's own, without a pitch. */
  async createDraft(
    input: { format: PitchFormat; title: string; body: string; topic?: string | undefined },
    at = now(),
  ): Promise<Draft> {
    const row: DraftRow = {
      id: newId(),
      pitch_id: null,
      format: input.format,
      topic: input.topic?.trim() || input.title,
      title: input.title,
      body: input.body,
      published_at: null,
      published_url: null,
      created_at: at,
      updated_at: at,
    };
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO drafts (id, user_id, pitch_id, format, topic, title, body, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(row.id, this.userId, row.format, row.topic, row.title, row.body, at, at),
      changeRow(this.db, this.userId, "draft", row.id, draftFields(row)),
    ]);
    const [draft] = await this.toDrafts([row]);
    if (!draft) throw new Error("the draft was not stored");
    return draft;
  }

  /**
   * The owner edits a draft. With `basedOn`, a draft that was changed after that time is left
   * alone: a device that was away did not see what it would write over (decision 1115).
   */
  async updateDraft(
    id: string,
    { basedOn, ...changes }: DraftUpdate,
    at = now(),
  ): Promise<Draft | null | "changed"> {
    const row = await this.draftRow(id);
    if (!row) return null;
    if (basedOn !== undefined && row.updated_at !== basedOn) return "changed";
    // Two edits of one moment are two versions.
    at = Math.max(at, row.updated_at + 1);
    const update = Object.fromEntries(
      Object.entries(changes).filter(([, v]) => v !== undefined),
    ) as Partial<DraftRow>;
    const next: DraftRow = { ...row, ...update, updated_at: at };
    const [written] = await this.db.batch([
      this.db
        .prepare(
          "UPDATE drafts SET title = ?, body = ?, format = ?, topic = ?, updated_at = ? WHERE user_id = ? AND id = ? AND updated_at = COALESCE(?, updated_at)",
        )
        .bind(next.title, next.body, next.format, next.topic, at, this.userId, id, basedOn ?? null),
      changeRow(
        this.db,
        this.userId,
        "draft",
        id,
        { ...update, updatedAt: at },
        "upsert",
        CHANGED_ROW,
      ),
    ]);
    if (!written?.meta.changes) return (await this.draftRow(id)) ? "changed" : null;
    return (await this.toDrafts([next]))[0] ?? null;
  }

  /**
   * The owner marks a draft published and pastes its link (decision 52). Its topic is then never
   * pitched again. A draft that cites material now marked "not for publication" is refused.
   */
  async publish(
    id: string,
    url: string | null,
    at = now(),
  ): Promise<Draft | "missing" | { blocked: DraftCitation[] }> {
    const draft = await this.draft(id);
    if (!draft) return "missing";
    const blocked = draft.citations.filter((c) => !c.publishable);
    if (url !== null && blocked.length) return { blocked };
    const publishedAt = url === null ? null : (draft.publishedAt ?? at);
    const statements = [
      this.db
        .prepare(
          "UPDATE drafts SET published_at = ?, published_url = ?, updated_at = ? WHERE user_id = ? AND id = ?",
        )
        .bind(publishedAt, url, at, this.userId, id),
      changeRow(this.db, this.userId, "draft", id, {
        publishedAt,
        publishedUrl: url,
        updatedAt: at,
      }),
    ];
    if (draft.pitchId) {
      const state: PitchState = url === null ? "drafted" : "published";
      statements.push(
        this.db
          .prepare("UPDATE pitches SET state = ?, updated_at = ? WHERE user_id = ? AND id = ?")
          .bind(state, at, this.userId, draft.pitchId),
        changeRow(this.db, this.userId, "pitch", draft.pitchId, { state, updatedAt: at }),
      );
    }
    await this.db.batch(statements);
    return { ...draft, publishedAt, publishedUrl: url, updatedAt: at };
  }

  /** The owner removes a draft (soft delete); its pitch is offered again. */
  async removeDraft(id: string, at = now()): Promise<boolean> {
    const row = await this.draftRow(id);
    if (!row) return false;
    const statements = [
      this.db
        .prepare("UPDATE drafts SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, at, this.userId, id),
      changeRow(this.db, this.userId, "draft", id, {}, "delete"),
    ];
    if (row.pitch_id)
      statements.push(
        this.db
          .prepare(
            "UPDATE pitches SET state = 'ready', updated_at = ? WHERE user_id = ? AND id = ? AND state IN ('drafted', 'published')",
          )
          .bind(at, this.userId, row.pitch_id),
        changeRow(this.db, this.userId, "pitch", row.pitch_id, { state: "ready", updatedAt: at }),
      );
    await this.db.batch(statements);
    return true;
  }
}

export type ActionResult = { ok: true; id: string; activityId: string } | { error: string };

/**
 * What the agent roles do on the Writing desk. The Publicist writes pitches and, on request,
 * starter drafts; the Librarian records its grounding check. Each is logged with its reason and
 * undo steps.
 */
export class PublicistActions {
  private readonly activities: Activities;

  constructor(
    private readonly db: D1Database,
    readonly userId: string,
    private readonly runId: string | null = null,
  ) {
    this.activities = new Activities(db, userId);
  }

  private async commit(
    statements: D1PreparedStatement[],
    draft: Omit<ActivityDraft, "runId">,
    id: string,
    at: number,
  ): Promise<ActionResult> {
    const { id: activityId, statements: log } = this.activities.record(
      { ...draft, runId: this.runId },
      at,
    );
    await this.db.batch([...statements, ...log]);
    return { ok: true, id, activityId };
  }

  /** Writes a pitch, waiting for the Librarian's grounding check before it is shown. */
  async createPitch(
    pitch: {
      angle: string;
      whyNow: string;
      format: PitchFormat;
      topic: string;
      claims: { text: string; refs: SourceRef[] }[];
      support: SourceRef[];
    },
    reason: string,
    at = now(),
  ): Promise<ActionResult> {
    const id = newId();
    return this.commit(
      [
        this.db
          .prepare(
            `INSERT INTO pitches (id, user_id, run_id, angle, why_now, format, topic, claims, support, state, checks, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'checking', 1, ?, ?)`,
          )
          .bind(
            id,
            this.userId,
            this.runId,
            pitch.angle,
            pitch.whyNow,
            pitch.format,
            pitch.topic,
            JSON.stringify(pitch.claims),
            JSON.stringify(pitch.support),
            at,
            at,
          ),
        changeRow(this.db, this.userId, "pitch", id, {
          angle: pitch.angle,
          whyNow: pitch.whyNow,
          format: pitch.format,
          topic: pitch.topic,
          claims: pitch.claims,
          support: pitch.support,
          state: "checking",
          createdAt: at,
          updatedAt: at,
        }),
      ],
      {
        role: "publicist",
        action: "propose_pitch",
        targetType: "pitch",
        targetId: id,
        summary: `Pitched “${pitch.angle.slice(0, 120)}”`,
        reason,
        undo: [{ op: "remove", table: "pitches", id }],
      },
      id,
      at,
    );
  }

  /**
   * Records the Librarian's grounding check: every claim supported shows the pitch, any
   * unsupported claim withholds it (decision 45).
   */
  async recordCheck(
    pitch: StoredPitch,
    verdicts: ClaimVerdict[],
    withheld: string | null,
    at = now(),
  ): Promise<ActionResult> {
    const state: PitchState = withheld ? "withheld" : "ready";
    return this.commit(
      [
        this.db
          .prepare(
            "UPDATE pitches SET state = ?, verdicts = ?, checked_at = ?, withheld_reason = ?, updated_at = ? WHERE user_id = ? AND id = ?",
          )
          .bind(state, JSON.stringify(verdicts), at, withheld, at, this.userId, pitch.id),
        changeRow(this.db, this.userId, "pitch", pitch.id, {
          state,
          verdicts,
          checkedAt: at,
          withheldReason: withheld,
          updatedAt: at,
        }),
      ],
      {
        role: "librarian",
        action: "check_pitch",
        targetType: "pitch",
        targetId: pitch.id,
        summary: `${withheld ? "Withheld" : "Checked and showed"} the pitch “${pitch.angle.slice(0, 120)}”`,
        reason: withheld ?? "Every claim is supported by the highlight or source it cites.",
        // Undo puts the pitch back to be checked again.
        undo: [
          {
            op: "set",
            table: "pitches",
            id: pitch.id,
            values: {
              state: pitch.state,
              verdicts: JSON.stringify(pitch.verdicts),
              checked_at: pitch.checkedAt,
              withheld_reason: pitch.withheldReason,
            },
          },
        ],
      },
      pitch.id,
      at,
    );
  }

  /** Writes the starter draft the owner asked for. */
  async createDraft(
    pitch: StoredPitch,
    draft: { title: string; body: string },
    reason: string,
    at = now(),
  ): Promise<ActionResult> {
    const id = newId();
    const row: DraftRow = {
      id,
      pitch_id: pitch.id,
      format: pitch.format,
      topic: pitch.topic,
      title: draft.title,
      body: draft.body,
      published_at: null,
      published_url: null,
      created_at: at,
      updated_at: at,
    };
    return this.commit(
      [
        this.db
          .prepare(
            `INSERT INTO drafts (id, user_id, pitch_id, format, topic, title, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, this.userId, pitch.id, row.format, row.topic, row.title, row.body, at, at),
        changeRow(this.db, this.userId, "draft", id, draftFields(row)),
        this.db
          .prepare(
            "UPDATE pitches SET state = 'drafted', updated_at = ? WHERE user_id = ? AND id = ?",
          )
          .bind(at, this.userId, pitch.id),
        changeRow(this.db, this.userId, "pitch", pitch.id, { state: "drafted", updatedAt: at }),
      ],
      {
        role: "publicist",
        action: "write_draft",
        targetType: "draft",
        targetId: id,
        summary: `Wrote a starter draft: “${draft.title.slice(0, 120)}”`,
        reason,
        undo: [
          { op: "remove", table: "drafts", id },
          { op: "set", table: "pitches", id: pitch.id, values: { state: pitch.state } },
        ],
      },
      id,
      at,
    );
  }
}

/** A pitch waiting for its check longer than this is checked again; after three tries it is withheld. */
export const CHECK_RETRY_MS = 3600_000;
export const MAX_CHECKS = 3;

/**
 * Pitches whose grounding check did not finish: asked again, or withheld after three tries. A
 * paused account's wait until it is resumed.
 */
export async function stalledChecks(
  db: D1Database,
  at = now(),
  limit = 100,
): Promise<{ userId: string; pitchId: string; checks: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT user_id, id, checks FROM pitches WHERE state = 'checking' AND deleted_at IS NULL AND updated_at <= ?
         AND ${accountOpenIn(db, "pitches.user_id")}
       ORDER BY updated_at LIMIT ?`,
    )
    .bind(at - CHECK_RETRY_MS, limit)
    .all<{ user_id: string; id: string; checks: number }>();
  return results.map((r) => ({ userId: r.user_id, pitchId: r.id, checks: r.checks }));
}

/** Counts another check of a pitch, returning the number for its operation id. */
export async function countCheck(db: D1Database, userId: string, pitchId: string, at = now()) {
  const row = await db
    .prepare(
      "UPDATE pitches SET checks = checks + 1, updated_at = ? WHERE user_id = ? AND id = ? AND state = 'checking' RETURNING checks",
    )
    .bind(at, userId, pitchId)
    .first<{ checks: number }>();
  return row?.checks ?? null;
}

/** Withholds a pitch the Librarian could not check (it is never shown unchecked). */
export async function withholdUnchecked(
  db: D1Database,
  userId: string,
  pitchId: string,
  at = now(),
) {
  const reason = "The Librarian could not check this pitch.";
  await db.batch([
    db
      .prepare(
        "UPDATE pitches SET state = 'withheld', withheld_reason = ?, updated_at = ? WHERE user_id = ? AND id = ? AND state = 'checking'",
      )
      .bind(reason, at, userId, pitchId),
    changeRow(db, userId, "pitch", pitchId, {
      state: "withheld",
      withheldReason: reason,
      updatedAt: at,
    }),
  ]);
}

/** The pitch's material for the model: claims and support with the text they rest on. */
export function describeSource(source: ResolvedSource): string {
  const parts = [`[${source.type}:${source.id}] in “${source.title}” [item:${source.itemId}]`];
  if (source.quote) parts.push(`  highlighted: "${source.quote}"`);
  if (source.note) parts.push(`  the owner's note: "${source.note}"`);
  return parts.join("\n");
}

/** Drafts whose citations are not all in the library and publishable. */
export function blockedCitations(draft: Draft): DraftCitation[] {
  return draft.citations.filter((c) => !c.publishable);
}
