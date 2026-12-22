/**
 * The audit log of what admins do (decision 762; docs/admin-portal.md): one record per change,
 * with who made it, from which door, and the value before and after. Records are only ever added:
 * triggers on `admin_audit` refuse an update or a delete (migration 0046).
 *
 * A change and its record go to the database in one batch, so neither exists without the other:
 * `auditRecord` returns the statement for the caller's batch. Where the change is made only when
 * a condition holds (an invite not yet used, no run under way), the record is written `when` the
 * same condition holds, and goes first in the batch, before the change makes the condition false.
 * The value a change replaces is read by the record's own statement (`beforeSql`), ahead of the
 * change in the same batch, never by a statement of its own before it: of two changes made at
 * once, the second then names what the first one set (decision 1030).
 * What is not one write to this database (a paid search, re-embedding every library) is recorded
 * first, as asked for, so it never happens without a record.
 */
import {
  type AuditEntry,
  type AuditPage,
  type AuditVia,
  OUTSIDE_REASONS,
  OUTSIDE_STORES,
} from "@library/schema";
import { newId, now } from "./util";

/** The admin an action is recorded for, and the door it came through. */
export interface Actor {
  id: string;
  name: string;
  via: AuditVia;
}

/** The admin with this id, acting through this door. The name is the one stored now. */
export async function actorOf(db: D1Database, adminId: string, via: AuditVia): Promise<Actor> {
  const row = await db
    .prepare("SELECT name FROM users WHERE id = ?")
    .bind(adminId)
    .first<{ name: string }>();
  return { id: adminId, name: row?.name ?? "", via };
}

const json = (value: unknown) =>
  value === null || value === undefined ? null : JSON.stringify(value);

/** A condition, or a value, in SQL with its values, written with `?` for each. */
export interface Condition {
  sql: string;
  binds: (string | number | null)[];
}

/**
 * The statement that writes one record. Put it in the batch that makes the change. With `when`,
 * the record is written only if the condition holds as the statement runs. `beforeSql` reads the
 * value before the change, as JSON: the record then goes ahead of the change in the batch.
 */
export function auditRecord(
  db: D1Database,
  actor: Actor,
  action: string,
  subject: string | null,
  change: { before?: unknown; beforeSql?: Condition; after?: unknown } = {},
  at = now(),
  when?: Condition,
): D1PreparedStatement {
  const before = change.beforeSql ?? { sql: "?", binds: [json(change.before)] };
  return db
    .prepare(
      `INSERT INTO admin_audit (id, admin_id, admin_name, via, action, subject, before, after, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ${before.sql}, ?, ?${when ? ` WHERE ${when.sql}` : ""}`,
    )
    .bind(
      newId(),
      actor.id,
      actor.name,
      actor.via,
      action,
      subject,
      ...before.binds,
      json(change.after),
      at,
      ...(when?.binds ?? []),
    );
}

/**
 * What `portal_settings` holds for a record's `before`, as one JSON object: for each name the row
 * it is stored under and what counts while there is none. A switch is stored as "1" or "0", a
 * number as its digits; what is no number from zero up counts as not stored, as it does for the
 * code that uses it.
 */
export function settingsBefore(
  fields: Record<string, { key: string; unset: boolean | number }>,
): Condition {
  const parts: string[] = [];
  const binds: Condition["binds"] = [];
  for (const [name, { key, unset }] of Object.entries(fields)) {
    if (typeof unset === "boolean") {
      // A switch is what it is while unset, unless its row says the other.
      parts.push(
        "?, json(CASE (SELECT value FROM portal_settings WHERE key = ?) WHEN ? THEN ? ELSE ? END)",
      );
      binds.push(name, key, unset ? "0" : "1", String(!unset), String(unset));
    } else {
      parts.push(
        `?, json(COALESCE((SELECT value FROM portal_settings WHERE key = ?
          AND CASE WHEN json_valid(value) THEN json_type(value) IN ('integer', 'real')
            AND CAST(value AS REAL) >= 0 END), ?))`,
      );
      binds.push(name, key, String(unset));
    }
  }
  return { sql: `json_object(${parts.join(", ")})`, binds };
}

type Row = {
  seq: number;
  id: string;
  admin_id: string;
  admin_name: string;
  via: AuditVia;
  action: string;
  subject: string | null;
  before: string | null;
  after: string | null;
  created_at: number;
};

function parsed(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const entry = (row: Row): AuditEntry => ({
  id: row.id,
  at: row.created_at,
  adminId: row.admin_id,
  adminName: row.admin_name,
  via: row.via,
  action: row.action,
  subject: row.subject,
  before: parsed(row.before),
  after: parsed(row.after),
});

export const AUDIT_PAGE = 50;

/**
 * The log, newest first, in the order records were written. `before` is a page's `next`: the
 * place of its last record.
 */
export async function auditPage(
  db: D1Database,
  before?: string,
  limit = AUDIT_PAGE,
): Promise<AuditPage> {
  const cursor = /^\d{1,15}$/.test(before ?? "") ? Number(before) : Number.MAX_SAFE_INTEGER;
  const { results } = await db
    .prepare(
      `SELECT seq, id, admin_id, admin_name, via, action, subject, before, after, created_at
       FROM admin_audit WHERE seq < ? ORDER BY seq DESC LIMIT ?`,
    )
    .bind(cursor, limit + 1)
    .all<Row>();
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  return {
    entries: page.map(entry),
    next: results.length > limit && last ? String(last.seq) : null,
  };
}

/**
 * Writes that a library's data was read outside the portal, with Cloudflare's own tools
 * (decisions 763 and 849). No code can see such a reading, so the record is made by the admin who
 * did it: the store as its subject, and one of the two reasons. Anything else is refused, so the
 * log takes no words a person typed (decision 800).
 */
export async function recordOutsideRead(
  db: D1Database,
  actor: Actor,
  reason: unknown,
  store: unknown,
): Promise<{ ok: true } | { error: string; status: 400 }> {
  if (
    !(OUTSIDE_REASONS as readonly unknown[]).includes(reason) ||
    !(OUTSIDE_STORES as readonly unknown[]).includes(store)
  )
    return { error: "Choose what was read and why.", status: 400 };
  await auditRecord(db, actor, "outside.read", store as string, { after: { reason } }).run();
  return { ok: true };
}
