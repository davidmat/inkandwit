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
 * - A connection may ask a few times a minute, which keeps one caller from trying many addresses.
 * - One account is sent one link in the hour a link works for, whoever asks. Anybody who knows a
 *   member's address can ask in the member's place, so a rule that counted requests would let a
 *   stranger use them up, and a newer link that ended an older one would let a stranger end the
 *   link the member is about to open. With this rule neither can be done: a request that is
 *   turned down always means that a link sent within the hour is in the member's mailbox, and
 *   nothing a stranger asks for changes what that link does.
 * - No link is sent for a paused or leaving account (a door that stays shut, decision 801), nor
 *   for the admin's: that account opens the admin portal, and its way back stays the passkey
 *   link the owner makes through the repository (decision 578), not a mailbox.
 *
 * A link's row is deleted a day after it was made, used or not (`forgetRecoveryLinks`): it works
 * and is counted for an hour, and after a day it is of no use to anyone.
 */
import { RECOVERY_MINUTES } from "@library/schema";
import { inviteLink } from "./invites";
import { CONFIRMED } from "./limits";
import { recoveryMail, sendMail } from "./mail";
import { newId, now, randomToken, sha256Hex } from "./util";

export const RECOVERY_MS = RECOVERY_MINUTES * 60_000;
const DAY_MS = 86_400_000;

/** What became of a request, for tests and the log; the caller of the API is never told. */
export type Recovery = "sent" | "no account" | "one waits" | "not sent";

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
  // That no link of the last hour exists is in the statement that makes this one, as is the
  // account still being open: two requests at one moment make one link.
  const made = await env.DB.prepare(
    `INSERT INTO invites (id, token_hash, note, created_at, expires_at, user_id, recovery)
     SELECT ?, ?, 'Recovery link', ?, ?, u.id, 1 FROM users u
     WHERE u.id = ? AND u.paused_at IS NULL AND u.admin = 0
       AND NOT EXISTS (SELECT 1 FROM invites r
                       WHERE r.user_id = u.id AND r.recovery = 1 AND r.created_at > ?)`,
  )
    .bind(id, await sha256Hex(token), at, at + RECOVERY_MS, account.id, at - RECOVERY_MS)
    .run();
  if (made.meta.changes !== 1) return "one waits";
  const { sent } = await sendMail(env, recoveryMail(email, inviteLink(env, token)));
  if (!sent) {
    // Nothing left, so nothing waits in the mailbox: the link is gone, and the account can be
    // sent one at once.
    await env.DB.prepare("DELETE FROM invites WHERE id = ? AND user_id = ? AND used_at IS NULL")
      .bind(id, account.id)
      .run();
    return "not sent";
  }
  return "sent";
}

/**
 * Deletes the recovery links made more than a day ago, used or not. Part of the cron step
 * `removals`. `sendRecovery` reads only the links of the last hour, so nothing it reads is
 * deleted.
 */
export async function forgetRecoveryLinks(db: D1Database, at = now()): Promise<number> {
  const gone = await db
    .prepare("DELETE FROM invites WHERE recovery = 1 AND created_at <= ?")
    .bind(at - DAY_MS)
    .run();
  return gone.meta.changes ?? 0;
}
