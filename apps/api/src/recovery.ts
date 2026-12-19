/**
 * Getting back into an account whose passkeys are all lost (milestone 19, criterion 10;
 * docs/accounts.md, decision 813). Anyone may type an address into the web app's "Lost your
 * passkey?" page. When it is the confirmed address of an open account, a link is e-mailed to it
 * that adds one passkey to that account: a passkey link (decision 578), good once and for one
 * hour. The page is told the same whatever the address is.
 *
 * What keeps it from harm:
 * - The answer is given before the address is looked up, and the rest happens after it, so
 *   neither what the answer says nor how long it takes tells whether an address is a member's.
 * - A connection may ask a few times a minute, and one account is sent a few links a day, whoever
 *   asks: both keep the app from filling a member's mailbox.
 * - No link is sent for a paused or leaving account (a door that stays shut, decision 801), nor
 *   for the admin's: that account opens the admin portal, and its way back stays the passkey
 *   link the owner makes through the repository (decision 578), not a mailbox.
 * - A new link ends the recovery links sent before it, once its message has left.
 *
 * A link's row is deleted a day after it was made, used or not (`forgetRecoveryLinks`): it works
 * for an hour and is counted for a day, and after that it is of no use to anyone.
 */
import { RECOVERY_LINKS_A_DAY, RECOVERY_MINUTES } from "@library/schema";
import { inviteLink } from "./invites";
import { CONFIRMED } from "./limits";
import { recoveryMail, sendMail } from "./mail";
import { newId, now, randomToken, sha256Hex } from "./util";

export const RECOVERY_MS = RECOVERY_MINUTES * 60_000;
const DAY_MS = 86_400_000;

/** What became of a request, for tests and the log; the caller of the API is never told. */
export type Recovery = "sent" | "no account" | "too many" | "not sent";

/**
 * Sends a recovery link to `email` when it is the confirmed address of an open account that is
 * not the admin's. Never throws for a reason the caller could learn from.
 */
export async function sendRecovery(env: Env, email: string, at = now()): Promise<Recovery> {
  const account = await env.DB.prepare(
    `SELECT id FROM users WHERE email = ? AND ${CONFIRMED} AND paused_at IS NULL AND admin = 0`,
  )
    .bind(email)
    .first<{ id: string }>();
  if (!account) return "no account";
  const id = newId();
  const token = randomToken();
  // The day's count is in the statement that makes the link, as is the account still being open.
  const made = await env.DB.prepare(
    `INSERT INTO invites (id, token_hash, note, created_at, expires_at, user_id, recovery)
     SELECT ?, ?, 'Recovery link', ?, ?, u.id, 1 FROM users u
     WHERE u.id = ? AND u.paused_at IS NULL AND u.admin = 0
       AND (SELECT COUNT(*) FROM invites r
            WHERE r.user_id = u.id AND r.recovery = 1 AND r.created_at > ?) < ?`,
  )
    .bind(
      id,
      await sha256Hex(token),
      at,
      at + RECOVERY_MS,
      account.id,
      at - DAY_MS,
      RECOVERY_LINKS_A_DAY,
    )
    .run();
  if (made.meta.changes !== 1) return "too many";
  const { sent } = await sendMail(env, recoveryMail(email, inviteLink(env, token)));
  if (!sent) {
    // Nothing left, so nothing counts: the link is gone, and one sent earlier still works.
    await env.DB.prepare("DELETE FROM invites WHERE id = ? AND user_id = ? AND used_at IS NULL")
      .bind(id, account.id)
      .run();
    return "not sent";
  }
  // Only now do earlier recovery links stop working: the new one is on its way.
  await env.DB.prepare(
    `UPDATE invites SET revoked_at = ?
     WHERE user_id = ? AND recovery = 1 AND used_at IS NULL AND revoked_at IS NULL AND id <> ?`,
  )
    .bind(at, account.id, id)
    .run();
  return "sent";
}

/**
 * Deletes the recovery links made more than a day ago, used or not. Part of the cron step
 * `removals`. The day's count in `sendRecovery` reads only younger ones, so nothing it counts is
 * deleted.
 */
export async function forgetRecoveryLinks(db: D1Database, at = now()): Promise<number> {
  const gone = await db
    .prepare("DELETE FROM invites WHERE recovery = 1 AND created_at <= ?")
    .bind(at - DAY_MS)
    .run();
  return gone.meta.changes ?? 0;
}
