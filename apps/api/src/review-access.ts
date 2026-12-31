/**
 * The way in for whoever reviews the iPhone app at Apple (#659, decision 1252; docs/app-store.md).
 * Apple asks for a user name and a password that work whenever the app is looked at, and members
 * have neither: they sign in with a passkey, on an invitation. So an admin can open one demo
 * account in the portal, which signs in with a password.
 *
 * - It is never a member's account. Opening makes a new one, an ordinary member without
 *   invitations or an e-mail address, so no password ever opens somebody's library.
 * - The password is made here, long and random, shown once, and kept as its SHA-256.
 * - It is one row of `portal_settings`. Without the row nothing signs in with a password.
 * - A session it starts records no passkey check, so it can add no way to sign in and change no
 *   address; the account's own deletion works, because the reviewer tries it.
 */
import { type PortalReview, REVIEW_USERNAME, ReviewSignIn } from "@library/schema";
import type { Context } from "hono";
import { type Actor, auditRecord } from "./admin-audit";
import { type AppEnv, forgetSessions, newAccount, startSession } from "./auth";
import { inviteInsert } from "./invites";
import { Library } from "./library";
import { memberLimits, roomFor } from "./limits";
import { changeMember, closedAccount } from "./members";
import type { PipelineMessage } from "./pipeline";
import { memberEnv } from "./store/remote";
import { newId, now, randomToken, sha256Hex } from "./util";

export const REVIEW_SETTING = "app_review";
/** The account's name, which its deletion asks to be typed. */
export const REVIEW_NAME = "App Review";

/** What the demo library starts with: the project's own public pages, so nobody else's work. */
export const REVIEW_PAGES = [
  "https://docs.inkandwit.app/getting-started",
  "https://docs.inkandwit.app/product-spec",
  "https://docs.inkandwit.app/brand",
  "https://docs.inkandwit.app/design-system",
  "https://docs.inkandwit.app/security",
];

interface Access {
  userId: string;
  passwordHash: string;
  openedAt: number;
}

/** The account the password opens, while it is open. */
async function access(db: D1Database): Promise<(Access & { closed: boolean }) | null> {
  const row = await db
    .prepare(
      `SELECT s.value, u.paused_at FROM portal_settings s
       JOIN users u ON u.id = json_extract(s.value, '$.userId') AND u.admin = 0
       WHERE s.key = ?`,
    )
    .bind(REVIEW_SETTING)
    .first<{ value: string; paused_at: number | null }>();
  return row ? { ...(JSON.parse(row.value) as Access), closed: row.paused_at !== null } : null;
}

/** Whether the sign-in card offers a password. */
export async function reviewOpen(db: D1Database): Promise<boolean> {
  const held = await access(db);
  return held !== null && !held.closed;
}

export async function portalReview(db: D1Database): Promise<PortalReview> {
  const held = await access(db);
  return held && !held.closed
    ? { open: true, username: REVIEW_USERNAME, openedAt: held.openedAt }
    : { open: false };
}

const keep = (db: D1Database, value: Access, at: number) =>
  db
    .prepare(
      `INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(REVIEW_SETTING, JSON.stringify(value), at);

const endSessions = (db: D1Database, userId: string) =>
  db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId);

type Problem = { error: string; status: 404 | 409 };

/**
 * Opens the way in and answers its password, this once. While it is open already the account
 * stays, and gets a new password that ends every session the old one began.
 */
export async function openReview(
  env: Env,
  actor: Actor,
): Promise<{ username: string; password: string } | Problem> {
  const db = env.DB;
  const at = now();
  const password = randomToken();
  const passwordHash = await sha256Hex(password);
  const held = await access(db);
  if (held && !held.closed) {
    await db.batch([
      auditRecord(db, actor, "review.password", held.userId, {}, at),
      keep(db, { userId: held.userId, passwordHash, openedAt: held.openedAt }, at),
      endSessions(db, held.userId),
    ]);
    forgetSessions();
    return { username: REVIEW_USERNAME, password };
  }
  const userId = newId();
  const inviteId = newId();
  const { memberCeiling } = await memberLimits(db);
  // Every account comes from an invite (`users.invite_id`): this one's is made and spent here,
  // under the ceiling on members like any other, and nobody ever sees its token.
  const invite = await inviteInsert(
    db,
    {
      id: inviteId,
      token: randomToken(),
      email: null,
      note: "App Store review",
      expiresAt: at,
      by: actor.id,
      fromSupply: false,
    },
    at,
    [roomFor(memberCeiling, at)],
  );
  if ((await invite.run()).meta.changes !== 1)
    return { error: "The ceiling on members is reached. Raise it under Invites.", status: 409 };
  await db.batch([
    ...newAccount(
      db,
      { id: userId, name: REVIEW_NAME, inviteId, invites: 0 },
      keep(db, { userId, passwordHash, openedAt: at }, at),
      at,
    ),
    db
      .prepare("UPDATE invites SET used_at = ?, used_by = ? WHERE id = ?")
      .bind(at, userId, inviteId),
    auditRecord(db, actor, "review.open", userId, {}, at),
  ]);
  await fill(env, userId);
  return { username: REVIEW_USERNAME, password };
}

/** Saves the first pages. One that cannot be saved leaves the account as it is, with fewer. */
async function fill(env: Env, userId: string): Promise<void> {
  const own = await memberEnv(env, userId);
  const library = new Library(own.DB, userId);
  for (const url of REVIEW_PAGES) {
    try {
      const { id } = await library.createItem(url);
      await env.INGEST.send({ stage: "snapshot", userId, itemId: id } satisfies PipelineMessage);
    } catch (error) {
      console.error(`app review: a first page was not saved: ${(error as Error).name}`);
    }
  }
}

/** Closes the way in: the password opens nothing, and the account goes as any removed one does. */
export async function closeReview(env: Env, actor: Actor): Promise<{ ok: true } | Problem> {
  const held = await access(env.DB);
  if (!held || held.closed) return { error: "There is no way in to close.", status: 404 };
  await env.DB.batch([
    auditRecord(env.DB, actor, "review.close", held.userId),
    env.DB.prepare("DELETE FROM portal_settings WHERE key = ?").bind(REVIEW_SETTING),
    endSessions(env.DB, held.userId),
  ]);
  forgetSessions();
  const removed = await changeMember(env.DB, actor, "remove", held.userId);
  return "error" in removed ? removed : { ok: true };
}

const WRONG = "That user name and password do not open an account.";

/** `POST /auth/review/sign-in`. The answer is the same for a wrong name, password or no account. */
export async function reviewSignIn(c: Context<AppEnv>): Promise<Response> {
  const body = ReviewSignIn.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid request" }, 400);
  const held = await access(c.env.DB);
  const right =
    held !== null &&
    body.data.username.trim().toLowerCase() === REVIEW_USERNAME &&
    (await sha256Hex(body.data.password.trim())) === held.passwordHash;
  if (!right) return c.json({ error: WRONG }, 401);
  if (held.closed) {
    const closed = await closedAccount(c.env.DB, held.userId);
    return c.json({ error: closed.message }, closed.status);
  }
  await startSession(c, held.userId, false, "password");
  return c.json({ id: held.userId, name: REVIEW_NAME });
}
