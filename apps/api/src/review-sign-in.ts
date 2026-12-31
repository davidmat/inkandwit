/**
 * Signing in to the demo account of the App Store's reviewer (decision 1252). Opening and closing
 * it is `review-access.ts`. This file is read by `auth.ts`, so it imports nothing of a library:
 * that would make a circle in which a constant is read before it has its value.
 */
import { REVIEW_USERNAME, ReviewSignIn } from "@library/schema";
import type { Context } from "hono";
import { type AppEnv, startSession } from "./auth";
import { closedAccount } from "./members";
import { sha256Hex } from "./util";

export const REVIEW_SETTING = "app_review";
/** The account's name, which its deletion asks to be typed. */
export const REVIEW_NAME = "App Review";

export interface Access {
  userId: string;
  passwordHash: string;
  openedAt: number;
}

/** The account the password opens, while it is open. */
export async function access(db: D1Database): Promise<(Access & { closed: boolean }) | null> {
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
