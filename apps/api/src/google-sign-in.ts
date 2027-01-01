/**
 * Signing in with Google (milestone 19, criterion 9; docs/accounts.md, decisions 816 to 818).
 *
 * A round trip has two ends. The web app posts what it is for to `POST /auth/google/start`, is
 * answered the address at Google to send the browser to, and the browser comes back to
 * `GET /auth/google/callback`, which does the work and sends it on to the web app with what came
 * of it in `?google=`. A round trip is for one of four things:
 *
 * - `sign-in`: the account this Google account opens, if there is one. Google's id for the
 *   person is all that is matched (`identities.subject`); an address never is.
 * - `register`: a new account from an invite, with Google as its first way to sign in.
 * - `add`: a signed-in member ties a Google account to their own account.
 * - `check`: a member who signs in with Google alone shows again that they are there, before a
 *   change to the account (`wayCheck` in `sign-in-ways.ts`).
 *
 * What keeps a round trip from harm:
 * - It is one row of `sign_in_flows`, taken out of the table by whoever comes back with its
 *   `state`, once, within ten minutes.
 * - It is tied to the browser that began it by a cookie that only that browser holds, so a link
 *   to the callback made by somebody else finishes nothing (no sign-in into another's account).
 * - The code is exchanged with PKCE and the client secret, and the ID token must carry the
 *   round trip's nonce (`google.ts`).
 * - `add` and `check` belong to the session that began them, and finish only in it.
 * - A paused or leaving account is opened by nothing, as at every door (decision 801).
 * - An admin's account is opened by a passkey only, as no link by e-mail opens it (decision 813).
 *   The first account of an environment, its admin, cannot be made with Google either.
 */
import { type GoogleOutcome, type GooglePurpose, GoogleStart } from "@library/schema";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import {
  type AppEnv,
  claimInvite,
  NO_NAME,
  NOT_VALID_INVITE,
  newAccount,
  SESSION_COOKIE,
  sessionUser,
  startSession,
  usableInvite,
} from "./auth";
import {
  authorizationUrl,
  GoogleError,
  type GooglePerson,
  googleClient,
  googleSignIn,
  redeem,
} from "./google";
import { memberLimits } from "./limits";
import { closedState, stay, tellWays } from "./members";
import { callerAddress, tooMany, withinLimit } from "./rate-limits";
import { reviewOpen } from "./review-sign-in";
import { fresh, GOOGLE_AGAIN, heldBack, PASSKEY_AGAIN, wayCheck } from "./sign-in-ways";
import { signUpRefused } from "./sign-up";
import { newId, now, randomToken, sha256Hex } from "./util";

/** Ties a round trip to the browser that began it. `__Host-`: only this host can set it. */
export const GOOGLE_COOKIE = "__Host-google";
export const FLOW_MS = 10 * 60_000;
export const GOOGLE_OFF = "Signing in with Google is not available.";
export const NOT_AN_ADMINS_WAY = "An admin's account signs in with a passkey only.";

const redirectUri = (c: Context<AppEnv>) =>
  new URL("/auth/google/callback", new URL(c.req.url).origin).href;

/** `GET /auth/ways`: what the sign-in card offers beside a passkey. */
export async function signInOffer(c: Context<AppEnv>): Promise<Response> {
  const [google, password, refused] = await Promise.all([
    googleSignIn(c.env),
    reviewOpen(c.env.DB),
    // Open, and with room: an account is not offered to somebody who then cannot have one.
    signUpRefused(c.env.DB),
  ]);
  return c.json({ google: google === "on", password, signUp: refused === null });
}

interface Flow {
  purpose: GooglePurpose;
  nonce: string;
  verifier: string;
  binder_hash: string;
  invite_id: string | null;
  name: string | null;
  user_id: string | null;
  session_hash: string | null;
  continue_to: string | null;
  keep_account: number;
  expires_at: number;
}

/**
 * The first account of an environment becomes its admin (decision 241), and an admin's account
 * opens with a passkey only: so no account is made with Google before there is an admin. The
 * switch already sees to that, since only an admin turns Google on; this holds without it.
 */
const anAdmin = async (db: D1Database) =>
  (await db.prepare("SELECT 1 AS found FROM users WHERE admin = 1 LIMIT 1").first()) !== null;

/** `POST /auth/google/start`: begins a round trip, and answers where to send the browser. */
export async function startGoogle(c: Context<AppEnv>): Promise<Response> {
  const body = GoogleStart.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request" }, 400);
  const client = googleClient(c.env);
  if (!client || (await googleSignIn(c.env)) !== "on") return c.json({ error: GOOGLE_OFF }, 403);
  const { purpose } = body.data;
  const at = now();
  const flow: Pick<Flow, "invite_id" | "name" | "user_id" | "session_hash"> = {
    invite_id: null,
    name: null,
    user_id: null,
    session_hash: null,
  };
  if (purpose === "register") {
    // Making an account counts as one, whichever way it is made (decision 811).
    if (!(await withinLimit(c.env, "REGISTER_LIMIT", callerAddress(c.req.raw)))) return tooMany(c);
    if (!(await anAdmin(c.env.DB))) return c.json({ error: GOOGLE_OFF }, 403);
    const invite = body.data.token ? await usableInvite(c.env.DB, body.data.token) : null;
    // A link that names an account adds a passkey to it, and nothing else.
    if (!invite || invite.user_id) return c.json({ error: NOT_VALID_INVITE }, 403);
    if (!body.data.name) return c.json({ error: NO_NAME }, 400);
    flow.invite_id = invite.id;
    flow.name = body.data.name;
  }
  if (purpose === "add" || purpose === "check") {
    // The web app's own session, never the extension's.
    const token = getCookie(c, SESSION_COOKIE);
    const user = await sessionUser(c.env.DB, token);
    if (!user || !token) return c.json({ error: "sign in first" }, 401);
    const account = await c.env.DB.prepare(
      `SELECT u.admin, EXISTS (SELECT 1 FROM identities i
         WHERE i.user_id = u.id AND i.provider = 'google') AS held
       FROM users u WHERE u.id = ?`,
    )
      .bind(user.id)
      .first<{ admin: number; held: number }>();
    // An admin's account opens with a passkey and nothing else (decision 816).
    if (!account || account.admin === 1) return c.json({ error: NOT_AN_ADMINS_WAY }, 403);
    const held = account.held === 1;
    if (purpose === "add") {
      // As for a passkey: only after a check of who is using the session, a moment ago.
      const checked = await wayCheck(c.env.DB, user.id, token);
      if (!fresh(checked, at))
        return c.json({ error: checked.check === "passkey" ? PASSKEY_AGAIN : GOOGLE_AGAIN }, 403);
      // A Google account would outlast the passkey of a link by e-mail, which its member may
      // remove: one more passkey made meanwhile is held as long, and this could not be (1084).
      if (checked.heldUntil !== null) {
        const { error, status } = heldBack(checked.heldUntil, "cannot add a Google account");
        return c.json({ error }, status);
      }
      if (held)
        return c.json(
          { error: "A Google account already signs in to your account. Remove it first." },
          409,
        );
    } else if (!held) return c.json({ error: "No Google account signs in to your account." }, 409);
    flow.user_id = user.id;
    flow.session_hash = await sha256Hex(token);
  }
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  // One browser may have two round trips under way, in two tabs: they share its cookie.
  const kept = getCookie(c, GOOGLE_COOKIE);
  const binder = kept && /^[A-Za-z0-9_-]{43}$/.test(kept) ? kept : randomToken();
  let url: string;
  try {
    url = await authorizationUrl(client.id, redirectUri(c), { state, nonce, verifier });
  } catch (error) {
    console.error(`google sign-in: ${(error as Error).message}`);
    return c.json({ error: "Google could not be reached. Try again in a moment." }, 502);
  }
  await c.env.DB.batch([
    // Round trips that were given up go when a new one begins, so the table does not grow.
    c.env.DB.prepare("DELETE FROM sign_in_flows WHERE expires_at < ?").bind(at),
    c.env.DB.prepare(
      `INSERT INTO sign_in_flows (state_hash, binder_hash, purpose, nonce, verifier, invite_id, name,
         user_id, session_hash, continue_to, keep_account, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      await sha256Hex(state),
      await sha256Hex(binder),
      purpose,
      nonce,
      verifier,
      flow.invite_id,
      flow.name,
      flow.user_id,
      flow.session_hash,
      purpose === "sign-in" ? (body.data.continue ?? null) : null,
      purpose === "sign-in" && body.data.keepAccount ? 1 : 0,
      at + FLOW_MS,
    ),
  ]);
  setCookie(c, GOOGLE_COOKIE, binder, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: FLOW_MS / 1000,
  });
  return c.json({ url });
}

/**
 * Deletes the round trips whose 10 minutes have passed. Part of the cron step `removals`, so one
 * that was given up at Google is gone within the quarter of an hour, with the name that was typed
 * for a new account, also when nobody begins another.
 */
export async function forgetRoundTrips(db: D1Database, at = now()): Promise<number> {
  const gone = await db.prepare("DELETE FROM sign_in_flows WHERE expires_at < ?").bind(at).run();
  return gone.meta.changes ?? 0;
}

/**
 * Where in the web app a round trip ends, by what it was for. A change to an account ends in the
 * part of Membership that holds the ways to sign in, which the address names (decision 826): it
 * is where the page says what came of the round trip.
 */
const PLACE: Record<GooglePurpose, string> = {
  "sign-in": "/",
  register: "/",
  add: "/membership?section=account",
  check: "/membership?section=account",
};

/** Sends the browser back to the web app. What came of the round trip is one fixed word. */
function back(
  c: Context<AppEnv>,
  purpose: GooglePurpose,
  outcome: GoogleOutcome | null,
  more: Record<string, string> = {},
): Response {
  const url = new URL(PLACE[purpose], c.env.WEB_ORIGIN);
  if (outcome) url.searchParams.set("google", outcome);
  for (const [key, value] of Object.entries(more)) url.searchParams.set(key, value);
  // The address that came back from Google held a code: it is kept nowhere and sent nowhere.
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(url.href, 302);
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/**
 * The account this Google account opens, if one does. Never an admin's: no admin's account can
 * be given a Google account, and one that became an admin's afterwards is not opened by it.
 */
const accountOf = (db: D1Database, person: GooglePerson) =>
  db
    .prepare(
      `SELECT i.user_id, u.paused_at FROM identities i JOIN users u ON u.id = i.user_id
       WHERE i.provider = 'google' AND i.subject = ? AND u.admin = 0`,
    )
    .bind(person.subject)
    .first<{ user_id: string; paused_at: number | null }>();

/** Signs the browser in to the account a Google account opens, unless that account is shut. */
async function signIn(
  c: Context<AppEnv>,
  purpose: GooglePurpose,
  account: { user_id: string; paused_at: number | null },
  person: GooglePerson,
  flow: Pick<Flow, "keep_account" | "continue_to">,
  outcome: GoogleOutcome | null,
): Promise<Response> {
  // A paused account stays shut. One exception, as with a passkey: a member who deleted their
  // own account takes that back by signing in to keep it.
  if (account.paused_at !== null) {
    const kept = flow.keep_account === 1 && (await stay(c.env.DB, account.user_id));
    if (!kept) {
      const closed = await closedState(c.env.DB, account.user_id);
      return back(c, purpose, closed.how, "until" in closed ? { until: day(closed.until) } : {});
    }
  }
  const at = now();
  // The address Google shows may have changed since: the label follows it.
  await c.env.DB.prepare(
    `UPDATE identities SET last_used_at = ?1, label = COALESCE(?2, label)
     WHERE user_id = ?3 AND provider = 'google'`,
  )
    .bind(at, person.label, account.user_id)
    .run();
  await startSession(c, account.user_id, false, "google");
  return back(c, purpose, outcome, flow.continue_to ? { continue: flow.continue_to } : {});
}

/** `GET /auth/google/callback`: where Google sends the browser back to. */
export async function finishGoogle(c: Context<AppEnv>): Promise<Response> {
  // A caller past the limit is told so on a page, as any other round trip that came to nothing.
  if (!(await withinLimit(c.env, "SIGN_IN_LIMIT", callerAddress(c.req.raw))))
    return back(c, "sign-in", "failed");
  const state = c.req.query("state");
  if (!state || state.length > 200) return back(c, "sign-in", "failed");
  const at = now();
  // Taken out of the table: a round trip answers one return, whether it succeeds or not.
  const flow = await c.env.DB.prepare("DELETE FROM sign_in_flows WHERE state_hash = ? RETURNING *")
    .bind(await sha256Hex(state))
    .first<Flow>();
  if (!flow || flow.expires_at <= at) return back(c, "sign-in", "failed");
  const { purpose } = flow;
  // Only in the browser that began it.
  const binder = getCookie(c, GOOGLE_COOKIE);
  if (!binder || (await sha256Hex(binder)) !== flow.binder_hash) return back(c, purpose, "failed");
  // The person turned back at Google, or Google refused.
  const code = c.req.query("code");
  if (c.req.query("error") || !code || code.length > 2000) return back(c, purpose, "failed");
  const client = googleClient(c.env);
  if (!client || (await googleSignIn(c.env)) !== "on") return back(c, purpose, "off");
  let person: GooglePerson;
  try {
    person = await redeem(client, redirectUri(c), code, flow);
  } catch (error) {
    if (!(error instanceof GoogleError)) throw error;
    // Google's reason, for whoever reads the log. Nothing of the person is in it.
    console.error(`google sign-in: ${error.message}`);
    return back(c, purpose, "failed");
  }

  if (purpose === "sign-in") {
    const account = await accountOf(c.env.DB, person);
    if (!account) return back(c, purpose, "unknown");
    return signIn(c, purpose, account, person, flow, null);
  }

  if (purpose === "register") {
    // A Google account that opens an account already makes no second one: it signs in to the
    // one it has, and the invite stays unused.
    const known = await accountOf(c.env.DB, person);
    if (known) return signIn(c, purpose, known, person, flow, "member");
    if (!flow.invite_id || !flow.name || !(await anAdmin(c.env.DB)))
      return back(c, purpose, "failed");
    const userId = newId();
    const release = await claimInvite(c.env.DB, flow.invite_id, userId, at);
    if (!release) return back(c, purpose, "invite");
    const { newMemberInvites } = await memberLimits(c.env.DB);
    const made = await c.env.DB.batch(
      newAccount(
        c.env.DB,
        { id: userId, name: flow.name, inviteId: flow.invite_id, invites: newMemberInvites },
        identity(c.env.DB, userId, person, at),
        at,
      ),
    ).then(
      () => true,
      async (error) => {
        // Nothing of the batch was written: no account, and the invite is given back.
        await release();
        // Two round trips with one Google account at the same moment: the other made it.
        if (!/constraint failed: identities\./i.test((error as Error).message)) throw error;
        return false;
      },
    );
    if (!made) return back(c, purpose, "failed");
    await startSession(c, userId, false, "google");
    return back(c, purpose, null);
  }

  // `add` and `check` finish only in the session that began them, while it is live.
  const token = getCookie(c, SESSION_COOKIE);
  const user = await sessionUser(c.env.DB, token);
  if (!token || !user || user.id !== flow.user_id || (await sha256Hex(token)) !== flow.session_hash)
    return back(c, purpose, "failed");
  const checked = c.env.DB.prepare(
    "UPDATE sessions SET google_at = ? WHERE token_hash = ? AND user_id = ? AND client = 'web'",
  ).bind(at, flow.session_hash, user.id);

  if (purpose === "check") {
    // The Google account that opens this account, and no other.
    const mine = await c.env.DB.prepare(
      "SELECT 1 AS mine FROM identities WHERE user_id = ? AND provider = 'google' AND subject = ?",
    )
      .bind(user.id, person.subject)
      .first<{ mine: number }>();
    if (!mine) return back(c, purpose, "other");
    await checked.run();
    return back(c, purpose, "checked");
  }

  // The check that let the round trip begin must still hold when it ends: a round trip may take
  // ten minutes, and a session left open must not add a way in that outlives it (decision 817).
  const again = await wayCheck(c.env.DB, user.id, token);
  if (!fresh(again, at) || again.heldUntil !== null) return back(c, purpose, "failed");
  const known = await accountOf(c.env.DB, person);
  if (known) return back(c, purpose, known.user_id === user.id ? "added" : "taken");
  try {
    await c.env.DB.batch([identity(c.env.DB, user.id, person, at), checked]);
  } catch (error) {
    // The account got a Google account, or this Google account an account, a moment ago.
    if (!/constraint failed: identities\./i.test((error as Error).message)) throw error;
    return back(c, purpose, "failed");
  }
  c.executionCtx.waitUntil(tellWays(c.env, user.id, "google added"));
  return back(c, purpose, "added");
}

const identity = (db: D1Database, userId: string, person: GooglePerson, at: number) =>
  db
    .prepare(
      "INSERT INTO identities (id, user_id, provider, subject, label, created_at) VALUES (?, ?, 'google', ?, ?, ?)",
    )
    .bind(newId(), userId, person.subject, person.label, at);
