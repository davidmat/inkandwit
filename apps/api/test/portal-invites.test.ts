/**
 * Inviting a group, sending again and reaching every invite (#756), and answering several
 * requests at once (#757): part 3 of the portal's review (#737).
 */
import { env } from "cloudflare:test";
import { INVITES_AT_ONCE } from "@library/schema";
import { afterEach, describe, expect, it } from "vitest";
import {
  createInvite,
  createInvites,
  isProblem,
  listInvites,
  resendInvite,
  revokeInvite,
} from "../src/admin";
import { actorOf } from "../src/admin-audit";
import { approveRequests, declineRequests } from "../src/invite-requests";
import { inviteInsert, sendInvite } from "../src/invites";
import { OPEN_INVITE, SIGNED_UP } from "../src/limits";
import { newId, randomToken } from "../src/util";
import { call, createUser, testEnv } from "./helpers";
import { mailTo, refuseMail, sentMail, tokenIn } from "./mail";

const DAY = 86_400_000;
const address = (name: string) => `${name}-${newId().toLowerCase()}@example.test`;
const admin = async () => actorOf(env.DB, (await createUser("Owner")).id, "portal");

/** Whether an invite's link opens the door. */
const opens = async (token: string) =>
  (
    await call("/auth/register/options", {
      method: "POST",
      body: JSON.stringify({ token, name: "Ada" }),
    })
  ).status === 200;

const setCeiling = (ceiling: number) =>
  env.DB.prepare(
    "INSERT OR REPLACE INTO portal_settings (key, value, updated_at) VALUES ('member_ceiling', ?, 0)",
  )
    .bind(String(ceiling))
    .run();

/**
 * Leaves room for this many more, counted by the ceiling's own rule: the list of invites is not
 * that count, since it also holds the links made for an account that exists.
 */
async function roomForOnly(places: number) {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM users WHERE removal_at IS NULL AND NOT ${SIGNED_UP})
          + (SELECT COUNT(*) FROM invites WHERE ${OPEN_INVITE} AND expires_at > ?) AS n`,
  )
    .bind(Date.now())
    .first<{ n: number }>();
  await setCeiling((row?.n ?? 0) + places);
}

afterEach(async () => {
  refuseMail(null);
  await setCeiling(10_000);
});

const records = async (admin: string) =>
  (
    await env.DB.prepare(
      "SELECT action, subject, before, after FROM admin_audit WHERE admin_id = ? ORDER BY seq",
    )
      .bind(admin)
      .all<{ action: string; subject: string; before: string | null; after: string | null }>()
  ).results;

describe("several addresses in one form (#756)", () => {
  it("are as many invites, or a plain answer for each that was not made", async () => {
    const actor = await admin();
    const thirty = Array.from({ length: 30 }, (_, i) => address(`n${i}`));
    const known = address("known");
    await createInvite(testEnv, actor, { email: known });
    const made = await createInvites(testEnv, actor, {
      addresses: [...thirty, known, "not an address", ` ${thirty[0]?.toUpperCase()} `, ""],
      note: "the test group",
    });
    if (isProblem(made)) throw new Error(made.error);
    expect(made.invited).toEqual([
      ...thirty.map((to) => ({ address: to, outcome: "sent", link: null })),
      { address: known, outcome: "known", link: null },
      { address: "not an address", outcome: "wrong", link: null },
    ]);
    for (const to of thirty) expect(await opens(tokenIn(mailTo(to))), to).toBe(true);
    // A record for each, and neither an address nor the note in any.
    const log = await records(actor.id);
    expect(log.filter((r) => r.action === "invite.create")).toHaveLength(31);
    expect(JSON.stringify(log)).not.toMatch(/example\.test|test group/);
  });

  it("never pass the ceiling", async () => {
    const actor = await admin();
    // A link made for an account that exists takes no place.
    await env.DB.prepare(
      "INSERT INTO invites (id, token_hash, created_at, expires_at, user_id) VALUES (?, ?, 1, ?, ?)",
    )
      .bind(newId(), newId(), Date.now() + DAY, actor.id)
      .run();
    await roomForOnly(2);
    const five = Array.from({ length: 5 }, (_, i) => address(`c${i}`));
    const made = await createInvites(testEnv, actor, { addresses: five });
    if (isProblem(made)) throw new Error(made.error);
    expect(made.invited.map((one) => one.outcome)).toEqual([
      "sent",
      "sent",
      "full",
      "full",
      "full",
    ]);
    expect(mailTo(five[2] as string)).toBeUndefined();
  });

  it("give a link, once, for each message that was not taken, and are not more than a form holds", async () => {
    const actor = await admin();
    refuseMail("E_DOWN");
    const to = address("unsent");
    const made = await createInvites(testEnv, actor, { addresses: [to] });
    if (isProblem(made)) throw new Error(made.error);
    expect(made.invited[0]).toMatchObject({ address: to, outcome: "link" });
    expect(await opens(made.invited[0]?.link?.split("#invite=")[1] ?? "")).toBe(true);
    for (const addresses of [[], Array(INVITES_AT_ONCE + 1).fill("a@b.test"), "a@b.test"])
      expect(await createInvites(testEnv, actor, { addresses })).toMatchObject({ status: 400 });
  });
});

describe("sending an invite again (#756)", () => {
  it("makes a new link for the same invite, and the old one no longer works", async () => {
    const actor = await admin();
    const to = address("again");
    const made = await createInvite(testEnv, actor, { email: to, days: 2 });
    if (isProblem(made)) throw new Error(made.error);
    const old = tokenIn(mailTo(to));
    const again = await resendInvite(testEnv, actor, made.invite.id);
    if (isProblem(again)) throw new Error(again.error);
    const fresh = tokenIn(mailTo(to));
    expect(fresh).not.toBe(old);
    expect([await opens(old), await opens(fresh)]).toEqual([false, true]);
    expect(again.id).toBe(made.invite.id);
    expect(again.expiresAt - Date.now()).toBeGreaterThan(13 * DAY);
    const last = (await records(actor.id)).at(-1);
    expect(last).toEqual({
      action: "invite.resend",
      subject: made.invite.id,
      before: JSON.stringify({ expiresAt: made.invite.expiresAt }),
      after: JSON.stringify({ expiresAt: again.expiresAt }),
    });
  });

  it("changes nothing when the message is not taken", async () => {
    const actor = await admin();
    const to = address("kept");
    const made = await createInvite(testEnv, actor, { email: to });
    if (isProblem(made)) throw new Error(made.error);
    const old = tokenIn(mailTo(to));
    refuseMail("E_DOWN");
    expect(await resendInvite(testEnv, actor, made.invite.id)).toMatchObject({ status: 503 });
    expect(await opens(old)).toBe(true);
    expect((await records(actor.id)).map((r) => r.action)).toEqual(["invite.create"]);
  });

  it("says that a message went when the invite was withdrawn while it was sent", async () => {
    const actor = await admin();
    const to = address("raced");
    const made = await createInvite(testEnv, actor, { email: to });
    if (isProblem(made)) throw new Error(made.error);
    const withdrawnFirst = new Proxy(env.DB, {
      get(db, key) {
        if (key === "batch")
          return async (statements: D1PreparedStatement[]) => {
            await revokeInvite(db, actor, made.invite.id);
            return db.batch(statements);
          };
        const value = Reflect.get(db, key);
        return typeof value === "function" ? value.bind(db) : value;
      },
    });
    const again = await resendInvite({ ...testEnv, DB: withdrawnFirst }, actor, made.invite.id);
    expect(again).toMatchObject({ status: 409, error: expect.stringContaining("A message went") });
    expect(await opens(tokenIn(mailTo(to)))).toBe(false);
    expect((await records(actor.id)).map((r) => r.action)).not.toContain("invite.resend");
  });

  it("is for an open invite with an address alone", async () => {
    const actor = await admin();
    const link = await createInvite(testEnv, actor, {});
    const gone = await createInvite(testEnv, actor, { email: address("gone") });
    if (isProblem(link) || isProblem(gone)) throw new Error("no invite");
    await revokeInvite(env.DB, actor, gone.invite.id);
    const messages = sentMail.length;
    expect(await resendInvite(testEnv, actor, link.invite.id)).toMatchObject({ status: 400 });
    for (const id of [gone.invite.id, "no-such-invite"])
      expect(await resendInvite(testEnv, actor, id)).toMatchObject({ status: 404 });
    expect(sentMail).toHaveLength(messages);
  });

  it("tells an address that has an account what the member's own invitation told it", async () => {
    const actor = await admin();
    const sender = await createUser("Grace");
    const holder = await createUser("Holder");
    const to = address("holder");
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET invites_granted = 1 WHERE id = ?").bind(sender.id),
      env.DB.prepare("UPDATE users SET email = ?, email_verified_at = 1 WHERE id = ?").bind(
        to,
        holder.id,
      ),
    ]);
    const sent = await sendInvite(testEnv, sender.id, { email: to });
    if ("error" in sent) throw new Error(sent.error);
    const notice = mailTo(to);
    await resendInvite(testEnv, actor, sent.invites[0]?.id ?? "");
    expect(mailTo(to)).not.toBe(notice);
    expect(mailTo(to)?.text).toBe(notice?.text);
    expect(mailTo(to)?.text).not.toContain("#invite=");
  });
});

describe("the list of invites (#756)", () => {
  it("reaches every invite, and each state alone", async () => {
    const actor = await admin();
    const at = Date.now() + 1_000_000;
    const insert = async (n: number) =>
      inviteInsert(
        env.DB,
        {
          id: `listed-${String(n).padStart(3, "0")}`,
          token: randomToken(),
          email: null,
          note: null,
          expiresAt: at + DAY,
          by: actor.id,
          fromSupply: false,
        },
        // The newest of the shared database, the first of them newest of all.
        at - n,
        [],
      );
    await env.DB.batch(await Promise.all(Array.from({ length: 205 }, (_, n) => insert(n))));
    const mark = (id: string, sql: string) =>
      env.DB.prepare(`UPDATE invites SET ${sql} WHERE id = ?`).bind(id).run();
    await mark("listed-000", "used_at = 1");
    await mark("listed-001", "revoked_at = 1");
    await mark("listed-002", "expires_at = 1");
    await mark("listed-003", "signup = 1");
    const third = await listInvites(env.DB, 200);
    // One of them is a link of open sign-up, which nobody sent.
    expect(third.invites[0]?.id).toBe("listed-201");
    expect(third.total).toBeGreaterThanOrEqual(204);
    const first = async (state: "open" | "used" | "expired" | "withdrawn") =>
      (await listInvites(env.DB, 0, state)).invites[0]?.id;
    expect([
      await first("open"),
      await first("used"),
      await first("expired"),
      await first("withdrawn"),
    ]).toEqual(["listed-004", "listed-000", "listed-002", "listed-001"]);
    // Nor can it be withdrawn or sent again from here.
    expect(await revokeInvite(env.DB, actor, "listed-003")).toMatchObject({ status: 404 });
    await env.DB.prepare("DELETE FROM invites WHERE id LIKE 'listed-%'").run();
  });
});

describe("several requests at once (#757)", () => {
  async function requests(n: number) {
    const made = Array.from({ length: n }, (_, i) => ({ id: newId(), email: address(`r${i}`) }));
    await env.DB.batch(
      made.map(({ id, email }, i) =>
        env.DB.prepare(
          "INSERT INTO invite_requests (id, email, words, created_at) VALUES (?, ?, 'Hello', ?)",
        ).bind(id, email, Date.now() + i),
      ),
    );
    return made;
  }
  const waiting = async (ids: string[]) =>
    (
      await env.DB.prepare(
        "SELECT id FROM invite_requests WHERE id IN (SELECT value FROM json_each(?)) ORDER BY created_at",
      )
        .bind(JSON.stringify(ids))
        .all<{ id: string }>()
    ).results.map((row) => row.id);

  it("are declined together, each with its record and without its address", async () => {
    const actor = await admin();
    const ids = (await requests(10)).map(({ id }) => id);
    const messages = sentMail.length;
    expect(await declineRequests(env.DB, actor, [...ids, ids[0], "no-such-request"])).toEqual({
      declined: 10,
    });
    expect(await waiting(ids)).toEqual([]);
    expect(sentMail).toHaveLength(messages);
    const log = await records(actor.id);
    expect(log.map((r) => [r.action, r.subject])).toEqual(ids.map((id) => ["request.decline", id]));
    expect(JSON.stringify(log)).not.toContain("example.test");
  });

  it("are approved together until the ceiling, and the others still wait", async () => {
    const actor = await admin();
    const made = await requests(10);
    await roomForOnly(7);
    const answer = await approveRequests(testEnv, actor, [...made.map(({ id }) => id), "gone"]);
    expect(answer.gone).toBe(1);
    expect(answer.invited.map(({ outcome }) => outcome)).toEqual([
      ...Array(7).fill("sent"),
      ...Array(3).fill("full"),
    ]);
    expect(await waiting(made.map(({ id }) => id))).toEqual(made.slice(7).map(({ id }) => id));
    const log = await records(actor.id);
    expect(log.map((r) => r.action)).toEqual(Array(7).fill("request.approve"));
    expect(JSON.stringify(log)).not.toContain("example.test");
  });
});
