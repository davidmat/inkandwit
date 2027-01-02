/**
 * The accounts as the portal lists them, and one of them with all the portal knows of it (#751,
 * #752; docs/admin-portal.md). An account only: nothing here reads a library, and what a member
 * wrote to the admin is named by its id and its times.
 *
 * What is typed to find an account is a name or an address. It is used in the statement and
 * written nowhere: no log line, no audit record.
 */
import {
  MEMBER_FILTERS,
  MEMBER_SORTS,
  MEMBERS_PAGE,
  type MemberFilter,
  type MemberSort,
  type MembersFind,
  type PortalMember,
  type PortalMemberDetail,
  type PortalMembers,
} from "@library/schema";
import type { Problem } from "./admin";
import { auditEntries } from "./admin-audit";
import { PLACE_SQL } from "./admin-stores";
import { memberFigures } from "./fair-use";
import { stateOf } from "./members";
import { memberReports } from "./reports";
import { now } from "./util";

/** An account as the list shows it. `?1` is the time now. */
const MEMBER = `u.id, u.name, u.admin, u.created_at, u.paused_at, u.paused_by, u.removal_at,
  u.email, u.email_verified_at, u.invites_granted,
  (SELECT COUNT(*) FROM invites i WHERE i.created_by = u.id AND i.from_supply = 1
     AND i.user_id IS NULL AND i.revoked_at IS NULL
     AND (i.used_at IS NOT NULL OR i.expires_at > ?1)) AS invites_held,
  (SELECT COUNT(*) FROM credentials c WHERE c.user_id = u.id) AS passkeys,
  (SELECT COUNT(*) FROM identities g WHERE g.user_id = u.id AND g.provider = 'google') AS google,
  (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?1) AS last_sign_in`;

interface Row {
  id: string;
  name: string;
  admin: number;
  created_at: number;
  paused_at: number | null;
  paused_by: "admin" | "member" | null;
  removal_at: number | null;
  email: string | null;
  email_verified_at: number | null;
  invites_granted: number;
  invites_held: number;
  passkeys: number;
  google: number;
  last_sign_in: number | null;
}

const toMember = (row: Row): PortalMember => ({
  id: row.id,
  name: row.name,
  admin: row.admin === 1,
  state: stateOf(row),
  closedBy: row.paused_by,
  removalAt: row.removal_at,
  joinedAt: row.created_at,
  passkeys: row.passkeys,
  google: row.google > 0,
  lastSignInAt: row.last_sign_in,
  email: row.email,
  emailVerified: row.email_verified_at !== null,
  invitesLeft: Math.max(0, row.invites_granted - row.invites_held),
});

/** What makes an account one of a filter's, and the index that holds few others. `?1` is now. */
const FILTER: Record<MemberFilter, { where: string; index?: string }> = {
  everyone: { where: "1 = 1" },
  open: { where: "u.paused_at IS NULL" },
  paused: { where: "u.paused_at IS NOT NULL AND u.removal_at IS NULL", index: "users_paused" },
  leaving: { where: "u.removal_at IS NOT NULL", index: "users_removal" },
  unconfirmed: { where: "u.email_verified_at IS NULL", index: "users_unconfirmed" },
  "no-session": {
    where: "NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?1)",
  },
};

const SORT: Record<MemberSort, string> = {
  joined: "u.created_at, u.id",
  name: "u.name COLLATE NOCASE, u.id",
  "signed-in": "last_sign_in DESC, u.created_at, u.id",
};

/** After every text that begins with the one before it. */
const END = "\u{10FFFF}";

/**
 * The spellings a name is looked for under. The database takes A for a and no more, so a name
 * that begins with another letter is looked for as it was typed, in small letters, in large ones,
 * and with a large first letter.
 */
function spellings(text: string): string[] {
  const small = text.toLowerCase();
  const [first = "", ...rest] = small;
  return [...new Set([text, small, text.toUpperCase(), first.toUpperCase() + rest.join("")])];
}

/**
 * A page of the accounts that `find` asks for. The accounts a text finds are read from the
 * indexes on a name and on an address, so finding one does not read the others.
 */
export async function listMembers(
  db: D1Database,
  from = 0,
  find: MembersFind = {},
  at = now(),
  size = MEMBERS_PAGE,
): Promise<PortalMembers> {
  const skip = Number.isSafeInteger(from) && from > 0 ? from : 0;
  const state = MEMBER_FILTERS.find((known) => known === find.state) ?? "everyone";
  const sort = MEMBER_SORTS.find((known) => known === find.sort) ?? "joined";
  const text = typeof find.text === "string" ? find.text.trim().slice(0, 254) : "";
  const binds: (string | number)[] = [at];
  const bind = (value: string | number) => `?${binds.push(value)}`;
  const { where, index } = FILTER[state];
  let accounts = `users u${index ? ` INDEXED BY ${index}` : ""}`;
  if (text) {
    const names = spellings(text).map(
      (name) => `SELECT id FROM users INDEXED BY users_name
        WHERE name COLLATE NOCASE >= ${bind(name)} AND name COLLATE NOCASE < ${bind(name + END)}`,
    );
    const address = text.toLowerCase();
    const addresses = `SELECT id FROM users INDEXED BY users_email_any
      WHERE email IS NOT NULL AND email >= ${bind(address)} AND email < ${bind(address + END)}`;
    accounts = `(${[...names, addresses].join(" UNION ")}) f CROSS JOIN users u ON u.id = f.id`;
  }
  const counted = [...binds];
  const [total, everyone, page] = await Promise.all([
    db
      .prepare(`SELECT COUNT(*) AS n FROM ${accounts} WHERE ${where} AND ?1 > 0`)
      .bind(...counted)
      .first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>(),
    db
      .prepare(
        `SELECT ${MEMBER} FROM ${accounts} WHERE ${where}
         ORDER BY ${SORT[sort]} LIMIT ${bind(size)} OFFSET ${bind(skip)}`,
      )
      .bind(...binds)
      .all<Row>(),
  ]);
  return {
    total: total?.n ?? 0,
    everyone: everyone?.n ?? 0,
    from: skip,
    members: page.results.map(toMember),
  };
}

/** How many of the log's lines an account's page shows; the log itself has the rest. */
const LINES = 20;

/** One account with all the portal knows of it: what its other pages show, in one place. */
export async function memberDetail(
  env: Env,
  id: string,
  at = now(),
): Promise<PortalMemberDetail | Problem> {
  const db = env.DB;
  const [row, figures] = await Promise.all([
    db
      .prepare(
        `SELECT ${MEMBER}, ${PLACE_SQL} AS place, m.asked_at, v.signup, by.id AS by_id, by.name AS by_name
         FROM users u LEFT JOIN invites v ON v.id = u.invite_id LEFT JOIN users by ON by.id = v.created_by
           LEFT JOIN store_moves m ON m.user_id = u.id AND m.ended_at IS NULL
         WHERE u.id = ?2`,
      )
      .bind(at, id)
      .first<
        Row & {
          place: PortalMemberDetail["library"]["place"];
          asked_at: number | null;
          signup: number | null;
          by_id: string | null;
          by_name: string | null;
        }
      >(),
    memberFigures(db, id, at),
  ]);
  if (!row || !figures) return { error: "There is no such account.", status: 404 };
  const [reports, asked, audit] = await Promise.all([
    memberReports(env, id, at),
    db
      .prepare(
        `SELECT id, kind, created_at, due_at FROM data_requests
         WHERE user_id = ? AND answered_at IS NULL ORDER BY due_at, id`,
      )
      .bind(id)
      .all<{
        id: string;
        kind: PortalMemberDetail["dataRequests"][number]["kind"];
        created_at: number;
        due_at: number;
      }>(),
    auditEntries(db, { subject: id }, LINES),
  ]);
  return {
    member: toMember(row),
    came:
      row.signup === 1
        ? { by: "sign-up" }
        : {
            by: "invite",
            from: row.by_id === null ? null : { id: row.by_id, name: row.by_name ?? "" },
          },
    monthStart: figures.monthStart,
    fairUse: figures.fairUse,
    invitesHeld: row.invites_held,
    library: { place: row.place, moveAskedAt: row.asked_at },
    reports,
    dataRequests: asked.results.map((request) => ({
      id: request.id,
      kind: request.kind,
      createdAt: request.created_at,
      dueAt: request.due_at,
      overdue: request.due_at <= at,
    })),
    audit,
  };
}
