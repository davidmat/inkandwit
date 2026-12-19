/**
 * Invitations (milestone 19, criterion 7; docs/accounts.md): the admin invites by address without
 * limit, a member from a supply the admin sets and tops up. An invitation is e-mailed, lasts 14
 * days, works once, can be withdrawn and records who sent it, and none is made past the ceiling
 * on members.
 */
import { env } from "cloudflare:test";
import {
  AccountEmail,
  CreatedInvite,
  INVITATIONS_A_DAY,
  INVITE_DAYS,
  InviteList,
  MEMBER_LIMIT_DEFAULTS,
  MyInvites,
  UNUSED_INVITE_DAYS,
} from "@library/schema";
import { afterEach, describe, expect, it } from "vitest";
import type { Actor } from "../src/admin-audit";
import { forgetUnusedInvites, setInvitesLeft } from "../src/invites";
import { runJob } from "../src/jobs";
import { memberLimits, setMemberLimits } from "../src/limits";
import { changeMember } from "../src/members";
import { newId, randomToken, sha256Hex } from "../src/util";
import { SoftwareAuthenticator } from "./authenticator";
import { call, cookieFrom, createUser, passkeyChecked, testEnv, WEB_ORIGIN } from "./helpers";
import { mailTo, refuseMail, sentMail, tokenIn } from "./mail";

const EXTENSION = env.EXTENSION_ORIGINS.split(",")[0] as string;
const address = (name: string) => `${name}-${newId().toLowerCase()}@example.test`;

const post = (path: string, body: unknown, cookie?: string) =>
  call(path, { method: "POST", body: JSON.stringify(body), ...(cookie ? { cookie } : {}) });

async function createAdmin(name = "Owner") {
  const user = await createUser(name);
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(user.id).run();
  return { ...user, actor: { id: user.id, name, via: "portal" } satisfies Actor };
}

/** A member with this many invitations to give. */
async function member(name: string, invites: number) {
  const user = await createUser(name);
  await env.DB.prepare("UPDATE users SET invites_granted = ? WHERE id = ?")
    .bind(invites, user.id)
    .run();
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

const mine = async (cookie: string) =>
  MyInvites.parse(await (await call("/invites", { cookie })).json());
const emailOf = async (cookie: string) =>
  AccountEmail.parse(await (await call("/membership/email", { cookie })).json());

/** Members and open invitations now: what the ceiling is compared with. */
async function taken(): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM users WHERE removal_at IS NULL)
          + (SELECT COUNT(*) FROM invites WHERE user_id IS NULL AND used_at IS NULL
               AND revoked_at IS NULL AND expires_at > ?) AS n`,
  )
    .bind(Date.now())
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function setCeiling(ceiling: number) {
  await env.DB.prepare(
    "INSERT OR REPLACE INTO portal_settings (key, value, updated_at) VALUES ('member_ceiling', ?, 0)",
  )
    .bind(String(ceiling))
    .run();
}

afterEach(async () => {
  refuseMail(null);
  // The test database's own ceiling: every file makes accounts in it.
  await setCeiling(10_000);
});

describe("an admin's invite", () => {
  it("is e-mailed to its address with a link that exists nowhere else, and lasts 14 days", async () => {
    const owner = await createAdmin();
    const to = address("ada");
    const response = await post("/admin/invites", { email: ` ${to.toUpperCase()} ` }, owner.cookie);
    expect(response.status).toBe(201);
    const { invite, link } = CreatedInvite.parse(await response.json());
    // E-mailed, so the answer has no link: only the person at that address holds it.
    expect(link).toBeNull();
    expect(invite).toMatchObject({ email: to, sent: true, invitedBy: "Owner", usedAt: null });
    expect(invite.expiresAt - invite.createdAt).toBe(INVITE_DAYS * 86_400_000);
    expect(INVITE_DAYS).toBe(14);

    const message = mailTo(to);
    expect(message?.subject).toBe("Your invitation to Ink & Wit");
    expect(message?.text).toContain("goes by the name “Owner” there");
    expect(message?.text).toContain(`${WEB_ORIGIN}/register#invite=`);
    // Only the token's hash is stored, with who sent it.
    const stored = await env.DB.prepare(
      "SELECT token_hash, created_by, from_supply FROM invites WHERE id = ?",
    )
      .bind(invite.id)
      .first<{ token_hash: string; created_by: string; from_supply: number }>();
    expect(stored).toEqual({
      token_hash: await sha256Hex(tokenIn(message)),
      created_by: owner.id,
      from_supply: 0,
    });
  });

  it("makes an account with that address, verified, and a new member's supply of invitations", async () => {
    const owner = await createAdmin();
    const to = address("grace");
    await post("/admin/invites", { email: to }, owner.cookie);
    const registered = await register(tokenIn(mailTo(to)), "Grace");
    expect(registered.status).toBe(200);
    const cookie = cookieFrom(registered);
    // The link was only in the message, so whoever used it reads that address.
    expect(await emailOf(cookie)).toEqual({ email: to, verified: true, pending: null });
    expect((await mine(cookie)).left).toBe(MEMBER_LIMIT_DEFAULTS.newMemberInvites);
    // It works once.
    expect((await register(tokenIn(mailTo(to)), "Grace again")).status).toBe(403);
    const list = InviteList.parse(
      await (await call("/admin/invites", { cookie: owner.cookie })).json(),
    );
    expect(list.invites.find((i) => i.email === to)).toMatchObject({
      usedBy: "Grace",
      invitedBy: "Owner",
    });
  });

  it("is a link to pass on when the mail service does not take the message, and the address then waits to be confirmed", async () => {
    const owner = await createAdmin();
    const to = address("lin");
    refuseMail("E_SENDER_DOMAIN_NOT_AVAILABLE");
    const { invite, link } = CreatedInvite.parse(
      await (await post("/admin/invites", { email: to }, owner.cookie)).json(),
    );
    expect(invite).toMatchObject({ email: to, sent: false });
    expect(link?.startsWith(`${WEB_ORIGIN}/register#invite=`)).toBe(true);
    // The log says what happened: an invite for an address, whose link the admin was shown.
    const { results } = await env.DB.prepare(
      "SELECT action, after FROM admin_audit WHERE subject = ? ORDER BY seq",
    )
      .bind(invite.id)
      .all<{ action: string; after: string | null }>();
    expect(results.map((r) => r.action)).toEqual(["invite.create", "invite.unsent"]);
    expect(JSON.parse(results[0]?.after ?? "{}")).toMatchObject({ addressed: true });
    const registered = await register(new URL(link as string).hash.replace("#invite=", ""), "Lin");
    // The admin passed the link on, so nothing shows that the address reaches this person.
    expect(await emailOf(cookieFrom(registered))).toEqual({
      email: to,
      verified: false,
      pending: null,
    });
  });

  it("reserves nothing for an address nobody confirmed: whoever shows it is theirs takes it", async () => {
    const owner = await createAdmin();
    const to = address("mistyped");
    const byHand = async (name: string) => {
      refuseMail("E_SENDER_DOMAIN_NOT_AVAILABLE");
      const { link } = CreatedInvite.parse(
        await (await post("/admin/invites", { email: to }, owner.cookie)).json(),
      );
      refuseMail(null);
      return cookieFrom(await register(new URL(link as string).hash.replace("#invite=", ""), name));
    };
    // The admin typed an address and passed the link on by hand, twice: each account carries the
    // address, and neither has shown that it reaches them.
    const first = await byHand("First");
    const second = await byHand("Second");
    const carried = { email: to, verified: false, pending: null };
    expect(await emailOf(first)).toEqual(carried);
    expect(await emailOf(second)).toEqual(carried);

    // So it is nobody's yet. A third member, whose address it really is, asks for it and is
    // sent the link itself, not the notice that goes to an address that has an account.
    const real = await createUser("Real");
    await passkeyChecked(real.id);
    expect((await post("/membership/email", { email: to }, real.cookie)).status).toBe(202);
    expect(mailTo(to)?.subject).toBe("Confirm your e-mail address for Ink & Wit");
    expect((await post("/auth/email/confirm", { token: tokenIn(mailTo(to)) })).status).toBe(200);
    expect(await emailOf(real.cookie)).toEqual({ email: to, verified: true, pending: null });
    // The accounts that only carried it are left without an address, to add their own.
    const none = { email: null, verified: false, pending: null };
    expect(await emailOf(first)).toEqual(none);
    expect(await emailOf(second)).toEqual(none);
    // Now it is one account's, and an invite for it is refused.
    expect((await post("/admin/invites", { email: to }, owner.cookie)).status).toBe(409);
  });

  it("gives an e-mailed invite's address to the account it opens, also when another only carried it", async () => {
    const owner = await createAdmin();
    const to = address("carried");
    refuseMail("E_SENDER_DOMAIN_NOT_AVAILABLE");
    const { link } = CreatedInvite.parse(
      await (await post("/admin/invites", { email: to }, owner.cookie)).json(),
    );
    refuseMail(null);
    const carrier = cookieFrom(
      await register(new URL(link as string).hash.replace("#invite=", ""), "Carrier"),
    );
    expect(await emailOf(carrier)).toEqual({ email: to, verified: false, pending: null });
    // The same address is invited again, and this time the message reaches it.
    expect((await post("/admin/invites", { email: to }, owner.cookie)).status).toBe(201);
    const holder = cookieFrom(await register(tokenIn(mailTo(to)), "Holder"));
    expect(await emailOf(holder)).toEqual({ email: to, verified: true, pending: null });
    expect(await emailOf(carrier)).toEqual({ email: null, verified: false, pending: null });
  });

  it("is not made for an address that has an account or an open invite", async () => {
    const owner = await createAdmin();
    const to = address("twice");
    expect((await post("/admin/invites", { email: to }, owner.cookie)).status).toBe(201);
    const again = await post("/admin/invites", { email: to }, owner.cookie);
    expect(again.status).toBe(409);
    await register(tokenIn(mailTo(to)), "Twice");
    expect((await post("/admin/invites", { email: to }, owner.cookie)).status).toBe(409);
    expect((await post("/admin/invites", { email: "not an address" }, owner.cookie)).status).toBe(
      400,
    );
  });

  it("leaves neither the address nor the note in the audit log", async () => {
    const owner = await createAdmin();
    const to = address("quiet");
    const { invite } = CreatedInvite.parse(
      await (await post("/admin/invites", { email: to, note: "my cousin" }, owner.cookie)).json(),
    );
    const { results } = await env.DB.prepare(
      "SELECT action, subject, before, after FROM admin_audit WHERE subject = ?",
    )
      .bind(invite.id)
      .all<{ action: string; after: string }>();
    expect(results.map((r) => r.action)).toEqual(["invite.create"]);
    expect(JSON.parse(results[0]?.after ?? "{}")).toEqual({
      expiresAt: invite.expiresAt,
      addressed: true,
    });
    expect(JSON.stringify(results)).not.toContain("example.test");
    expect(JSON.stringify(results)).not.toContain("cousin");
  });
});

describe("a member's invitations", () => {
  it("come from a supply: each one sent is e-mailed in the member's name and records who sent it", async () => {
    const ada = await member("Ada", 2);
    expect(await mine(ada.cookie)).toEqual({ invites: [], left: 2 });
    const to = address("friend");
    const sent = await post("/invites", { email: to }, ada.cookie);
    expect(sent.status).toBe(201);
    const after = MyInvites.parse(await sent.json());
    expect(after.left).toBe(1);
    expect(after.invites).toHaveLength(1);
    expect(after.invites[0]).toMatchObject({ email: to, state: "open" });
    expect((after.invites[0]?.expiresAt ?? 0) - (after.invites[0]?.createdAt ?? 0)).toBe(
      14 * 86_400_000,
    );
    expect(mailTo(to)?.text).toContain("goes by the name “Ada” there");
    // The member is never shown the link.
    expect(JSON.stringify(after)).not.toContain(tokenIn(mailTo(to)));
    const stored = await env.DB.prepare(
      "SELECT created_by, from_supply, sent_at FROM invites WHERE id = ?",
    )
      .bind(after.invites[0]?.id)
      .first<{ created_by: string; from_supply: number; sent_at: number | null }>();
    expect(stored).toMatchObject({ created_by: ada.id, from_supply: 1 });
    expect(stored?.sent_at).not.toBeNull();

    // The friend joins: the invitation is used, and stays spent.
    const registered = await register(tokenIn(mailTo(to)), "Friend");
    expect(registered.status).toBe(200);
    expect(await emailOf(cookieFrom(registered))).toMatchObject({ email: to, verified: true });
    const used = await mine(ada.cookie);
    expect(used.invites[0]?.state).toBe("used");
    expect(used.left).toBe(1);
  });

  it("stop when the supply is used up, until the admin tops it up", async () => {
    const owner = await createAdmin();
    const bo = await member("Bo", 1);
    expect((await post("/invites", { email: address("one") }, bo.cookie)).status).toBe(201);
    const none = await post("/invites", { email: address("two") }, bo.cookie);
    expect(none.status).toBe(409);
    expect(await none.json()).toEqual({ error: "You have no invitations left." });

    expect(await setInvitesLeft(env.DB, owner.actor, bo.id, 2)).toEqual({ left: 2 });
    expect((await mine(bo.cookie)).left).toBe(2);
    expect((await post("/invites", { email: address("two") }, bo.cookie)).status).toBe(201);
    expect((await mine(bo.cookie)).left).toBe(1);
    // The top-up is in the audit log with numbers only.
    const record = await env.DB.prepare(
      "SELECT before, after FROM admin_audit WHERE action = 'member.invites' AND subject = ?",
    )
      .bind(bo.id)
      .first<{ before: string; after: string }>();
    expect(record).toEqual({ before: '{"left":0}', after: '{"left":2}' });
    expect(await setInvitesLeft(env.DB, owner.actor, bo.id, 101)).toHaveProperty("error");
    expect(await setInvitesLeft(env.DB, owner.actor, "no-such-member", 1)).toEqual({
      error: "no such member",
    });
  });

  it("come back when one is withdrawn or expires, and a withdrawn link no longer works", async () => {
    const cy = await member("Cy", 2);
    const [first, second] = [address("first"), address("second")];
    await post("/invites", { email: first }, cy.cookie);
    const both = MyInvites.parse(
      await (await post("/invites", { email: second }, cy.cookie)).json(),
    );
    expect(both.left).toBe(0);
    const idOf = (email: string) => both.invites.find((i) => i.email === email)?.id as string;

    const withdrawn = await call(`/invites/${idOf(first)}`, {
      method: "DELETE",
      cookie: cy.cookie,
    });
    expect(withdrawn.status).toBe(200);
    const afterWithdraw = MyInvites.parse(await withdrawn.json());
    expect(afterWithdraw.left).toBe(1);
    expect(afterWithdraw.invites.find((i) => i.email === first)?.state).toBe("withdrawn");
    expect((await register(tokenIn(mailTo(first)), "Too late")).status).toBe(403);

    await env.DB.prepare("UPDATE invites SET expires_at = ? WHERE id = ?")
      .bind(Date.now() - 1, idOf(second))
      .run();
    const afterExpiry = await mine(cy.cookie);
    expect(afterExpiry.left).toBe(2);
    expect(afterExpiry.invites.find((i) => i.email === second)?.state).toBe("expired");
    expect((await register(tokenIn(mailTo(second)), "Too late")).status).toBe(403);
  });

  it("are no more than ten messages a day, however often one is withdrawn and sent again", async () => {
    const flo = await member("Flo", 1);
    for (let n = 0; n < INVITATIONS_A_DAY; n++) {
      const sent = await post("/invites", { email: address("flo") }, flo.cookie);
      expect(sent.status).toBe(201);
      const { invites } = MyInvites.parse(await sent.json());
      const open = invites.find((invite) => invite.state === "open");
      await call(`/invites/${open?.id}`, { method: "DELETE", cookie: flo.cookie });
    }
    // The invitation is back in the supply, and the day's messages are used up.
    expect((await mine(flo.cookie)).left).toBe(1);
    const before = sentMail.length;
    const refused = await post("/invites", { email: address("flo") }, flo.cookie);
    expect(refused.status).toBe(429);
    expect(sentMail.length).toBe(before);
    await env.DB.prepare("UPDATE invites SET created_at = created_at - ? WHERE created_by = ?")
      .bind(86_400_000, flo.id)
      .run();
    expect((await post("/invites", { email: address("flo") }, flo.cookie)).status).toBe(201);
  });

  it("open nothing while their sender's account is paused or leaving, and work again when it is open", async () => {
    const admin = await createAdmin();
    const dee = await member("Dee", 1);
    const invited = address("invited");
    expect((await post("/invites", { email: invited }, dee.cookie)).status).toBe(201);
    const token = tokenIn(mailTo(invited));

    await changeMember(env.DB, admin.actor, "pause", dee.id);
    expect((await register(token, "Too soon")).status).toBe(403);
    await changeMember(env.DB, admin.actor, "resume", dee.id);
    await changeMember(env.DB, admin.actor, "remove", dee.id);
    expect((await register(token, "Too soon")).status).toBe(403);

    await changeMember(env.DB, admin.actor, "restore", dee.id);
    expect((await register(token, "In time")).status).toBe(200);
  });

  it("tell the member nothing about who is a member: an address with an account is answered like any other", async () => {
    const di = await member("Di", 3);
    const known = address("known");
    const holder = await createUser("Holder");
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
      .bind(known, Date.now(), holder.id)
      .run();
    const toMember = await post("/invites", { email: known }, di.cookie);
    const toStranger = await post("/invites", { email: address("stranger") }, di.cookie);
    expect(toMember.status).toBe(toStranger.status);
    const listed = MyInvites.parse(await toMember.json());
    // It is kept and counted like any invitation, and shown as open.
    expect(listed.left).toBe(2);
    expect(listed.invites.find((invite) => invite.email === known)?.state).toBe("open");
    // The address gets a notice that names who invited, with no link: no second account is made.
    const notice = mailTo(known);
    expect(notice?.subject).toBe("An invitation to Ink & Wit, where you already are");
    expect(notice?.text).toContain("goes by the name “Di” there");
    expect(notice?.text).not.toMatch(/#invite=/);
    // When no message can be sent, both are refused alike and use nothing up.
    refuseMail("E_SENDER_DOMAIN_NOT_AVAILABLE");
    const other = await createUser("Other holder");
    const second = address("second-known");
    await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
      .bind(second, Date.now(), other.id)
      .run();
    expect((await post("/invites", { email: second }, di.cookie)).status).toBe(503);
    expect((await post("/invites", { email: address("unsent") }, di.cookie)).status).toBe(503);
    expect((await mine(di.cookie)).left).toBe(1);
  });

  it("are one to an address from each member, and the link opened second finds the account there", async () => {
    const [eli, fay] = [await member("Eli", 2), await member("Fay", 2)];
    const to = address("both");
    expect((await post("/invites", { email: to }, eli.cookie)).status).toBe(201);
    const first = tokenIn(mailTo(to));
    // The same member, the same address: refused with what the member already knows.
    const again = await post("/invites", { email: to }, eli.cookie);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "You have already invited this address." });
    expect((await mine(eli.cookie)).left).toBe(1);
    // Another member is not told that an invitation is out, and theirs is sent too.
    expect((await post("/invites", { email: to }, fay.cookie)).status).toBe(201);
    const second = tokenIn(mailTo(to));
    expect(second).not.toBe(first);
    expect((await register(second, "Both")).status).toBe(200);
    expect((await register(first, "Both again")).status).toBe(403);
    expect((await post("/invites", { email: "nobody" }, eli.cookie)).status).toBe(400);
  });

  it("use nothing up when the mail service does not take the message", async () => {
    const ed = await member("Ed", 1);
    const before = sentMail.length;
    refuseMail("E_SENDER_DOMAIN_NOT_AVAILABLE");
    const refused = await post("/invites", { email: address("later") }, ed.cookie);
    expect(refused.status).toBe(503);
    expect(sentMail.length).toBe(before);
    expect(await mine(ed.cookie)).toEqual({ invites: [], left: 1 });
  });

  it("are sent only from the web app's own session, and withdrawn only by their sender", async () => {
    const flo = await member("Flo", 2);
    const token = randomToken();
    await env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, client, created_at, expires_at) VALUES (?, ?, 'extension', ?, ?)",
    )
      .bind(await sha256Hex(token), flo.id, Date.now(), Date.now() + 3600_000)
      .run();
    const fromExtension = await call("/invites", {
      method: "POST",
      body: JSON.stringify({ email: address("ext") }),
      headers: { Origin: EXTENSION, Authorization: `Bearer ${token}` },
    });
    expect(fromExtension.status).toBe(403);

    const sent = MyInvites.parse(
      await (await post("/invites", { email: address("mine") }, flo.cookie)).json(),
    );
    const other = await member("Gus", 1);
    const notTheirs = await call(`/invites/${sent.invites[0]?.id}`, {
      method: "DELETE",
      cookie: other.cookie,
    });
    expect(notTheirs.status).toBe(404);
    expect((await mine(flo.cookie)).invites[0]?.state).toBe("open");
    expect(await mine(other.cookie)).toEqual({ invites: [], left: 1 });
  });
});

describe("an invite nobody used", () => {
  it("is deleted 30 days after it expired or was withdrawn, with its address, by the removals step", async () => {
    const day = 86_400_000;
    const at = Date.now();
    const dee = await member("Dee", 6);
    const sent = async (name: string) => {
      const email = address(name);
      const all = MyInvites.parse(await (await post("/invites", { email }, dee.cookie)).json());
      return { email, id: all.invites.find((i) => i.email === email)?.id as string };
    };
    const [open, expired, longExpired, withdrawn, longWithdrawn, used] = [
      await sent("open"),
      await sent("expired"),
      await sent("long-expired"),
      await sent("withdrawn"),
      await sent("long-withdrawn"),
      await sent("used"),
    ];
    const set = (column: string, value: number, id: string) =>
      env.DB.prepare(`UPDATE invites SET ${column} = ? WHERE id = ?`).bind(value, id).run();
    await set("expires_at", at - day, expired.id);
    await set("expires_at", at - UNUSED_INVITE_DAYS * day - 1000, longExpired.id);
    await set("revoked_at", at - day, withdrawn.id);
    await set("revoked_at", at - UNUSED_INVITE_DAYS * day - 1000, longWithdrawn.id);
    // One that was used stays however old it is: it is how its member joined.
    expect((await register(tokenIn(mailTo(used.email)), "Joined")).status).toBe(200);
    await set("expires_at", at - 400 * day, used.id);

    const before = await mine(dee.cookie);
    const counts = await runJob(testEnv, "removals", false);
    expect(counts.invites).toBeGreaterThanOrEqual(2);
    const kept = (
      await env.DB.prepare("SELECT id FROM invites WHERE created_by = ?").bind(dee.id).all<{
        id: string;
      }>()
    ).results.map((row) => row.id);
    expect(kept.sort()).toEqual([open.id, expired.id, withdrawn.id, used.id].sort());
    // The addresses went with them.
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE email IN (?, ?)")
        .bind(longExpired.email, longWithdrawn.email)
        .first(),
    ).toEqual({ n: 0 });
    // What the member has left is as it was: a supply counts open and used invitations only.
    expect((await mine(dee.cookie)).left).toBe(before.left);
    expect(UNUSED_INVITE_DAYS).toBe(30);
    // Safe to run twice.
    expect(await forgetUnusedInvites(env.DB)).toBe(0);
  });
});

describe("the ceiling on members", () => {
  it("counts members and open invitations, and stops the admin's invites and a member's alike", async () => {
    const owner = await createAdmin();
    const hal = await member("Hal", 5);
    // Room for exactly one more.
    await setCeiling((await taken()) + 1);
    expect((await post("/invites", { email: address("last") }, hal.cookie)).status).toBe(201);

    const full = await post("/invites", { email: address("over") }, hal.cookie);
    expect(full.status).toBe(409);
    expect(await full.json()).toEqual({ error: "There is no room for new members just now." });
    const admins = await post("/admin/invites", { email: address("over") }, owner.cookie);
    expect(admins.status).toBe(409);
    expect(((await admins.json()) as { error: string }).error).toContain("ceiling");
    // Nothing was written for either, and the member's supply is as it was.
    expect((await mine(hal.cookie)).left).toBe(4);

    // Withdrawing the open one makes room again.
    const { invites } = await mine(hal.cookie);
    await call(`/invites/${invites[0]?.id}`, { method: "DELETE", cookie: hal.cookie });
    expect((await post("/admin/invites", { email: address("room") }, owner.cookie)).status).toBe(
      201,
    );
  });

  it("is set by the admin with a new member's supply, and recorded", async () => {
    const owner = await createAdmin();
    const before = await memberLimits(env.DB);
    const set = await setMemberLimits(env.DB, owner.actor, {
      memberCeiling: 9_999,
      newMemberInvites: 5,
    });
    expect(set).toEqual({ memberCeiling: 9_999, newMemberInvites: 5 });
    expect(await memberLimits(env.DB)).toEqual(set);
    const record = await env.DB.prepare(
      "SELECT before, after FROM admin_audit WHERE action = 'limits.set' AND admin_id = ?",
    )
      .bind(owner.id)
      .first<{ before: string; after: string }>();
    expect(JSON.parse(record?.before ?? "{}")).toEqual(before);
    expect(JSON.parse(record?.after ?? "{}")).toEqual(set);

    // A new member starts with what is set now.
    const to = address("five");
    await post("/admin/invites", { email: to }, owner.cookie);
    const registered = await register(tokenIn(mailTo(to)), "Five");
    expect((await mine(cookieFrom(registered))).left).toBe(5);

    expect(await setMemberLimits(env.DB, owner.actor, { memberCeiling: 0 })).toHaveProperty(
      "error",
    );
    await env.DB.prepare("DELETE FROM portal_settings WHERE key = 'new_member_invites'").run();
    expect((await memberLimits(env.DB)).newMemberInvites).toBe(
      MEMBER_LIMIT_DEFAULTS.newMemberInvites,
    );
    expect(MEMBER_LIMIT_DEFAULTS).toEqual({ memberCeiling: 25, newMemberInvites: 3 });
  });
});
