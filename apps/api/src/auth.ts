/**
 * Invite-only accounts with passkeys (docs/architecture.md, "Identity").
 *
 * Registration needs an unused, unexpired invite token. The relying party is the web app's host,
 * taken from WEB_ORIGIN, so a passkey made on the staging web app works only there. Sessions are
 * opaque random tokens in an HttpOnly cookie; only their SHA-256 is stored.
 */

import {
  ACCOUNT_NAME_MAX,
  InviteLinkRequest,
  PASSKEYS_BY_LINK,
  PASSKEYS_MAX,
  PasskeyVerifyRequest,
  RECOVERY_HOLD_DAYS,
  RecoverRequest,
  SignUpRequest,
} from "@library/schema";
import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { confirmEmail } from "./account-email";
import { noteSeen } from "./agent/idle";
import { endWhatWasOpened } from "./assistant-connections";
import { extensionMay, NOT_FOR_EXTENSION } from "./extension-routes";
import { NEW_MEMBER_ALLOWANCE_SQL } from "./fair-use";
import { finishGoogle, signInOffer, startGoogle } from "./google-sign-in";
import { CONFIRMED, memberLimits } from "./limits";
import { closedAccount, stay, tellWays } from "./members";
import { callerAddress, limitByAddress } from "./rate-limits";
import { sendRecovery } from "./recovery";
import { reviewSignIn } from "./review-sign-in";
import { callerOf, SIGN_UP_ALLOWANCE_SQL, sendSignUp, signUpRefused } from "./sign-up";
import { base64url, fromBase64url, newId, now, randomToken, sha256Hex } from "./util";

// `__Host-`: only this host can set it, never a sibling such as staging (decision 577).
export const SESSION_COOKIE = "__Host-session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** Where a member's library lives (decision 1005): this database, on its way, or their own store. */
export type StoreFlag = "shared" | "moving" | "own";

export type AppEnv = { Bindings: Env; Variables: { userId: string; store: StoreFlag } };

export function relyingParty(env: Pick<Env, "WEB_ORIGIN">) {
  const origin = new URL(env.WEB_ORIGIN);
  return { rpID: origin.hostname, origin: origin.origin };
}

// A link that names an account needs no name: the account keeps its own (decisions 578, 813).
const Name = z.string().trim().min(1).max(ACCOUNT_NAME_MAX);
const RegisterOptionsBody = z.object({ token: z.string().min(1).max(200), name: Name.optional() });
// The contract's bounded shape: anyone may post here, so the response's map is bounded (#252).
const VerifyBody = PasskeyVerifyRequest;
export const NO_NAME = "Type the name your account should have.";
export const NOT_VALID_INVITE = "This link no longer works. Ask for a new one.";
/** What a person who wants an account is told when there can be none just now. */
export const SIGN_UP_CLOSED =
  "New accounts are closed at the moment. You can ask for an invitation at inkandwit.app.";
export const SIGN_UP_FULL =
  "There is no room for more new accounts right now. Try again tomorrow, or ask for an invitation at inkandwit.app.";
const REGISTERED_ALREADY = "This passkey is registered already.";
/** What a link is told for an account that holds every passkey a link may add. */
export const NO_ROOM_FOR_A_PASSKEY =
  "This account holds as many passkeys as an account can. Sign in with one of them and remove one in Membership, under Ways to sign in.";
const CREDENTIAL =
  "INSERT INTO credentials (id, user_id, public_key, counter, transports, device_type, backed_up, created_at, held_until)";
/** The credential's id is its table's key: a second row with it is refused by the database. */
const registeredAlready = (error: unknown) =>
  /constraint failed: credentials\./i.test((error as Error).message);

/**
 * An invite opens nothing while the account that sent it is paused or leaving (decision 808): it
 * works again when that account is open again, and is deleted with the account.
 */
const SENDER_OPEN =
  "NOT EXISTS (SELECT 1 FROM users sender WHERE sender.id = invites.created_by AND sender.paused_at IS NOT NULL)";
/**
 * Nor does an invite open a second account for an address that has one: two members can invite
 * the same person, and the link that is opened second finds the account there. An address is an
 * account's once it was confirmed (decision 807): one an account only carries stops no invite.
 */
const ADDRESS_FREE = `NOT EXISTS (SELECT 1 FROM users known WHERE known.email = invites.email AND known.${CONFIRMED})`;

/**
 * A link asked for by e-mail never opens an admin's account (decision 813): none is made for
 * one, and one made for a member who became an admin since opens nothing either. A passkey link
 * the owner made through the repository (decision 578) is not such a link.
 */
const NOT_AN_ADMINS_WAY_BACK = "(invites.recovery = 0 OR u.admin = 0)";
/**
 * Nor one whose account has confirmed an address since: the link was sent to the address the
 * account had then, and a member most often moves to a new address because the old mailbox is
 * no longer theirs. (Confirming an address also deletes these links, `confirmEmail`: this is
 * the door's own check, whatever changed the address.)
 */
const SENT_TO_THE_ADDRESS_IT_HAS =
  "(invites.recovery = 0 OR u.email_verified_at <= invites.created_at)";

/** Looks up an invite that can still be used. */
export async function usableInvite(db: D1Database, token: string) {
  return db
    .prepare(
      `SELECT invites.id, invites.user_id, invites.signup, u.name FROM invites LEFT JOIN users u ON u.id = invites.user_id
       WHERE invites.token_hash = ? AND invites.used_at IS NULL AND invites.revoked_at IS NULL
         AND invites.expires_at > ? AND (invites.user_id IS NULL OR u.paused_at IS NULL)
         AND ${NOT_AN_ADMINS_WAY_BACK} AND ${SENT_TO_THE_ADDRESS_IT_HAS}
         AND ${SENDER_OPEN} AND ${ADDRESS_FREE}`,
    )
    .bind(await sha256Hex(token), now())
    .first<{ id: string; user_id: string | null; signup: number; name: string | null }>();
}

/**
 * Holds an invite for the account that is being made with it, or for the passkey a link adds:
 * the conditional update makes a second use of the same invite fail. Null when it can no longer
 * be used. Until the account, or the passkey, is written the invite is only held: the function
 * this returns gives it back, so that a way to sign in the database refuses does not spend the
 * invite (#264).
 */
export async function claimInvite(
  db: D1Database,
  inviteId: string,
  userId: string,
  at: number,
): Promise<(() => Promise<unknown>) | null> {
  const claim = await db
    .prepare(
      `UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ? AND ${SENDER_OPEN} AND ${ADDRESS_FREE}`,
    )
    .bind(at, userId, inviteId, at)
    .run();
  if (claim.meta.changes !== 1) return null;
  return () =>
    db
      .prepare(
        "UPDATE invites SET used_at = NULL, used_by = NULL WHERE id = ? AND used_at = ? AND used_by = ?",
      )
      .bind(inviteId, at, userId)
      .run();
}

/**
 * Where a new member's library starts (decision 1165): in a store of its own from the day an
 * admin's library lives in one, which is the day a move was seen through on production. Until
 * then in the shared database, like everyone's. The first account of an environment finds no
 * admin, and starts in the database.
 */
export const NEW_MEMBER_STORE_SQL = `CASE WHEN EXISTS
  (SELECT 1 FROM users a WHERE a.admin = 1 AND a.store = 'own') THEN 'own' ELSE 'shared' END`;

/**
 * True of an invite (`i`) whose link was only in a message to its address, so that whoever used it
 * reads that mailbox. A link of open sign-up is never anywhere else.
 */
const MAILED = "(i.sent_at IS NOT NULL OR i.signup = 1)";

/**
 * The statements that make an account from the invite it holds, for one batch: the account, its
 * first way to sign in (`way`: a passkey, or a Google identity), and the admin role for the first
 * account of an environment.
 */
export function newAccount(
  db: D1Database,
  account: { id: string; name: string; inviteId: string; invites: number },
  way: D1PreparedStatement,
  at: number,
): D1PreparedStatement[] {
  return [
    // An invite that was e-mailed shows that its address is the new member's: the link was only
    // in that message. So the address first leaves any account that only carried it, unconfirmed.
    db
      .prepare(
        `UPDATE users SET email = NULL, updated_at = ?2
       WHERE email_verified_at IS NULL
         AND email = (SELECT i.email FROM invites i WHERE i.id = ?1 AND ${MAILED})`,
      )
      .bind(account.inviteId, at),
    // The account takes the address its invite was made for, unless an account has confirmed it
    // as its own. The address is confirmed when the invite was e-mailed. It starts with the
    // allowance the admin set for new members (fair use, decision 840), read as it is written.
    // One that came by open sign-up has an allowance of its own and no invitations to give
    // (decision 1254).
    // Its library starts in a store of its own once an admin's lives in one (decision 1165).
    db
      .prepare(
        `INSERT INTO users (id, name, invite_id, email, email_verified_at, invites_granted,
           monthly_budget_micro_eur, store, created_at, updated_at)
       SELECT ?1, ?2, ?3, known.email, CASE WHEN known.mailed THEN ?4 END,
         CASE WHEN one.signup = 1 THEN 0 ELSE ?5 END,
         CASE WHEN one.signup = 1 THEN ${SIGN_UP_ALLOWANCE_SQL} ELSE ${NEW_MEMBER_ALLOWANCE_SQL} END, ${NEW_MEMBER_STORE_SQL}, ?4, ?4
       FROM (SELECT (SELECT signup FROM invites WHERE id = ?3) AS signup) one LEFT JOIN (
         SELECT i.email, ${MAILED} AS mailed FROM invites i
         WHERE i.id = ?3 AND i.email IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM users u WHERE u.email = i.email AND u.${CONFIRMED})
       ) known ON 1`,
      )
      .bind(account.id, account.name, account.inviteId, at, account.invites),
    way,
    // The first account of an environment is its admin, who invites everyone else (decision 241).
    db
      .prepare(
        "UPDATE users SET admin = 1 WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE admin = 1)",
      )
      .bind(account.id),
  ];
}

/** Takes a challenge out of the table: it answers one attempt, whether that succeeds or not. */
export async function takeChallenge(db: D1Database, id: string, purpose: "register" | "sign-in") {
  const row = await db
    .prepare(
      "DELETE FROM auth_challenges WHERE id = ? AND purpose = ? RETURNING challenge, invite_id, user_id, expires_at",
    )
    .bind(id, purpose)
    .first<{
      challenge: string;
      invite_id: string | null;
      user_id: string | null;
      expires_at: number;
    }>();
  return row && row.expires_at > now() ? row : null;
}

/**
 * Starts a web session after a passkey answered, or Google did. When the passkey checked who was
 * using it (a fingerprint, a face or a PIN: `verified`), the session records when
 * (`passkey_at`): the admin portal's sign-in asks for such a check less than five minutes old
 * (decisions 762 and 776), and a change of the account's e-mail address for one less than ten
 * (decision 807). A passkey that proved presence alone signs in, and leaves it empty. A session
 * that a round trip to Google began records that instead (`google_at`, decision 817). The session
 * this browser held before, if any, ends, so confirming with a passkey leaves one session, not
 * two. One that the reviewer's password began (`review-sign-in.ts`) records neither check.
 */
export async function startSession(
  c: Context<AppEnv>,
  userId: string,
  verified: boolean,
  by: "google" | "password" | { passkey: string },
) {
  const token = randomToken();
  const at = now();
  const held = getCookie(c, SESSION_COOKIE);
  const heldHash = held ? await sha256Hex(held) : null;
  if (heldHash) forgetSession(heldHash, "web");
  await c.env.DB.batch([
    // Expired sessions and challenges go when a new session starts, so neither table grows (#264).
    c.env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(at),
    c.env.DB.prepare("DELETE FROM auth_challenges WHERE expires_at < ?").bind(at),
    c.env.DB.prepare("DELETE FROM sign_in_flows WHERE expires_at < ?").bind(at),
    c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ? AND client = 'web'").bind(
      heldHash ?? "",
    ),
    c.env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, created_at, expires_at, passkey_at, google_at, credential_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      await sha256Hex(token),
      userId,
      at,
      at + SESSION_TTL_MS,
      typeof by === "object" && verified ? at : null,
      by === "google" ? at : null,
      typeof by === "object" ? by.passkey : null,
    ),
  ]);
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export const auth = new Hono<AppEnv>();

// A caller past the limit is refused before a challenge is made or a passkey checked (decision
// 811). Each sign-in and each registration is two calls, so the limits allow half as many.
auth.use("/register/*", limitByAddress("REGISTER_LIMIT"));
auth.use("/sign-in/*", limitByAddress("SIGN_IN_LIMIT"));
auth.use("/review/*", limitByAddress("SIGN_IN_LIMIT"));
auth.use("/email/confirm", limitByAddress("SIGN_IN_LIMIT"));
auth.use("/recover", limitByAddress("RECOVER_LIMIT"));
auth.use("/sign-up", limitByAddress("RECOVER_LIMIT"));
// What the sign-in card offers, and the start of a round trip to Google (decision 816). The
// return from Google counts itself, so that a caller past the limit lands on a page.
auth.use("/ways", limitByAddress("SIGN_IN_LIMIT"));
auth.use("/google/start", limitByAddress("SIGN_IN_LIMIT"));
auth.use("/sign-out", limitByAddress("DOOR_LIMIT"));
auth.get("/ways", signInOffer);
auth.post("/google/start", startGoogle);
auth.post("/review/sign-in", reviewSignIn);
auth.get("/google/callback", finishGoogle);

// What a link to `/register` is for, so the page asks for a name only when it makes an account.
auth.post("/register/link", async (c) => {
  const body = InviteLinkRequest.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request" }, 400);
  const invite = await usableInvite(c.env.DB, body.data.token);
  if (!invite) return c.json({ error: NOT_VALID_INVITE }, 403);
  return c.json({
    account: invite.user_id ? invite.name : null,
    ...(invite.signup === 1 ? { signUp: true } : {}),
  });
});

/**
 * "Lost your passkey?" (decision 813). The answer is the same for every address and is given
 * before the address is looked up: whether a link is sent, and the sending, come after it.
 */
auth.post("/recover", async (c) => {
  const body = RecoverRequest.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "That is not an e-mail address." }, 400);
  c.executionCtx.waitUntil(
    // Nothing of the address reaches the log, whatever went wrong.
    sendRecovery(c.env, body.data.email).catch(() => console.error("recovery link not made")),
  );
  return c.json({ ok: true }, 202);
});

/**
 * Open sign-up (decision 1254). Whether it is open, and has room, is the same for everyone and is
 * said; anything that depends on the address happens after the answer, as above.
 */
auth.post("/sign-up", async (c) => {
  const body = SignUpRequest.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "That is not an e-mail address." }, 400);
  const caller = await callerOf(callerAddress(c.req.raw));
  const refused = await signUpRefused(c.env.DB, caller);
  if (refused) return c.json({ error: refused === "closed" ? SIGN_UP_CLOSED : SIGN_UP_FULL }, 403);
  c.executionCtx.waitUntil(
    sendSignUp(c.env, body.data.email, caller).catch(() => console.error("sign-up link not made")),
  );
  return c.json({ ok: true }, 202);
});

auth.post("/register/options", async (c) => {
  const body = RegisterOptionsBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request" }, 400);
  const invite = await usableInvite(c.env.DB, body.data.token);
  if (!invite) return c.json({ error: NOT_VALID_INVITE }, 403);
  const { rpID } = relyingParty(c.env);
  // A passkey link names its account: the passkey is added to it, and the account keeps its name
  // (decision 578). Any other invite makes a new account.
  const userId = invite.user_id ?? newId();
  const name = invite.name ?? body.data.name;
  if (!name) return c.json({ error: NO_NAME }, 400);
  const options = await generateRegistrationOptions({
    rpName: "Ink & Wit",
    rpID,
    userName: name,
    userID: new Uint8Array(new TextEncoder().encode(userId)),
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
  });
  const challengeId = newId();
  await c.env.DB.prepare(
    "INSERT INTO auth_challenges (id, challenge, purpose, invite_id, user_id, expires_at) VALUES (?, ?, 'register', ?, ?, ?)",
  )
    .bind(challengeId, options.challenge, invite.id, userId, now() + CHALLENGE_TTL_MS)
    .run();
  return c.json({ challengeId, options, name });
});

auth.post("/register/verify", async (c) => {
  const body = VerifyBody.extend({ name: Name.optional() }).safeParse(
    await c.req.json().catch(() => null),
  );
  if (!body.success) return c.json({ error: "invalid request" }, 400);
  const challenge = await takeChallenge(c.env.DB, body.data.challengeId, "register");
  if (!challenge?.invite_id || !challenge.user_id)
    return c.json({ error: "challenge expired" }, 400);
  const { rpID, origin } = relyingParty(c.env);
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
    return c.json({ error: `passkey not accepted: ${(error as Error).message}` }, 400);
  }
  if (!verification.verified || !verification.registrationInfo)
    return c.json({ error: "passkey not accepted" }, 400);
  const { credential, credentialDeviceType, credentialBackedUp, userVerified } =
    verification.registrationInfo;
  const at = now();
  // Claim the invite first, and give it back if the account or its passkey cannot be written.
  const release = await claimInvite(c.env.DB, challenge.invite_id, challenge.user_id, at);
  if (!release) return c.json({ error: "This invite has already been used." }, 403);
  const passkey = [
    credential.id,
    challenge.user_id,
    base64url(credential.publicKey),
    credential.counter,
    JSON.stringify(credential.transports ?? []),
    credentialDeviceType,
    credentialBackedUp ? 1 : 0,
    at,
  ] as const;
  const existing = await c.env.DB.prepare(
    `SELECT u.name, u.paused_at,
            i.recovery, (i.recovery = 1 AND (u.admin = 1 OR u.email_verified_at IS NULL
                                 OR u.email_verified_at > i.created_at)) AS shut
     FROM invites i JOIN users u ON u.id = i.user_id WHERE i.id = ?`,
  )
    .bind(challenge.invite_id)
    .first<{ name: string; paused_at: number | null; recovery: number; shut: number }>();
  if (existing && (existing.paused_at !== null || existing.shut === 1)) {
    // The account a passkey link names was paused or removed after the link was opened, or a
    // link asked for by e-mail names an account that is an admin's now, or one that has
    // confirmed an address since the link was sent.
    await release();
    return c.json({ error: NOT_VALID_INVITE }, 403);
  }
  if (existing) {
    // A passkey link: one more passkey for the account it names. A link may add a few past what
    // a member adds in Membership, so that a full account still has a way back in, and no more:
    // the count is in the statement that adds one.
    let added: D1Result | undefined;
    const add = c.env.DB.prepare(
      `${CREDENTIAL} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM credentials WHERE user_id = ?) < ?`,
    ).bind(
      ...passkey,
      // Whoever reads the mailbox for a moment gets in, and cannot shut the member out.
      existing.recovery === 1 ? at + RECOVERY_HOLD_DAYS * 86_400_000 : null,
      challenge.user_id,
      PASSKEYS_MAX + PASSKEYS_BY_LINK,
    );
    // A device that was lost is signed out with it, or neither happens: its own passkey cannot be
    // removed for some days. Not when there was no room for the new one.
    const signOut = c.env.DB.prepare(
      `DELETE FROM sessions WHERE user_id = ?1
         AND EXISTS (SELECT 1 FROM credentials WHERE id = ?2 AND user_id = ?1)`,
    ).bind(challenge.user_id, credential.id);
    try {
      [added] = await c.env.DB.batch(
        existing.recovery === 1
          ? [
              add,
              signOut,
              // And what those devices opened elsewhere, its assistants among them (decision 1493).
              ...endWhatWasOpened(c.env.DB, challenge.user_id, at, {
                sql: "EXISTS (SELECT 1 FROM credentials WHERE id = ?2 AND user_id = ?1)",
                binds: [credential.id],
              }),
            ]
          : [add],
      );
    } catch (error) {
      await release();
      if (!registeredAlready(error)) throw error;
      return c.json({ error: REGISTERED_ALREADY }, 409);
    }
    if (added?.meta.changes !== 1) {
      // Refused, so the link is not spent: it works once the account has room.
      await release();
      return c.json({ error: NO_ROOM_FOR_A_PASSKEY }, 409);
    }
    // Another instance of the Worker may know such a session for `SESSION_CHECK_MS` more.
    if (existing.recovery === 1) forgetSessions();
    await startSession(c, challenge.user_id, userVerified, { passkey: credential.id });
    // The account's address hears of it, whoever held the link (decision 814).
    c.executionCtx.waitUntil(
      tellWays(
        c.env,
        challenge.user_id,
        existing.recovery === 1 ? "passkey added by recovery" : "passkey added by link",
      ),
    );
    return c.json({ id: challenge.user_id, name: existing.name });
  }
  const name = body.data.name;
  if (!name) {
    await release();
    return c.json({ error: NO_NAME }, 400);
  }
  const { newMemberInvites } = await memberLimits(c.env.DB);
  const made = await c.env.DB.batch(
    newAccount(
      c.env.DB,
      { id: challenge.user_id, name, inviteId: challenge.invite_id, invites: newMemberInvites },
      c.env.DB.prepare(`${CREDENTIAL} VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`).bind(...passkey),
      at,
    ),
  ).then(
    () => true,
    async (error) => {
      // Nothing of the batch was written: no account, and the invite is given back.
      await release();
      if (!registeredAlready(error)) throw error;
      return false;
    },
  );
  if (!made) return c.json({ error: REGISTERED_ALREADY }, 409);
  await startSession(c, challenge.user_id, userVerified, { passkey: credential.id });
  return c.json({ id: challenge.user_id, name });
});

/** What a passkey that proved presence alone is told when asked to check who is using it. */
export const NOT_VERIFIED =
  "This passkey did not check who you are. Use one that asks for your fingerprint, your face or a PIN.";

auth.post("/sign-in/options", async (c) => {
  const { rpID } = relyingParty(c.env);
  // The step before the admin portal asks the passkey to check who is using it (decision 776).
  const strict = c.req.query("verify") === "user";
  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: strict ? "required" : "preferred",
  });
  const challengeId = newId();
  const at = now();
  // Anyone may ask for sign-in options, so each request clears the expired challenges (#264).
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM auth_challenges WHERE expires_at < ?").bind(at),
    c.env.DB.prepare(
      "INSERT INTO auth_challenges (id, challenge, purpose, expires_at) VALUES (?, ?, 'sign-in', ?)",
    ).bind(challengeId, options.challenge, at + CHALLENGE_TTL_MS),
  ]);
  return c.json({ challengeId, options });
});

auth.post("/sign-in/verify", async (c) => {
  const body = VerifyBody.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request" }, 400);
  const challenge = await takeChallenge(c.env.DB, body.data.challengeId, "sign-in");
  if (!challenge) return c.json({ error: "challenge expired" }, 400);
  const response = body.data.response as unknown as AuthenticationResponseJSON;
  const stored = await c.env.DB.prepare(
    `SELECT c.id, c.user_id, c.public_key, c.counter, c.transports, u.name, u.paused_at
     FROM credentials c JOIN users u ON u.id = c.user_id WHERE c.id = ?`,
  )
    .bind(String(response.id))
    .first<{
      id: string;
      user_id: string;
      public_key: string;
      counter: number;
      transports: string | null;
      name: string;
      paused_at: number | null;
    }>();
  if (!stored) return c.json({ error: "This passkey is not registered." }, 401);
  const { rpID, origin } = relyingParty(c.env);
  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
      credential: {
        id: stored.id,
        publicKey: fromBase64url(stored.public_key),
        counter: stored.counter,
        transports: JSON.parse(stored.transports ?? "[]") as AuthenticatorTransport[],
      },
    });
  } catch (error) {
    return c.json({ error: `passkey not accepted: ${(error as Error).message}` }, 401);
  }
  if (!verification.verified) return c.json({ error: "passkey not accepted" }, 401);
  const { userVerified } = verification.authenticationInfo;
  // Asked to check who is using it, a passkey that only proved presence is refused, before
  // anything changes: the browser keeps the session it had.
  if (c.req.query("verify") === "user" && !userVerified)
    return c.json({ error: NOT_VERIFIED }, 401);
  await c.env.DB.prepare("UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?")
    .bind(verification.authenticationInfo.newCounter, now(), stored.id)
    .run();
  // A paused account stays shut, and only its passkey's holder is told why. One exception: a
  // member who deleted their own account takes that back by signing in with `keep=account`.
  if (stored.paused_at !== null) {
    const kept = c.req.query("keep") === "account" && (await stay(c.env.DB, stored.user_id));
    if (!kept) {
      const closed = await closedAccount(c.env, stored.user_id);
      return c.json({ error: closed.message }, closed.status);
    }
  }
  await startSession(c, stored.user_id, userVerified, { passkey: stored.id });
  return c.json({ id: stored.user_id, name: stored.name });
});

// The link in a confirmation mail leads to the web app, which posts its token here. No session
// is asked for: the link is often opened on another device than the one that asked.
auth.post("/email/confirm", async (c) => {
  const confirmed = await confirmEmail(c.env, await c.req.json().catch(() => null));
  if ("error" in confirmed) return c.json({ error: confirmed.error }, confirmed.status);
  return c.json(confirmed);
});

auth.post("/sign-out", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    const hash = await sha256Hex(token);
    forgetSession(hash, "web");
    await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
  return c.body(null, 204);
});

/**
 * How long this Worker instance trusts a session it has checked (decision 412). Every API call
 * checks its session before its own work; without this, that is one more database round trip on
 * each. A session signed out on another instance keeps working here for at most this long.
 */
export const SESSION_CHECK_MS = 30_000;
const SESSION_CHECKS_KEPT = 1000;
/** Valid sessions this instance checked, by the token's hash. Rights are never kept here. */
const knownSessions = new Map<string, { user: SessionUser; until: number }>();

/**
 * Who a session belongs to, and where their library lives. The flag is kept as long as the
 * session is, in this instance alone: so the mover waits `SESSION_CHECK_MS` after each change of
 * it before it goes on (docs/member-stores.md, "The store and its door, as built").
 */
export interface SessionUser {
  id: string;
  name: string;
  store: StoreFlag;
}

/** Who holds a session: the web app (the cookie), the Chrome extension or the iPhone app (tokens). */
export type SessionClient = "web" | "extension" | "app";

/** What the iPhone app's tokens begin with (decision 1102), so one look finds the session. */
export const APP_TOKEN = "app.";

/** Whose bearer token this is. */
export const sessionClient = (token: string): Exclude<SessionClient, "web"> =>
  token.startsWith(APP_TOKEN) ? "app" : "extension";

/**
 * The signed-in user a session token belongs to, or null. A session works only the way its
 * client sends it (decision 507): the extension's or the app's token is no cookie, and the cookie
 * no token.
 */
export async function sessionUser(
  db: D1Database,
  token: string | undefined,
  client: SessionClient = "web",
): Promise<SessionUser | null> {
  if (!token) return null;
  const hash = await sha256Hex(token);
  const at = now();
  const key = `${client}:${hash}`;
  const known = knownSessions.get(key);
  if (known && known.until > at) return known.user;
  knownSessions.delete(key);
  const row = await db
    .prepare(
      `SELECT u.id, u.name, u.store, u.seen_at, s.expires_at FROM sessions s
       JOIN users u ON u.id = s.user_id AND u.paused_at IS NULL
       WHERE s.token_hash = ? AND s.client = ? AND s.expires_at > ?`,
    )
    .bind(hash, client, at)
    .first<{
      id: string;
      name: string;
      store: StoreFlag;
      seen_at: number | null;
      expires_at: number;
    }>();
  if (!row) return null;
  // The Librarian's own runs wait while a member stays away (decision 990). A note that cannot
  // be written never refuses a session.
  await noteSeen(db, row.id, row.seen_at, at).catch(() => {});
  const user = { id: row.id, name: row.name, store: row.store };
  if (knownSessions.size >= SESSION_CHECKS_KEPT) knownSessions.clear();
  knownSessions.set(key, { user, until: Math.min(at + SESSION_CHECK_MS, row.expires_at) });
  return user;
}

/** The token of an `Authorization: Bearer` header. */
export function bearer(header: string | undefined): string | undefined {
  return header?.match(/^Bearer ((?:app\.)?[A-Za-z0-9_-]{20,})$/)?.[1];
}

/**
 * Forgets every session this instance checked: after an account is paused or reopened, so the
 * change holds here at once. Another instance trusts a session for at most `SESSION_CHECK_MS`.
 */
export function forgetSessions(): void {
  knownSessions.clear();
}

/** Forgets a session this instance checked, when it ends. */
export function forgetSession(hash: string, client: SessionClient): void {
  knownSessions.delete(`${client}:${hash}`);
}

/**
 * Rejects requests without a valid session; sets `userId` for the handlers that follow. The web
 * app's session is its cookie. The Chrome extension has no host permission, so the browser sends
 * it no cookie: it sends its own session as a bearer token (decision 507), as the iPhone app does
 * (decision 1102).
 */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  // Inside a member's store (decision 1005): the door checked the session and named the member,
  // and nothing but a store can put `MEMBER` into the environment.
  if (c.env.MEMBER !== undefined) {
    c.set("userId", c.env.MEMBER);
    c.set("store", "own");
    return next();
  }
  const token = bearer(c.req.header("Authorization"));
  const user = token
    ? await sessionUser(c.env.DB, token, sessionClient(token))
    : await sessionUser(c.env.DB, getCookie(c, SESSION_COOKIE));
  if (!user) return c.json({ error: "sign in first" }, 401);
  // Not 401: the extension would take that for the end of its session, and forget it.
  if (token && sessionClient(token) === "extension" && !extensionMay(c.req.method, c.req.path))
    return c.json({ error: NOT_FOR_EXTENSION }, 403);
  // The outbox names the account a change was made in (decision 526): a session that now belongs
  // to someone else is treated as no session, so the change waits for its own user.
  const expected = c.req.header(EXPECTED_USER);
  if (expected !== undefined && expected !== user.id)
    return c.json({ error: "signed in as someone else" }, 401);
  c.set("userId", user.id);
  c.set("store", user.store);
  await next();
};

/** The header with the account a request was made for (the web app's outbox). */
export const EXPECTED_USER = "Library-User";

/**
 * Origins allowed to change the library: the web app, and the Chrome extension (decision 114),
 * both as loaded unpacked and, where configured, as installed from the Chrome Web Store, whose
 * item has an ID of its own (decision 501).
 */
export function allowedOrigins(env: {
  WEB_ORIGIN: string;
  EXTENSION_ORIGINS: string;
  EXTENSION_STORE_ID?: string;
}): Set<string> {
  const extensions = env.EXTENSION_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  const storeId = env.EXTENSION_STORE_ID?.trim() ?? "";
  if (/^[a-p]{32}$/.test(storeId)) extensions.push(`chrome-extension://${storeId}`);
  return new Set([env.WEB_ORIGIN, ...extensions]);
}

/**
 * Browsers send Origin on cross-origin and state-changing requests. A request from any other site
 * is refused even if the browser attached the session cookie. The extension's requests carry its
 * own chrome-extension:// origin.
 */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const origin = c.req.header("Origin");
  if (
    c.req.method !== "GET" &&
    c.req.method !== "HEAD" &&
    origin &&
    !allowedOrigins(c.env).has(origin)
  )
    return c.json({ error: "origin not allowed" }, 403);
  await next();
};
