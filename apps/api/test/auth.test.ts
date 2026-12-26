import { env } from "cloudflare:test";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { forgetSessions, SESSION_CHECK_MS } from "../src/auth";
import { storeOf } from "../src/store/door";
import { useStoreBindings } from "../src/store/member-store";
import { sha256Hex } from "../src/util";
import { SoftwareAuthenticator } from "./authenticator";
import { call, cookieFrom, createInvite, createUser, testEnv, WEB_ORIGIN } from "./helpers";

const post = (path: string, body: unknown, cookie?: string) =>
  call(path, { method: "POST", body: JSON.stringify(body), ...(cookie ? { cookie } : {}) });

async function register(authenticator: SoftwareAuthenticator, token: string, name = "David") {
  const start = await post("/auth/register/options", { token, name });
  if (start.status !== 200) return start;
  const { challengeId, options } = (await start.json()) as {
    challengeId: string;
    options: { challenge: string; user: { id: string }; rp: { id: string } };
  };
  expect(options.rp.id).toBe(new URL(WEB_ORIGIN).hostname);
  const response = await authenticator.register(options);
  return post("/auth/register/verify", { challengeId, response, name });
}

async function signIn(authenticator: SoftwareAuthenticator) {
  const start = await post("/auth/sign-in/options", {});
  const { challengeId, options } = (await start.json()) as {
    challengeId: string;
    options: { challenge: string };
  };
  return post("/auth/sign-in/verify", {
    challengeId,
    response: await authenticator.signIn(options),
  });
}

describe("passkeys", () => {
  it("lets an invited person register a passkey, then sign in with it", async () => {
    const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
    const registered = await register(authenticator, await createInvite());
    expect(registered.status).toBe(200);
    const me = await call("/me", { cookie: cookieFrom(registered) });
    expect(await me.json()).toMatchObject({ name: "David" });

    const signedIn = await signIn(authenticator);
    expect(signedIn.status).toBe(200);
    const cookie = cookieFrom(signedIn);
    expect(signedIn.headers.get("Set-Cookie")).toMatch(/HttpOnly/i);
    expect(signedIn.headers.get("Set-Cookie")).toMatch(/SameSite=Lax/i);
    expect((await call("/items", { cookie })).status).toBe(200);

    const signedOut = await call("/auth/sign-out", { method: "POST", cookie });
    expect(signedOut.status).toBe(204);
    expect((await call("/items", { cookie })).status).toBe(401);
  });

  it.skipIf(Boolean(env.STORE))(
    "starts a new member's library in a store of its own once an admin's lives in one (decision 1165)",
    async () => {
      const admin = await createUser("Moved first");
      await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(admin.id).run();
      onTestFinished(async () => {
        await env.DB.prepare("UPDATE users SET admin = 0, store = 'shared' WHERE id = ?")
          .bind(admin.id)
          .run();
      });
      const placeOf = async (id: string) =>
        (
          await env.DB.prepare("SELECT store FROM users WHERE id = ?")
            .bind(id)
            .first<{ store: string }>()
        )?.store;
      // Every admin's library is the database's: so is a new member's.
      const moved = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM users WHERE admin = 1 AND store = 'own'",
      ).first<{ n: number }>();
      expect(moved?.n).toBe(0);
      const early = await register(new SoftwareAuthenticator(WEB_ORIGIN), await createInvite());
      expect(await placeOf(((await early.json()) as { id: string }).id)).toBe("shared");

      await env.DB.prepare("UPDATE users SET store = 'own' WHERE id = ?").bind(admin.id).run();
      useStoreBindings(() => ({
        AI: testEnv.AI,
        VECTORS: testEnv.VECTORS,
        INGEST: testEnv.INGEST,
      }));
      const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
      const registered = await register(authenticator, await createInvite(), "Born in a store");
      expect(registered.status).toBe(200);
      const { id } = (await registered.json()) as { id: string };
      onTestFinished(async () => {
        await env.DB.prepare("UPDATE users SET store = 'shared' WHERE id = ?").bind(id).run();
        await storeOf(testEnv, id).clear(id);
        useStoreBindings(null);
        forgetSessions();
      });
      expect(await placeOf(id)).toBe("own");

      // The library is there from the first thing kept: nothing of it reaches the database.
      const cookie = cookieFrom(registered);
      const made = await post("/collections", { name: "Kept in my own store" }, cookie);
      expect(made.status).toBe(201);
      const listed = await call("/collections", { cookie });
      expect(JSON.stringify(await listed.json())).toContain("Kept in my own store");
      const here = await env.DB.prepare("SELECT COUNT(*) AS n FROM collections WHERE user_id = ?")
        .bind(id)
        .first<{ n: number }>();
      expect(here?.n).toBe(0);
      // And the passkey signs in again, to the same library.
      const again = await signIn(authenticator);
      expect(await again.json()).toEqual({ id, name: "Born in a store" });
      const after = await call("/collections", { cookie: cookieFrom(again) });
      expect(JSON.stringify(await after.json())).toContain("Kept in my own store");
    },
  );

  it("keeps the session cookie to its own host (decision 577)", async () => {
    const registered = await register(new SoftwareAuthenticator(WEB_ORIGIN), await createInvite());
    const set = registered.headers.get("Set-Cookie") ?? "";
    expect(set).toMatch(/^__Host-session=/);
    expect(set).toMatch(/Path=\//);
    expect(set).toMatch(/Secure/);
    expect(set).not.toMatch(/Domain=/i);
  });

  it("adds a passkey to the account a passkey link names (decision 578)", async () => {
    const owner = await createUser("Owner");
    const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
    const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
    const added = await register(authenticator, await createInvite(undefined, owner.id), "Other");
    expect(added.status).toBe(200);
    expect(await added.json()).toEqual({ id: owner.id, name: "Owner" });
    const after = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
    expect(after?.n).toBe(before?.n);

    const signedIn = await signIn(authenticator);
    expect(await signedIn.json()).toEqual({ id: owner.id, name: "Owner" });
    const me = await call("/me", { cookie: cookieFrom(signedIn) });
    expect(await me.json()).toMatchObject({ id: owner.id, name: "Owner" });
  });

  it("refuses a passkey link for a paused or removed account", async () => {
    const gone = await createUser("Gone");
    await env.DB.prepare("UPDATE users SET paused_at = ? WHERE id = ?")
      .bind(Date.now(), gone.id)
      .run();
    const link = await createInvite(undefined, gone.id);
    expect((await register(new SoftwareAuthenticator(WEB_ORIGIN), link)).status).toBe(403);
  });

  it("refuses registration without a valid invite", async () => {
    const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
    expect((await register(authenticator, "not-an-invite")).status).toBe(403);
    expect((await post("/auth/register/options", { name: "Mallory" })).status).toBe(400);
    expect((await register(authenticator, await createInvite(-1000))).status).toBe(403); // expired
  });

  it("accepts each invite once", async () => {
    const token = await createInvite();
    expect((await register(new SoftwareAuthenticator(WEB_ORIGIN), token)).status).toBe(200);
    expect((await register(new SoftwareAuthenticator(WEB_ORIGIN), token, "Second")).status).toBe(
      403,
    );
  });

  it("refuses an invite that is used between the two registration steps", async () => {
    const token = await createInvite();
    const first = new SoftwareAuthenticator(WEB_ORIGIN);
    const second = new SoftwareAuthenticator(WEB_ORIGIN);
    const startA = (await (await post("/auth/register/options", { token, name: "A" })).json()) as {
      challengeId: string;
      options: { challenge: string; user: { id: string } };
    };
    const startB = (await (
      await post("/auth/register/options", { token, name: "B" })
    ).json()) as typeof startA;
    const a = await post("/auth/register/verify", {
      challengeId: startA.challengeId,
      response: await first.register(startA.options),
      name: "A",
    });
    const b = await post("/auth/register/verify", {
      challengeId: startB.challengeId,
      response: await second.register(startB.options),
      name: "B",
    });
    expect([a.status, b.status]).toEqual([200, 403]);
  });

  it("refuses sign-in with a passkey that was never registered", async () => {
    const stranger = new SoftwareAuthenticator(WEB_ORIGIN);
    await stranger.register({ challenge: "x", user: { id: "nobody" } }); // made a key, never sent it
    expect((await signIn(stranger)).status).toBe(401);
  });

  it("refuses a passkey made for another site", async () => {
    const phishing = new SoftwareAuthenticator("https://library.example.net");
    expect((await register(phishing, await createInvite())).status).toBe(400);
  });

  it("refuses a challenge used twice", async () => {
    const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
    await register(authenticator, await createInvite());
    const start = await post("/auth/sign-in/options", {});
    const { challengeId, options } = (await start.json()) as {
      challengeId: string;
      options: { challenge: string };
    };
    expect(
      (
        await post("/auth/sign-in/verify", {
          challengeId,
          response: await authenticator.signIn(options),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await post("/auth/sign-in/verify", {
          challengeId,
          response: await authenticator.signIn(options),
        })
      ).status,
    ).toBe(400);
  });

  it("requires a session for library data", async () => {
    expect((await call("/items")).status).toBe(401);
    expect((await call("/items", { cookie: "__Host-session=forged" })).status).toBe(401);
    expect((await call("/changes?cursor=0")).status).toBe(401);
  });

  it("refuses state changes from other sites, even with a session cookie", async () => {
    const { cookie } = await createUser();
    const save = (origin: string) =>
      call("/items", {
        method: "POST",
        cookie,
        body: JSON.stringify({ url: "https://example.com/" }),
        headers: { Origin: origin },
      });
    expect((await save("https://evil.example")).status).toBe(403);
    expect((await save(WEB_ORIGIN)).status).toBe(202);
  });
});

describe("the session check (decision 412)", () => {
  const sessionToken = (cookie: string) => cookie.slice(cookie.indexOf("=") + 1);

  it("trusts a checked session for a short while, and never past its expiry", async () => {
    const { cookie } = await createUser();
    const hash = await sha256Hex(sessionToken(cookie));
    expect((await call("/items", { cookie })).status).toBe(200);
    // Signed out elsewhere (another instance deleted the row): this instance still knows it.
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
    expect((await call("/items", { cookie })).status).toBe(200);
    // Until the short wait has passed.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + SESSION_CHECK_MS + 1);
      expect((await call("/items", { cookie })).status).toBe(401);
    } finally {
      vi.useRealTimers();
    }

    const soon = await createUser();
    await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?")
      .bind(Date.now() + 1000, await sha256Hex(sessionToken(soon.cookie)))
      .run();
    expect((await call("/items", { cookie: soon.cookie })).status).toBe(200);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 1001);
      expect((await call("/items", { cookie: soon.cookie })).status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
  });

  it("forgets a session at once when it signs out here", async () => {
    const { cookie } = await createUser();
    expect((await call("/items", { cookie })).status).toBe(200);
    expect((await call("/auth/sign-out", { method: "POST", cookie })).status).toBe(204);
    expect((await call("/items", { cookie })).status).toBe(401);
  });
});

describe("passkey answers anyone may post (#252)", () => {
  it("refuses a sign-in answer with more fields than a passkey response has", async () => {
    const response = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}`, 1]));
    const answer = await call("/auth/sign-in/verify", {
      method: "POST",
      body: JSON.stringify({ challengeId: "c", response }),
    });
    expect(answer.status).toBe(400);
    // Refused by its shape, before any challenge is looked up.
    expect(await answer.json()).toEqual({ error: "invalid request" });
  });
});
