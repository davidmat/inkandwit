/**
 * Open sign-up (decision 1254; docs/accounts.md): an account from an e-mail address alone, held
 * by a switch, a ceiling of its own, a day's messages and a small allowance, with an answer that
 * tells nobody whether an address is a member's.
 */
import { env } from "cloudflare:test";
import { SIGN_UP_DEFAULTS, SIGN_UP_MINUTES } from "@library/schema";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listInvites } from "../src/admin";
import { type Actor, actorOf } from "../src/admin-audit";
import { listRequests } from "../src/invite-requests";
import { memberLimits, roomFor } from "../src/limits";
import {
  A_DAY_FROM_ONE,
  callerOf,
  forgetSignUps,
  portalSignUp,
  sendSignUp,
  setSignUp,
  signUpRefused,
} from "../src/sign-up";
import { newId } from "../src/util";
import { SoftwareAuthenticator } from "./authenticator";
import { call, createUser, settleBackground, testEnv, WEB_ORIGIN } from "./helpers";
import { mailTo, refuseMail, sentMail, tokenIn } from "./mail";

const HOUR = SIGN_UP_MINUTES * 60_000;
const DAY = 86_400_000;
const address = (name: string) => `${name}-${newId().toLowerCase()}@example.test`;
const post = (path: string, body: unknown) =>
  call(path, { method: "POST", body: JSON.stringify(body) });
const SAME = { status: 202, body: { ok: true } };

async function ask(email: string) {
  const response = await post("/auth/sign-up", { email });
  const answer = { status: response.status, body: await response.json() };
  await settleBackground();
  return answer;
}

/** Makes the account a link is for, as the page does. */
async function join(token: string, name: string) {
  const start = await post("/auth/register/options", { token, name });
  if (start.status !== 200) return start;
  const { challengeId, options } = (await start.json()) as {
    challengeId: string;
    options: { challenge: string; user: { id: string } };
  };
  const made = await post("/auth/register/verify", {
    challengeId,
    name,
    response: await new SoftwareAuthenticator(WEB_ORIGIN).register(options),
  });
  await settleBackground();
  return made;
}

const accountAt = (email: string) =>
  env.DB.prepare(
    "SELECT id, admin, email_verified_at, invites_granted, monthly_budget_micro_eur AS budget FROM users WHERE email = ?",
  )
    .bind(email)
    .first<{
      id: string;
      admin: number;
      email_verified_at: number | null;
      invites_granted: number;
      budget: number;
    }>();

let actor: Actor;
// Other files of the shared database made no such account; these limits leave room for a file.
const OPEN = { open: true, ceiling: 1_000, aDay: 1_000, allowanceEur: 0.5 };
const clear = () => env.DB.prepare("DELETE FROM portal_settings WHERE key LIKE 'sign_up_%'").run();

beforeAll(async () => {
  const admin = await createUser("Sign-up admin");
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(admin.id).run();
  actor = await actorOf(env.DB, admin.id, "portal");
});
beforeEach(async () => {
  await setSignUp(env.DB, actor, OPEN);
});
afterEach(async () => {
  refuseMail(null);
  await clear();
});

describe("open sign-up", () => {
  it("is closed until an admin opens it", async () => {
    await clear();
    expect((await portalSignUp(env.DB)).settings).toEqual(SIGN_UP_DEFAULTS);
    const email = address("early");
    expect(await ask(email)).toMatchObject({ status: 403 });
    expect(await sendSignUp(testEnv, email)).toBe("not now");
    expect(mailTo(email)).toBeUndefined();
    const offer = async () => (await (await call("/auth/ways")).json()) as { signUp: boolean };
    expect((await offer()).signUp).toBe(false);
    await setSignUp(env.DB, actor, OPEN);
    expect((await offer()).signUp).toBe(true);
  });

  it("makes an account from an address, with its own allowance and no invitations", async () => {
    const email = address("ada");
    expect(await ask(` ${email.toUpperCase()} `)).toEqual(SAME);
    const token = tokenIn(mailTo(email));
    expect(await (await post("/auth/register/link", { token })).json()).toEqual({
      account: null,
      signUp: true,
    });
    expect((await join(token, "Ada")).status).toBe(200);
    expect(await accountAt(email)).toMatchObject({
      admin: 0,
      invites_granted: 0,
      budget: 500_000,
      email_verified_at: expect.any(Number),
    });
    // Once.
    expect((await join(token, "Again")).status).toBe(403);
  });

  it("answers an address that has an account alike, and sends it a notice without a link", async () => {
    const email = address("member");
    const member = await createUser("Member");
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = 1 WHERE id = ?")
      .bind(email, member.id)
      .run();
    expect(await ask(email)).toEqual(SAME);
    expect(mailTo(email)?.subject).toBe("You already have an Ink & Wit account");
    expect(mailTo(email)?.text).not.toContain("#invite=");
  });

  it("sends one address one message an hour and three a day, and a later one ends no earlier one", async () => {
    const email = address("often");
    const at = Date.now();
    expect(await sendSignUp(testEnv, email, null, at)).toBe("sent");
    const first = tokenIn(mailTo(email));
    expect(await sendSignUp(testEnv, email, null, at + HOUR - 1)).toBe("not now");
    expect(await sendSignUp(testEnv, email, null, at + HOUR)).toBe("sent");
    expect((await post("/auth/register/link", { token: first })).status).toBe(200);
    expect(await sendSignUp(testEnv, email, null, at + 2 * HOUR)).toBe("sent");
    expect(await sendSignUp(testEnv, email, null, at + 3 * HOUR)).toBe("not now");
  });

  it("stops at the day's messages, for every address, with requests made at once", async () => {
    const { sentToday } = await portalSignUp(env.DB);
    await setSignUp(env.DB, actor, { ...OPEN, aDay: sentToday + 2 });
    const before = sentMail.length;
    const became = await Promise.all(
      ["a", "b", "c", "d"].map((name) => sendSignUp(testEnv, address(name))),
    );
    expect(became.filter((what) => what === "sent")).toHaveLength(2);
    expect(sentMail.length - before).toBe(2);
    expect(await signUpRefused(env.DB)).toBe("full");
    // Not offered either, where somebody could only be refused (decision 1365).
    expect(await (await call("/auth/ways")).json()).toMatchObject({ signUp: false });
    expect(await ask(address("late"))).toMatchObject({ status: 403 });
    expect(await signUpRefused(env.DB, null, Date.now() + DAY + 1)).toBeNull();
  });

  it("lets one connection use up its own messages and nobody else's", async () => {
    const mine = await callerOf("2001:db8:1:2::1");
    // Another address of the same home is the same caller, and what is kept is no address.
    expect(await callerOf("2001:0db8:0001:0002:ffff:0:0:9")).toBe(mine);
    expect(mine).toMatch(/^[0-9a-f]{4}$/);
    const theirs = await callerOf("203.0.113.7");
    expect(theirs).not.toBe(mine);
    const at = Date.now();
    const became = await Promise.all(
      Array.from({ length: A_DAY_FROM_ONE + 2 }, () =>
        sendSignUp(testEnv, address("made-up"), mine, at),
      ),
    );
    expect(became.filter((what) => what === "sent")).toHaveLength(A_DAY_FROM_ONE);
    expect(await signUpRefused(env.DB, mine, at)).toBe("full");
    expect(await signUpRefused(env.DB, theirs, at)).toBeNull();
    await forgetSignUps(env.DB, at + DAY);
    expect(await signUpRefused(env.DB, mine, at)).toBeNull();
  });

  it("has a ceiling that counts links under way and accounts on their way out", async () => {
    const email = address("leaver");
    await ask(email);
    await join(tokenIn(mailTo(email)), "Leaver");
    await env.DB.prepare("UPDATE users SET paused_at = 1, removal_at = 9e15 WHERE email = ?")
      .bind(email)
      .run();
    // A day on, no link of this file can still be used: only accounts are left to count.
    const later = Date.now() + DAY + 4 * HOUR;
    const { accounts } = await portalSignUp(env.DB);
    await setSignUp(env.DB, actor, { ...OPEN, ceiling: accounts });
    expect(await signUpRefused(env.DB, null, later)).toBe("full");
    await setSignUp(env.DB, actor, { ...OPEN, ceiling: accounts + 1 });
    expect(await signUpRefused(env.DB, null, later)).toBeNull();
    const last = address("last");
    expect(await sendSignUp(testEnv, last, null, later)).toBe("sent");
    expect(await sendSignUp(testEnv, address("over"), null, later)).toBe("not now");
    // A link that is held while its account is being written keeps its place.
    await env.DB.prepare("UPDATE invites SET used_at = ?, used_by = 'held' WHERE email = ?")
      .bind(later, last)
      .run();
    expect(await sendSignUp(testEnv, address("over"), null, later)).toBe("not now");
  });

  it("takes no place from the people who are invited, and is on no list of invites", async () => {
    const at = Date.now();
    const places = async () => {
      let low = 1;
      let high = 10_000;
      // The smallest ceiling with room is one more than the places that are taken.
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const room = roomFor(middle, at);
        const has = await env.DB.prepare(`SELECT 1 AS room WHERE ${room.sql}`)
          .bind(...room.binds)
          .first();
        if (has) high = middle;
        else low = middle + 1;
      }
      return low;
    };
    const before = await places();
    const listed = (await listInvites(env.DB)).invites.length;
    const [joined, waiting] = [address("joined"), address("waiting")];
    await ask(joined);
    await join(tokenIn(mailTo(joined)), "Joined");
    await ask(waiting);
    // Somebody who also asked for an invitation can still be given one.
    await env.DB.prepare(
      "INSERT INTO invite_requests (id, email, words, created_at) VALUES (?, ?, NULL, ?)",
    )
      .bind(newId(), waiting, at)
      .run();
    const request = (await listRequests(env.DB)).waiting.find((row) => row.email === waiting);
    expect(request).toMatchObject({ known: null });
    await env.DB.prepare("DELETE FROM invite_requests WHERE email = ?").bind(waiting).run();
    expect(await places()).toBe(before);
    expect((await listInvites(env.DB)).invites.length).toBe(listed);
    expect((await memberLimits(env.DB)).memberCeiling).toBeGreaterThan(0);
  });

  it("keeps nothing of a message that was not taken, and deletes an unused link after a day", async () => {
    const email = address("lost");
    refuseMail("E_TEST");
    expect(await sendSignUp(testEnv, email)).toBe("not sent");
    refuseMail(null);
    const at = Date.now();
    expect(await sendSignUp(testEnv, email, null, at)).toBe("sent");
    const kept = () =>
      env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE email = ?")
        .bind(email)
        .first<{ n: number }>();
    await forgetSignUps(env.DB, at + DAY - 1);
    expect((await kept())?.n).toBe(1);
    await forgetSignUps(env.DB, at + DAY);
    expect((await kept())?.n).toBe(0);
  });

  it("refuses settings that are no such numbers", async () => {
    expect(await setSignUp(env.DB, actor, { ...OPEN, ceiling: -1 })).toHaveProperty("error");
    expect(await setSignUp(env.DB, actor, { ...OPEN, allowanceEur: Number.NaN })).toHaveProperty(
      "error",
    );
    expect((await portalSignUp(env.DB)).settings).toEqual(OPEN);
  });
});
