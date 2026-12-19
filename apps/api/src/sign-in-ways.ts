/**
 * The ways to sign in to an account, as its member manages them in Membership (milestone 19,
 * criterion 9; docs/accounts.md, decision 814): the passkeys, one more of which can be added and
 * any of which can be removed while another way remains.
 *
 * Both changes are asked of the web app's own session, after a passkey checked who was using it
 * in the last ten minutes, as for the e-mail address (decision 807): a session left open on a
 * device must not be able to add a passkey of its own, which would outlast it. A removal ends
 * every other session of the account, in a browser or the extension, because a passkey is most
 * often removed when a device is gone. Each change is told to the account's address.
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
import { CHALLENGE_TTL_MS, forgetSessions, relyingParty, takeChallenge } from "./auth";
import { base64url, newId, now } from "./util";

export const WAYS_FRESH_MS = WAYS_FRESH_MINUTES * 60_000;

/** What a change is answered when the passkey's check is older than that: 403 with this. */
export const PASSKEY_AGAIN = "Use your passkey again to change the ways you sign in.";

type Refused = { error: string; status: 400 | 403 | 404 | 409 };

const fresh = (passkeyChecked: number | null, at: number) =>
  passkeyChecked !== null && at - passkeyChecked <= WAYS_FRESH_MS;

type Row = {
  id: string;
  created_at: number;
  last_used_at: number | null;
  backed_up: number;
};

export async function signInWays(db: D1Database, userId: string): Promise<SignInWays> {
  const { results } = await db
    .prepare(
      `SELECT id, created_at, last_used_at, backed_up FROM credentials
       WHERE user_id = ? ORDER BY created_at, id`,
    )
    .bind(userId)
    .all<Row>();
  return {
    passkeys: results.map(
      (row): Passkey => ({
        id: row.id,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        synced: row.backed_up === 1,
      }),
    ),
  };
}

/** The challenge for one more passkey. The passkeys the account has are not offered again. */
export async function newPasskeyOptions(
  env: Env,
  userId: string,
  passkeyChecked: number | null,
): Promise<PasskeyChallenge | Refused> {
  const at = now();
  if (!fresh(passkeyChecked, at)) return { error: PASSKEY_AGAIN, status: 403 };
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
  passkeyChecked: number | null,
  input: unknown,
): Promise<SignInWays | Refused> {
  const body = PasskeyVerifyRequest.safeParse(input);
  if (!body.success) return { error: "invalid request", status: 400 };
  const at = now();
  if (!fresh(passkeyChecked, at)) return { error: PASSKEY_AGAIN, status: 403 };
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
      `INSERT INTO credentials (id, user_id, public_key, counter, transports, device_type, backed_up, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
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
  return signInWays(env.DB, userId);
}

/**
 * Removes a passkey, never the last way in: the count is in the statement that removes it. Every
 * session of the account but the one that asks ends with it. `keep` is that session's hash.
 */
export async function removePasskey(
  env: Env,
  userId: string,
  passkeyChecked: number | null,
  id: string,
  keep: string,
): Promise<SignInWays | Refused> {
  const at = now();
  if (!fresh(passkeyChecked, at)) return { error: PASSKEY_AGAIN, status: 403 };
  const mine = () =>
    env.DB.prepare("SELECT 1 AS mine FROM credentials WHERE id = ? AND user_id = ?")
      .bind(id, userId)
      .first<{ mine: number }>();
  // Another member's passkey is not found, and nothing changes.
  if (!(await mine())) return { error: "not found", status: 404 };
  const [removed] = await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM credentials WHERE id = ?1 AND user_id = ?2
         AND (SELECT COUNT(*) FROM credentials WHERE user_id = ?2) > 1`,
    ).bind(id, userId),
    // The other sessions end only when the passkey went: it was this account's a moment ago.
    env.DB.prepare(
      `DELETE FROM sessions WHERE user_id = ?1 AND token_hash <> ?2
         AND NOT EXISTS (SELECT 1 FROM credentials WHERE id = ?3 AND user_id = ?1)`,
    ).bind(userId, keep, id),
  ]);
  if (removed?.meta.changes !== 1 && (await mine()))
    return {
      error:
        "This is the only way to sign in to your account. Add another passkey before you remove it.",
      status: 409,
    };
  // Sessions this Worker instance had checked are asked of the database again.
  forgetSessions();
  return signInWays(env.DB, userId);
}
