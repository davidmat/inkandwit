/**
 * The usage ledger (docs/architecture.md, "Fair use"; decisions 32, 767 and 840). Every model call
 * is admitted here before it is made and recorded here after, per member: this is the one place
 * fair use is enforced for model calls. What a member's spend allows is `fairUseLevel`.
 */
import {
  admits,
  type BudgetLevel,
  type Gate,
  monthStart,
  type Priority,
  type Usage,
  type Workload,
} from "@library/ai";
import { fairUseLevel, X_WORKLOAD } from "./fair-use";
import { newId, now } from "./util";

const USAGE_ROW =
  "INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)";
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

  constructor(
    private readonly db: D1Database,
    readonly userId: string,
    options: LedgerOptions = {},
  ) {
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
  ): Promise<void> {
    await this.book(workload, priority, usage.input, usage.output, costMicroEur);
  }

  /** Records posts read from X for this member: a row like a model call's (criterion 14). */
  async recordX(posts: number, costMicroEur: number): Promise<void> {
    if (posts > 0) await this.book(X_WORKLOAD, "essential", posts, 0, costMicroEur);
  }

  private async book(
    workload: string,
    priority: Priority,
    input: number,
    output: number,
    costMicroEur: number,
  ): Promise<void> {
    const at = this.clock();
    await this.db.batch([
      this.db
        .prepare(USAGE_ROW)
        .bind(newId(), this.userId, workload, priority, input, output, costMicroEur, at),
      this.db.prepare(MONTH_ROW).bind(monthStart(at), costMicroEur),
    ]);
  }
}
