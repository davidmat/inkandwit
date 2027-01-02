/**
 * The ways to sign in to an account, as its member manages them in Membership (milestone 19,
 * criterion 9; docs/accounts.md, decisions 814, 816 and 817): the passkeys, one more of which
 * can be added, and the Google account that opens it, if one does. Any of them can be removed
 * while another way remains.
 *
 * A change is asked of the web app's own session, after a check of who is using it in the last
 * ten minutes, as for the e-mail address (decision 807): a session left open on a device must
 * not be able to add a way in of its own, which would outlast it. The check is the passkey's
 * while the account has a passkey, and a round trip to Google only for an account that signs in
 * with nothing else (`wayCheck`): so somebody who got into a member's Google account can read
 * the library, and cannot take the account over by removing its passkeys or moving its address.
 * A passkey made with a link by e-mail does not count while it is held (decision 1490): such an
 * account goes on confirming with Google until the hold is over.
 * A removal ends every other session of the account, in a browser or the extension, and what
 * those opened (`endWhatWasOpened`), because a way in is most often removed when a device is gone or an account elsewhere was taken. Each
 * change is told to the account's address.
 */
import {
  PASSKEYS_MAX,
  type Passkey,
  type PasskeyChallenge,
  PasskeyVerifyRequest,
  type SignInWays,
  WAYS_FRESH_MINUTES,
} from "@library/schema";
import {
  type AuthenticatorTransport,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { endWhatWasOpened } from "./assistant-connections";
import { CHALLENGE_TTL_MS, forgetSessions, relyingParty, takeChallenge } from "./auth";
import { googleSignIn } from "./google";
import { base64url, newId, now, sha256Hex } from "./util";

export const WAYS_FRESH_MS = WAYS_FRESH_MINUTES * 60_000;

/** What a change is answered when the check is older than that: 403 with one of these. */
export const PASSKEY_AGAIN = "Use your passkey again to change the ways you sign in.";
export const GOOGLE_AGAIN = "Continue with Google again to change the ways you sign in.";

type Refused = { error: string; status: 400 | 403 | 404 | 409 };

/** What a change to an account asks for first, and when the session that asks last gave it. */
export interface WayCheck {
  check: "passkey" | "google";
  at: number | null;
  /**
   * Until when the passkey this session began with changes nothing of who can get in, because it
   * was made with a link asked for by e-mail (decision 1084); null when it is not held.
   */
  heldUntil: number | null;
  /** The passkey this session began with; null for one that began with Google. */
  passkey: string | null;
}

/**
 * The check a change to this account asks for (decision 817): its passkey while it has one, and
 * Google only when Google is all it signs in with. A passkey that is held is not counted
 * (decision 1490). The session that began with it is still asked for it, and told until when it
 * is held. `token` is the web app's own session: any
 * other, or none, has given no check.
 */
export async function wayCheck(
  db: D1Database,
  userId: string,
  token: string | undefined,
): Promise<WayCheck> {
  const row = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM credentials
               WHERE user_id = ?1 AND (held_until IS NULL OR held_until <= ?3)) AS passkeys,
              (SELECT COUNT(*) FROM identities WHERE user_id = ?1) AS google,
              s.passkey_at, s.google_at, s.credential_id,
              (SELECT held_until FROM credentials
               WHERE id = s.credential_id AND user_id = ?1 AND held_until > ?3) AS held_until
       FROM (SELECT 1) one LEFT JOIN sessions s
         ON s.token_hash = ?2 AND s.user_id = ?1 AND s.client = 'web' AND s.expires_at > ?3`,
    )
    .bind(userId, token ? await sha256Hex(token) : "", now())
    .first<{
      passkeys: number;
      google: number;
      passkey_at: number | null;
      google_at: number | null;
      credential_id: string | null;
      held_until: number | null;
    }>();
  const held = (row?.held_until ?? null) !== null;
  const check = checkFor(row?.passkeys ?? 0, (row?.google ?? 0) > 0, held);
  return {
    check,
    at: (check === "passkey" ? row?.passkey_at : row?.google_at) ?? null,
    heldUntil: row?.held_until ?? null,
    passkey: row?.credential_id ?? null,
  };
}

/** `passkeys` counts those that are not held; `held` is whether this session began with one that is. */
const checkFor = (passkeys: number, google: boolean, held: boolean): WayCheck["check"] =>
  passkeys === 0 && google && !held ? "google" : "passkey";

/** Whether that check was given in the last `within` milliseconds. */
export const fresh = (checked: WayCheck, at: number, within = WAYS_FRESH_MS) =>
  checked.at !== null && at - checked.at <= within;

const again = (checked: WayCheck): Refused => ({
  error: checked.check === "passkey" ? PASSKEY_AGAIN : GOOGLE_AGAIN,
  status: 403,
});

/**
 * The refusal while the passkey is held. Not 403: asking for the passkey again changes nothing.
 * `what` ends the sentence's first half.
 */
export const heldBack = (until: number, what: string) => ({
  error: `You got back in with a link by e-mail, so this passkey ${what} until ${DAY.format(until)}. What you signed in with before still can.`,
  status: 409 as const,
});
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

type Row = {
  id: string;
  created_at: number;
  last_used_at: number | null;
  backed_up: number;
  held_until: number | null;
};
type GoogleRow = { label: string | null; created_at: number; last_used_at: number | null };

/**
 * `asking` is the check of the session that asks: which one it is told, and which passkey is
 * marked as the one in use, depends on how it began.
 */
export async function signInWays(
  env: Env,
  userId: string,
  asking: Pick<WayCheck, "heldUntil" | "passkey">,
): Promise<SignInWays> {
  const at = now();
  const [passkeys, google, account] = await env.DB.batch<Row | GoogleRow | { admin: number }>([
    env.DB.prepare(
      `SELECT id, created_at, last_used_at, backed_up, held_until FROM credentials
       WHERE user_id = ? ORDER BY created_at, id`,
    ).bind(userId),
    env.DB.prepare(
      "SELECT label, created_at, last_used_at FROM identities WHERE user_id = ? AND provider = 'google'",
    ).bind(userId),
    env.DB.prepare("SELECT admin FROM users WHERE id = ?").bind(userId),
  ]);
  const mine = (passkeys?.results ?? []) as Row[];
  const identity = (google?.results[0] ?? null) as GoogleRow | null;
  // An admin's account opens with a passkey only, so its page offers nothing else.
  const admin = (account?.results[0] as { admin: number } | undefined)?.admin === 1;
  return {
    passkeys: mine.map(
      (row): Passkey => ({
        id: row.id,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        synced: row.backed_up === 1,
        current: row.id === asking.passkey,
      }),
    ),
    google: identity && {
      label: identity.label,
      createdAt: identity.created_at,
      lastUsedAt: identity.last_used_at,
    },
    googleOffered: !admin && (await googleSignIn(env)) === "on",
    check: checkFor(
      mine.filter((row) => row.held_until === null || row.held_until <= at).length,
      identity !== null,
      asking.heldUntil !== null,
    ),
  };
}

/** The challenge for one more passkey. The passkeys the account has are not offered again. */
export async function newPasskeyOptions(
  env: Env,
  userId: string,
  checked: WayCheck,
): Promise<PasskeyChallenge | Refused> {
  const at = now();
  if (!fresh(checked, at)) return again(checked);
  const account = await env.DB.prepare("SELECT name FROM users WHERE id = ?")
    .bind(userId)
    .first<{ name: string }>();
  if (!account) return { error: "not found", status: 404 };
  const { results: held } = await env.DB.prepare(
    "SELECT id, transports FROM credentials WHERE user_id = ?",
  )
    .bind(userId)
    .all<{ id: string; transports: string | null }>();
  if (held.length >= PASSKEYS_MAX)
    return {
      error: `An account holds ${PASSKEYS_MAX} passkeys at most. Remove one first.`,
      status: 409,
    };
  const options = await generateRegistrationOptions({
    rpName: "Ink & Wit",
    rpID: relyingParty(env).rpID,
    userName: account.name,
    userID: new Uint8Array(new TextEncoder().encode(userId)),
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    excludeCredentials: held.map((credential) => ({
      id: credential.id,
      transports: JSON.parse(credential.transports ?? "[]") as AuthenticatorTransport[],
    })),
  });
  const challengeId = newId();
  // A challenge of the account's own, with no invite: the open registration route takes none
  // without an invite, and this one is taken only from the account it names.
  await env.DB.prepare(
    "INSERT INTO auth_challenges (id, challenge, purpose, invite_id, user_id, expires_at) VALUES (?, ?, 'register', NULL, ?, ?)",
  )
    .bind(challengeId, options.challenge, userId, at + CHALLENGE_TTL_MS)
    .run();
  return { challengeId, options: options as unknown as Record<string, unknown> };
}

/** Adds the passkey the browser made for that challenge. */
export async function addPasskey(
  env: Env,
  userId: string,
  checked: WayCheck,
  input: unknown,
): Promise<SignInWays | Refused> {
  const body = PasskeyVerifyRequest.safeParse(input);
  if (!body.success) return { error: "invalid request", status: 400 };
  const at = now();
  if (!fresh(checked, at)) return again(checked);
  const challenge = await takeChallenge(env.DB, body.data.challengeId, "register");
  if (!challenge || challenge.invite_id !== null || challenge.user_id !== userId)
    return { error: "challenge expired", status: 400 };
  const { rpID, origin } = relyingParty(env);
  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: body.data.response as unknown as RegistrationResponseJSON,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
    });
  } catch (error) {
    return { error: `passkey not accepted: ${(error as Error).message}`, status: 400 };
  }
  if (!verification.verified || !verification.registrationInfo)
    return { error: "passkey not accepted", status: 400 };
  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  try {
    // The most an account holds is counted in the statement that adds one.
    const added = await env.DB.prepare(
      `INSERT INTO credentials (id, user_id, public_key, counter, transports, device_type, backed_up, created_at, held_until)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM credentials WHERE user_id = ?) < ?`,
    )
      .bind(
        credential.id,
        userId,
        base64url(credential.publicKey),
        credential.counter,
        JSON.stringify(credential.transports ?? []),
        credentialDeviceType,
        credentialBackedUp ? 1 : 0,
        at,
        // One more made by a passkey that is held is held as long.
        checked.heldUntil,
        userId,
        PASSKEYS_MAX,
      )
      .run();
    if (added.meta.changes !== 1)
      return {
        error: `An account holds ${PASSKEYS_MAX} passkeys at most. Remove one first.`,
        status: 409,
      };
  } catch (error) {
    // The credential's id is the table's key: this passkey is registered already.
    if (!/UNIQUE|PRIMARY/i.test((error as Error).message)) throw error;
    return { error: "This passkey is registered already.", status: 409 };
  }
  return signInWays(env, userId, checked);
}

/**
 * Removes a passkey, never the last way in: the count is in the statement that removes it. Every
 * session of the account but the one that asks ends with it, and so does what those opened: its
 * assistants, and an admin's portal and bench. `keep` is that session's hash.
 */
export async function removePasskey(
  env: Env,
  userId: string,
  checked: WayCheck,
  id: string,
  keep: string,
): Promise<SignInWays | Refused> {
  const at = now();
  if (!fresh(checked, at)) return again(checked);
  if (checked.heldUntil !== null)
    return heldBack(checked.heldUntil, "cannot remove a way to sign in");
  const mine = () =>
    env.DB.prepare("SELECT 1 AS mine FROM credentials WHERE id = ? AND user_id = ?")
      .bind(id, userId)
      .first<{ mine: number }>();
  // Another member's passkey is not found, and nothing changes.
  if (!(await mine())) return { error: "not found", status: 404 };
  const [removed] = await env.DB.batch([
    // Another passkey, or the Google account that opens this account, is another way in.
    env.DB.prepare(
      `DELETE FROM credentials WHERE id = ?1 AND user_id = ?2
         AND (SELECT COUNT(*) FROM credentials WHERE user_id = ?2)
           + (SELECT COUNT(*) FROM identities WHERE user_id = ?2) > 1`,
    ).bind(id, userId),
    // The other sessions end only when the passkey went: it was this account's a moment ago.
    env.DB.prepare(
      `DELETE FROM sessions WHERE user_id = ?1 AND token_hash <> ?2
         AND NOT EXISTS (SELECT 1 FROM credentials WHERE id = ?3 AND user_id = ?1)`,
    ).bind(userId, keep, id),
    ...endWhatWasOpened(env.DB, userId, at, {
      sql: "NOT EXISTS (SELECT 1 FROM credentials WHERE id = ?2 AND user_id = ?1)",
      binds: [id],
    }),
  ]);
  if (removed?.meta.changes !== 1 && (await mine())) return { error: ONLY_WAY, status: 409 };
  // Sessions this Worker instance had checked are asked of the database again.
  forgetSessions();
  return signInWays(env, userId, checked);
}

const ONLY_WAY =
  "This is the only way to sign in to your account. Add another passkey before you remove it.";

/**
 * Removes the Google account that opens this account, never the last way in: that a passkey
 * remains is in the statement that removes it. As for a passkey, every other session ends, with
 * what they opened.
 */
export async function removeGoogle(
  env: Env,
  userId: string,
  checked: WayCheck,
  keep: string,
): Promise<SignInWays | Refused> {
  const at = now();
  if (!fresh(checked, at)) return again(checked);
  if (checked.heldUntil !== null)
    return heldBack(checked.heldUntil, "cannot remove a way to sign in");
  const mine = () =>
    env.DB.prepare("SELECT 1 AS mine FROM identities WHERE user_id = ? AND provider = 'google'")
      .bind(userId)
      .first<{ mine: number }>();
  if (!(await mine())) return { error: "not found", status: 404 };
  const [removed] = await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM identities WHERE user_id = ?1 AND provider = 'google'
         AND EXISTS (SELECT 1 FROM credentials WHERE user_id = ?1)`,
    ).bind(userId),
    // The other sessions end only when it went: it was this account's a moment ago.
    env.DB.prepare(
      `DELETE FROM sessions WHERE user_id = ?1 AND token_hash <> ?2
         AND NOT EXISTS (SELECT 1 FROM identities WHERE user_id = ?1 AND provider = 'google')`,
    ).bind(userId, keep),
    ...endWhatWasOpened(env.DB, userId, at, {
      sql: "NOT EXISTS (SELECT 1 FROM identities WHERE user_id = ?1 AND provider = 'google')",
      binds: [],
    }),
  ]);
  if (removed?.meta.changes !== 1 && (await mine())) return { error: ONLY_WAY, status: 409 };
  forgetSessions();
  return signInWays(env, userId, checked);
}
