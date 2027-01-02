/**
 * Finding an account, an account's own page, and the narrowed audit log (part 2 of #737: #751,
 * #752, #753 and #755). The service's session check and the canary are in admin-service.test.ts.
 */
import { env } from "cloudflare:test";
import type { AuditFind, MembersFind } from "@library/schema";
import { describe, expect, it, vi } from "vitest";
import { actorOf, auditPage, auditRecord } from "../src/admin-audit";
import { listMembers, memberDetail } from "../src/admin-members";
import { answerDataRequest, askDataRequest } from "../src/data-requests";
import { fairUseFigures, setAllowance } from "../src/fair-use";
import { setInvitesLeft } from "../src/invites";
import { changeMember } from "../src/members";
import { newId } from "../src/util";
import { createUser, testEnv } from "./helpers";
import { counting } from "./load/counting";

const set = (id: string, sql: string, ...values: (string | number | null)[]) =>
  env.DB.prepare(`UPDATE users SET ${sql} WHERE id = ?`)
    .bind(...values, id)
    .run();

/** Accounts of this file alone: their names begin with a word no other test uses. */
async function accounts(word: string, ...names: string[]) {
  const made: string[] = [];
  for (const [i, name] of names.entries()) {
    const { id } = await createUser(`${word} ${name}`);
    await set(id, "created_at = ?", 1_000_000 + i);
    made.push(id);
  }
  return made;
}
const found = async (find: MembersFind, from = 0, size = 100) =>
  (await listMembers(env.DB, from, find, Date.now(), size)).members.map((m) => m.id);

describe("finding an account (#751)", () => {
  it("finds it by the beginning of its name or its address, in any case", async () => {
    const [ada, elo] = await accounts("Findable", "Ada", "Zoë");
    await set(ada as string, "email = ?, email_verified_at = 1", "findme.ada@example.test");
    await set(elo as string, "name = ?", "Élodie Findable");
    expect(await found({ text: " findable a" })).toEqual([ada]);
    expect(await found({ text: "FINDME.ADA@" })).toEqual([ada]);
    for (const text of ["Élo", "élo", "ÉLO"]) expect(await found({ text }), text).toContain(elo);
    // The beginning, and not a word within; what a pattern would mean is only a letter here.
    expect(await found({ text: "ada@example" })).toEqual([]);
    expect(await found({ text: "Findable%" })).toEqual([]);
    const page = await listMembers(env.DB, 0, { text: "findable" });
    expect(page.total).toBe(1);
    expect(page.everyone).toBeGreaterThan(1);
  });

  it("narrows to each state and sorts three ways, from page to page", async () => {
    const word = "Narrowed";
    const ids = await accounts(word, "d", "C", "b", "A");
    const [open, paused, leaving, signedOut] = ids as [string, string, string, string];
    await set(paused, "paused_at = 1");
    await set(leaving, "paused_at = 1, removal_at = 2");
    await set(open, "email = ?, email_verified_at = 1", `${newId().toLowerCase()}@example.test`);
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(signedOut).run();
    await env.DB.prepare("UPDATE sessions SET created_at = 5 WHERE user_id = ?").bind(open).run();
    const of = (state: MembersFind["state"]) => found({ text: word, state } as MembersFind);
    expect(await of("everyone")).toEqual(ids);
    expect(await of("open")).toEqual([open, signedOut]);
    expect(await of("paused")).toEqual([paused]);
    expect(await of("leaving")).toEqual([leaving]);
    expect(await of("unconfirmed")).toEqual([paused, leaving, signedOut]);
    expect(await of("no-session")).toEqual([signedOut]);
    // The same without a name: what is not of this file is there too.
    for (const [state, one] of [
      ["paused", paused],
      ["leaving", leaving],
      ["unconfirmed", paused],
      ["no-session", signedOut],
      ["open", open],
    ] as const) {
      const all = await found({ state }, 0, 10_000);
      expect(all, state).toContain(one);
      expect(all.includes(open), state).toBe(state === "open");
    }
    expect(await found({ text: word, sort: "name" })).toEqual([signedOut, leaving, paused, open]);
    const signedIn = await found({ text: word, sort: "signed-in" });
    expect(signedIn.slice(-2)).toEqual([open, signedOut]);
    // Two pages are the first four, and what is no choice is no choice at all.
    expect([
      ...(await found({ text: word, sort: "name" }, 0, 2)),
      ...(await found({ text: word, sort: "name" }, 2, 2)),
    ]).toEqual([signedOut, leaving, paused, open]);
    expect(await found({ text: word, state: "1; DROP", sort: "x" } as never)).toEqual(ids);
  });

  it("reads the accounts it answers and not every account", async () => {
    await env.DB.batch(
      Array.from({ length: 400 }, (_, i) =>
        env.DB.prepare(
          `INSERT INTO users (id, name, invite_id, created_at, updated_at, email_verified_at)
           SELECT ?, ?, id, ?, 1, 1 FROM invites LIMIT 1`,
        ).bind(newId(), `Crowd ${i}`, 2_000_000 + i),
      ),
    );
    const [one] = await accounts("Needle", "one");
    await set(one as string, "paused_at = 1, email = ?", "needle.one@example.test");
    const read = async (find: MembersFind) => {
      const statements: number[] = [];
      const { db } = counting(env.DB, (sql, rows) => {
        // The count of every account reads every account: an index of ids, once.
        if (sql !== "SELECT COUNT(*) AS n FROM users") statements.push(rows);
      });
      const page = await listMembers(db, 0, find, Date.now(), 5);
      return { most: Math.max(...statements), answered: page.total };
    };
    for (const text of ["needle", "needle.one@"])
      expect((await read({ text })).most, text).toBeLessThan(40);
    const paused = await read({ state: "paused" });
    expect(paused.most).toBeLessThan(20 + paused.answered * 15);
  });

  it("writes nothing of what was typed anywhere", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((name) =>
      vi.spyOn(console, name),
    );
    const typed = "secret.search.words";
    const records = () =>
      env.DB.prepare("SELECT COUNT(*) AS n FROM admin_audit").first<{ n: number }>();
    const before = await records();
    await listMembers(env.DB, 0, { text: typed });
    expect(await records()).toEqual(before);
    for (const log of logs) {
      expect(JSON.stringify(log.mock.calls)).not.toContain(typed);
      log.mockRestore();
    }
  });
});

describe("one account (#752)", () => {
  it("shows what the other pages show of it, and nothing its member wrote", async () => {
    const admin = await createUser("Shows one");
    const actor = await actorOf(env.DB, admin.id, "portal");
    const member = await createUser("Shown");
    const inviter = await createUser("Inviter");
    await env.DB.prepare(
      "UPDATE invites SET created_by = ? WHERE id = (SELECT invite_id FROM users WHERE id = ?)",
    )
      .bind(inviter.id, member.id)
      .run();
    await setAllowance(env.DB, actor, member.id, 12);
    await setInvitesLeft(env.DB, actor, member.id, 4);
    const asked = await askDataRequest(env.DB, member.id, { kind: "erasure", words: "My words" });
    if ("error" in asked) throw new Error(asked.error);
    const detail = await memberDetail(testEnv, member.id);
    if ("error" in detail) throw new Error(detail.error);
    expect(detail).toMatchObject({
      member: { id: member.id, name: "Shown", state: "open", invitesLeft: 4 },
      came: { by: "invite", from: { id: inviter.id, name: "Inviter" } },
      fairUse: { allowanceEur: 12, spentEur: 0, level: "normal" },
      invitesHeld: 0,
      library: { place: "shared", moveAskedAt: null },
      reports: [],
      dataRequests: [{ id: asked.id, kind: "erasure", overdue: false }],
    });
    expect(detail.audit.map((entry) => entry.action)).toEqual([
      "member.invites",
      "member.allowance",
    ]);
    expect(JSON.stringify(detail)).not.toContain("My words");

    await env.DB.prepare(
      "UPDATE invites SET signup = 1 WHERE id = (SELECT invite_id FROM users WHERE id = ?)",
    )
      .bind(member.id)
      .run();
    await env.DB.prepare("INSERT INTO store_moves (user_id, asked_at) VALUES (?, 77)")
      .bind(member.id)
      .run();
    await changeMember(env.DB, actor, "remove", member.id);
    const later = await memberDetail(testEnv, member.id);
    await env.DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(member.id).run();
    expect(later).toMatchObject({
      member: { state: "leaving" },
      came: { by: "sign-up" },
      library: { place: "moving", moveAskedAt: 77 },
    });
    expect(await memberDetail(testEnv, "nobody")).toEqual({
      error: "There is no such account.",
      status: 404,
    });
  });
});

describe("fair use, those held back first (#753)", () => {
  it("is in the order of what is held and used, and can list the held ones alone", async () => {
    const [half, most, over, none] = await accounts("Held", "half", "most", "over", "none");
    const spend = async (id: string | undefined, budget: number, cost: number) => {
      await set(id as string, "monthly_budget_micro_eur = ?", budget);
      await env.DB.prepare(
        "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'agent', 'standard', 0, 0, ?, ?)",
      )
        .bind(newId(), id as string, cost, Date.now())
        .run();
    };
    await spend(half, 10_000_000, 5_000_000);
    await spend(most, 10_000_000, 8_500_000);
    await spend(over, 10_000_000, 11_000_000);
    await spend(none, 0, 0);
    const mine = [half, most, over, none];
    const all = await fairUseFigures(env.DB, Date.now(), { size: 100_000 });
    expect(all.members.map((m) => m.id).filter((id) => mine.includes(id))).toEqual([
      none,
      over,
      most,
      half,
    ]);
    const firstFree = all.members.findIndex((m) => m.level === "normal" && !m.full);
    expect(firstFree).toBe(all.held);
    const held = await fairUseFigures(env.DB, Date.now(), { size: 100_000, held: true });
    expect(held.members).toEqual(all.members.slice(0, all.held));
    expect(held.total).toBe(all.held);
  });
});

describe("the narrowed audit log (#755)", () => {
  const DAY = 86_400_000;
  /** Far before the records of other tests, and in the order they were written. */
  const START = Date.UTC(2031, 0, 1);

  it("is narrowed by action, admin, subject and dates, and reads what it answers", async () => {
    const [bea, cleo] = [await createUser("Bea logs"), await createUser("Cleo logs")];
    const [one, two] = [await createUser("Narrow one"), await createUser("Narrow two")];
    const by = {
      bea: await actorOf(env.DB, bea.id, "portal"),
      cleo: await actorOf(env.DB, cleo.id, "portal"),
    };
    const write = (who: "bea" | "cleo", action: string, subject: string | null, day: number) =>
      auditRecord(env.DB, by[who], action, subject, {}, START + day * DAY);
    await env.DB.batch([
      ...Array.from({ length: 300 }, () => write("bea", "test.crowd", "crowd", 0)),
      write("bea", "member.pause", one.id, 1),
      write("cleo", "member.resume", one.id, 2),
      write("cleo", "member.pause", two.id, 3),
      write("bea", "test.last", null, 4),
      ...Array.from({ length: 300 }, () => write("bea", "test.crowd", "crowd", 5)),
    ]);
    const ask = async (find: AuditFind) => {
      let most = 0;
      const { db } = counting(env.DB, (sql, rows) => {
        if (sql.includes("LIMIT ?")) most = Math.max(most, rows);
      });
      const page = await auditPage(db, undefined, find, 50);
      expect(most, JSON.stringify(find)).toBeLessThan(10 + page.entries.length * 3);
      return page.entries.map((entry) => `${entry.action} ${entry.about?.name ?? "-"}`);
    };
    expect(await ask({ subject: one.id })).toEqual([
      "member.resume Narrow one",
      "member.pause Narrow one",
    ]);
    expect(await ask({ admin: cleo.id })).toEqual([
      "member.pause Narrow two",
      "member.resume Narrow one",
    ]);
    expect(await ask({ action: "test.last" })).toEqual(["test.last -"]);
    expect(await ask({ from: START + DAY, to: START + 3 * DAY })).toEqual([
      "member.resume Narrow one",
      "member.pause Narrow one",
    ]);
    expect(
      await ask({ action: "member.pause", from: START + 2 * DAY, to: START + 9 * DAY }),
    ).toEqual(["member.pause Narrow two"]);
    expect(await ask({ from: START + 50 * DAY })).toEqual([]);
    expect(await ask({ to: 1 })).toEqual([]);

    // The choice holds from page to page, and everybody with a record can be chosen.
    const first = await auditPage(env.DB, undefined, { admin: cleo.id }, 1);
    const second = await auditPage(env.DB, first.next ?? "", { admin: cleo.id }, 1);
    expect([first, second].flatMap((p) => p.entries.map((e) => e.action))).toEqual([
      "member.pause",
      "member.resume",
    ]);
    expect(second.next).toBeNull();
    for (const { id, name } of [by.bea, by.cleo])
      expect(first.admins.filter((admin) => admin.id === id)).toEqual([{ id, name }]);
  });

  it("names the account a record is about while it is there, and stores no name", async () => {
    const admin = await createUser("Names them");
    const actor = await actorOf(env.DB, admin.id, "portal");
    const member = await createUser("Nameable");
    const asked = await askDataRequest(env.DB, member.id, { kind: "access", words: "" });
    if ("error" in asked) throw new Error(asked.error);
    await answerDataRequest(testEnv, actor, asked.id, "Done.");
    await auditRecord(env.DB, actor, "member.pause", "a-deleted-account").run();
    await auditRecord(env.DB, actor, "model.set", "summarise").run();
    const { entries } = await auditPage(env.DB, undefined, { admin: admin.id });
    expect(entries.map((entry) => entry.about)).toEqual([
      null,
      { id: "a-deleted-account", name: null },
      { id: member.id, name: "Nameable" },
    ]);
    const stored = await env.DB.prepare(
      "SELECT subject, before, after FROM admin_audit WHERE admin_id = ?",
    )
      .bind(admin.id)
      .all();
    expect(JSON.stringify(stored.results)).not.toContain("Nameable");
  });
});
