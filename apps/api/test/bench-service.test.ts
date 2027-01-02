/**
 * The internal API the model test bench uses (decisions 331 and 332): the sign-in hand-off, the
 * `BenchService` entrypoint and the log of every change of a workload's model. The bench itself is
 * tested in apps/bench.
 */
import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { resetModel, setModel } from "../src/admin";
import { actorOf } from "../src/admin-audit";
import { PASSKEY_FRESH_MS } from "../src/admin-door";
import { forgetSettings, workloadConfig } from "../src/ai";
import { BENCH_TICKET_TTL_MS, BenchService } from "../src/bench-service";
import { sha256Hex } from "../src/util";
import { call, createUser, testEnv } from "./helpers";

const ctx = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext;

const service = () => new BenchService(ctx, testEnv);
const STATE = "bench-state-0123456789abcdef";

afterEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM ai_settings"),
    env.DB.prepare("DELETE FROM ai_settings_changes"),
    env.DB.prepare("DELETE FROM reembeds"),
  ]);
  forgetSettings();
});

async function createAdmin() {
  const user = await createUser("Owner");
  await env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(user.id).run();
  await passkeyAt(user.id, Date.now());
  return user;
}

/** When the passkey of the account's sessions was last checked. */
const passkeyAt = (userId: string, at: number | null) =>
  env.DB.prepare("UPDATE sessions SET passkey_at = ? WHERE user_id = ?").bind(at, userId).run();

const handOff = (state: string, cookie?: string) =>
  call(`/bench-sign-in?state=${encodeURIComponent(state)}`, {
    redirect: "manual",
    ...(cookie ? { cookie } : {}),
  });

async function ticketFor(cookie: string, state = STATE): Promise<string> {
  const response = await handOff(state, cookie);
  expect(response.status).toBe(302);
  const back = new URL(response.headers.get("Location") ?? "");
  expect(back.origin).toBe(new URL(env.BENCH_ORIGIN).origin);
  expect(back.pathname).toBe("/auth");
  expect(back.searchParams.get("state")).toBe(state);
  const ticket = back.searchParams.get("ticket");
  if (!ticket) throw new Error("no ticket");
  return ticket;
}

describe("bench sign-in", () => {
  it("sends a signed-out browser to the web app's sign-in, which comes back here", async () => {
    const response = await handOff(STATE);
    expect(response.status).toBe(302);
    const to = new URL(response.headers.get("Location") ?? "");
    expect(to.origin).toBe(new URL(env.WEB_ORIGIN).origin);
    expect(to.searchParams.get("continue")).toContain("/bench-sign-in?state=");
  });

  it("refuses a missing or malformed state and a member who is not the admin", async () => {
    const admin = await createAdmin();
    expect((await handOff("short", admin.cookie)).status).toBe(400);
    expect((await handOff("has spaces in it but long enough", admin.cookie)).status).toBe(400);
    const member = await createUser();
    expect((await handOff(STATE, member.cookie)).status).toBe(403);
  });

  it("gives the admin a ticket that works once, only with its own state", async () => {
    const admin = await createAdmin();
    const ticket = await ticketFor(admin.cookie);
    expect(await service().signIn(ticket, "another-state-0123456789")).toBeNull();
    expect(await service().signIn(ticket, STATE)).toEqual({
      userId: admin.id,
      name: "Owner",
      opening: await sha256Hex(ticket),
    });
    expect(await service().signIn(ticket, STATE)).toBeNull();
    expect(await service().signIn("made-up", STATE)).toBeNull();
  });

  it("asks for a passkey check less than five minutes old (decision 1494)", async () => {
    const admin = await createAdmin();
    const tickets = async () =>
      (
        await env.DB.prepare("SELECT COUNT(*) AS n FROM bench_sign_ins WHERE user_id = ?")
          .bind(admin.id)
          .first<{ n: number }>()
      )?.n;
    for (const at of [null, Date.now() - PASSKEY_FRESH_MS - 1000]) {
      await passkeyAt(admin.id, at);
      const response = await handOff(STATE, admin.cookie);
      const to = new URL(response.headers.get("Location") ?? "");
      expect(`${to.origin}${to.pathname}`).toBe(`${new URL(env.WEB_ORIGIN).origin}/confirm`);
      expect(to.searchParams.get("continue")).toContain("/bench-sign-in?state=");
      expect(await tickets()).toBe(0);
    }
    await passkeyAt(admin.id, Date.now());
    await ticketFor(admin.cookie);
    expect(await tickets()).toBe(1);
  });

  it("takes only the web app's own session, for a person going to a page", async () => {
    const admin = await createAdmin();
    const script = await call(`/bench-sign-in?state=${STATE}`, {
      redirect: "manual",
      cookie: admin.cookie,
      headers: { "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" },
    });
    expect(script.status).toBe(400);
    const token = admin.cookie.slice(admin.cookie.indexOf("=") + 1);
    const bearer = await call(`/bench-sign-in?state=${STATE}`, {
      redirect: "manual",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(new URL(bearer.headers.get("Location") ?? "").pathname).toBe("/");
    for (const client of ["extension", "app"]) {
      await env.DB.prepare("UPDATE sessions SET client = ? WHERE user_id = ?")
        .bind(client, admin.id)
        .run();
      const response = await handOff(STATE, admin.cookie);
      expect(new URL(response.headers.get("Location") ?? "").pathname, client).toBe("/");
    }
  });

  it("knows an opening until it is ended, and only for its own admin", async () => {
    const admin = await createAdmin();
    const other = await createAdmin();
    const opened = await service().signIn(await ticketFor(admin.cookie), STATE);
    const opening = opened?.opening ?? "";
    expect(await service().isAdmin(admin.id, opening)).toBe(true);
    expect(await service().isAdmin(other.id, opening)).toBe(false);
    expect(await service().isAdmin(admin.id, "made-up")).toBe(false);
    // A ticket nobody redeemed is no opening.
    const waiting = await sha256Hex(await ticketFor(admin.cookie));
    expect(await service().isAdmin(admin.id, waiting)).toBe(false);
    await env.DB.prepare("DELETE FROM bench_sign_ins WHERE user_id = ?").bind(admin.id).run();
    expect(await service().isAdmin(admin.id, opening)).toBe(false);
  });

  it("refuses an expired ticket, and one whose user is no longer the admin", async () => {
    const admin = await createAdmin();
    const expired = await ticketFor(admin.cookie);
    await env.DB.prepare("UPDATE bench_sign_ins SET expires_at = ?")
      .bind(Date.now() - 1)
      .run();
    expect(await service().signIn(expired, STATE)).toBeNull();

    const ticket = await ticketFor(admin.cookie);
    await env.DB.prepare("UPDATE users SET admin = 0 WHERE id = ?").bind(admin.id).run();
    expect(await service().signIn(ticket, STATE)).toBeNull();
    expect(await service().isAdmin(admin.id)).toBe(false);
    expect(BENCH_TICKET_TTL_MS).toBeLessThanOrEqual(5 * 60_000);
  });
});

describe("BenchService", () => {
  it("returns the effective AI configuration and the catalogue", async () => {
    const view = await service().configuration();
    const config = view.config as Record<string, { model: string }>;
    expect(config.summarise?.model).toBe(workloadConfig(env).summarise?.model);
    expect(view.catalogue.length).toBeGreaterThan(0);
  });

  it("makes a model the default, as the admin portal does, and logs the change with the run", async () => {
    const admin = await createAdmin();
    const before = workloadConfig(env).summarise?.model ?? "x";
    const setting = { kind: "chat", model: before, price: { input: 1, output: 2 } };
    const source = { runId: "run-1", score: 0.82, cases: 24, datasetVersion: "abc123def456" };
    expect(await service().makeDefault(admin.id, "summarise", setting, source)).toEqual({
      ok: true,
    });
    const row = await env.DB.prepare(
      "SELECT setting, updated_by FROM ai_settings WHERE workload = ?",
    )
      .bind("summarise")
      .first<{ setting: string; updated_by: string }>();
    expect(JSON.parse(row?.setting ?? "null")).toEqual(setting);
    expect(row?.updated_by).toBe(admin.id);

    const change = await env.DB.prepare(
      "SELECT before, after, changed_by, source FROM ai_settings_changes WHERE workload = ?",
    )
      .bind("summarise")
      .first<{ before: string; after: string; changed_by: string; source: string }>();
    expect(JSON.parse(change?.before ?? "{}").model).toBe(before);
    expect(JSON.parse(change?.after ?? "null")).toEqual(setting);
    expect(change?.changed_by).toBe(admin.id);
    expect(JSON.parse(change?.source ?? "{}")).toEqual({ via: "bench", ...source });
  });

  it("refuses a member, an unknown workload and a setting of the wrong kind", async () => {
    const member = await createUser();
    const admin = await createAdmin();
    const source = { runId: "r", score: 1, cases: 20, datasetVersion: "v" };
    const chat = { kind: "chat", model: "x", price: { input: 1, output: 1 } };
    expect(await service().makeDefault(member.id, "summarise", chat, source)).toEqual({
      error: "admins only",
    });
    expect(await service().makeDefault(admin.id, "nope", chat, source)).toEqual({
      error: "no such workload",
    });
    expect(await service().makeDefault(admin.id, "summarise", { kind: 3 }, source)).toEqual({
      error: "invalid setting",
    });
    expect("error" in (await service().makeDefault(admin.id, "embed", chat, source))).toBe(true);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM ai_settings_changes").first<{
      n: number;
    }>();
    expect(count?.n).toBe(0);
  });

  it("logs changes made in the admin portal too", async () => {
    const admin = await createAdmin();
    const setting = {
      kind: "chat",
      model: workloadConfig(env).repair?.model ?? "x",
      price: { input: 1, output: 1 },
    };
    const actor = await actorOf(env.DB, admin.id, "portal");
    expect(await setModel(testEnv, actor, "repair", setting)).toEqual({ ok: true });
    expect(await resetModel(testEnv, actor, "repair")).toEqual({ ok: true });
    const rows = await env.DB.prepare(
      "SELECT after, source FROM ai_settings_changes WHERE workload = 'repair' ORDER BY created_at, rowid",
    ).all<{ after: string | null; source: string }>();
    expect(rows.results.map((r) => JSON.parse(r.source))).toEqual([
      { via: "admin" },
      { via: "admin" },
    ]);
    expect(rows.results[1]?.after).toBeNull();
  });
});
