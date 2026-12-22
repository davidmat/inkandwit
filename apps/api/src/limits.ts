/**
 * The limits on membership an admin sets in the portal (milestone 19, criterion 7; decision 808): the ceiling
 * on members and the invitations a new member starts with. They are rows of `portal_settings`
 * over the defaults in `@library/schema`, read from the database each time: they are asked for
 * only when an invitation or an account is made.
 */
import { MEMBER_LIMIT_DEFAULTS, MemberLimits } from "@library/schema";
import { type Actor, auditRecord, type Condition, settingsBefore } from "./admin-audit";
import { now } from "./util";

const KEYS = { memberCeiling: "member_ceiling", newMemberInvites: "new_member_invites" } as const;

export async function memberLimits(db: D1Database): Promise<MemberLimits> {
  const { results } = await db
    .prepare("SELECT key, value FROM portal_settings WHERE key IN (?, ?)")
    .bind(KEYS.memberCeiling, KEYS.newMemberInvites)
    .all<{ key: string; value: string }>();
  const stored = new Map(results.map((row) => [row.key, Number(row.value)]));
  const limits = MemberLimits.safeParse({
    memberCeiling: stored.get(KEYS.memberCeiling) ?? MEMBER_LIMIT_DEFAULTS.memberCeiling,
    newMemberInvites: stored.get(KEYS.newMemberInvites) ?? MEMBER_LIMIT_DEFAULTS.newMemberInvites,
  });
  return limits.success ? limits.data : MEMBER_LIMIT_DEFAULTS;
}

/** Sets both limits, with the audit record in the same batch. */
export async function setMemberLimits(
  db: D1Database,
  actor: Actor,
  input: unknown,
): Promise<MemberLimits | { error: string; status: 400 }> {
  const limits = MemberLimits.safeParse(input);
  if (!limits.success)
    return {
      error:
        "The ceiling is a whole number from 1 to 10,000, and a new member starts with 0 to 100 invitations.",
      status: 400,
    };
  const at = now();
  const set = (key: string, value: number) =>
    db
      .prepare(
        `INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .bind(key, String(value), at);
  await db.batch([
    auditRecord(
      db,
      actor,
      "limits.set",
      null,
      {
        beforeSql: settingsBefore({
          memberCeiling: { key: KEYS.memberCeiling, unset: MEMBER_LIMIT_DEFAULTS.memberCeiling },
          newMemberInvites: {
            key: KEYS.newMemberInvites,
            unset: MEMBER_LIMIT_DEFAULTS.newMemberInvites,
          },
        }),
        after: limits.data,
      },
      at,
    ),
    set(KEYS.memberCeiling, limits.data.memberCeiling),
    set(KEYS.newMemberInvites, limits.data.newMemberInvites),
  ]);
  return limits.data;
}

/** An invitation that can still be used. A passkey link (`user_id` set) is not an invitation. */
export const OPEN_INVITE = "user_id IS NULL AND used_at IS NULL AND revoked_at IS NULL";

/**
 * True while there is room for one more: members and open invitations together are under the
 * ceiling. Part of the statement that writes an invitation, so two at once cannot both pass.
 */
export const roomFor = (ceiling: number, at: number): Condition => ({
  sql: `(SELECT COUNT(*) FROM users WHERE removal_at IS NULL)
        + (SELECT COUNT(*) FROM invites WHERE ${OPEN_INVITE} AND expires_at > ?) < ?`,
  binds: [at, ceiling],
});

/**
 * An address is an account's once its member has shown that it is theirs (decision 807). One
 * that nobody confirmed, from an invite the admin passed on by hand, reserves nothing: whoever
 * confirms it takes it, and the account that only carried it is left without one.
 */
export const CONFIRMED = "email_verified_at IS NOT NULL";

/** True when no account has confirmed the address and no open invitation was made for it. */
export const unknownAddress = (email: string, at: number): Condition => ({
  sql: `NOT EXISTS (SELECT 1 FROM users WHERE email = ? AND ${CONFIRMED})
        AND NOT EXISTS (SELECT 1 FROM invites WHERE email = ? AND ${OPEN_INVITE} AND expires_at > ?)`,
  binds: [email, email, at],
});

/**
 * The statement that takes an address from every account that carries it unconfirmed, for the
 * batch in which another account confirms it. `when` is that batch's own condition.
 */
export const releaseUnconfirmed = (
  db: D1Database,
  email: string,
  but: string,
  at: number,
  when: Condition,
): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE users SET email = NULL, updated_at = ?
       WHERE email = ? AND email_verified_at IS NULL AND id <> ? AND (${when.sql})`,
    )
    .bind(at, email, but, ...when.binds);
