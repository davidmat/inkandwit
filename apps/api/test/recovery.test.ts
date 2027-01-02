/**
 * Getting back into an account whose passkeys are lost (milestone 19, criterion 10;
 * docs/accounts.md, decision 813): a link at the account's confirmed address that makes one new
 * passkey, once and for one hour, and an answer that tells nobody whether an address is a
 * member's.
 */
import { env } from "cloudflare:test";
import {
  InviteLink,
  PASSKEYS_BY_LINK,
  PASSKEYS_MAX,
  RECOVERY_HOLD_DAYS,
  RECOVERY_MINUTES,
  SignInWays,
} from "@library/schema";
import { afterEach, describe, expect, it } from "vitest";
import { listInvites, revokeInvite } from "../src/admin";
import { NO_ROOM_FOR_A_PASSKEY } from "../src/auth";
import { forgetRecoveryLinks, sendRecovery } from "../src/recovery";
import { newId, sha256Hex } from "../src/util";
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
import { EVERYTHING, openEverything } from "./opened";

const address = (name: string) => `${name}-${newId().toLowerCase()}@example.test`;
const post = (path: string, body: unknown, cookie?: string) =>
  call(path, { method: "POST", body: JSON.stringify(body), ...(cookie ? { cookie } : {}) });

/** A member whose confirmed address is this one. */
async function withEmail(name: string, email: string, verified = true) {
  const user = await createUser(name);
  await env.DB.prepare("UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?")
    .bind(email, verified ? Date.now() : null, user.id)
    .run();
  return user;
}

/** Asks as the web app's page does, and waits for what happens after the answer. */
async function ask(email: string) {
  const response = await post("/auth/recover", { email });
  const answer = { status: response.status, body: await response.json() };
  await settleBackground();
  return answer;
}

const linkOf = (token: string) => post("/auth/register/link", { token });

/** Makes a passkey with a link that names an account: no name is typed. */
async function addPasskeyWith(token: string, authenticator: SoftwareAuthenticator) {
  const start = await post("/auth/register/options", { token });
  if (start.status !== 200) return start;
  const { challengeId, options } = (await start.json()) as {
    challengeId: string;
    options: { challenge: string; user: { id: string } };
  };
  const made = await post("/auth/register/verify", {
    challengeId,
    response: await authenticator.register(options),
  });
  // The account is told of its new passkey after the answer: the notice belongs to this test.
  await settleBackground();
  return made;
}

async function signIn(authenticator: SoftwareAuthenticator) {
  const asked = (await (await post("/auth/sign-in/options", {})).json()) as {
    challengeId: string;
    options: { challenge: string };
  };
  return post("/auth/sign-in/verify", {
    challengeId: asked.challengeId,
    response: await authenticator.signIn(asked.options),
  });
}

const SUBJECT = "A way back into your Ink & Wit account";
const HOUR = RECOVERY_MINUTES * 60_000;
const SAME = { status: 202, body: { ok: true } };

afterEach(() => {
  refuseMail(null);
});

describe("a recovery link", () => {
  it("is sent to the account's confirmed address and makes one new passkey, once", async () => {
    const to = address("ada");
    const ada = await withEmail("Ada", to);
    // Typed as people type: the address is one whatever its case or the space around it.
    expect(await ask(`  ${to.toUpperCase()} `)).toEqual(SAME);

    const mail = mailTo(to);
    expect(mail?.subject).toBe(SUBJECT);
    expect(mail?.text).toContain(`within ${RECOVERY_MINUTES} minutes`);
    expect(mail?.text).toContain(`${WEB_ORIGIN}/register#invite=`);
    const token = tokenIn(mail);
    // Only the token's hash is kept, with the hour it works for.
    const row = await env.DB.prepare(
      "SELECT user_id, recovery, email, created_at, expires_at FROM invites WHERE token_hash = ?",
    )
      .bind(await sha256Hex(token))
      .first<{
        user_id: string;
        recovery: number;
        email: string | null;
        created_at: number;
        expires_at: number;
      }>();
    expect(row).toMatchObject({ user_id: ada.id, recovery: 1, email: null });
    expect((row?.expires_at ?? 0) - (row?.created_at ?? 0)).toBe(RECOVERY_MINUTES * 60_000);

    // The page the link opens learns that it adds a passkey to an account, and asks for no name.
    const link = await linkOf(token);
    expect(link.status).toBe(200);
    expect(InviteLink.parse(await link.json())).toEqual({ account: "Ada" });

    const authenticator = new SoftwareAuthenticator(WEB_ORIGIN);
    const added = await addPasskeyWith(token, authenticator);
    expect(added.status).toBe(200);
    expect(await added.json()).toEqual({ id: ada.id, name: "Ada" });
    // Signed in at once, as the same account, and the new passkey signs in from now on.
    expect(await (await call("/me", { cookie: cookieFrom(added) })).json()).toMatchObject({
      id: ada.id,
    });
    expect((await signIn(authenticator)).status).toBe(200);
    // The account's address hears that a passkey was added.
    await settleBackground();
    expect(mailTo(to)?.subject).toBe("The ways to sign in to your Ink & Wit account changed");
    expect(mailTo(to)?.text).toContain("A passkey was added");

    // Once: the link opens nothing a second time.
    expect((await linkOf(token)).status).toBe(403);
    expect((await addPasskeyWith(token, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(403);
  });

  it("lets whoever read the mailbox in, and not take the account over", async () => {
    // Eve has a passkey and is signed in. A stranger who can read her mailbox asks for a link.
    const to = address("eve");
    const eve = await withEmail("Eve", to);
    const old = new SoftwareAuthenticator(WEB_ORIGIN);
    const byHand = await createInvite(HOUR, eve.id);
    expect((await addPasskeyWith(byHand, old)).status).toBe(200);
    await ask(to);
    const open = await openEverything(eve.id);
    const stranger = new SoftwareAuthenticator(WEB_ORIGIN);
    const added = await addPasskeyWith(tokenIn(mailTo(to)), stranger);
    expect(await open()).toEqual([]);
    const theirs = cookieFrom(added);
    expect(mailTo(to)?.text).toContain(`For ${RECOVERY_HOLD_DAYS} days`);
    // Every other device is signed out: a lost one cannot be, by removing its passkey, for days.
    expect((await call("/me", { cookie: eve.cookie })).status).toBe(401);

    const passkeys = async (cookie: string) =>
      SignInWays.parse(await (await call("/membership/ways", { cookie })).json()).passkeys;
    const mine = (await passkeys(theirs)).sort((a, b) => a.createdAt - b.createdAt)[0]
      ?.id as string;
    const remove = (id: string, cookie: string) =>
      call(`/membership/passkeys/${encodeURIComponent(id)}`, { method: "DELETE", cookie });
    const heldBack = async (cookie: string) => {
      const removal = await remove(mine, cookie);
      expect(removal.status).toBe(409);
      expect(((await removal.json()) as { error: string }).error).toMatch(
        /cannot remove a way to sign in until \d+ \w+\./,
      );
      const move = await post("/membership/email", { email: address("elsewhere") }, cookie);
      expect(move.status).toBe(409);
      expect(((await move.json()) as { error: string }).error).toContain("cannot change");
    };
    await heldBack(theirs);
    // Nor by signing in again, nor with one more passkey made meanwhile.
    await heldBack(cookieFrom(await signIn(stranger)));
    const another = new SoftwareAuthenticator(WEB_ORIGIN);
    const start = (await (await post("/membership/passkeys/options", {}, theirs)).json()) as {
      challengeId: string;
      options: { challenge: string; user: { id: string } };
    };
    const more = await post(
      "/membership/passkeys/verify",
      { challengeId: start.challengeId, response: await another.register(start.options) },
      theirs,
    );
    expect(more.status).toBe(201);
    await heldBack(cookieFrom(await signIn(another)));

    // Eve signs in with the passkey she had, and puts the stranger out. What is open then
    // ends with the passkey, as for any removal.
    const opened = await openEverything(eve.id);
    const hers = cookieFrom(await signIn(old));
    for (const { id } of (await passkeys(hers)).filter((p) => p.id !== mine))
      expect((await remove(id, hers)).status).toBe(200);
    expect((await signIn(stranger)).status).toBe(401);
    expect((await call("/me", { cookie: theirs })).status).toBe(401);
    expect(await opened()).toEqual([]);
    await settleBackground();
  });

  it("holds its passkey for some days only", async () => {
    const to = address("flo");
    const flo = await withEmail("Flo", to);
    const lost = new SoftwareAuthenticator(WEB_ORIGIN);
    await addPasskeyWith(await createInvite(HOUR, flo.id), lost);
    await ask(to);
    const cookie = cookieFrom(
      await addPasskeyWith(tokenIn(mailTo(to)), new SoftwareAuthenticator(WEB_ORIGIN)),
    );
    const held = await env.DB.prepare(
      "SELECT id, held_until FROM credentials WHERE user_id = ? ORDER BY held_until",
    )
      .bind(flo.id)
      .all<{ id: string; held_until: number | null }>();
    expect(held.results[0]?.held_until).toBeNull();
    expect(((held.results[1]?.held_until ?? 0) - Date.now()) / 86_400_000).toBeCloseTo(
      RECOVERY_HOLD_DAYS,
      1,
    );
    await env.DB.prepare("UPDATE credentials SET held_until = ? WHERE id = ?")
      .bind(Date.now() - 1, held.results[1]?.id)
      .run();
    const gone = await call(
      `/membership/passkeys/${encodeURIComponent(held.results[0]?.id as string)}`,
      { method: "DELETE", cookie },
    );
    expect(gone.status).toBe(200);
    await settleBackground();
  });

  it("stops working after one hour", async () => {
    const to = address("bo");
    await withEmail("Bo", to);
    await ask(to);
    const token = tokenIn(mailTo(to));
    expect((await linkOf(token)).status).toBe(200);
    await env.DB.prepare("UPDATE invites SET expires_at = ? WHERE token_hash = ?")
      .bind(Date.now() - 1, await sha256Hex(token))
      .run();
    expect((await linkOf(token)).status).toBe(403);
    expect((await addPasskeyWith(token, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(403);
  });

  it("opens nothing while its account is paused, and works again when the account is open", async () => {
    const to = address("ivy");
    const ivy = await withEmail("Ivy", to);
    await ask(to);
    const token = tokenIn(mailTo(to));
    await env.DB.prepare("UPDATE users SET paused_at = ?, paused_by = 'admin' WHERE id = ?")
      .bind(Date.now(), ivy.id)
      .run();
    expect((await linkOf(token)).status).toBe(403);
    expect((await addPasskeyWith(token, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(403);
    await env.DB.prepare("UPDATE users SET paused_at = NULL, paused_by = NULL WHERE id = ?")
      .bind(ivy.id)
      .run();
    expect((await addPasskeyWith(token, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(200);
  });

  it("opens nothing once its account is an admin's, at the page or with a passkey made for it", async () => {
    const to = address("jo");
    const jo = await withEmail("Jo", to);
    await ask(to);
    const token = tokenIn(mailTo(to));
    // The page was opened while the account was a member's: the passkey step is asked for.
    const start = await post("/auth/register/options", { token });
    expect(start.status).toBe(200);
    const { challengeId, options } = (await start.json()) as {
      challengeId: string;
      options: { challenge: string; user: { id: string } };
    };
    await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(jo.id).run();
    try {
      expect((await linkOf(token)).status).toBe(403);
      expect((await post("/auth/register/options", { token })).status).toBe(403);
      const made = await post("/auth/register/verify", {
        challengeId,
        response: await new SoftwareAuthenticator(WEB_ORIGIN).register(options),
      });
      expect(made.status).toBe(403);
      expect(made.headers.get("set-cookie")).toBeNull();
      const passkeys = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM credentials WHERE user_id = ?",
      )
        .bind(jo.id)
        .first<{ n: number }>();
      expect(passkeys?.n).toBe(0);
    } finally {
      await env.DB.prepare("UPDATE users SET admin = 0 WHERE id = ?").bind(jo.id).run();
    }
    // The link was not spent by the refusal: it works for the member the account is again.
    expect((await addPasskeyWith(token, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(200);
  });

  it("opens nothing once its account has confirmed another address, which can ask for one at once", async () => {
    const old = address("ray");
    const ray = await withEmail("Ray", old);
    await ask(old);
    const token = tokenIn(mailTo(old));
    expect((await linkOf(token)).status).toBe(200);

    // The member moves the account to a new address, as Membership does it.
    const moved = address("ray-new");
    await passkeyChecked(ray.id);
    expect((await post("/membership/email", { email: moved }, ray.cookie)).status).toBe(202);
    const confirmed = await post("/auth/email/confirm", { token: tokenIn(mailTo(moved)) });
    expect(confirmed.status).toBe(200);

    // The link in the old mailbox opens nothing, and its record is gone.
    expect((await linkOf(token)).status).toBe(403);
    expect((await addPasskeyWith(token, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(403);
    const links = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM invites WHERE user_id = ? AND recovery = 1",
    )
      .bind(ray.id)
      .first<{ n: number }>();
    expect(links?.n).toBe(0);
    // The old address is no way in any more, and the new one is, without waiting out the hour.
    expect(await sendRecovery(testEnv, old)).toBe("no account");
    expect(await ask(moved)).toEqual(SAME);
    expect(mailTo(moved)?.subject).toBe(SUBJECT);
    expect((await linkOf(tokenIn(mailTo(moved)))).status).toBe(200);
  });

  it("opens nothing for an address confirmed after it was sent, however the address changed", async () => {
    const to = address("sam");
    const sam = await withEmail("Sam", to);
    await ask(to);
    const token = tokenIn(mailTo(to));
    // The page was opened and the passkey step asked for while the link was good.
    const start = await post("/auth/register/options", { token });
    expect(start.status).toBe(200);
    const { challengeId, options } = (await start.json()) as {
      challengeId: string;
      options: { challenge: string; user: { id: string } };
    };
    // The account's address was confirmed anew since, by a path that left the link in place.
    await env.DB.prepare("UPDATE users SET email_verified_at = ? WHERE id = ?")
      .bind(Date.now() + 1000, sam.id)
      .run();
    expect((await linkOf(token)).status).toBe(403);
    const made = await post("/auth/register/verify", {
      challengeId,
      response: await new SoftwareAuthenticator(WEB_ORIGIN).register(options),
    });
    expect(made.status).toBe(403);
    expect(made.headers.get("set-cookie")).toBeNull();
    const passkeys = await env.DB.prepare("SELECT COUNT(*) AS n FROM credentials WHERE user_id = ?")
      .bind(sam.id)
      .first<{ n: number }>();
    expect(passkeys?.n).toBe(0);
    // A passkey link the owner made by hand is not sent to an address, and still works.
    const byHand = `hand-${newId()}${newId()}`;
    await env.DB.prepare(
      "INSERT INTO invites (id, token_hash, note, created_at, expires_at, user_id) VALUES (?, ?, 'Passkey link', ?, ?, ?)",
    )
      .bind(newId(), await sha256Hex(byHand), Date.now(), Date.now() + 86_400_000, sam.id)
      .run();
    expect((await linkOf(byHand)).status).toBe(200);
  });

  it("is answered alike for every address, and sent only for an open member's confirmed one", async () => {
    const before = sentMail.length;
    // No account has it.
    expect(await ask(address("nobody"))).toEqual(SAME);
    expect(await sendRecovery(testEnv, address("nobody"))).toBe("no account");
    // An account only carries it: nobody showed that the address is theirs.
    const carried = address("carried");
    await withEmail("Cy", carried, false);
    expect(await ask(carried)).toEqual(SAME);
    // A paused account opens no door, this one neither.
    const paused = address("paused");
    const di = await withEmail("Di", paused);
    await env.DB.prepare("UPDATE users SET paused_at = ?, paused_by = 'admin' WHERE id = ?")
      .bind(Date.now(), di.id)
      .run();
    expect(await ask(paused)).toEqual(SAME);
    // The admin's account opens the portal: its way back is not a mailbox.
    const owner = address("owner");
    const admin = await withEmail("Owner", owner);
    await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(admin.id).run();
    try {
      expect(await ask(owner)).toEqual(SAME);
      expect(await sendRecovery(testEnv, owner)).toBe("no account");
    } finally {
      await env.DB.prepare("UPDATE users SET admin = 0 WHERE id = ?").bind(admin.id).run();
    }
    expect(sentMail.length).toBe(before);
    const links = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM invites WHERE recovery = 1 AND user_id IN (?, ?)",
    )
      .bind(di.id, admin.id)
      .first<{ n: number }>();
    expect(links?.n).toBe(0);
    // What is not an address is said to be none, which tells nothing about anyone.
    expect((await post("/auth/recover", { email: "not an address" })).status).toBe(400);
  });

  it("is sent to one account once in the hour a link works for, whoever asks, and the first keeps working", async () => {
    const to = address("ed");
    await withEmail("Ed", to);
    const before = sentMail.length;
    expect(await ask(to)).toEqual(SAME);
    const first = tokenIn(mailTo(to));
    expect(sentMail.length - before).toBe(1);
    // Anybody who knows the address can ask in the member's place. Each is answered as ever,
    // nothing more leaves, and the link in the mailbox is as good as it was.
    for (let i = 0; i < 4; i++) expect(await ask(to)).toEqual(SAME);
    expect(await sendRecovery(testEnv, to)).toBe("one waits");
    expect(sentMail.length - before).toBe(1);
    expect((await linkOf(first)).status).toBe(200);
    // So it is until that link's hour is over, and then the account can be sent another.
    expect(await sendRecovery(testEnv, to, Date.now() + HOUR - 60_000)).toBe("one waits");
    expect(await sendRecovery(testEnv, to, Date.now() + HOUR + 1000)).toBe("sent");
    expect(sentMail.length - before).toBe(2);
    // A newer link ends none: the first is only as old as it is, and still makes its passkey.
    expect((await addPasskeyWith(first, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(200);
  });

  it("is made once when two ask at the same moment", async () => {
    const to = address("kit");
    await withEmail("Kit", to);
    const before = sentMail.length;
    const both = await Promise.all([sendRecovery(testEnv, to), sendRecovery(testEnv, to)]);
    expect(both.sort()).toEqual(["one waits", "sent"]);
    expect(sentMail.length - before).toBe(1);
  });

  it("leaves no link when the mail service does not take the message, so one can be sent at once", async () => {
    const to = address("flo");
    const flo = await withEmail("Flo", to);
    const links = async () =>
      (
        await env.DB.prepare("SELECT COUNT(*) AS n FROM invites WHERE user_id = ? AND recovery = 1")
          .bind(flo.id)
          .first<{ n: number }>()
      )?.n;
    refuseMail("E_SENDER_DOMAIN_NOT_AVAILABLE");
    expect(await sendRecovery(testEnv, to)).toBe("not sent");
    expect(await links()).toBe(0);
    refuseMail(null);
    // The message that was refused did not use the hour.
    expect(await sendRecovery(testEnv, to)).toBe("sent");
    expect(await links()).toBe(1);
    expect((await linkOf(tokenIn(mailTo(to)))).status).toBe(200);
  });

  it("is no invite to the admin: not on the list of invites, and not withdrawn as one", async () => {
    const to = address("lou");
    const lou = await withEmail("Lou", to);
    await ask(to);
    const token = tokenIn(mailTo(to));
    const link = await env.DB.prepare("SELECT id FROM invites WHERE token_hash = ?")
      .bind(await sha256Hex(token))
      .first<{ id: string }>();
    // A passkey link the owner made by hand for the same account, after it: that one is listed.
    const byHand = newId();
    await env.DB.prepare(
      "INSERT INTO invites (id, token_hash, note, created_at, expires_at, user_id) VALUES (?, ?, 'Passkey link', ?, ?, ?)",
    )
      .bind(byHand, await sha256Hex(newId()), Date.now() + 1, Date.now() + 86_400_000, lou.id)
      .run();
    const listed = (await listInvites(env.DB)).invites.map((invite) => invite.id);
    expect(listed).toContain(byHand);
    expect(listed).not.toContain(link?.id);

    const admin = await createUser("Owner");
    const actor = { id: admin.id, name: "Owner", via: "portal" as const };
    expect(await revokeInvite(env.DB, actor, link?.id ?? "")).toEqual({
      error: "no such invite",
      status: 404,
    });
    const recorded = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM admin_audit WHERE admin_id = ? AND subject = ?",
    )
      .bind(admin.id, link?.id ?? "")
      .first<{ n: number }>();
    expect(recorded?.n).toBe(0);
    expect((await linkOf(token)).status).toBe(200);
  });

  it("adds a passkey to an account that holds twenty, and stops a few later without being spent", async () => {
    const to = address("max");
    const max = await withEmail("Max", to);
    const fill = (count: number) =>
      env.DB.batch(
        Array.from({ length: count }, (_, i) =>
          env.DB.prepare(
            "INSERT INTO credentials (id, user_id, public_key, counter, transports, device_type, backed_up, created_at) VALUES (?, ?, 'key', 0, '[]', 'singleDevice', 0, ?)",
          ).bind(`max-${newId()}-${i}`, max.id, Date.now()),
        ),
      );
    const passkeys = async () =>
      (
        await env.DB.prepare("SELECT COUNT(*) AS n FROM credentials WHERE user_id = ?")
          .bind(max.id)
          .first<{ n: number }>()
      )?.n;
    // As many as a member adds in Membership: a link back in still adds one, or an account whose
    // passkeys are all lost would be shut for good.
    await fill(PASSKEYS_MAX);
    await ask(to);
    const token = tokenIn(mailTo(to));
    expect((await addPasskeyWith(token, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(200);
    expect(await passkeys()).toBe(PASSKEYS_MAX + 1);

    // A few more and a link adds none: links do not add without end.
    await fill(PASSKEYS_BY_LINK - 1);
    const byHand = `hand-${newId()}${newId()}`;
    await env.DB.prepare(
      "INSERT INTO invites (id, token_hash, note, created_at, expires_at, user_id) VALUES (?, ?, 'Passkey link', ?, ?, ?)",
    )
      .bind(newId(), await sha256Hex(byHand), Date.now(), Date.now() + 86_400_000, max.id)
      .run();
    const full = await addPasskeyWith(byHand, new SoftwareAuthenticator(WEB_ORIGIN));
    expect(full.status).toBe(409);
    expect(await full.json()).toEqual({ error: NO_ROOM_FOR_A_PASSKEY });
    expect(full.headers.get("set-cookie")).toBeNull();
    expect(await passkeys()).toBe(PASSKEYS_MAX + PASSKEYS_BY_LINK);
    // The refusal did not spend the link: with room again, it adds its passkey.
    await env.DB.prepare(
      "DELETE FROM credentials WHERE id = (SELECT id FROM credentials WHERE user_id = ? AND public_key = 'key' LIMIT 1)",
    )
      .bind(max.id)
      .run();
    expect((await addPasskeyWith(byHand, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(200);
  });

  it("answers a passkey that is registered already with 409, and is not spent by it", async () => {
    const to = address("ned");
    const ned = await withEmail("Ned", to);
    const other = await createUser("Olga");
    await ask(to);
    const token = tokenIn(mailTo(to));
    const start = await post("/auth/register/options", { token });
    const { challengeId, options } = (await start.json()) as {
      challengeId: string;
      options: { challenge: string; user: { id: string } };
    };
    const response = await new SoftwareAuthenticator(WEB_ORIGIN).register(options);
    // Another account holds a passkey with this id already.
    await env.DB.prepare(
      "INSERT INTO credentials (id, user_id, public_key, counter, transports, device_type, backed_up, created_at) VALUES (?, ?, 'key', 0, '[]', 'singleDevice', 0, ?)",
    )
      .bind((response as { id: string }).id, other.id, Date.now())
      .run();
    const twice = await post("/auth/register/verify", { challengeId, response });
    expect(twice.status).toBe(409);
    expect(await twice.json()).toEqual({ error: "This passkey is registered already." });
    expect(twice.headers.get("set-cookie")).toBeNull();
    const mine = await env.DB.prepare("SELECT COUNT(*) AS n FROM credentials WHERE user_id = ?")
      .bind(ned.id)
      .first<{ n: number }>();
    expect(mine?.n).toBe(0);
    expect((await addPasskeyWith(token, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(200);
  });

  it("leaves a passkey link the owner made by hand as it is", async () => {
    const to = address("gus");
    const gus = await withEmail("Gus", to);
    const byHand = `hand-${newId()}${newId()}`;
    await env.DB.prepare(
      "INSERT INTO invites (id, token_hash, note, created_at, expires_at, user_id) VALUES (?, ?, 'Passkey link', ?, ?, ?)",
    )
      .bind(newId(), await sha256Hex(byHand), Date.now(), Date.now() + 86_400_000, gus.id)
      .run();
    await ask(to);
    expect((await linkOf(tokenIn(mailTo(to)))).status).toBe(200);
    expect((await linkOf(byHand)).status).toBe(200);
  });

  it("is deleted a day after it was made, used or not, and a link made by hand is not", async () => {
    const to = address("gus");
    const gus = await withEmail("Gus", to);
    // One that is used, one that nobody opens, and the owner's own passkey link for the account.
    await ask(to);
    const used = tokenIn(mailTo(to));
    expect((await addPasskeyWith(used, new SoftwareAuthenticator(WEB_ORIGIN))).status).toBe(200);
    expect(await sendRecovery(testEnv, to, Date.now() + HOUR + 1000)).toBe("sent");
    const byHand = newId();
    await env.DB.prepare(
      "INSERT INTO invites (id, token_hash, note, created_at, expires_at, user_id) VALUES (?, ?, 'Passkey link', ?, ?, ?)",
    )
      .bind(byHand, await sha256Hex(newId()), Date.now(), Date.now() + 86_400_000, gus.id)
      .run();
    const links = async () =>
      (
        await env.DB.prepare("SELECT id, recovery FROM invites WHERE user_id = ? ORDER BY recovery")
          .bind(gus.id)
          .all<{ id: string; recovery: number }>()
      ).results;
    expect((await links()).map((row) => row.recovery)).toEqual([0, 1, 1]);
    // Each stays for a day from when it was made.
    await forgetRecoveryLinks(env.DB, Date.now() + 86_400_000 - 60_000);
    expect(await links()).toHaveLength(3);
    await forgetRecoveryLinks(env.DB, Date.now() + 86_400_000 + 60_000);
    expect((await links()).map((row) => row.recovery)).toEqual([0, 1]);
    await forgetRecoveryLinks(env.DB, Date.now() + 86_400_000 + HOUR + 60_000);
    expect(await links()).toEqual([{ id: byHand, recovery: 0 }]);
    // The passkey the link made is the account's own, and stays.
    const passkeys = await env.DB.prepare("SELECT COUNT(*) AS n FROM credentials WHERE user_id = ?")
      .bind(gus.id)
      .first<{ n: number }>();
    expect(passkeys?.n).toBe(1);
  });
});

describe("an invite link", () => {
  it("says that it makes a new account, which then needs a name", async () => {
    const token = `new-${newId()}${newId()}`;
    await env.DB.prepare(
      "INSERT INTO invites (id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)",
    )
      .bind(newId(), await sha256Hex(token), Date.now(), Date.now() + 3600_000)
      .run();
    const link = await linkOf(token);
    expect(InviteLink.parse(await link.json())).toEqual({ account: null });
    const unnamed = await post("/auth/register/options", { token });
    expect(unnamed.status).toBe(400);
    expect(await unnamed.json()).toEqual({ error: "Type the name your account should have." });
    // The invite is not spent by that.
    expect((await linkOf(token)).status).toBe(200);
    expect((await post("/auth/register/options", { token, name: "Hal" })).status).toBe(200);
  });

  it("makes no account with a passkey that is registered already, and is not spent by it", async () => {
    const token = `new-${newId()}${newId()}`;
    await env.DB.prepare(
      "INSERT INTO invites (id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)",
    )
      .bind(newId(), await sha256Hex(token), Date.now(), Date.now() + 3600_000)
      .run();
    const other = await createUser("Pia");
    const start = await post("/auth/register/options", { token, name: "Quin" });
    const { challengeId, options } = (await start.json()) as {
      challengeId: string;
      options: { challenge: string; user: { id: string } };
    };
    const response = await new SoftwareAuthenticator(WEB_ORIGIN).register(options);
    await env.DB.prepare(
      "INSERT INTO credentials (id, user_id, public_key, counter, transports, device_type, backed_up, created_at) VALUES (?, ?, 'key', 0, '[]', 'singleDevice', 0, ?)",
    )
      .bind((response as { id: string }).id, other.id, Date.now())
      .run();
    const twice = await post("/auth/register/verify", { challengeId, response, name: "Quin" });
    expect(twice.status).toBe(409);
    expect(await twice.json()).toEqual({ error: "This passkey is registered already." });
    expect(twice.headers.get("set-cookie")).toBeNull();
    const made = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?")
      .bind(options.user.id)
      .first<{ n: number }>();
    expect(made?.n).toBe(0);
    expect((await linkOf(token)).status).toBe(200);
  });

  it("that does not exist is refused, and says nothing else", async () => {
    const none = await linkOf("no-such-link");
    expect(none.status).toBe(403);
    expect(await none.json()).toEqual({
      error: "This link no longer works. Ask for a new one.",
    });
  });
});
