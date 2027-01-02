/**
 * The API Worker's side of the internal API to the model test bench (`BenchApi` in
 * `@library/schema`; docs/test-bench.md; decisions 331 and 332). A named `WorkerEntrypoint`,
 * reachable only through the bench Worker's Service Binding, never from the internet.
 *
 * The sign-in hand-off lives here too: `GET /bench-sign-in?state=` on the API host checks the
 * Library session and the admin flag, and sends the browser to the bench's `/auth` with a one-time
 * ticket bound to that state. The bench's address is the `BENCH_ORIGIN` variable, never the request.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { isWorkload, WorkloadSetting } from "@library/ai";
import {
  BENCH_SESSION_TTL_MS,
  type BenchApi,
  type BenchConfiguration,
  type BenchOpened,
  type BenchSource,
} from "@library/schema";
import type { Context } from "hono";
import { catalogue, isAdmin, saveSetting, settingProblem, trialProblem } from "./admin";
import { actorOf } from "./admin-audit";
import { adminAtTheDoor, STATE } from "./admin-door";
import { effectiveConfig } from "./ai";
import type { AppEnv } from "./auth";
import { now, randomToken, sha256Hex } from "./util";

/** How long a bench sign-in ticket lasts: one redirect. */
export const BENCH_TICKET_TTL_MS = 2 * 60_000;

/**
 * `GET /bench-sign-in?state=<the bench's state>`: to the bench's `/auth` with a ticket, for an
 * admin `adminAtTheDoor` lets through. The bench can change a model, so it asks what the portal
 * asks (decision 1494).
 */
export async function benchSignIn(c: Context<AppEnv>): Promise<Response> {
  const door = await adminAtTheDoor(c, "the test bench");
  if (door instanceof Response) return door;
  const ticket = randomToken();
  const at = now();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM bench_sign_ins WHERE expires_at < ?").bind(at),
    c.env.DB.prepare(
      "INSERT INTO bench_sign_ins (ticket_hash, user_id, state_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(
      await sha256Hex(ticket),
      door.adminId,
      await sha256Hex(door.state),
      at + BENCH_TICKET_TTL_MS,
      at,
    ),
  ]);
  const target = new URL("/auth", c.env.BENCH_ORIGIN);
  target.searchParams.set("ticket", ticket);
  target.searchParams.set("state", door.state);
  return c.redirect(target.href, 302);
}

export class BenchService extends WorkerEntrypoint<Env> implements BenchApi {
  async signIn(ticket: string, state: string): Promise<BenchOpened | null> {
    if (!ticket || !STATE.test(state)) return null;
    const [ticketHash, stateHash, at] = [await sha256Hex(ticket), await sha256Hex(state), now()];
    // Spent in the same statement that reads it, so a ticket works once. Its row stays for as long
    // as the bench's session: it is how the API ends one (`isAdmin`).
    const row = await this.env.DB.prepare(
      `UPDATE bench_sign_ins SET used_at = ?, expires_at = ?
       WHERE ticket_hash = ? AND state_hash = ? AND expires_at > ? AND used_at IS NULL
       RETURNING user_id`,
    )
      .bind(at, at + BENCH_SESSION_TTL_MS, ticketHash, stateHash, at)
      .first<{ user_id: string }>();
    if (!row || !(await isAdmin(this.env.DB, row.user_id))) return null;
    const user = await this.env.DB.prepare("SELECT id, name FROM users WHERE id = ?")
      .bind(row.user_id)
      .first<{ id: string; name: string }>();
    return user ? { userId: user.id, name: user.name, opening: ticketHash } : null;
  }

  async isAdmin(userId: string, opening?: string): Promise<boolean> {
    if (!(await isAdmin(this.env.DB, userId))) return false;
    // A bench deployed before this one names no opening; its sessions last half a day.
    if (!opening) return true;
    const open = await this.env.DB.prepare(
      `SELECT 1 AS open FROM bench_sign_ins
       WHERE ticket_hash = ? AND user_id = ? AND used_at IS NOT NULL AND expires_at > ?`,
    )
      .bind(opening, userId, now())
      .first();
    return open !== null;
  }

  async configuration(): Promise<BenchConfiguration> {
    return { config: await effectiveConfig(this.env, { fresh: true }), catalogue };
  }

  async makeDefault(
    userId: string,
    workload: string,
    setting: unknown,
    source: BenchSource,
  ): Promise<{ ok: true } | { error: string }> {
    if (!(await isAdmin(this.env.DB, userId))) return { error: "admins only" };
    if (!isWorkload(workload)) return { error: "no such workload" };
    const parsed = WorkloadSetting.safeParse(setting);
    if (!parsed.success) return { error: "invalid setting" };
    const problem =
      settingProblem(this.env, workload, parsed.data) ??
      (await trialProblem(this.env, workload, parsed.data));
    if (problem) return { error: problem };
    const actor = await actorOf(this.env.DB, userId, "bench");
    await saveSetting(this.env, actor, workload, parsed.data, {
      via: "bench",
      runId: source.runId,
      score: source.score,
      cases: source.cases,
      datasetVersion: source.datasetVersion,
      ...(source.comparison ? { comparison: source.comparison } : {}),
    });
    return { ok: true };
  }
}
