/**
 * Membership (docs/product-spec.md, "Membership"): the owner's structured settings, the Notes to
 * the Librarian and the learned interest profile. All three are loaded on every Librarian run.
 */
import {
  type Interest,
  type InterestKind,
  type Membership,
  type MembershipCard,
  MembershipSettings,
  type MembershipSettingsUpdate,
  type MembershipUpdate,
} from "@library/schema";
import { connectorList } from "@library/sources";
import { changeRow, changeRowRead } from "./changes";
import { librarianRest } from "./fair-use";
import { registerOf } from "./store/database";
import { newId, now } from "./util";

interface MembershipRow {
  settings: string;
  notes: string;
  updated_at: number;
}

interface InterestRow {
  id: string;
  kind: InterestKind;
  key: string;
  learned: number;
  evidence: number;
  adjustment: number;
  correction: number | null;
  updated_at: number;
}

/** The connectors with settings for the whole account, with their forms. */
function connectorSections(): Membership["connectorSections"] {
  return connectorList()
    .filter((c) => c.accountFields?.length)
    .map((c) => ({ kind: c.kind, label: c.label, fields: c.accountFields ?? [] }));
}

const INTEREST_COLUMNS = "id, kind, key, learned, evidence, adjustment, correction, updated_at";

/** The longest key the profile learns, in characters: a byline is a page's own words, of any length. */
export const INTEREST_KEY = 60;

/** An author's name as the profile keeps it, which a page's byline is compared with. */
export const authorKey = (author: string | null): string | null =>
  author?.replace(/\s+/g, " ").trim().slice(0, INTEREST_KEY).trim() || null;

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

/** The weight the Librarian uses: the owner's correction when set, else learned plus adjustment. */
export function interestWeight(row: Pick<InterestRow, "learned" | "adjustment" | "correction">) {
  return row.correction ?? clamp(row.learned + row.adjustment);
}

/** SQL: how strongly a line counts, for or against (`interestWeight`). */
const STRENGTH = "ABS(COALESCE(correction, MAX(-1, MIN(1, learned + adjustment))))";
/** How many things the owner did must stand behind a learnt weight before it rules anything out. */
const ENOUGH_EVIDENCE = 3;

/** Whether the weight is the owner's word (set in Membership or said to the Librarian), not learnt. */
export const saidByOwner = (row: Pick<InterestRow, "adjustment" | "correction">) =>
  row.correction !== null || row.adjustment < 0;

/**
 * Whether the owner avoids this, so that code may leave it out without asking a model. The learnt
 * weights are scaled to the strongest of their kind, so in a young library one declined suggestion
 * alone puts its site at the bottom: a learnt weight counts here only with enough behind it. Until
 * then the model is told of it in the profile and weighs it (decision 1821).
 */
export function avoids(
  row: Pick<InterestRow, "learned" | "adjustment" | "correction" | "evidence">,
): boolean {
  return interestWeight(row) <= -0.5 && (saidByOwner(row) || row.evidence >= ENOUGH_EVIDENCE);
}

function toInterest(row: InterestRow): Interest {
  return {
    id: row.id,
    kind: row.kind,
    key: row.key,
    learned: row.learned,
    evidence: row.evidence,
    adjustment: row.adjustment,
    correction: row.correction,
    weight: interestWeight(row),
    updatedAt: row.updated_at,
  };
}

/**
 * Events and how much each says about interest in what it touched. Mark as read is the strongest positive
 * the owner gives; Archive is a clear negative, and aging into the Archive a much weaker one
 * (decision 219). `dismissed` is kept for events recorded before shelves (decision 220).
 */
export const EVENT_WEIGHTS: Record<string, number> = {
  saved: 1,
  opened: 0.5,
  progress: 0.5,
  highlighted: 2,
  done: 3,
  accepted: 1,
  declined: -1.5,
  archived: -2,
  aged: -0.5,
  dismissed: -2,
};

/** How far back behaviour counts toward the learned profile. */
const PROFILE_WINDOW_MS = 180 * 24 * 3600_000;

export class Members {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  /**
   * The membership card (decision 390). The member number counts every account created up to
   * this one, deleted ones included, so a number is never given twice.
   */
  async card(): Promise<MembershipCard | null> {
    // The account's line is the register's and the counts are the library's (decision 1004), so
    // they are two reads, put together here.
    const [account, counts] = await Promise.all([
      registerOf(this.db)
        .prepare(
          `SELECT u.name, u.created_at AS since,
             (SELECT COUNT(*) FROM users o
               WHERE o.created_at < u.created_at OR (o.created_at = u.created_at AND o.id <= u.id))
               AS number
           FROM users u WHERE u.id = ?`,
        )
        .bind(this.userId)
        .first<{ name: string; since: number; number: number }>(),
      this.db
        .prepare(
          `SELECT
             (SELECT COUNT(*) FROM items i WHERE i.user_id = ?1 AND i.deleted_at IS NULL) AS items,
             (SELECT COUNT(*) FROM highlights h JOIN items i ON i.id = h.item_id
               WHERE h.user_id = ?1 AND h.deleted_at IS NULL AND i.deleted_at IS NULL)
               AS highlights,
             (SELECT COUNT(*) FROM pages p WHERE p.user_id = ?1 AND p.deleted_at IS NULL
               AND p.status = 'active' AND p.revision > 0) AS pages`,
        )
        .bind(this.userId)
        .first<{ items: number; highlights: number; pages: number }>(),
    ]);
    const row = account && counts ? { ...account, ...counts } : null;
    if (!row) return null;
    return {
      name: row.name,
      memberSince: row.since,
      memberNumber: row.number,
      items: row.items,
      highlights: row.highlights,
      pages: row.pages,
    };
  }

  async get(): Promise<Membership> {
    const [words, rest] = await Promise.all([this.words(), librarianRest(this.db, this.userId)]);
    return { ...words, rest, connectorSections: connectorSections() };
  }

  /** What the member set and wrote, which is all a run's prompt needs. */
  async words(): Promise<Pick<Membership, "settings" | "notes" | "updatedAt">> {
    const row = await this.db
      .prepare("SELECT settings, notes, updated_at FROM memberships WHERE user_id = ?")
      .bind(this.userId)
      .first<MembershipRow>();
    return {
      settings: MembershipSettings.parse(row ? JSON.parse(row.settings) : {}),
      notes: row?.notes ?? "",
      updatedAt: row?.updated_at ?? null,
    };
  }

  /**
   * The owner edits settings or the Notes to the Librarian.
   *
   * Only what the change names is changed: a setting, one of the Publicist's, or one field of
   * one connector (decision 825). The change is merged into the row where it is stored, in one
   * statement, and never into a copy read beforehand: two saves that overlap, from a phone and
   * a desktop, would each write the row they had read, and the later one would put back what
   * the other had just changed. `json_patch` merges an object key by key and replaces a list or
   * a value, which is what a change means here; no setting is ever null, so nothing is removed.
   */
  async update(update: MembershipUpdate): Promise<Membership> {
    await this.db.batch(this.changeStatements(update, now()));
    return this.get();
  }

  /** The statements of a change, for a batch: the row and the change row. */
  changeStatements(update: MembershipUpdate, at: number): D1PreparedStatement[] {
    const patch: MembershipSettingsUpdate = { ...update.settings };
    if (patch.connectors) {
      // Only known connectors' declared account fields are kept.
      const sections = new Map(connectorSections().map((s) => [s.kind, s.fields]));
      patch.connectors = Object.fromEntries(
        Object.entries(patch.connectors).flatMap(([kind, values]) => {
          const fields = sections.get(kind);
          if (!fields) return [];
          const declared = fields.filter((f) => values[f.name] !== undefined);
          return [[kind, Object.fromEntries(declared.map((f) => [f.name, values[f.name] ?? ""]))]];
        }),
      );
    }
    // The stored settings are laid over the defaults first, so a row written before a setting
    // existed is whole from its next change on, and so is the change row made from it.
    const defaults = JSON.stringify(MembershipSettings.parse({}));
    return [
      this.db
        .prepare(
          `INSERT INTO memberships (user_id, settings, notes, created_at, updated_at)
           VALUES (?1, json_patch(?2, ?3), coalesce(?4, ''), ?5, ?5)
           ON CONFLICT (user_id) DO UPDATE SET
             settings = json_patch(json_patch(?2, memberships.settings), ?3),
             notes = coalesce(?4, memberships.notes),
             updated_at = ?5`,
        )
        .bind(this.userId, defaults, JSON.stringify(patch), update.notes ?? null, at),
      // The change row says what the row holds once this change is in it, read in the same batch.
      changeRowRead(this.db, this.userId, "membership", this.userId, {
        sql: `SELECT json_object('settings', json(settings), 'notes', notes, 'updatedAt', updated_at)
                AS fields
              FROM memberships WHERE user_id = ?`,
        bind: [this.userId],
      }),
    ];
  }

  async interests(): Promise<Interest[]> {
    const { results } = await this.db
      .prepare(`SELECT ${INTEREST_COLUMNS} FROM interests WHERE user_id = ?`)
      .bind(this.userId)
      .all<InterestRow>();
    return results
      .map(toInterest)
      .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.key.localeCompare(b.key));
  }

  /** The lines that weigh most either way, as `interests` orders them, for a run's prompt. */
  async strongest(limit: number): Promise<Interest[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${INTEREST_COLUMNS} FROM interests WHERE user_id = ?1 AND ${STRENGTH} >= 0.05
         ORDER BY ${STRENGTH} DESC, key LIMIT ?2`,
      )
      .bind(this.userId, limit)
      .all<InterestRow>();
    return results.map(toInterest);
  }

  async interest(kind: InterestKind, key: string): Promise<InterestRow | null> {
    return this.db
      .prepare(
        `SELECT ${INTEREST_COLUMNS} FROM interests WHERE user_id = ? AND kind = ? AND key = ? COLLATE NOCASE`,
      )
      .bind(this.userId, kind, key)
      .first<InterestRow>();
  }

  /**
   * Statements that set columns of one profile line, creating it when missing, with its change row.
   * Returns the line's id and the values it had before (for undo).
   */
  async setInterestStatements(
    kind: InterestKind,
    key: string,
    values: Partial<Pick<InterestRow, "adjustment" | "correction">>,
    at: number,
  ): Promise<{
    id: string;
    created: boolean;
    before: Partial<InterestRow>;
    statements: D1PreparedStatement[];
  }> {
    const existing = await this.interest(kind, key);
    if (!existing) {
      const id = newId();
      const row = { adjustment: 0, correction: null, ...values };
      return {
        id,
        created: true,
        before: {},
        statements: [
          this.db
            .prepare(
              "INSERT INTO interests (id, user_id, kind, key, adjustment, correction, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .bind(id, this.userId, kind, key, row.adjustment, row.correction, at, at),
          changeRow(this.db, this.userId, "interest", id, {
            kind,
            key,
            learned: 0,
            evidence: 0,
            ...row,
            createdAt: at,
            updatedAt: at,
          }),
        ],
      };
    }
    const columns = Object.keys(values);
    const before = Object.fromEntries(
      columns.map((c) => [c, existing[c as keyof InterestRow]]),
    ) as Partial<InterestRow>;
    return {
      id: existing.id,
      created: false,
      before,
      statements: [
        this.db
          .prepare(
            `UPDATE interests SET ${columns.map((c) => `${c} = ?`).join(", ")}, updated_at = ? WHERE user_id = ? AND id = ?`,
          )
          .bind(...Object.values(values), at, this.userId, existing.id),
        changeRow(this.db, this.userId, "interest", existing.id, { ...values, updatedAt: at }),
      ],
    };
  }

  /** The owner corrects a line of the profile (or adds one); null clears the correction. */
  async correct(kind: InterestKind, key: string, correction: number | null): Promise<Interest> {
    const { id, statements } = await this.setInterestStatements(kind, key, { correction }, now());
    await this.db.batch(statements);
    const row = await this.db
      .prepare(`SELECT ${INTEREST_COLUMNS} FROM interests WHERE user_id = ? AND id = ?`)
      .bind(this.userId, id)
      .first<InterestRow>();
    return toInterest(row as InterestRow);
  }

  /**
   * Relearns the profile from behaviour events of the last 180 days: each event counts for the
   * Topics, author and site of the item it touched (an accepted or declined Acquisition for its
   * site). Weights are scaled per kind so the strongest is 1 or -1. Adjustments and corrections
   * are kept.
   */
  async relearn(at = now()): Promise<number> {
    const { results } = await this.db
      .prepare(
        `SELECT e.kind AS event, i.author, i.url AS site,
           (SELECT group_concat(t.name, char(31)) FROM item_topics it JOIN topics t ON t.id = it.topic_id
            WHERE it.item_id = i.id AND it.deleted_at IS NULL AND t.deleted_at IS NULL) AS topics
         FROM events e
         JOIN items i ON i.user_id = e.user_id AND i.id = CASE e.target_type WHEN 'item' THEN e.target_id
           ELSE (SELECT h.item_id FROM highlights h WHERE h.id = e.target_id) END
         WHERE e.user_id = ? AND e.target_type IN ('item', 'highlight') AND e.created_at >= ?
         UNION ALL
         SELECT e.kind, NULL, a.url, NULL FROM events e JOIN acquisitions a ON a.id = e.target_id AND a.user_id = e.user_id
         WHERE e.user_id = ? AND e.target_type = 'acquisition' AND e.created_at >= ?`,
      )
      .bind(this.userId, at - PROFILE_WINDOW_MS, this.userId, at - PROFILE_WINDOW_MS)
      .all<{ event: string; author: string | null; site: string | null; topics: string | null }>();
    const totals = new Map<string, { kind: InterestKind; key: string; sum: number; n: number }>();
    const add = (kind: InterestKind, key: string | null, weight: number) => {
      const k = key?.trim();
      if (!k) return;
      const id = `${kind}\u0000${k.toLowerCase()}`;
      const entry = totals.get(id) ?? { kind, key: k, sum: 0, n: 0 };
      entry.sum += weight;
      entry.n += 1;
      totals.set(id, entry);
    };
    for (const row of results) {
      const weight = EVENT_WEIGHTS[row.event];
      if (weight === undefined) continue;
      add("author", authorKey(row.author), weight);
      add("site", siteOf(row.site), weight);
      for (const topic of row.topics?.split("\u001f") ?? []) add("topic", topic, weight);
    }
    const scale: Record<InterestKind, number> = { topic: 0, author: 0, site: 0 };
    for (const t of totals.values()) scale[t.kind] = Math.max(scale[t.kind], Math.abs(t.sum));
    const existing = new Map(
      (
        await this.db
          .prepare(`SELECT ${INTEREST_COLUMNS} FROM interests WHERE user_id = ?`)
          .bind(this.userId)
          .all<InterestRow>()
      ).results.map((row) => [`${row.kind}\u0000${row.key.toLowerCase()}`, row]),
    );
    const statements: D1PreparedStatement[] = [];
    for (const [id, t] of totals) {
      const learned = Math.round((t.sum / (scale[t.kind] || 1)) * 1000) / 1000;
      const row = existing.get(id);
      if (row && row.learned === learned && row.evidence === t.n) continue;
      const rowId = row?.id ?? newId();
      statements.push(
        this.db
          .prepare(
            `INSERT INTO interests (id, user_id, kind, key, learned, evidence, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (user_id, kind, key COLLATE NOCASE) DO UPDATE SET learned = excluded.learned,
               evidence = excluded.evidence, updated_at = excluded.updated_at`,
          )
          .bind(rowId, this.userId, t.kind, t.key, learned, t.n, at, at),
        changeRow(this.db, this.userId, "interest", rowId, {
          ...(row
            ? {}
            : { kind: t.kind, key: t.key, adjustment: 0, correction: null, createdAt: at }),
          learned,
          evidence: t.n,
          updatedAt: at,
        }),
      );
    }
    // Lines no longer backed by events fade to zero; the owner's and the Librarian's words stay.
    for (const [id, row] of existing) {
      if (totals.has(id) || (row.learned === 0 && row.evidence === 0)) continue;
      statements.push(
        this.db
          .prepare(
            "UPDATE interests SET learned = 0, evidence = 0, updated_at = ? WHERE user_id = ? AND id = ?",
          )
          .bind(at, this.userId, row.id),
        changeRow(this.db, this.userId, "interest", row.id, {
          learned: 0,
          evidence: 0,
          updatedAt: at,
        }),
      );
    }
    if (statements.length) await this.db.batch(statements);
    return totals.size;
  }
}

/** The host of an address, without "www.", for the site part of the profile. */
export function siteOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "") || null;
  } catch {
    return url.includes(".") && !url.includes("/") ? url.replace(/^www\./, "") : null;
  }
}

/** A connector's account-level settings from Membership (empty when none). */
export async function connectorAccount(
  db: D1Database,
  userId: string,
  kind: string,
): Promise<Record<string, string>> {
  const row = await db
    .prepare("SELECT settings FROM memberships WHERE user_id = ?")
    .bind(userId)
    .first<{ settings: string }>();
  if (!row) return {};
  const settings = JSON.parse(row.settings) as {
    connectors?: Record<string, Record<string, string>>;
  };
  return settings.connectors?.[kind] ?? {};
}
