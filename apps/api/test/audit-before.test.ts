/**
 * What the audit log says was there before a change (#434, decision 1030). The record reads it
 * itself, in the batch of the change, so of two changes made at the same moment the second names
 * what the first one set. Each change here is overtaken by another one of the same setting just
 * ahead of its batch, the moment a value read by a statement of its own would already be old.
 */
import { env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import * as changes from "../src/admin";
import { type Actor, actorOf } from "../src/admin-audit";
import { forgetSettings, workloadConfig } from "../src/ai";
import { setOldestApp } from "../src/app-versions";
import { dayStart, fairUse, setAllowance, setFairUse } from "../src/fair-use";
import { GOOGLE_SETTING } from "../src/google";
import { setIntegration } from "../src/integrations";
import { switchKey } from "../src/integrations/gateway";
import { setRequestsOpen } from "../src/invite-requests";
import { setInvitesLeft } from "../src/invites";
import { memberLimits, setMemberLimits } from "../src/limits";
import { changeMember } from "../src/members";
import { setSignUp } from "../src/sign-up";
import { askMove } from "../src/store/moves";
import { createUser, queued, testEnv } from "./helpers";

/** The database, running `first` once just ahead of the first batch. */
function overtakenBy(first: () => Promise<unknown>): D1Database {
  let ran = false;
  return new Proxy(env.DB, {
    get(target, key) {
      if (key === "batch")
        return async (statements: D1PreparedStatement[]) => {
          if (!ran) {
            ran = true;
            await first();
          }
          return target.batch(statements);
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** The settings are everyone's and the test files share one database: each is put back. */
type Stored = { key: string; value: string; updated_at: number };
let stored: Stored[] = [];
beforeAll(async () => {
  stored = (
    await env.DB.prepare("SELECT key, value, updated_at FROM portal_settings").all<Stored>()
  ).results;
});
afterAll(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM portal_settings"),
    ...stored.map((row) =>
      env.DB.prepare("INSERT INTO portal_settings (key, value, updated_at) VALUES (?, ?, ?)").bind(
        row.key,
        row.value,
        row.updated_at,
      ),
    ),
    env.DB.prepare("DELETE FROM ai_settings"),
    env.DB.prepare("DELETE FROM reembeds"),
  ]);
  forgetSettings();
});

let actor: Actor;
beforeAll(async () => {
  actor = await actorOf(env.DB, (await createUser("Admin of the log")).id, "portal");
});

const records = async (action: string) =>
  (
    await env.DB.prepare(
      "SELECT before, after FROM admin_audit WHERE admin_id = ? AND action = ? ORDER BY seq",
    )
      .bind(actor.id, action)
      .all<{ before: string; after: string }>()
  ).results.map((row) => ({ before: JSON.parse(row.before), after: JSON.parse(row.after) }));

/** Makes both changes, the second overtaken by the first, and gives what the log says of them. */
async function both(
  action: string,
  first: (db: D1Database) => Promise<unknown>,
  second: (db: D1Database) => Promise<unknown>,
) {
  await second(overtakenBy(() => first(env.DB)));
  const log = await records(action);
  expect(log).toHaveLength(2);
  expect(log[1]?.before).toEqual(log[0]?.after);
  return log;
}

describe("the value before a change, in the audit log", () => {
  it("is what a change made at the same moment set: a service's switch", async () => {
    await env.DB.prepare("DELETE FROM portal_settings WHERE key = ?")
      .bind(switchKey("websearch"))
      .run();
    const turn = (on: boolean) => (db: D1Database) =>
      setIntegration({ ...testEnv, DB: db }, actor, "websearch", on);
    const log = await both("integration.set", turn(false), turn(false));
    expect(log).toEqual([
      { before: { on: true }, after: { on: false } },
      { before: { on: false }, after: { on: false } },
    ]);
  });

  it("holds for two changes sent at once", async () => {
    const start = (await records("integration.set")).length;
    await Promise.all([
      setIntegration(testEnv, actor, "rendering", false),
      setIntegration(testEnv, actor, "rendering", true),
    ]);
    const log = (await records("integration.set")).slice(start);
    expect(log).toHaveLength(2);
    expect(log[1]?.before).toEqual(log[0]?.after);
  });

  it("holds for the request form", async () => {
    await env.DB.prepare("DELETE FROM portal_settings WHERE key = 'requests_open'").run();
    const open = (to: boolean) => (db: D1Database) => setRequestsOpen(db, actor, to);
    const log = await both("requests.set", open(false), open(true));
    expect(log[0]?.before).toEqual({ open: true });
  });

  it("holds for open sign-up, with every figure", async () => {
    const clear = () =>
      env.DB.prepare("DELETE FROM portal_settings WHERE key LIKE 'sign_up_%'").run();
    await clear();
    const set = (open: boolean, aDay: number) => (db: D1Database) =>
      setSignUp(db, actor, { open, aDay, ceiling: 7, allowanceEur: 0.5 });
    const log = await both("sign-up.set", set(true, 5), set(false, 6));
    expect(log[0]?.before).toEqual({ open: false, aDay: 20, ceiling: 50, allowanceEur: 1 });
    await clear();
  });

  it("holds for the oldest version of the iPhone app", async () => {
    const set = (to: string) => (db: D1Database) => setOldestApp(db, actor, to);
    // None is too old while none is in use.
    const used = ["app.ios.0.2 (1)", dayStart(Date.now())] as const;
    await env.DB.prepare("INSERT INTO stat_days (metric, day, value) VALUES (?, ?, 1)")
      .bind(...used)
      .run();
    const log = await both("app.oldest", set("0.1"), set(""));
    await env.DB.prepare("DELETE FROM stat_days WHERE metric = ? AND day = ?")
      .bind(...used)
      .run();
    expect(log[0]).toEqual({ before: { oldest: null }, after: { oldest: "0.1" } });
  });

  it("holds for an invite that is sent again", async () => {
    const made = await changes.createInvite(testEnv, actor, { email: "again@audit.test", days: 3 });
    if (changes.isProblem(made)) throw new Error(made.error);
    const send = (db: D1Database) =>
      changes.resendInvite({ ...testEnv, DB: db }, actor, made.invite.id);
    const log = await both("invite.resend", send, send);
    expect(log[0]?.before).toEqual({ expiresAt: made.invite.expiresAt });
  });

  it("holds for signing in with Google", async () => {
    await env.DB.prepare("DELETE FROM portal_settings WHERE key = ?").bind(GOOGLE_SETTING).run();
    const turn = (on: boolean) => (db: D1Database) =>
      changes.setGoogle(
        { ...testEnv, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", DB: db },
        actor,
        on,
      );
    const log = await both("ways.google", turn(true), turn(false));
    expect(log[0]?.before).toEqual({ on: false });
  });

  it("holds for the limits on members and for fair use, with every figure", async () => {
    const limits = await memberLimits(env.DB);
    const limit = (memberCeiling: number) => (db: D1Database) =>
      setMemberLimits(db, actor, { ...limits, memberCeiling });
    const members = await both("limits.set", limit(9_001), limit(9_002));
    expect(members[0]?.before).toEqual(limits);

    // One figure not stored and three that are no number a limit can be: each is what the app
    // takes it for.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM portal_settings WHERE key = 'daily_saves'"),
      env.DB.prepare(
        `INSERT INTO portal_settings (key, value, updated_at) VALUES ('storage_gb', 'much', 0)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ),
      env.DB.prepare(
        `INSERT INTO portal_settings (key, value, updated_at)
         VALUES ('daily_x_posts', '-5', 0), ('spend_ceiling_eur', '"x"', 0)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ),
    ]);
    const settings = await fairUse(env.DB);
    const fair = (newMemberAllowanceEur: number) => (db: D1Database) =>
      setFairUse(db, actor, { ...settings, newMemberAllowanceEur });
    const log = await both("fair-use.set", fair(2.5), fair(12.75));
    expect(log[0]?.before).toEqual(settings);
  });

  it("holds for a member's allowance and invitations, and leaves no record of nobody's", async () => {
    const member = await createUser("Member of the log");
    const allow = (eur: number) => (db: D1Database) => setAllowance(db, actor, member.id, eur);
    await both("member.allowance", allow(12.34), allow(20));
    const left = (n: number) => (db: D1Database) => setInvitesLeft(db, actor, member.id, n);
    await both("member.invites", left(4), left(2));

    // The account is on its way out by the time the change is made: no change, no record.
    const leaving = () => changeMember(env.DB, actor, "remove", member.id);
    expect(await setAllowance(overtakenBy(leaving), actor, member.id, 30)).toEqual({
      error: "no such member",
      status: 404,
    });
    expect(await setInvitesLeft(env.DB, actor, member.id, 9)).toEqual({
      error: "no such member",
      status: 404,
    });
    expect(await records("member.allowance")).toHaveLength(2);
    expect(await records("member.invites")).toHaveLength(2);
  });

  it("holds for a library's move: how its last one ended, and no record of one under way", async () => {
    const member = await createUser("Moved by the log");
    onTestFinished(async () => {
      await env.DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(member.id).run();
      // The move is not gone on with: its message is taken away.
      queued.splice(0, queued.length, ...queued.filter((message) => message.stage !== "move"));
    });
    const ask = (db: D1Database) => askMove({ ...testEnv, DB: db }, member.id, Date.now(), actor);
    // Its first move failed just ahead of the asking: the record says so.
    const fails = () =>
      env.DB.prepare(
        `INSERT INTO store_moves (user_id, state, asked_at, ended_at, reason)
         VALUES (?, 'failed', 1, 2, 'tries')`,
      )
        .bind(member.id)
        .run();
    expect(await ask(overtakenBy(fails))).toBe(true);
    expect(await records("store.move")).toEqual([
      { before: { store: "shared", move: "failed" }, after: { move: "asked" } },
    ]);
    // Asked for by somebody else just ahead: nothing is asked, and nothing recorded.
    await env.DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(member.id).run();
    expect(await ask(overtakenBy(() => askMove(testEnv, member.id)))).toBe(false);
    expect(await records("store.move")).toHaveLength(1);
  });

  it("holds for an account paused just before it is removed", async () => {
    const member = await createUser("Paused then removed");
    const pause = () => changeMember(env.DB, actor, "pause", member.id);
    await changeMember(overtakenBy(pause), actor, "remove", member.id);
    expect((await records("member.remove")).at(-1)).toMatchObject({
      before: { state: "paused" },
      after: { state: "leaving" },
    });
  });

  it("holds for a model, in the list of its changes too, and re-embeds from what was in use", async () => {
    await env.DB.prepare("DELETE FROM ai_settings").run();
    await env.DB.prepare("DELETE FROM ai_settings_changes WHERE changed_by = ?")
      .bind(actor.id)
      .run();
    const chat = (model: string) => (db: D1Database) =>
      changes.saveSetting(
        { ...testEnv, DB: db },
        actor,
        "summarise",
        { kind: "chat", model, price: { input: 1, output: 5 } },
        { via: "admin" },
      );
    const log = await both("model.set", chat("a/first"), chat("a/second"));
    expect(log[0]?.before).toMatchObject({ kind: "chat" });
    const { results } = await env.DB.prepare(
      "SELECT before, after FROM ai_settings_changes WHERE changed_by = ? ORDER BY rowid",
    )
      .bind(actor.id)
      .all<{ before: string; after: string }>();
    expect(results).toHaveLength(2);
    expect(JSON.parse(results[1]?.before ?? "")).toEqual(JSON.parse(results[0]?.after ?? ""));

    // Another admin chose a new embedding model a moment before this one goes back to the
    // default. What was in use is the new one, so every library is embedded again.
    const { embed } = workloadConfig(testEnv);
    const other = () =>
      env.DB.prepare(
        "INSERT INTO ai_settings (workload, setting, updated_by, updated_at) VALUES ('embed', ?, ?, 0)",
      )
        .bind(
          JSON.stringify({
            kind: "embedding",
            ...embed,
            model: "a/new-embedder",
            price: { input: 1, output: 0 },
          }),
          actor.id,
        )
        .run();
    await env.DB.prepare("DELETE FROM reembeds").run();
    await changes.saveSetting({ ...testEnv, DB: overtakenBy(other) }, actor, "embed", null, {
      via: "admin",
    });
    const again = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM reembeds WHERE user_id = ? AND model = ?",
    )
      .bind(actor.id, embed.model)
      .first<{ n: number }>();
    expect(again?.n).toBe(1);
  });

  it("embeds nothing again when the row it replaces could not be read, so the default was in use", async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM ai_settings"),
      env.DB.prepare("DELETE FROM reembeds"),
      env.DB.prepare(
        "INSERT INTO ai_settings (workload, setting, updated_by, updated_at) VALUES ('embed', ?, ?, 0)",
      ).bind('{"kind":"embedding"}', actor.id),
    ]);
    await changes.saveSetting(testEnv, actor, "embed", null, { via: "admin" });
    const started = await env.DB.prepare("SELECT COUNT(*) AS n FROM reembeds").first<{
      n: number;
    }>();
    expect(started?.n).toBe(0);
    // The log says what was replaced, unreadable as it was.
    expect((await records("model.reset")).at(-1)?.before).toEqual({ kind: "embedding" });
  });
});
