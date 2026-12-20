import { env } from "cloudflare:test";
import { Me } from "@library/schema";
import { describe, expect, it } from "vitest";
import * as changes from "../src/admin";
import { actorOf } from "../src/admin-audit";
import { SoftwareAuthenticator } from "./authenticator";
import { call, cookieFrom, createInvite, createUser, testEnv, WEB_ORIGIN } from "./helpers";

/**
 * Invites an admin makes (decision 241), asked for as the portal's service asks for them, the one
 * door (decision 871): who may is that service's test.
 */

const post = (path: string, body: unknown, cookie?: string) =>
  call(path, { method: "POST", body: JSON.stringify(body), ...(cookie ? { cookie } : {}) });

async function createAdmin() {
  const user = await createUser("Owner");
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(user.id).run();
  return user;
}

async function register(token: string, name: string) {
  const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
  const start = await post("/auth/register/options", { token, name });
  if (start.status !== 200) return start;
  const { challengeId, options } = (await start.json()) as {
    challengeId: string;
    options: { challenge: string; user: { id: string }; rp: { id: string } };
  };
  return post("/auth/register/verify", {
    challengeId,
    response: await authenticator.register(options),
    name,
  });
}

const tokenOf = (link: string | null) => new URL(link ?? "").hash.replace("#invite=", "");

const actor = (owner: { id: string }) => actorOf(env.DB, owner.id, "portal");

/** An invite an admin made, with its link. */
async function invited(owner: { id: string }, body: unknown = {}) {
  const made = await changes.createInvite(testEnv, await actor(owner), body);
  if (changes.isProblem(made)) throw new Error(made.error);
  return made;
}

describe("an admin's invites", () => {
  it("makes a one-time link that registers a new account, and lists who used it", async () => {
    const owner = await createAdmin();
    const { invite, link } = await invited(owner, { note: "for Ada", days: 3 });
    expect(link?.startsWith(`${WEB_ORIGIN}/register#invite=`)).toBe(true);
    expect(invite).toMatchObject({ note: "for Ada", usedAt: null, revoked: false });
    expect(invite.expiresAt - invite.createdAt).toBe(3 * 86_400_000);

    // Only the token's hash is stored.
    const stored = await env.DB.prepare("SELECT token_hash, created_by FROM invites WHERE id = ?")
      .bind(invite.id)
      .first<{ token_hash: string; created_by: string }>();
    expect(stored?.token_hash).not.toContain(tokenOf(link));
    expect(stored?.created_by).toBe(owner.id);

    const registered = await register(tokenOf(link), "Ada");
    expect(registered.status).toBe(200);
    // An admin already exists, so the new account is not one.
    const me = Me.parse(await (await call("/me", { cookie: cookieFrom(registered) })).json());
    expect(me?.admin).toBe(false);
    expect((await register(tokenOf(link), "Ada again")).status).toBe(403);

    const list = await changes.listInvites(env.DB);
    const listed = list.invites.find((i) => i.id === invite.id);
    expect(listed).toMatchObject({ usedBy: "Ada", revoked: false });
    expect(listed?.usedAt).not.toBeNull();
    // A used invite cannot be withdrawn.
    expect(await changes.revokeInvite(env.DB, await actor(owner), invite.id)).toMatchObject({
      status: 409,
    });
  });

  it("withdraws an unused invite, after which its link no longer works", async () => {
    const owner = await createAdmin();
    const { invite, link } = await invited(owner);
    expect(invite.expiresAt - invite.createdAt).toBe(14 * 86_400_000);
    expect(await changes.revokeInvite(env.DB, await actor(owner), invite.id)).toMatchObject({
      revoked: true,
    });
    expect((await register(tokenOf(link), "Too late")).status).toBe(403);
    expect(await changes.revokeInvite(env.DB, await actor(owner), "nope")).toMatchObject({
      status: 404,
    });
  });

  it("refuses an invite that lasts too long", async () => {
    const owner = await createAdmin();
    expect(await changes.createInvite(testEnv, await actor(owner), { days: 90 })).toMatchObject({
      status: 400,
    });
  });
});

describe("an invite is spent only with the account it makes (#264)", () => {
  async function begin(token: string) {
    const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
    const start = await post("/auth/register/options", { token, name: "Grace" });
    const { challengeId, options } = (await start.json()) as {
      challengeId: string;
      options: { challenge: string; user: { id: string }; rp: { id: string } };
    };
    const userId = new TextDecoder().decode(
      Uint8Array.from(atob(options.user.id.replace(/-/g, "+").replace(/_/g, "/")), (ch) =>
        ch.charCodeAt(0),
      ),
    );
    const finish = async () =>
      post("/auth/register/verify", {
        challengeId,
        response: await authenticator.register(options),
        name: "Grace",
      });
    return { userId, finish };
  }

  it("gives the invite back when the passkey cannot be stored", async () => {
    const owner = await createAdmin();
    const { link, invite } = await invited(owner, { days: 1 });
    const { userId, finish } = await begin(tokenOf(link));
    const trigger = `refuse_${userId.replace(/\W/g, "")}`;
    await env.DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON credentials WHEN NEW.user_id = '${userId}' BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    ).run();
    try {
      expect((await finish()).status).toBe(500);
    } finally {
      await env.DB.prepare(`DROP TRIGGER ${trigger}`).run();
    }
    const row = await env.DB.prepare("SELECT used_at FROM invites WHERE id = ?")
      .bind(invite.id)
      .first<{ used_at: number | null }>();
    expect(row?.used_at).toBeNull();
    // The same link still works.
    expect((await register(tokenOf(link), "Grace")).status).toBe(200);
  });

  it("refuses a passkey link whose account was closed after the link was opened", async () => {
    const member = await createUser("Lin");
    const token = await createInvite(86_400_000, member.id);
    const { finish } = await begin(token);
    await env.DB.prepare("UPDATE users SET paused_at = ? WHERE id = ?")
      .bind(Date.now(), member.id)
      .run();
    expect((await finish()).status).toBe(403);
    const passkeys = await env.DB.prepare("SELECT COUNT(*) AS n FROM credentials WHERE user_id = ?")
      .bind(member.id)
      .first<{ n: number }>();
    expect(passkeys?.n).toBe(0);
  });
});
