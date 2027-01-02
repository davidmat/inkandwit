/**
 * The usage ledger (docs/architecture.md, "Fair use"; decisions 32, 767 and 840). Every model call
 * is admitted here before it is made and recorded here after, per member: this is the one place
 * fair use is enforced for model calls. What a member's spend allows is `fairUseLevel`.
 */

import {
  admits,
  type BudgetLevel,
  type Call,
  type Gate,
  monthStart,
  type Priority,
  type Usage,
  type Workload,
} from "@library/ai";
import { atCeiling, fairUseLevel } from "./fair-use";
import { trialMade, upkeepCall, upkeepRead } from "./statistics";
import { registerOf } from "./store/database";
import { newId, now } from "./util";

const USAGE_ROW =
  "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at, model, duration_ms, fallback) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
/** What everyone spent in a month, kept beside the rows so the ceiling is one row to read. */
const MONTH_ROW = `INSERT INTO spend_months (month, micro_eur) VALUES (?, ?)
  ON CONFLICT(month) DO UPDATE SET micro_eur = micro_eur + excluded.micro_eur`;

export interface LedgerOptions {
  clock?: () => number;
  /**
   * Work the admin started for every library (a change of embedding model): it is booked to the
   * member like any call, and never refused, or search would break for an account at its allowance.
   */
  exempt?: boolean;
}

export class Ledger implements Gate {
  private readonly clock: () => number;
  private readonly exempt: boolean;

  /** The register's database: the ledger is there, wherever the library is (decision 1007). */
  private readonly db: D1Database;

  constructor(
    library: D1Database,
    readonly userId: string,
    options: LedgerOptions = {},
  ) {
    this.db = registerOf(library);
    this.clock = options.clock ?? now;
    this.exempt = options.exempt ?? false;
  }

  level(): Promise<BudgetLevel> {
    return fairUseLevel(this.db, this.userId, this.clock());
  }

  async admit(_workload: Workload, priority: Priority): Promise<boolean> {
    if (this.exempt) return true;
    return admits(await this.level(), priority);
  }

  /** Records one call, and adds its cost to what everyone spent this month. */
  async record(
    workload: Workload,
    priority: Priority,
    usage: Usage,
    costMicroEur: number,
    call: Call,
  ): Promise<void> {
    const at = this.clock();
    await this.db.batch([
      this.db
        .prepare(USAGE_ROW)
        .bind(
          newId(),
          this.userId,
          workload,
          priority,
          usage.input,
          usage.output,
          costMicroEur,
          at,
          call.model,
          Math.max(0, Math.round(call.ms)),
          call.fallback ? 1 : 0,
        ),
      this.db.prepare(MONTH_ROW).bind(monthStart(at), costMicroEur),
    ]);
  }

  /**
   * Settles the posts held for a read of X (`holdXPosts`) with what X returned: the row takes the
   * posts and their cost, a row like a model call's (criterion 14), and the cost is added to what
   * everyone spent this month. A read that asked X for nothing gives its hold back.
   *
   * Safe to do twice, so a caller may try again after a failure it cannot tell from a lost
   * answer: the month is added to only while the hold has no cost yet, in the batch that gives
   * it one.
   */
  async settleX(holdId: string, posts: number, costMicroEur: number): Promise<void> {
    if (posts <= 0) {
      await this.db
        .prepare("DELETE FROM usage WHERE user_id = ? AND id = ?")
        .bind(this.userId, holdId)
        .run();
      return;
    }
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO spend_months (month, micro_eur)
           SELECT ?1, ?2 WHERE NOT EXISTS
             (SELECT 1 FROM usage WHERE user_id = ?3 AND id = ?4 AND cost_micro_eur > 0)
           ON CONFLICT(month) DO UPDATE SET micro_eur = micro_eur + excluded.micro_eur`,
        )
        .bind(monthStart(this.clock()), costMicroEur, this.userId, holdId),
      this.db
        .prepare(
          "UPDATE usage SET input_units = ?, cost_micro_eur = ? WHERE user_id = ? AND id = ?",
        )
        .bind(posts, costMicroEur, this.userId, holdId),
    ]);
  }
}

/**
 * The ledger of model calls the app makes by itself, for no member: like its reads of X they
 * count in the month for everyone and in nobody's allowance, and wait once that is at the ceiling.
 */
export class UpkeepLedger implements Gate {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = registerOf(db);
  }

  async admit(): Promise<boolean> {
    return !(await atCeiling(this.db));
  }

  async record(
    _workload: Workload,
    _priority: Priority,
    _usage: Usage,
    costMicroEur: number,
  ): Promise<void> {
    const at = now();
    await this.db.batch([
      this.db.prepare(MONTH_ROW).bind(monthStart(at), costMicroEur),
      ...upkeepCall(this.db, costMicroEur, at),
    ]);
  }
}

/**
 * Books the posts the app read from X for its own upkeep, for no member: their cost counts in the
 * month for everyone, which the ceiling is read from, and in nobody's allowance.
 */
export async function bookUpkeep(
  given: D1Database,
  posts: number,
  costMicroEur: number,
  at = now(),
): Promise<void> {
  // The register's, wherever the caller's library is (decision 1007).
  const db = registerOf(given);
  if (posts <= 0) return;
  await db.batch([
    db.prepare(MONTH_ROW).bind(monthStart(at), Math.max(0, costMicroEur)),
    // No row of `usage` says this read was made, so the Statistics page is told here.
    ...upkeepRead(db, posts, costMicroEur, at),
  ]);
}

/**
 * The gate of a model's trial before it is set (#989): always let through, since the admin asked
 * for it, and booked to no member. Its cost counts in the month for everyone.
 */
export function trialGate(given: D1Database): Gate {
  const db = registerOf(given);
  return {
    admit: async () => true,
    record: async (_workload, _priority, _usage, costMicroEur) => {
      const at = now();
      await db.batch([
        db.prepare(MONTH_ROW).bind(monthStart(at), Math.max(0, costMicroEur)),
        ...trialMade(db, costMicroEur, at),
      ]);
    },
  };
}
