/**
 * An account's e-mail address (milestone 19, criterion 6; decisions 764 and 807;
 * docs/accounts.md): one verified, unique address, which is a contact and never the account's
 * key. It comes from an invitation that was e-mailed to it, or from a confirmation link, and
 * changes only through a confirmation link: the account keeps the address it has until the link
 * sent to the new one is confirmed, and the old address is then told.
 *
 * Asking for a change needs the web app's own session, begun with the passkey in the last ten
 * minutes: the address is where a lost account is recovered, so a session left open on a device
 * does not move it.
 */
import {
  type AccountEmail,
  ChangeEmail,
  ConfirmEmail,
  EMAIL_CHANGE_FRESH_MINUTES,
  EMAIL_CONFIRM_HOURS,
  EMAIL_LINKS_A_DAY,
  type EmailConfirmed,
} from "@library/schema";
import type { Condition } from "./admin-audit";
import { CONFIRMED, releaseUnconfirmed } from "./limits";
import { addressChangedMail, addressInUseMail, confirmAddressMail, sendMail } from "./mail";
import { fresh, heldBack, type WayCheck } from "./sign-in-ways";
import { newId, now, randomToken, sha256Hex } from "./util";

export const EMAIL_CONFIRM_MS = EMAIL_CONFIRM_HOURS * 3600_000;
export const EMAIL_CHANGE_FRESH_MS = EMAIL_CHANGE_FRESH_MINUTES * 60_000;

/** What `POST /membership/email` answers when the session is older than that: 403 with this. */
export const SIGN_IN_AGAIN = "Use your passkey again to change your e-mail address.";
export const GOOGLE_AGAIN = "Continue with Google again to change your e-mail address.";

const DAY_MS = 86_400_000;
const TOO_MANY =
  "You have asked for as many confirmation links as one day allows. Try again tomorrow.";

type Refused = { error: string; status: 400 | 403 | 409 | 429 | 503 };

export async function accountEmail(db: D1Database, userId: string): Promise<AccountEmail> {
  const at = now();
  const [account, pending] = await Promise.all([
    db
      .prepare("SELECT email, email_verified_at FROM users WHERE id = ?")
      .bind(userId)
      .first<{ email: string | null; email_verified_at: number | null }>(),
    db
      .prepare(
        `SELECT email FROM email_confirmations
         WHERE user_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(userId, at)
      .first<{ email: string }>(),
  ]);
  return {
    email: account?.email ?? null,
    verified: account?.email_verified_at != null,
    pending: pending?.email ?? null,
  };
}

/** The link that confirms an address. The token is in the fragment, as an invite's is. */
export const confirmLink = (env: Pick<Env, "WEB_ORIGIN">, token: string) =>
  new URL(`/confirm-email#token=${token}`, env.WEB_ORIGIN).toString();

/**
 * Sends a confirmation link to the address the member wants. `checked` is what a change to this
 * account asks for, and when the session that asks last gave it (`wayCheck`, decision 817): the
 * passkey that checked who was using it, or Google for an account that signs in with nothing
 * else. The address is a way back into the account, so a session that is merely open, or one
 * begun by a passkey that proved presence alone, does not change it. A link asked for earlier
 * stops working.
 */
export async function askEmailChange(
  env: Env,
  userId: string,
  checked: WayCheck,
  input: unknown,
): Promise<AccountEmail | Refused> {
  const body = ChangeEmail.safeParse(input);
  if (!body.success) return { error: "That is not an e-mail address.", status: 400 };
  const { email } = body.data;
  const at = now();
  if (!fresh(checked, at, EMAIL_CHANGE_FRESH_MS))
    return { error: checked.check === "passkey" ? SIGN_IN_AGAIN : GOOGLE_AGAIN, status: 403 };
  if (checked.heldUntil !== null) return heldBack(checked.heldUntil, "cannot change the address");
  const current = await accountEmail(env.DB, userId);
  if (current.email === email && current.verified)
    return { error: "This is already your address.", status: 409 };
  // An address another account has is answered like any other, so that asking tells nobody who
  // is a member: a link is recorded and a message goes to the address. The message is a notice
  // to the account that has it, and the link recorded is one that nobody holds. An address is an
  // account's only once it was confirmed: one that an account merely carries reserves nothing.
  const taken = await env.DB.prepare(
    `SELECT 1 AS taken FROM users WHERE email = ? AND id <> ? AND ${CONFIRMED}`,
  )
    .bind(email, userId)
    .first<{ taken: number }>();
  const id = newId();
  const token = randomToken();
  // A day's links are kept for the day so that they can be counted: a member cannot have the app
  // write to address after address. The count is in the statement that makes the link.
  const [, made] = await env.DB.batch([
    env.DB.prepare("DELETE FROM email_confirmations WHERE created_at <= ?").bind(at - DAY_MS),
    env.DB.prepare(
      `INSERT INTO email_confirmations (id, user_id, email, token_hash, created_at, expires_at)
       SELECT ?, ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM email_confirmations WHERE user_id = ? AND created_at > ?) < ?`,
    ).bind(
      id,
      userId,
      email,
      await sha256Hex(token),
      at,
      at + EMAIL_CONFIRM_MS,
      userId,
      at - DAY_MS,
      EMAIL_LINKS_A_DAY,
    ),
  ]);
  if (made?.meta.changes !== 1) return { error: TOO_MANY, status: 429 };
  const { sent } = await sendMail(
    env,
    taken ? addressInUseMail(email) : confirmAddressMail(email, confirmLink(env, token)),
  );
  if (!sent) {
    // Nothing was sent, so nothing changed: a link asked for earlier still works.
    await env.DB.prepare("DELETE FROM email_confirmations WHERE id = ? AND user_id = ?")
      .bind(id, userId)
      .run();
    return {
      error: "The confirmation link could not be sent just now. Try again later.",
      status: 503,
    };
  }
  // Only now do earlier links stop working: the new one is on its way.
  await env.DB.prepare(
    "UPDATE email_confirmations SET used_at = ? WHERE user_id = ? AND used_at IS NULL AND id <> ?",
  )
    .bind(at, userId, id)
    .run();
  return accountEmail(env.DB, userId);
}

const NOT_VALID =
  "This link is not valid any more. Ask for a new one in Membership, under E-mail address.";

/**
 * Puts the address of a confirmation link on its account. The link works once, for 24 hours. The
 * address and the link change in one batch, so a link that is refused is not used up: one opened
 * while the account is paused works when the account is open again. The address the account had
 * is told that it changed.
 */
export async function confirmEmail(env: Env, input: unknown): Promise<EmailConfirmed | Refused> {
  const body = ConfirmEmail.safeParse(input);
  if (!body.success) return { error: NOT_VALID, status: 400 };
  const at = now();
  const hash = await sha256Hex(body.data.token);
  const VALID = "token_hash = ? AND used_at IS NULL AND expires_at > ?";
  const link = await env.DB.prepare(
    `SELECT c.user_id, c.email, u.email AS had, u.email_verified_at AS had_verified, u.paused_at
     FROM email_confirmations c JOIN users u ON u.id = c.user_id
     WHERE c.token_hash = ? AND c.used_at IS NULL AND c.expires_at > ?`,
  )
    .bind(hash, at)
    .first<{
      user_id: string;
      email: string;
      had: string | null;
      had_verified: number | null;
      paused_at: number | null;
    }>();
  if (!link) return { error: NOT_VALID, status: 400 };
  if (link.paused_at !== null)
    return {
      error: "This account is closed just now, so its address cannot change.",
      status: 409,
    };
  // The link is still good and its account open: the condition of every statement below.
  const good: Condition = {
    sql: `EXISTS (SELECT 1 FROM email_confirmations c JOIN users mine ON mine.id = c.user_id
                  WHERE c.token_hash = ? AND c.used_at IS NULL AND c.expires_at > ?
                    AND c.user_id = ? AND mine.paused_at IS NULL)`,
    binds: [hash, at, link.user_id],
  };
  try {
    // First the address leaves any account that only carried it, never having confirmed it:
    // whoever opens the link has shown that the address is theirs. Then this account takes it,
    // only while the link is still good and the account open; then the link is spent. A refusal
    // by the unique index, which is over confirmed addresses, undoes all of it. With the address
    // go the links back into the account that were sent to the one it had (decision 813): the
    // old mailbox opens nothing from now on, and the new one can ask for a link at once.
    const [, , , spent] = await env.DB.batch([
      releaseUnconfirmed(env.DB, link.email, link.user_id, at, good),
      env.DB.prepare(
        `UPDATE users SET email = ?, email_verified_at = ?, updated_at = ?
         WHERE id = ? AND paused_at IS NULL
           AND EXISTS (SELECT 1 FROM email_confirmations WHERE ${VALID} AND user_id = users.id)`,
      ).bind(link.email, at, at, link.user_id, hash, at),
      env.DB.prepare(
        `DELETE FROM invites WHERE user_id = ? AND recovery = 1 AND used_at IS NULL AND ${good.sql}`,
      ).bind(link.user_id, ...good.binds),
      env.DB.prepare(
        `UPDATE email_confirmations SET used_at = ?
         WHERE ${VALID} AND user_id = ?
           AND EXISTS (SELECT 1 FROM users WHERE id = email_confirmations.user_id AND paused_at IS NULL)`,
      ).bind(at, hash, at, link.user_id),
    ]);
    if (spent?.meta.changes !== 1) return { error: NOT_VALID, status: 400 };
  } catch (error) {
    // The unique index: another account has confirmed this address since the link was sent.
    if (!/UNIQUE/i.test((error as Error).message)) throw error;
    return { error: "This address cannot be used for this account.", status: 409 };
  }
  if (link.had && link.had_verified !== null && link.had !== link.email)
    await sendMail(env, addressChangedMail(link.had, env.SITE_ORIGIN));
  return { email: link.email };
}

/** The verified address to write to about the account, or null. */
export async function contactOf(db: D1Database, userId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT email FROM users WHERE id = ? AND email_verified_at IS NOT NULL")
    .bind(userId)
    .first<{ email: string | null }>();
  return row?.email ?? null;
}
