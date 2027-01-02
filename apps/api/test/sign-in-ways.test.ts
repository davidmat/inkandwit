/**
 * The ways to sign in, as a member manages them in Membership (milestone 19, criterion 9;
 * docs/accounts.md, decision 814): the account's passkeys are listed, one more can be added and
 * any removed while another remains, each only after a passkey checked who is using the session.
 */
import { env } from "cloudflare:test";
import { PASSKEYS_MAX, SignInWays, WAYS_FRESH_MINUTES } from "@library/schema";
import { describe, expect, it } from "vitest";
import { APP_TOKEN, forgetSessions } from "../src/auth";
import { PASSKEY_AGAIN } from "../src/sign-in-ways";
import { newId, randomToken, sha256Hex } from "../src/util";
import { SoftwareAuthenticator } from "./authenticator";
import {
  call,
  cookieFrom,
  createInvite,
  createUser,
  passkeyChecked,
  settleBackground,
  WEB_ORIGIN,
} from "./helpers";
import { mailTo } from "./mail";
import { EVERYTHING, openEverything } from "./opened";

const EXTENSION = env.EXTENSION_ORIGINS.split(",")[0] as string;
const address = (name: string) => `${name}-${newId().toLowerCase()}@example.test`;
const post = (path: string, body: unknown, cookie?: string) =>
  call(path, { method: "POST", body: JSON.stringify(body), ...(cookie ? { cookie } : {}) });
const ways = async (cookie: string) =>
  SignInWays.parse(await (await call("/membership/ways", { cookie })).json());
const remove = (id: string, cookie: string) =>
  call(`/membership/passkeys/${encodeURIComponent(id)}`, { method: "DELETE", cookie });

type Challenge = {
  challengeId: string;
  options: {
    challenge: string;
    user: { id: string };
    excludeCredentials?: { id: string }[];
  };
};

/** A real account: made from an invite with a passkey that checked its user. */
async function join(name: string) {
  const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
  const start = await post("/auth/register/options", { token: await createInvite(), name });
  const { challengeId, options } = (await start.json()) as Challenge;
  const registered = await post("/auth/register/verify", {
    challengeId,
    response: await authenticator.register(options),
    name,
  });
  const { id } = (await registered.json()) as { id: string };
  return { id, cookie: cookieFrom(registered), authenticator };
}

async function signIn(authenticator: SoftwareAuthenticator, query = "") {
  const asked = (await (await post(`/auth/sign-in/options${query}`, {})).json()) as {
    challengeId: string;
    options: { challenge: string };
  };
  return post(`/auth/sign-in/verify${query}`, {
    challengeId: asked.challengeId,
    response: await authenticator.signIn(asked.options),
  });
}

/** Adds a passkey as Membership does: the challenge, the browser's answer, the check of it. */
async function add(cookie: string, authenticator = new SoftwareAuthenticator(WEB_ORIGIN)) {
  const start = await post("/membership/passkeys/options", {}, cookie);
  if (start.status !== 200) return { response: start, authenticator, options: null };
  const { challengeId, options } = (await start.json()) as Challenge;
  const response = await post(
    "/membership/passkeys/verify",
    { challengeId, response: await authenticator.register(options) },
    cookie,
  );
  return { response, authenticator, options };
}

const setEmail = (userId: string, email: string) =>
  env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
    .bind(email, Date.now(), userId)
    .run();

describe("the ways to sign in", () => {
  it("lists the account's passkeys, with when each was made and last used", async () => {
    const ada = await join("Ada");
    const listed = await ways(ada.cookie);
    expect(listed.passkeys).toHaveLength(1);
    expect(listed.passkeys[0]).toMatchObject({ lastUsedAt: null, synced: false });
    expect(listed.passkeys[0]?.createdAt).toBeGreaterThan(Date.now() - 60_000);
    expect((await signIn(ada.authenticator)).status).toBe(200);
    expect((await ways(ada.cookie)).passkeys[0]?.lastUsedAt).toBeGreaterThan(Date.now() - 60_000);
    // The list holds no key and nothing a passkey could be made from.
    expect(Object.keys(listed.passkeys[0] ?? {}).sort()).toEqual([
      "createdAt",
      "current",
      "id",
      "lastUsedAt",
      "synced",
    ]);
  });

  it("marks the passkey the session began with, and no other (#947)", async () => {
    const ada = await join("Ada");
    const second = await add(ada.cookie);
    expect(second.response.status).toBe(201);
    const marked = (listed: SignInWays) => listed.passkeys.map((passkey) => passkey.current);
    expect(marked(SignInWays.parse(await second.response.json()))).toEqual([true, false]);
    const other = await signIn(second.authenticator);
    const cookie = (other.headers.get("Set-Cookie") ?? "").split(";")[0] ?? "";
    expect(marked(await ways(cookie))).toEqual([false, true]);
  });

  it("adds a passkey that signs in from then on, and tells the account's address", async () => {
    const bo = await join("Bo");
    const to = address("bo");
    await setEmail(bo.id, to);
    const first = (await ways(bo.cookie)).passkeys[0]?.id;

    const added = await add(bo.cookie);
    expect(added.response.status).toBe(201);
    // The browser is told which passkeys the account has, so one is not registered twice.
    expect(added.options?.excludeCredentials?.map((c) => c.id)).toEqual([first]);
    const listed = SignInWays.parse(await added.response.json());
    expect(listed.passkeys).toHaveLength(2);
    const signedIn = await signIn(added.authenticator);
    expect(signedIn.status).toBe(200);
    expect(await signedIn.json()).toMatchObject({ id: bo.id });
    await settleBackground();
    expect(mailTo(to)?.subject).toBe("The ways to sign in to your Ink & Wit account changed");
    expect(mailTo(to)?.text).toContain("A passkey was added to your Ink & Wit account.");
    // The same passkey a second time is refused.
    const again = await add(bo.cookie, added.authenticator);
    expect(again.response.status).toBe(409);
    expect((await ways(bo.cookie)).passkeys).toHaveLength(2);
  });

  it("removes a passkey, never the last one, and ends the account's other sessions", async () => {
    const cy = await join("Cy");
    const to = address("cy");
    await setEmail(cy.id, to);
    const old = (await ways(cy.cookie)).passkeys[0]?.id as string;
    const second = (await add(cy.cookie)).authenticator;
    // Another browser, signed in with the new passkey, and the extension.
    const other = cookieFrom(await signIn(second));
    const extension = randomToken();
    await env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, client, created_at, expires_at) VALUES (?, ?, 'extension', ?, ?)",
    )
      .bind(await sha256Hex(extension), cy.id, Date.now(), Date.now() + 3600_000)
      .run();
    const fromExtension = () =>
      call("/me", { headers: { Origin: EXTENSION, Authorization: `Bearer ${extension}` } });
    expect((await fromExtension()).status).toBe(200);

    const open = await openEverything(cy.id);
    expect(await open()).toEqual(EVERYTHING);
    const removed = await remove(old, other);
    expect(removed.status).toBe(200);
    expect(SignInWays.parse(await removed.json()).passkeys.map((p) => p.id)).not.toContain(old);
    // The removed passkey signs in no more; the session that asked goes on, and no other does.
    expect((await signIn(cy.authenticator)).status).toBe(401);
    expect((await call("/me", { cookie: other })).status).toBe(200);
    expect((await call("/me", { cookie: cy.cookie })).status).toBe(401);
    expect((await fromExtension()).status).toBe(401);
    // So does what they opened: an assistant, and an admin's portal and bench (#809, #810).
    expect(await open()).toEqual([]);
    await settleBackground();
    expect(mailTo(to)?.text).toContain("A passkey was removed from your Ink & Wit account.");

    // The one that is left stays: it is the only way in.
    const last = (await ways(other)).passkeys[0]?.id as string;
    const again = await openEverything(cy.id);
    const kept = await remove(last, other);
    expect(kept.status).toBe(409);
    // Nothing was removed, so nothing ended.
    expect(await again()).toEqual(EVERYTHING);
    expect(await kept.json()).toEqual({
      error:
        "This is the only way to sign in to your account. Add another passkey before you remove it.",
    });
    expect((await ways(other)).passkeys.map((p) => p.id)).toEqual([last]);
    expect((await signIn(second)).status).toBe(200);
  });

  it("keeps one passkey when both of two are removed at the same moment", async () => {
    const di = await join("Di");
    const first = (await ways(di.cookie)).passkeys[0]?.id as string;
    const second = (await add(di.cookie)).authenticator;
    const other = (await ways(di.cookie)).passkeys.find((p) => p.id !== first)?.id as string;
    const answers = await Promise.all([remove(first, di.cookie), remove(other, di.cookie)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    const left = (await ways(di.cookie)).passkeys.map((p) => p.id);
    expect(left).toHaveLength(1);
    // Whichever is left still signs in.
    const kept = left[0] === first ? di.authenticator : second;
    expect((await signIn(kept)).status).toBe(200);
    await settleBackground();
  });

  it("changes only for the web app's own session, after a passkey checked who uses it a moment ago", async () => {
    const di = await join("Di");
    const mine = (await ways(di.cookie)).passkeys[0]?.id as string;
    await add(di.cookie);
    const refused = async (response: Response) => {
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: PASSKEY_AGAIN });
    };
    const everyChange = async (cookie: string) => {
      await refused(await post("/membership/passkeys/options", {}, cookie));
      await refused(
        await post("/membership/passkeys/verify", { challengeId: "none", response: {} }, cookie),
      );
      await refused(await remove(mine, cookie));
    };
    // A check longer ago than ten minutes: the web app asks for the passkey again.
    await passkeyChecked(di.id, Date.now() - (WAYS_FRESH_MINUTES * 60_000 + 1000));
    await everyChange(di.cookie);
    // A passkey that only showed someone was there starts a session that changes nothing.
    di.authenticator.verifiesUser = false;
    const present = cookieFrom(await signIn(di.authenticator));
    await everyChange(present);
    // The iPhone app's session asks for nothing, however new. The extension's opens no such route
    // at all (`extension-sign-in.test.ts`).
    const token = `${APP_TOKEN}${randomToken()}`;
    await env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, client, created_at, expires_at, passkey_at) VALUES (?, ?, 'app', ?, ?, ?)",
    )
      .bind(await sha256Hex(token), di.id, Date.now(), Date.now() + 3600_000, Date.now())
      .run();
    const fromApp = (path: string, method: string) =>
      call(path, {
        method,
        ...(method === "POST" ? { body: "{}" } : {}),
        headers: { Authorization: `Bearer ${token}` },
      });
    await refused(await fromApp("/membership/passkeys/options", "POST"));
    await refused(await fromApp(`/membership/passkeys/${encodeURIComponent(mine)}`, "DELETE"));
    // Nothing changed, and the list itself is read by any session of the account.
    expect((await ways(present)).passkeys).toHaveLength(2);
    // Checked again, the same session changes them.
    di.authenticator.verifiesUser = true;
    const checked = cookieFrom(await signIn(di.authenticator, "?verify=user"));
    expect((await post("/membership/passkeys/options", {}, checked)).status).toBe(200);
  });

  it("does not find another member's passkey, and takes no challenge that is not its own", async () => {
    const ed = await join("Ed");
    const flo = await join("Flo");
    const eds = (await ways(ed.cookie)).passkeys[0]?.id as string;
    await add(ed.cookie);
    // Flo removes nothing of Ed's, and her own sessions stay.
    const none = await remove(eds, flo.cookie);
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: "not found" });
    expect((await ways(ed.cookie)).passkeys).toHaveLength(2);
    expect((await call("/me", { cookie: flo.cookie })).status).toBe(200);

    // A challenge made for Ed's account in Membership is not taken from Flo...
    const start = await post("/membership/passkeys/options", {}, ed.cookie);
    const { challengeId, options } = (await start.json()) as Challenge;
    const stolen = await post(
      "/membership/passkeys/verify",
      { challengeId, response: await new SoftwareAuthenticator(WEB_ORIGIN).register(options) },
      flo.cookie,
    );
    expect(stolen.status).toBe(400);
    // ...and the open registration route takes none without an invite.
    const again = (await (
      await post("/membership/passkeys/options", {}, ed.cookie)
    ).json()) as Challenge;
    const open = await post("/auth/register/verify", {
      challengeId: again.challengeId,
      response: await new SoftwareAuthenticator(WEB_ORIGIN).register(again.options),
      name: "Mallory",
    });
    expect(open.status).toBe(400);
    expect((await ways(ed.cookie)).passkeys).toHaveLength(2);
    expect((await ways(flo.cookie)).passkeys).toHaveLength(1);
  });

  it("holds twenty passkeys at most", async () => {
    const gus = await createUser("Gus");
    await passkeyChecked(gus.id);
    const at = Date.now();
    await env.DB.batch(
      Array.from({ length: PASSKEYS_MAX }, (_, i) =>
        env.DB.prepare(
          "INSERT INTO credentials (id, user_id, public_key, counter, transports, device_type, backed_up, created_at) VALUES (?, ?, 'key', 0, '[]', 'singleDevice', 0, ?)",
        ).bind(`gus-${newId()}-${i}`, gus.id, at),
      ),
    );
    forgetSessions();
    const full = await post("/membership/passkeys/options", {}, gus.cookie);
    expect(full.status).toBe(409);
    expect(await full.json()).toEqual({
      error: `An account holds ${PASSKEYS_MAX} passkeys at most. Remove one first.`,
    });
  });
});
