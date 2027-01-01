/**
 * Open sign-up (decision 1254; docs/accounts.md): a person with no invitation types an address in
 * the web app and is e-mailed a link that makes an account. The link is an invite (`invites`,
 * `signup = 1`) that nobody sent, so the page it opens, the passkey and Google work as they do
 * for an invitation. It is closed until an admin opens it in the portal.
 *
 * The owner pays for what members use, and here anybody can become one. So:
 * - an account made this way starts with an allowance of its own and no invitations to give
 *   (`newAccount` in `auth.ts` reads both as it writes the account);
 * - these accounts have a ceiling of their own, which counts those on their way out as well, so
 *   that nobody gets a fresh allowance by deleting an account, and never takes the place of
 *   somebody who was invited (`roomFor` leaves them out);
 * - so many messages go out in a day, and one address gets one an hour and three a day, whoever
 *   asks. A newer link never ends an older one. One connection asks for five a day at most, so
 *   that a script with made-up addresses cannot shut the door for everybody else.
 *
 * What the page is told depends on the settings and the counts, never on the address: the address
 * is looked up after the answer, as for a link back into an account (`recovery.ts`). One that has
 * an account is sent a notice in place of the link.
 */
import {
  ALLOWANCE_MAX_EUR,
  type PortalSignUp,
  SIGN_UP_DEFAULTS,
  SIGN_UP_MINUTES,
  SignUpSettings,
} from "@library/schema";
import { type Actor, auditRecord, settingsBefore } from "./admin-audit";
import { inviteLink } from "./invites";
import { CONFIRMED, SIGNED_UP } from "./limits";
import { haveAccountMail, sendMail, signUpMail } from "./mail";
import { newId, now, randomToken, sha256Hex } from "./util";

const SIGN_UP_MS = SIGN_UP_MINUTES * 60_000;
const DAY_MS = 86_400_000;
/** Messages one address is sent in a day, whoever asks. */
const A_DAY_FOR_ONE = 3;
/** Messages one connection can ask for in a day: a household or an office shares one. */
export const A_DAY_FROM_ONE = 5;

const KEYS: Record<keyof SignUpSettings, string> = {
  open: "sign_up_open",
  ceiling: "sign_up_ceiling",
  aDay: "sign_up_a_day",
  allowanceEur: "sign_up_allowance_eur",
};

/** The allowance such an account starts with, in the ledger's units, inside the statement that makes it. */
export const SIGN_UP_ALLOWANCE_SQL = `CAST(ROUND(COALESCE(
  (SELECT CAST(value AS REAL) FROM portal_settings WHERE key = '${KEYS.allowanceEur}'),
  ${SIGN_UP_DEFAULTS.allowanceEur}) * 1000000) AS INTEGER)`;

/** A limit as it is set now, inside the statement it holds. */
const limit = (name: "ceiling" | "aDay") => `COALESCE(
  (SELECT CAST(value AS INTEGER) FROM portal_settings WHERE key = '${KEYS[name]}'),
  ${SIGN_UP_DEFAULTS[name]})`;
const IS_OPEN = `EXISTS (SELECT 1 FROM portal_settings WHERE key = '${KEYS.open}' AND value = '1')`;

/**
 * The accounts made by sign-up, and the links of the last hour that have made none yet. One that
 * is held while its account is being written (`claimInvite`) counts too, or its place would be
 * given away in between.
 */
const TAKEN = `((SELECT COUNT(*) FROM users WHERE ${SIGNED_UP})
  + (SELECT COUNT(*) FROM invites l WHERE l.signup = 1 AND l.revoked_at IS NULL AND l.expires_at > ?
       AND NOT EXISTS (SELECT 1 FROM users made WHERE made.invite_id = l.id)))`;
/** The messages of the last 24 hours, used or not. */
const SENT = "(SELECT COUNT(*) FROM invites WHERE signup = 1 AND created_at > ?)";

/** The messages one connection asked for in the last 24 hours. */
const ASKED = "(SELECT COUNT(*) FROM invites WHERE signup = 1 AND caller = ? AND created_at > ?)";

/**
 * A connection as it is counted: four digits of a hash, which one in 65,536 share, so that it
 * tells requests of a day apart and no address can be read back from it. Of an IPv6 address the
 * first half, which is what one home is given. Null when the request names no address.
 */
export async function callerOf(address: string | null): Promise<string | null> {
  if (!address) return null;
  let whole = address;
  if (address.includes(":")) {
    const [head = "", tail] = address.toLowerCase().split("::");
    const left = head.split(":").filter(Boolean);
    const right = (tail ?? "").split(":").filter(Boolean);
    const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
    whole = [...left, ...Array<string>(gap).fill("0"), ...right]
      .slice(0, 4)
      .map((part) => part.replace(/^0+(?=.)/, ""))
      .join(":");
  }
  return (await sha256Hex(whole)).slice(0, 4);
}

export async function signUpSettings(db: D1Database): Promise<SignUpSettings> {
  const { results } = await db
    .prepare("SELECT key, value FROM portal_settings WHERE key IN (?, ?, ?, ?)")
    .bind(KEYS.open, KEYS.ceiling, KEYS.aDay, KEYS.allowanceEur)
    .all<{ key: string; value: string }>();
  const stored = new Map(results.map((row) => [row.key, row.value]));
  const number = (name: "ceiling" | "aDay" | "allowanceEur") =>
    Number(stored.get(KEYS[name]) ?? SIGN_UP_DEFAULTS[name]);
  const settings = SignUpSettings.safeParse({
    open: stored.get(KEYS.open) === "1",
    ceiling: number("ceiling"),
    aDay: number("aDay"),
    allowanceEur: number("allowanceEur"),
  });
  // What cannot be read keeps the door shut.
  return settings.success ? settings.data : SIGN_UP_DEFAULTS;
}

/** Why this caller can be sent no link now, for any address at all; null when one can. */
export async function signUpRefused(
  db: D1Database,
  caller: string | null = null,
  at = now(),
): Promise<"closed" | "full" | null> {
  const settings = await signUpSettings(db);
  if (!settings.open) return "closed";
  const row = await db
    .prepare(`SELECT ${TAKEN} AS taken, ${SENT} AS sent, ${ASKED} AS asked`)
    .bind(at, at - DAY_MS, caller, at - DAY_MS)
    .first<{ taken: number; sent: number; asked: number }>();
  return row &&
    row.taken < settings.ceiling &&
    row.sent < settings.aDay &&
    row.asked < A_DAY_FROM_ONE
    ? null
    : "full";
}

/** What became of a request, for tests; the caller of the API is never told. */
export type SignUp = "sent" | "has an account" | "not now" | "not sent";

/** Sends the link, or the notice to an address that has an account. Runs after the answer. */
export async function sendSignUp(
  env: Env,
  email: string,
  caller: string | null = null,
  at = now(),
): Promise<SignUp> {
  const id = newId();
  const token = randomToken();
  // The switch and every limit are in the statement that makes the link, so requests made at once
  // cannot pass one between them, and none passes a door that was just shut. An address that has an account takes a row too: it is counted alike, and
  // its link is one nobody is given.
  const made = await env.DB.prepare(
    `INSERT INTO invites (id, token_hash, note, email, created_at, expires_at, caller, signup)
     SELECT ?, ?, 'Sign-up', ?, ?, ?, ?, 1
     WHERE ${IS_OPEN} AND ${TAKEN} < ${limit("ceiling")} AND ${SENT} < ${limit("aDay")}
       AND ${ASKED} < ?
       AND NOT EXISTS (SELECT 1 FROM invites s WHERE s.signup = 1 AND s.email = ? AND s.created_at > ?)
       AND (SELECT COUNT(*) FROM invites s WHERE s.signup = 1 AND s.email = ? AND s.created_at > ?) < ?`,
  )
    .bind(
      id,
      await sha256Hex(token),
      email,
      at,
      at + SIGN_UP_MS,
      caller,
      at,
      at - DAY_MS,
      caller,
      at - DAY_MS,
      A_DAY_FROM_ONE,
      email,
      at - SIGN_UP_MS,
      email,
      at - DAY_MS,
      A_DAY_FOR_ONE,
    )
    .run();
  if (made.meta.changes !== 1) return "not now";
  const member = await env.DB.prepare(
    `SELECT 1 AS member FROM users WHERE email = ? AND ${CONFIRMED}`,
  )
    .bind(email)
    .first<{ member: number }>();
  const { sent } = await sendMail(
    env,
    member ? haveAccountMail(email) : signUpMail(email, inviteLink(env, token)),
  );
  if (!sent) {
    // Nothing left, so nothing waits in the mailbox: the address can ask again at once.
    await env.DB.prepare("DELETE FROM invites WHERE id = ? AND signup = 1 AND used_at IS NULL")
      .bind(id)
      .run();
    return "not sent";
  }
  return member ? "has an account" : "sent";
}

/**
 * Deletes the links nobody used a day after they were made, with their addresses. Part of the
 * cron step `removals`. A day's messages are counted over the last 24 hours, so nothing that is
 * still counted goes. A used one stays with its account, as an invitation does, without the
 * connection it was asked from.
 */
export async function forgetSignUps(db: D1Database, at = now()): Promise<number> {
  await db
    .prepare("UPDATE invites SET caller = NULL WHERE caller IS NOT NULL AND created_at <= ?")
    .bind(at - DAY_MS)
    .run();
  const gone = await db
    .prepare("DELETE FROM invites WHERE signup = 1 AND used_at IS NULL AND created_at <= ?")
    .bind(at - DAY_MS)
    .run();
  return gone.meta.changes ?? 0;
}

/** Sign-up as the portal shows it. */
export async function portalSignUp(db: D1Database, at = now()): Promise<PortalSignUp> {
  const [settings, row] = await Promise.all([
    signUpSettings(db),
    db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM users WHERE ${SIGNED_UP}) AS accounts, ${SENT} AS sent`,
      )
      .bind(at - DAY_MS)
      .first<{ accounts: number; sent: number }>(),
  ]);
  return { settings, accounts: row?.accounts ?? 0, sentToday: row?.sent ?? 0 };
}

/** Opens or closes sign-up and sets its limits, with the audit record in the same batch. */
export async function setSignUp(
  db: D1Database,
  actor: Actor,
  input: unknown,
): Promise<SignUpSettings | { error: string; status: 400 }> {
  const settings = SignUpSettings.safeParse(input);
  if (!settings.success)
    return {
      error: `The number of accounts is from 0 to 10,000, a day's messages from 0 to 1,000, and the allowance from 0 to ${ALLOWANCE_MAX_EUR} euros.`,
      status: 400,
    };
  const at = now();
  const names = Object.keys(KEYS) as (keyof SignUpSettings)[];
  await db.batch([
    auditRecord(
      db,
      actor,
      "sign-up.set",
      null,
      {
        beforeSql: settingsBefore(
          Object.fromEntries(
            names.map((name) => [name, { key: KEYS[name], unset: SIGN_UP_DEFAULTS[name] }]),
          ),
        ),
        after: settings.data,
      },
      at,
    ),
    ...names.map((name) =>
      db
        .prepare(
          `INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .bind(
          KEYS[name],
          name === "open" ? (settings.data.open ? "1" : "0") : String(settings.data[name]),
          at,
        ),
    ),
  ]);
  return settings.data;
}
