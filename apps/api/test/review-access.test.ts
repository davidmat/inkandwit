/**
 * The way in for the App Store's reviewer (#659, decision 1252): closed until an admin opens it,
 * then one demo account with a password, which is no member's and can change no way in.
 */
import { env } from "cloudflare:test";
import { SignInOffer } from "@library/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Actor, actorOf } from "../src/admin-audit";
import { memberLimits, setMemberLimits } from "../src/limits";
import { closeReview, openReview, portalReview, REVIEW_PAGES } from "../src/review-access";
import { REVIEW_NAME, REVIEW_SETTING } from "../src/review-sign-in";
import { call, cookieFrom, createUser, queued, testEnv } from "./helpers";

let actor: Actor;
const clear = () =>
  env.DB.prepare("DELETE FROM portal_settings WHERE key = ?").bind(REVIEW_SETTING).run();
beforeAll(async () => {
  // An admin, as whoever opens it is: the first account of a database without one becomes it.
  const { id } = await createUser("Admin of the review");
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(id).run();
  actor = await actorOf(env.DB, id, "portal");
  await clear();
});
afterAll(clear);

const signIn = (username: string, password: string) =>
  call("/auth/review/sign-in", { method: "POST", body: JSON.stringify({ username, password }) });
const offered = async () => SignInOffer.parse(await (await call("/auth/ways")).json()).password;
async function open() {
  const opened = await openReview(testEnv, actor);
  if ("error" in opened) throw new Error(opened.error);
  return opened;
}
const holder = async () =>
  env.DB.prepare(
    `SELECT u.id, u.name, u.admin, u.paused_at, u.removal_at, u.invites_granted FROM users u
     JOIN portal_settings s ON u.id = json_extract(s.value, '$.userId') WHERE s.key = ?`,
  )
    .bind(REVIEW_SETTING)
    .first<{ id: string; name: string; admin: number; paused_at: number | null }>();

describe("the way in for the App Store's reviewer", () => {
  it("is closed until an admin opens it", async () => {
    expect(await offered()).toBe(false);
    expect(await portalReview(env.DB)).toEqual({ open: false });
    expect((await signIn("app-review", "anything")).status).toBe(401);
    expect(await closeReview(testEnv, actor)).toMatchObject({ status: 404 });
  });

  it("makes an account of its own, with first pages, that a password opens", async () => {
    const before = queued.length;
    const { username, password } = await open();
    expect(await offered()).toBe(true);
    const account = await holder();
    expect(account).toMatchObject({ name: REVIEW_NAME, admin: 0, invites_granted: 0 });
    expect(queued.slice(before).map((message) => message.stage)).toEqual(
      REVIEW_PAGES.map(() => "snapshot"),
    );

    // One answer for a wrong name and a wrong password, and neither gives a session.
    const wrong = await signIn(username, "wrong");
    const other = await signIn("somebody", password);
    expect([wrong.status, other.status]).toEqual([401, 401]);
    expect(await wrong.text()).toBe(await other.text());
    expect(wrong.headers.get("Set-Cookie")).toBeNull();

    // As a phone's keyboard may send it.
    const signed = await signIn(" App-Review ", ` ${password} `);
    expect(signed.status).toBe(200);
    const cookie = cookieFrom(signed);
    expect(await (await call("/me", { cookie })).json()).toMatchObject({
      id: account?.id,
      admin: false,
    });
    const items = (await (await call("/items", { cookie })).json()) as { items: unknown[] };
    expect(items.items).toHaveLength(REVIEW_PAGES.length);

    // The session proves no passkey, so it adds no way in.
    const session = await env.DB.prepare(
      "SELECT passkey_at, google_at, credential_id FROM sessions WHERE user_id = ?",
    )
      .bind(account?.id)
      .first();
    expect(session).toEqual({ passkey_at: null, google_at: null, credential_id: null });
    const added = await call("/membership/ways/passkeys/options", {
      method: "POST",
      cookie,
      body: "{}",
    });
    expect([403, 404]).toContain(added.status);

    // Neither the setting nor the log holds the password.
    const kept = await env.DB.prepare("SELECT value FROM portal_settings WHERE key = ?")
      .bind(REVIEW_SETTING)
      .first<{ value: string }>();
    expect(kept?.value).not.toContain(password);
    const log = await env.DB.prepare("SELECT * FROM admin_audit WHERE admin_id = ?")
      .bind(actor.id)
      .all();
    expect(JSON.stringify(log.results)).toContain("review.open");
    expect(JSON.stringify(log.results)).not.toContain(password);
  });

  it("gives a new password to the same account, which ends the old one and its sessions", async () => {
    const account = await holder();
    const old = await open();
    const cookie = cookieFrom(await signIn(old.username, old.password));
    const fresh = await open();
    expect((await holder())?.id).toBe(account?.id);
    expect((await signIn(old.username, old.password)).status).toBe(401);
    expect((await call("/me", { cookie })).status).toBe(401);
    expect((await signIn(fresh.username, fresh.password)).status).toBe(200);
  });

  it("lets the reviewer delete the account, and opens again with a new one", async () => {
    const { username, password } = await open();
    const first = await holder();
    const cookie = cookieFrom(await signIn(username, password));
    const left = await call("/membership/leave", {
      method: "POST",
      cookie,
      body: JSON.stringify({ name: REVIEW_NAME }),
    });
    expect(left.status).toBe(200);
    expect(await offered()).toBe(false);
    expect(await portalReview(env.DB)).toEqual({ open: false });
    const refused = await signIn(username, password);
    expect(refused.ok).toBe(false);
    expect(refused.headers.get("Set-Cookie")).toBeNull();
    await open();
    expect((await holder())?.id).not.toBe(first?.id);
  });

  it("closes: nothing signs in, and the account is on its way out", async () => {
    const { username, password } = await open();
    const account = await holder();
    const cookie = cookieFrom(await signIn(username, password));
    expect(await closeReview(testEnv, actor)).toEqual({ ok: true });
    expect(await offered()).toBe(false);
    expect((await signIn(username, password)).status).toBe(401);
    expect((await call("/me", { cookie })).status).toBe(401);
    const row = await env.DB.prepare("SELECT removal_at FROM users WHERE id = ?")
      .bind(account?.id)
      .first<{ removal_at: number | null }>();
    expect(row?.removal_at).toBeGreaterThan(Date.now());
  });

  it("stays open, to be closed again, when the account could not be removed", async () => {
    const { username, password } = await open();
    const failing = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch") return () => Promise.reject(new Error("no answer"));
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(closeReview({ ...testEnv, DB: failing }, actor)).rejects.toThrow("no answer");
    expect((await portalReview(env.DB)).open).toBe(true);
    expect((await signIn(username, password)).status).toBe(200);
    expect(await closeReview(testEnv, actor)).toEqual({ ok: true });
  });

  it("makes one account when it is opened twice at once", async () => {
    const accounts = async () =>
      (
        await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE name = ?")
          .bind(REVIEW_NAME)
          .first<{ n: number }>()
      )?.n ?? 0;
    const before = await accounts();
    // The second press looks before the first one has written, and writes after it.
    let ran = false;
    let first: Awaited<ReturnType<typeof open>> | undefined;
    const overtaken = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch")
          return async (statements: D1PreparedStatement[]) => {
            if (!ran) {
              ran = true;
              first = await open();
            }
            return target.batch(statements);
          };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    expect(await openReview({ ...testEnv, DB: overtaken }, actor)).toMatchObject({ status: 409 });
    expect(await accounts()).toBe(before + 1);
    expect((await signIn(first?.username ?? "", first?.password ?? "")).status).toBe(200);
    await closeReview(testEnv, actor);
  });

  it("never opens an admin's account, whatever the setting names", async () => {
    const { username, password } = await open();
    const account = await holder();
    await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(account?.id).run();
    expect((await signIn(username, password)).status).toBe(401);
    expect(await offered()).toBe(false);
    await env.DB.prepare("UPDATE users SET admin = 0 WHERE id = ?").bind(account?.id).run();
    await closeReview(testEnv, actor);
  });

  it("stays under the ceiling on members", async () => {
    const limits = await memberLimits(env.DB);
    await setMemberLimits(env.DB, actor, { ...limits, memberCeiling: 1 });
    try {
      expect(await openReview(testEnv, actor)).toMatchObject({ status: 409 });
      expect(await portalReview(env.DB)).toEqual({ open: false });
    } finally {
      await setMemberLimits(env.DB, actor, limits);
    }
  });
});
