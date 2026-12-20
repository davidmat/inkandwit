/**
 * Milestone 19, decision 840: migration 0052 hands what an account may spend to the admin. An
 * empty database is migrated to the one before, given accounts whose budget is the old default
 * or what their member set, this month's ledger rows and a change row that carries a budget, and
 * then migrated.
 */
import { applyD1Migrations, env } from "cloudflare:test";
import { monthStart } from "@library/ai";
import { FAIR_USE_DEFAULTS } from "@library/schema";
import { beforeAll, describe, expect, it } from "vitest";

const db = () => env.FAIR_USE_MIGRATION_DB;
const T = 1_765_000_000_000;
const EUR = 1_000_000;

beforeAll(async () => {
  const migrations = env.TEST_MIGRATIONS;
  const at = migrations.findIndex((m) => m.name.startsWith("0052_"));
  expect(at).toBeGreaterThan(0);
  await applyD1Migrations(db(), migrations.slice(0, at));
  const account = (id: string, admin: number, budget: number | null) => [
    db()
      .prepare("INSERT INTO invites (id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .bind(`inv-${id}`, `hash-${id}`, T, T + 1),
    budget === null
      ? db()
          .prepare(
            "INSERT INTO users (id, name, invite_id, admin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .bind(id, id, `inv-${id}`, admin, T, T)
      : db()
          .prepare(
            "INSERT INTO users (id, name, invite_id, admin, monthly_budget_micro_eur, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(id, id, `inv-${id}`, admin, budget, T, T),
  ];
  const spent = (id: string, userId: string, cost: number, at: number) =>
    db()
      .prepare(
        "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, 'summarise', 'essential', 1, 1, ?, ?)",
      )
      .bind(id, userId, cost, at);
  const now = Date.now();
  await db().batch([
    // The owner, who had set a budget for their own account.
    ...account("owner", 1, 80 * EUR),
    // Members: one as every account began, one who raised their own budget, one who set none.
    ...account("began", 0, null),
    ...account("raised", 0, 5000 * EUR),
    ...account("none", 0, 0),
    spent("g1", "owner", 400_000, now),
    spent("g2", "raised", 250_000, now),
    // Last month's spend is not this month's.
    spent("g3", "raised", 900_000, monthStart(now) - 1),
    db()
      .prepare(
        "INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at) VALUES ('raised', 'membership', 'raised', 'upsert', ?, ?)",
      )
      .bind(JSON.stringify({ notes: "Short pages.", budgetEur: 5000 }), T),
    db()
      .prepare(
        "INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at) VALUES ('began', 'item', 'i1', 'upsert', ?, ?)",
      )
      .bind(JSON.stringify({ title: "Kept as it is" }), T),
  ]);
  await applyD1Migrations(db(), migrations.slice(at, at + 1));
});

describe("migration 0052", () => {
  it("starts every member's account again from a new member's allowance", async () => {
    const { results } = await db()
      .prepare("SELECT id, monthly_budget_micro_eur AS allowance FROM users ORDER BY id")
      .all<{ id: string; allowance: number }>();
    const allowance = FAIR_USE_DEFAULTS.newMemberAllowanceEur * EUR;
    expect(results).toEqual([
      { id: "began", allowance },
      { id: "none", allowance },
      // The owner sets allowances, and keeps the one they had set for themselves.
      { id: "owner", allowance: 80 * EUR },
      // What a member gave themselves is gone: nobody spends without end.
      { id: "raised", allowance },
    ]);
  });

  it("starts the month for everyone from what the ledger holds for it", async () => {
    const { results } = await db()
      .prepare("SELECT month, micro_eur FROM spend_months")
      .all<{ month: number; micro_eur: number }>();
    expect(results).toEqual([{ month: monthStart(Date.now()), micro_eur: 650_000 }]);
  });

  it("takes the budget out of the change rows a member's devices are still served", async () => {
    const { results } = await db()
      .prepare("SELECT entity, fields FROM changes ORDER BY cursor")
      .all<{ entity: string; fields: string }>();
    expect(results.map((row) => [row.entity, JSON.parse(row.fields)])).toEqual([
      ["membership", { notes: "Short pages." }],
      ["item", { title: "Kept as it is" }],
    ]);
  });
});
