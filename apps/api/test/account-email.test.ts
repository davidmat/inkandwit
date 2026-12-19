/**
 * An account's e-mail address (milestone 19, criterion 6; docs/accounts.md): one verified, unique
 * address, changed only through a confirmation link. A closed account's member is told at it.
 */
import { env } from "cloudflare:test";
import {
  AccountEmail,
  EMAIL_CHANGE_FRESH_MINUTES,
  EMAIL_CONFIRM_HOURS,
  EMAIL_LINKS_A_DAY,
} from "@library/schema";
import { afterEach, describe, expect, it } from "vitest";
import { SIGN_IN_AGAIN } from "../src/account-email";
import { ADMIN_SESSION_TTL_MS, AdminService } from "../src/admin-service";
import { forgetSessions } from "../src/auth";
import { newId, randomToken, sha256Hex } from "../src/util";
import { SoftwareAuthenticator } from "./authenticator";
import {
  call,
  cookieFrom,
  createInvite,
  createUser,
  passkeyChecked,
  settleBackground,
  testEnv,
  WEB_ORIGIN,
} from "./helpers";
import { mailTo, refuseMail, sentMail, tokenIn } from "./mail";

const EXTENSION = env.EXTENSION_ORIGINS.split(",")[0] as string;
const address = (name: string) => `${name}-${newId().toLowerCase()}@example.test`;

const post = (path: string, body: unknown, cookie?: string) =>
  call(path, { method: "POST", body: JSON.stringify(body), ...(cookie ? { cookie } : {}) });
const emailOf = async (cookie: string) =>
  AccountEmail.parse(await (await call("/membership/email", { cookie })).json());
const confirm = (token: string) => post("/auth/email/confirm", { token });

/** A member who signed in a moment ago, with a passkey that checked who was using it. */
async function member(name: string) {
  const user = await createUser(name);
  await passkeyChecked(user.id);
  return user;
}

/** A member whose address is this one, confirmed. */
async function withEmail(name: string, email: string) {
  const user = await member(name);
  await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
    .bind(email, Date.now(), user.id)
    .run();
  return user;
}

afterEach(() => {
  refuseMail(null);
});

describe("an account's e-mail address", () => {
  it("is put on the account only when the link sent to it is opened", async () => {
    const ada = await member("Ada");
    expect(await emailOf(ada.cookie)).toEqual({ email: null, verified: false, pending: null });

    const to = address("ada");
    const asked = await post("/membership/email", { email: `  ${to.toUpperCase()}` }, ada.cookie);
    expect(asked.status).toBe(202);
    // Asked for, and nothing on the account yet.
    expect(AccountEmail.parse(await asked.json())).toEqual({
      email: null,
      verified: false,
      pending: to,
    });
    const message = mailTo(to);
    expect(message?.subject).toBe("Confirm your e-mail address for Ink & Wit");
    expect(message?.text).toContain(`${WEB_ORIGIN}/confirm-email#token=`);
    // Only the token's hash is stored.
    const stored = await env.DB.prepare(
      "SELECT token_hash, expires_at - created_at AS lasts FROM email_confirmations WHERE user_id = ?",
    )
      .bind(ada.id)
      .first<{ token_hash: string; lasts: number }>();
    expect(stored).toEqual({
      token_hash: await sha256Hex(tokenIn(message)),
      lasts: EMAIL_CONFIRM_HOURS * 3600_000,
    });

    // The link is opened anywhere, signed in or not.
    const confirmed = await confirm(tokenIn(message));
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toEqual({ email: to });
    expect(await emailOf(ada.cookie)).toEqual({ email: to, verified: true, pending: null });
    // It works once.
    expect((await confirm(tokenIn(message))).status).toBe(400);
  });

  it("keeps the address it has until the new one is confirmed, then tells the old one", async () => {
    const old = address("old");
    const bo = await withEmail("Bo", old);
    const next = address("new");
    await post("/membership/email", { email: next }, bo.cookie);
    expect(await emailOf(bo.cookie)).toEqual({ email: old, verified: true, pending: next });
    expect(mailTo(old)).toBeUndefined();

    expect((await confirm(tokenIn(mailTo(next)))).status).toBe(200);
    expect(await emailOf(bo.cookie)).toEqual({ email: next, verified: true, pending: null });
    expect(mailTo(old)?.subject).toBe("The e-mail address of your Ink & Wit account changed");
    // The notice does not say where the account went.
    expect(mailTo(old)?.text).not.toContain(next);
  });

  it("is asked for only from the web app's own session, after a passkey checked who uses it a moment ago", async () => {
    const before = sentMail.length;
    const refused = async (cookie: string) => {
      const response = await post("/membership/email", { email: address("cy") }, cookie);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: SIGN_IN_AGAIN });
    };
    // A session that is new, begun by a passkey that only showed someone was there: the
    // address is a way back into the account, so that is not enough.
    const present = await createUser("Only present");
    await refused(present.cookie);
    // A check longer ago than ten minutes: the web app asks for the passkey again.
    const cy = await member("Cy");
    await passkeyChecked(cy.id, Date.now() - (EMAIL_CHANGE_FRESH_MINUTES * 60_000 + 1000));
    await refused(cy.cookie);
    // How new the session itself is does not count.
    await env.DB.prepare("UPDATE sessions SET created_at = ? WHERE user_id = ?")
      .bind(Date.now(), cy.id)
      .run();
    await refused(cy.cookie);

    // The extension's token, however new, asks for nothing.
    const token = randomToken();
    await env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, client, created_at, expires_at) VALUES (?, ?, 'extension', ?, ?)",
    )
      .bind(await sha256Hex(token), cy.id, Date.now(), Date.now() + 3600_000)
      .run();
    const fromExtension = await call("/membership/email", {
      method: "POST",
      body: JSON.stringify({ email: address("cy") }),
      headers: { Origin: EXTENSION, Authorization: `Bearer ${token}` },
    });
    expect(fromExtension.status).toBe(403);
    expect(sentMail.length).toBe(before);
    expect((await emailOf(cy.cookie)).pending).toBeNull();
  });

  it("takes the passkey's own word for it: one that checked its user opens the change, one that did not does not", async () => {
    // A real registration and sign-in, not a session written into the table.
    const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
    const start = await post("/auth/register/options", {
      token: await createInvite(),
      name: "Key",
    });
    const registration = (await start.json()) as {
      challengeId: string;
      options: { challenge: string; user: { id: string }; rp: { id: string } };
    };
    const registered = await post("/auth/register/verify", {
      challengeId: registration.challengeId,
      response: await authenticator.register(registration.options),
      name: "Key",
    });
    // The passkey checked its user when the account was made: the address can be asked for.
    const first = cookieFrom(registered);
    expect((await post("/membership/email", { email: address("key") }, first)).status).toBe(202);

    const signIn = async (query: string, cookie: string) => {
      const asked = (await (await post(`/auth/sign-in/options${query}`, {})).json()) as {
        challengeId: string;
        options: { challenge: string };
      };
      return post(
        `/auth/sign-in/verify${query}`,
        { challengeId: asked.challengeId, response: await authenticator.signIn(asked.options) },
        cookie,
      );
    };
    // A security key with no PIN shows that someone touched it, not who. It signs in...
    authenticator.verifiesUser = false;
    const present = await signIn("", first);
    expect(present.status).toBe(200);
    const second = cookieFrom(present);
    // ...and that new session does not change the address.
    const refused = await post("/membership/email", { email: address("key") }, second);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: SIGN_IN_AGAIN });
    // The web app then asks the passkey to check its user, which this one cannot.
    expect((await signIn("?verify=user", second)).status).toBe(401);
    expect((await post("/membership/email", { email: address("key") }, second)).status).toBe(403);
    // With a PIN or a fingerprint on it, the same passkey opens the change.
    authenticator.verifiesUser = true;
    const checked = await signIn("?verify=user", second);
    expect(checked.status).toBe(200);
    expect(
      (await post("/membership/email", { email: address("key") }, cookieFrom(checked))).status,
    ).toBe(202);
  });

  it("is one account's only, and asking for an address tells nobody whose it is", async () => {
    const taken = address("taken");
    await withEmail("Di", taken);
    const ed = await member("Ed");
    // Asking for an address another account has is answered as for a free one.
    const asked = await post("/membership/email", { email: taken }, ed.cookie);
    const free = address("free");
    const askedFree = await post("/membership/email", { email: free }, ed.cookie);
    expect(asked.status).toBe(askedFree.status);
    expect(Object.keys(await asked.json())).toEqual(Object.keys(await askedFree.json()));
    // What went to the address is a notice to its account, with no link in it.
    const notice = mailTo(taken);
    expect(notice?.subject).toBe("Your e-mail address and Ink & Wit");
    expect(notice?.text).not.toMatch(/#token=|#invite=/);
    const stored = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM email_confirmations WHERE user_id = ? AND email = ?",
    )
      .bind(ed.id, taken)
      .first<{ n: number }>();
    expect(stored?.n).toBe(1);
    expect((await emailOf(ed.cookie)).email).toBeNull();
    // And when no message can be sent, both are refused alike.
    refuseMail("E_SENDER_DOMAIN_NOT_AVAILABLE");
    expect((await post("/membership/email", { email: taken }, ed.cookie)).status).toBe(503);
    expect((await post("/membership/email", { email: address("x") }, ed.cookie)).status).toBe(503);
    refuseMail(null);

    // Two accounts ask for the same free address; the first to confirm has it.
    const flo = await member("Flo");
    const wanted = address("wanted");
    await post("/membership/email", { email: wanted }, ed.cookie);
    const edToken = tokenIn(mailTo(wanted));
    await post("/membership/email", { email: wanted }, flo.cookie);
    const floToken = tokenIn(mailTo(wanted));
    expect((await confirm(floToken)).status).toBe(200);
    expect((await confirm(edToken)).status).toBe(409);
    expect((await emailOf(ed.cookie)).email).toBeNull();
    const holders = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE email = ?")
      .bind(wanted)
      .first<{ n: number }>();
    expect(holders?.n).toBe(1);
  });

  it("is confirmed by the latest link only, and within 24 hours", async () => {
    const gus = await member("Gus");
    const [first, second] = [address("first"), address("second")];
    await post("/membership/email", { email: first }, gus.cookie);
    await post("/membership/email", { email: second }, gus.cookie);
    // Asking again ends the link asked for before.
    expect((await confirm(tokenIn(mailTo(first)))).status).toBe(400);

    await env.DB.prepare("UPDATE email_confirmations SET expires_at = ? WHERE user_id = ?")
      .bind(Date.now() - 1, gus.id)
      .run();
    expect((await confirm(tokenIn(mailTo(second)))).status).toBe(400);
    expect((await confirm("not-a-token-not-a-token-not-a-token")).status).toBe(400);
  });

  it("is not used up by a refusal: a link opened while the account is paused works once it is open", async () => {
    const ida = await member("Ida");
    const wanted = address("ida");
    await post("/membership/email", { email: wanted }, ida.cookie);
    const token = tokenIn(mailTo(wanted));
    await env.DB.prepare("UPDATE users SET paused_at = ? WHERE id = ?")
      .bind(Date.now(), ida.id)
      .run();
    forgetSessions();
    expect((await confirm(token)).status).toBe(409);
    const row = await env.DB.prepare("SELECT email FROM users WHERE id = ?")
      .bind(ida.id)
      .first<{ email: string | null }>();
    expect(row?.email).toBeNull();

    await env.DB.prepare("UPDATE users SET paused_at = NULL WHERE id = ?").bind(ida.id).run();
    forgetSessions();
    expect((await confirm(token)).status).toBe(200);
    expect((await emailOf(ida.cookie)).email).toBe(wanted);
  });

  it("refuses what is not an address and the address the account already has, and keeps the earlier link when no mail could be sent", async () => {
    const mine = address("mine");
    const hal = await withEmail("Hal", mine);
    expect((await post("/membership/email", { email: "no at sign" }, hal.cookie)).status).toBe(400);
    expect((await post("/membership/email", { email: mine }, hal.cookie)).status).toBe(409);

    const earlier = address("earlier");
    await post("/membership/email", { email: earlier }, hal.cookie);
    refuseMail("E_SENDER_DOMAIN_NOT_AVAILABLE");
    const unsent = await post("/membership/email", { email: address("unsent") }, hal.cookie);
    expect(unsent.status).toBe(503);
    // Nothing changed: the link asked for before is still the one that waits, and it works.
    expect(await emailOf(hal.cookie)).toEqual({ email: mine, verified: true, pending: earlier });
    expect((await confirm(tokenIn(mailTo(earlier)))).status).toBe(200);
  });

  it("sends a member's confirmation links to no more than five addresses a day", async () => {
    const eve = await member("Eve");
    for (let n = 0; n < EMAIL_LINKS_A_DAY; n++)
      expect((await post("/membership/email", { email: address("eve") }, eve.cookie)).status).toBe(
        202,
      );
    const before = sentMail.length;
    const refused = await post("/membership/email", { email: address("eve") }, eve.cookie);
    expect(refused.status).toBe(429);
    expect(sentMail.length).toBe(before);
    // A day later the count starts again, and the day's old links are gone.
    await env.DB.prepare(
      "UPDATE email_confirmations SET created_at = created_at - ? WHERE user_id = ?",
    )
      .bind(86_400_000, eve.id)
      .run();
    expect((await post("/membership/email", { email: address("eve") }, eve.cookie)).status).toBe(
      202,
    );
    const kept = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM email_confirmations WHERE user_id = ?",
    )
      .bind(eve.id)
      .first<{ n: number }>();
    expect(kept?.n).toBe(1);
  });

  it("can be confirmed by a member whose invite was passed on as a link", async () => {
    const mine = address("unverified");
    const ida = await member("Ida");
    await env.DB.prepare("UPDATE users SET email = ? WHERE id = ?").bind(mine, ida.id).run();
    expect(await emailOf(ida.cookie)).toEqual({ email: mine, verified: false, pending: null });
    expect((await post("/membership/email", { email: mine }, ida.cookie)).status).toBe(202);
    await confirm(tokenIn(mailTo(mine)));
    expect(await emailOf(ida.cookie)).toEqual({ email: mine, verified: true, pending: null });
  });
});

describe("a member whose account is closed", () => {
  const ctx = {
    background: [] as Promise<unknown>[],
    waitUntil(promise: Promise<unknown>) {
      this.background.push(promise);
    },
    passThroughOnException() {},
    props: {},
  };

  it("is told at their confirmed address when an admin removes the account", async () => {
    const owner = await createUser("Owner");
    await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(owner.id).run();
    const token = randomToken();
    await env.DB.prepare(
      "INSERT INTO admin_sessions (token_hash, admin_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    )
      .bind(await sha256Hex(token), owner.id, Date.now(), Date.now() + ADMIN_SESSION_TTL_MS)
      .run();
    const service = new AdminService(ctx as unknown as ExecutionContext, testEnv);

    const to = address("removed");
    const member = await withEmail("Jo", to);
    const unconfirmed = await createUser("Kit");
    await env.DB.prepare("UPDATE users SET email = ? WHERE id = ?")
      .bind(address("kit"), unconfirmed.id)
      .run();
    const before = sentMail.length;

    // Pausing writes to no one.
    await service.changeMember(token, "pause", member.id);
    await Promise.all(ctx.background);
    expect(sentMail.length).toBe(before);

    const removed = await service.changeMember(token, "remove", member.id);
    await service.changeMember(token, "remove", unconfirmed.id);
    await Promise.all(ctx.background);
    expect(removed).toMatchObject({ state: "leaving" });
    expect(mailTo(to)?.subject).toBe("Your Ink & Wit account is closed");
    expect(mailTo(to)?.text).toContain("closed by the person who looks after it");
    // Only an address the member confirmed is written to.
    expect(sentMail.length).toBe(before + 1);
  });

  it("is told when they delete the account themselves, with how to keep it", async () => {
    const to = address("leaving");
    const member = await withEmail("Lee", to);
    const left = await post("/membership/leave", { name: "Lee" }, member.cookie);
    expect(left.status).toBe(200);
    await settleBackground();
    expect(mailTo(to)?.text).toContain("You deleted your Ink & Wit account");
    expect(mailTo(to)?.text).toContain("Keep my account");
  });
});
