/**
 * What the portal's Overview says is wrong now, and the counts of its menu (decisions 1550 and
 * 1551). The database is shared with the other test files, so each test reads what it added, or
 * sets one thing and looks for it alone.
 */
import { env } from "cloudflare:test";
import {
  CAPACITY_LIMITS,
  isRefused,
  type KeeperHealth,
  type PortalNow,
  STAT_CAPACITY,
  STAT_STORES,
  type Trouble,
} from "@library/schema";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { part, portalNow, portalWaiting } from "../src/admin-now";
import { AdminService } from "../src/admin-service";
import { dayStart } from "../src/fair-use";
import { switchKey } from "../src/integrations/gateway";
import { useKeeper } from "../src/keeper";
import { newId, sha256Hex } from "../src/util";
import { createUser, testEnv, withPortalSetting } from "./helpers";

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} };
const service = () => new AdminService(ctx as unknown as ExecutionContext, testEnv);
const HOUR = 3600_000;

const keeperSays = (...troubles: Trouble[]) =>
  useKeeper({
    health: async (): Promise<KeeperHealth> => ({
      troubles,
      faults: [],
      backups: [],
      restores: [],
    }),
  });
const keeperAway = () =>
  useKeeper({
    health: async () => {
      throw new Error("no such Worker");
    },
  });
afterEach(() => useKeeper(null));

/** A session of a new admin. */
async function signedIn() {
  const admin = await createUser("Owner");
  const token = `portal-${newId()}-${newId()}`;
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET admin = 1 WHERE id = ?").bind(admin.id),
    env.DB.prepare(
      "INSERT INTO admin_sessions (token_hash, admin_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    ).bind(await sha256Hex(token), admin.id, Date.now(), Date.now() + HOUR),
  ]);
  return { admin, token };
}

/** Runs a statement and, when the test is over, the one that takes it back. */
async function forNow(set: D1PreparedStatement, back: D1PreparedStatement) {
  await set.run();
  onTestFinished(async () => {
    await back.run();
  });
}

const overviewNow = async (token: string): Promise<PortalNow> => {
  const overview = await service().overview(token);
  if (isRefused(overview)) throw new Error("refused");
  return overview.now;
};

describe("what is wrong now (decision 1550)", () => {
  it("says what the keeper finds, and when it looked", async () => {
    const { token } = await signedIn();
    keeperSays();
    const well = await overviewNow(token);
    expect(well.troubles).toEqual([]);
    expect(Date.now() - (well.lookedAt ?? 0)).toBeLessThan(60_000);
    // Failed work and what waits for the admin (#761) have lines of their own, with their numbers.
    keeperSays(
      { what: "backup" },
      { what: "step", step: "retention" },
      { what: "letters" },
      { what: "data-request" },
      { what: "shared-page" },
      { what: "invite-request" },
    );
    expect((await overviewNow(token)).troubles).toEqual([
      { what: "backup" },
      { what: "step", step: "retention" },
    ]);
  });

  it("opens when the keeper is away, and says that part is not known", async () => {
    const { token } = await signedIn();
    keeperAway();
    const now = await overviewNow(token);
    expect(now).toMatchObject({ troubles: null, lookedAt: null });
    expect(now.failing).not.toBeNull();
    expect(now.spend).not.toBeNull();
  });

  it("names a service once it has failed for an hour, unless it is off", async () => {
    const { token } = await signedIn();
    keeperSays();
    const since = Date.now() - 2 * HOUR;
    const failing = (from: number) =>
      env.DB.prepare(
        `INSERT INTO integration_state (id, failing_since) VALUES ('podcasts', ?)
         ON CONFLICT (id) DO UPDATE SET failing_since = excluded.failing_since`,
      ).bind(from);
    const named = async () => (await overviewNow(token)).failing?.find((f) => f.id === "podcasts");
    await forNow(
      failing(since),
      env.DB.prepare("UPDATE integration_state SET failing_since = NULL WHERE id = 'podcasts'"),
    );
    expect(await named()).toEqual({ id: "podcasts", since });
    await withPortalSetting(switchKey("podcasts"), "0", async () => {
      expect(await named()).toBeUndefined();
    });
    await failing(Date.now() - 10 * 60_000).run();
    expect(await named()).toBeUndefined();
  });

  it("gives the month's spending with its ceiling, what waits, and the moves that failed", async () => {
    const { token } = await signedIn();
    keeperSays();
    const before = await overviewNow(token);
    expect(before.spend?.ceilingEur).toBe(100_000);
    const member = await createUser("Member");
    await forNow(
      env.DB.prepare(
        "INSERT INTO dead_letters (id, user_id, kind, message, created_at) VALUES ('now-1', ?, 'enrich', '{}', 1)",
      ).bind(member.id),
      env.DB.prepare("DELETE FROM dead_letters WHERE id = 'now-1'"),
    );
    await forNow(
      env.DB.prepare(
        `INSERT INTO store_moves (user_id, state, reason, asked_at, ended_at)
         VALUES (?, 'failed', 'tries', 1, 2)`,
      ).bind(member.id),
      env.DB.prepare("DELETE FROM store_moves WHERE user_id = ?").bind(member.id),
    );
    const after = await overviewNow(token);
    expect((after.letters ?? 0) - (before.letters ?? 0)).toBe(1);
    expect((after.failedMoves ?? 0) - (before.failedMoves ?? 0)).toBe(1);
  });

  it("names a limit from the share the Statistics page names it from", async () => {
    // A day no other test counts.
    const at = Date.UTC(2031, 4, 9, 12);
    const day = dayStart(at);
    const figure = (metric: string, value: number, on = day) =>
      env.DB.prepare("INSERT OR REPLACE INTO stat_days (day, metric, value) VALUES (?, ?, ?)").bind(
        on,
        metric,
        value,
      );
    onTestFinished(async () => {
      await env.DB.prepare("DELETE FROM stat_days WHERE day > ? AND day <= ?")
        .bind(day - 7 * 24 * HOUR, day)
        .run();
    });
    const limits = async () => (await portalNow(testEnv, "nobody", at)).limits;
    await env.DB.batch([
      figure(STAT_CAPACITY.database, CAPACITY_LIMITS.databaseBytes * 0.49),
      figure(STAT_CAPACITY.vectors, CAPACITY_LIMITS.vectors * 0.69),
      figure(STAT_STORES.near, 0),
    ]);
    expect(await limits()).toEqual([]);
    await env.DB.batch([
      figure(STAT_CAPACITY.database, CAPACITY_LIMITS.databaseBytes * 0.5),
      figure(STAT_CAPACITY.vectors, CAPACITY_LIMITS.vectors * 0.7),
      // The last count says it, not an older one.
      figure("members", CAPACITY_LIMITS.members, day - 24 * HOUR),
      figure("members", 12),
      figure(STAT_STORES.stores, 9),
      figure(STAT_STORES.near, 2),
    ]);
    expect(await limits()).toEqual([
      { what: "database", used: 5_000_000_000, limit: CAPACITY_LIMITS.databaseBytes },
      { what: "vectors", used: 14_000_000, limit: CAPACITY_LIMITS.vectors },
      { what: "stores", used: 2, limit: 9 },
    ]);
  });

  it("opens when what waits for an answer cannot be read, and says so for that alone", async () => {
    const { token } = await signedIn();
    keeperSays();
    const DB = new Proxy(env.DB, {
      get(db, name) {
        const value = Reflect.get(db, name);
        if (name !== "prepare") return typeof value === "function" ? value.bind(db) : value;
        return (sql: string) => {
          if (sql.includes("invite_requests")) throw new Error("no such table");
          return db.prepare(sql);
        };
      },
    });
    const broken = { ...testEnv, DB } as Env;
    const overview = await new AdminService(ctx as unknown as ExecutionContext, broken).overview(
      token,
    );
    if (isRefused(overview)) throw new Error("refused");
    expect(overview.waitingRequests).toBeNull();
    expect(overview.openReports).not.toBeNull();
    expect(overview.dataRequests).not.toBeNull();
  });

  it("waits for no part longer than it has patience", async () => {
    expect(await part("a silent Worker", () => new Promise(() => {}), 20)).toBeNull();
    expect(await part("a good one", async () => 3, 20)).toBe(3);
  });
});

describe("the menu's counts (decision 1551)", () => {
  it("come with the session, and count what waits and what is wrong", async () => {
    const { token } = await signedIn();
    keeperSays();
    const before = (await service().session(token))?.waiting;
    if (!before || before.health === null) throw new Error("no counts");
    await forNow(
      env.DB.prepare(
        "INSERT INTO invite_requests (id, email, words, created_at) VALUES ('now-r', 'now-r@example.test', NULL, 1)",
      ),
      env.DB.prepare("DELETE FROM invite_requests WHERE id = 'now-r'"),
    );
    keeperSays({ what: "backup" }, { what: "errors" }, { what: "letters" });
    const after = (await service().session(token))?.waiting;
    expect(after?.requests).toBe((before.requests ?? 0) + 1);
    expect(after?.reports).toBe(before.reports);
    expect(after?.dataRequests).toBe(before.dataRequests);
    expect(after?.health).toBe(before.health + 2);
  });

  it("keep no page waiting for a keeper that hangs", async () => {
    useKeeper({ health: () => new Promise(() => {}) });
    const began = Date.now();
    const counts = await portalWaiting(testEnv);
    expect(Date.now() - began).toBeLessThan(2000);
    expect(counts.requests).not.toBeNull();
  });

  it("ask the keeper once a minute at most, and do without it when it is away", async () => {
    let asked = 0;
    useKeeper({
      health: async () => {
        asked++;
        return { troubles: [{ what: "backup" }], faults: [], backups: [], restores: [] };
      },
    });
    const first = await portalWaiting(testEnv);
    expect(first.health).toBeGreaterThanOrEqual(1);
    await portalWaiting(testEnv);
    expect(asked).toBe(1);
    keeperAway();
    const away = await portalWaiting(testEnv);
    expect(away.requests).not.toBeNull();
    expect(away.health).toBe((first.health ?? 0) - 1);
  });
});
