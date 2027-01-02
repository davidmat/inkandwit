/**
 * The bench's D1 database: runs, per-case results, reservations and the month's spend
 * (docs/test-bench.md, "Budget" and "Storage"; decisions 333 and 336).
 */

import type { BenchWorkload } from "./cases";
import type { JudgeCheck, Scored } from "./compare";
import type { Plan } from "./plan";
import type { Outcome } from "./scoring";

export type RunStatus =
  | "queued"
  | "running"
  | "stopping"
  | "stopped"
  | "budget"
  | "done"
  | "failed";

export interface RunRow {
  id: string;
  created_by: string;
  created_at: number;
  status: RunStatus;
  plan: string;
  budget_micro_eur: number;
  spent_micro_eur: number;
  cases_total: number;
  note: string | null;
  finished_at: number | null;
}

export interface Run extends Omit<RunRow, "plan"> {
  plan: Plan;
  casesDone: number;
}

export const ACTIVE: readonly RunStatus[] = ["queued", "running", "stopping"];

export async function createRun(
  db: D1Database,
  run: { id: string; userId: string; plan: Plan; budget: number; casesTotal: number; at: number },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO runs (id, created_by, created_at, status, plan, budget_micro_eur, cases_total)
       VALUES (?, ?, ?, 'queued', ?, ?, ?)`,
    )
    .bind(run.id, run.userId, run.at, JSON.stringify(run.plan), run.budget, run.casesTotal)
    .run();
}

export async function getRun(db: D1Database, id: string): Promise<Run | null> {
  const row = await db
    .prepare(
      `SELECT runs.*, (SELECT COUNT(*) FROM results WHERE run_id = runs.id) AS cases_done
       FROM runs WHERE id = ?`,
    )
    .bind(id)
    .first<RunRow & { cases_done: number }>();
  if (!row) return null;
  const { cases_done, plan, ...rest } = row;
  return { ...rest, plan: JSON.parse(plan) as Plan, casesDone: cases_done };
}

export async function listRuns(db: D1Database, limit = 50): Promise<Run[]> {
  const { results } = await db
    .prepare(
      `SELECT runs.*, (SELECT COUNT(*) FROM results WHERE run_id = runs.id) AS cases_done
       FROM runs ORDER BY created_at DESC LIMIT ?`,
    )
    .bind(limit)
    .all<RunRow & { cases_done: number }>();
  return results.map(({ cases_done, plan, ...rest }) => ({
    ...rest,
    plan: JSON.parse(plan) as Plan,
    casesDone: cases_done,
  }));
}

/** Moves a queued run to running; false when it was stopped (or is no longer queued). */
export async function markRunning(db: D1Database, id: string): Promise<RunStatus | null> {
  await db
    .prepare("UPDATE runs SET status = 'running' WHERE id = ? AND status = 'queued'")
    .bind(id)
    .run();
  const row = await db
    .prepare("SELECT status FROM runs WHERE id = ?")
    .bind(id)
    .first<{ status: RunStatus }>();
  return row?.status ?? null;
}

/** Asks a run to stop: no further case is started. */
export async function requestStop(db: D1Database, id: string): Promise<boolean> {
  const result = await db
    .prepare("UPDATE runs SET status = 'stopping' WHERE id = ? AND status IN ('queued', 'running')")
    .bind(id)
    .run();
  return result.meta.changes > 0;
}

/** Ends a run and releases what it still held. A run asked to stop ends as stopped. */
export async function finishRun(
  db: D1Database,
  id: string,
  status: "done" | "budget" | "stopped" | "failed",
  at: number,
  note: string | null = null,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `UPDATE runs SET status = CASE WHEN status = 'stopping' AND ? <> 'failed' THEN 'stopped' ELSE ? END,
           finished_at = ?, note = COALESCE(?, note)
         WHERE id = ? AND status IN ('queued', 'running', 'stopping')`,
      )
      .bind(status, status, at, note, id),
    // A hold still here was left by an attempt that never settled: count it as spent.
    ...spendHolds(db, "run_id = ?", id),
  ]);
}

export async function hasResult(
  db: D1Database,
  key: { runId: string; workload: string; modelKey: string; caseId: string },
): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 AS found FROM results WHERE run_id = ? AND workload = ? AND model_key = ? AND case_id = ?",
    )
    .bind(key.runId, key.workload, key.modelKey, key.caseId)
    .first();
  return row !== null;
}

/**
 * Holds `amount` for a case in one conditional statement: only while the run is running, and only
 * if the run's spend and holds and the month's spend and holds leave room for it. Returns whether
 * the hold was made.
 *
 * A hold that is already there belongs to an earlier attempt of the same step that never settled
 * (the Worker failed between the model call and `settle`). That attempt may have spent up to its
 * hold, and nothing recorded it, so the hold is counted as spent before a new one is taken: a retry
 * over-counts at worst, and never spends unseen.
 */
export async function reserve(
  db: D1Database,
  hold: {
    id: string;
    runId: string;
    month: string;
    amount: number;
    monthBudget: number;
    at: number;
  },
): Promise<boolean> {
  const results = await db.batch([
    ...spendHolds(db, "id = ?", hold.id),
    db
      .prepare(
        `INSERT INTO reservations (id, run_id, month, micro_eur, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5
         WHERE (SELECT status FROM runs WHERE id = ?2) = 'running'
           AND (SELECT spent_micro_eur FROM runs WHERE id = ?2)
               + (SELECT COALESCE(SUM(micro_eur), 0) FROM reservations WHERE run_id = ?2) + ?4
               <= (SELECT budget_micro_eur FROM runs WHERE id = ?2)
           AND (SELECT COALESCE(SUM(micro_eur), 0) FROM spend WHERE month = ?3)
               + (SELECT COALESCE(SUM(micro_eur), 0) FROM reservations WHERE month = ?3) + ?4
               <= ?6`,
      )
      .bind(hold.id, hold.runId, hold.month, hold.amount, hold.at, hold.monthBudget),
  ]);
  return (results.at(-1)?.meta.changes ?? 0) > 0;
}

/**
 * Statements that count the holds matching `where` as spent (on their run and their month) and
 * delete them. Used for a hold an unsettled attempt left behind.
 */
function spendHolds(db: D1Database, where: string, value: string): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `UPDATE runs SET spent_micro_eur = spent_micro_eur
           + (SELECT COALESCE(SUM(r.micro_eur), 0) FROM reservations r
              WHERE r.run_id = runs.id AND r.${where})
         WHERE id IN (SELECT run_id FROM reservations WHERE ${where})`,
      )
      .bind(value, value),
    db
      .prepare(
        `INSERT INTO spend (month, micro_eur)
         SELECT month, SUM(micro_eur) FROM reservations WHERE ${where} GROUP BY month
         ON CONFLICT (month) DO UPDATE SET micro_eur = micro_eur + excluded.micro_eur`,
      )
      .bind(value),
    db.prepare(`DELETE FROM reservations WHERE ${where}`).bind(value),
  ];
}

export interface ResultRow {
  runId: string;
  workload: BenchWorkload;
  modelKey: string;
  caseId: string;
  outcome: Outcome;
  usage: { input: number; output: number };
  costMicroEur: number;
  benchMicroEur: number;
  latencyMs: number;
}

/** Writes a case's result and replaces its hold with what it cost, all at once. */
export async function settle(
  db: D1Database,
  holdId: string,
  month: string,
  result: ResultRow | null,
  spent: number,
  runId: string,
  at: number,
): Promise<void> {
  const statements = [db.prepare("DELETE FROM reservations WHERE id = ?").bind(holdId)];
  if (result) {
    const o = result.outcome;
    statements.push(
      db
        .prepare(
          `INSERT INTO results (run_id, workload, model_key, case_id, status, score, parts, output, note,
             verdict, input_tokens, output_tokens, cost_micro_eur, bench_micro_eur, latency_ms, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO NOTHING`,
        )
        .bind(
          result.runId,
          result.workload,
          result.modelKey,
          result.caseId,
          o.status,
          o.score,
          JSON.stringify(o.parts),
          o.output.slice(0, 64_000),
          o.note,
          o.verdict ? JSON.stringify(o.verdict) : null,
          Math.round(result.usage.input),
          Math.round(result.usage.output),
          result.costMicroEur,
          result.benchMicroEur,
          result.latencyMs,
          at,
        ),
    );
  }
  statements.push(
    db
      .prepare("UPDATE runs SET spent_micro_eur = spent_micro_eur + ? WHERE id = ?")
      .bind(spent, runId),
    db
      .prepare(
        `INSERT INTO spend (month, micro_eur) VALUES (?, ?)
         ON CONFLICT (month) DO UPDATE SET micro_eur = micro_eur + excluded.micro_eur`,
      )
      .bind(month, spent),
  );
  await db.batch(statements);
}

export async function monthSpend(
  db: D1Database,
  month: string,
): Promise<{ spent: number; held: number }> {
  const row = await db
    .prepare(
      `SELECT (SELECT COALESCE(SUM(micro_eur), 0) FROM spend WHERE month = ?1) AS spent,
              (SELECT COALESCE(SUM(micro_eur), 0) FROM reservations WHERE month = ?1) AS held`,
    )
    .bind(month)
    .first<{ spent: number; held: number }>();
  return { spent: row?.spent ?? 0, held: row?.held ?? 0 };
}

/** Every result of a run as its comparison needs it, by workload (`compare.ts`). */
export async function scoredRows(
  db: D1Database,
  runId: string,
): Promise<Map<BenchWorkload, Scored[]>> {
  const { results } = await db
    .prepare(
      `SELECT workload, model_key AS modelKey, case_id AS caseId, status, score,
         json_extract(parts, '$.checks') AS checks, verdict IS NOT NULL AS judged,
         cost_micro_eur AS costMicroEur, latency_ms AS latencyMs
       FROM results WHERE run_id = ?`,
    )
    .bind(runId)
    .all<Omit<Scored, "judged"> & { workload: BenchWorkload; judged: number }>();
  const byWorkload = new Map<BenchWorkload, Scored[]>();
  for (const { workload, judged, ...row } of results) {
    const rows = byWorkload.get(workload) ?? [];
    rows.push({ ...row, judged: judged === 1 });
    byWorkload.set(workload, rows);
  }
  return byWorkload;
}

const checkKey = (model: string, version: string, workload: string) =>
  JSON.stringify([model, version, workload]);

/** What every judge tried so far caught of its planted faults (#1050). */
export class JudgeChecks {
  private constructor(private readonly checks: Map<string, JudgeCheck>) {}

  static async read(db: D1Database): Promise<JudgeChecks> {
    const { results } = await db
      .prepare("SELECT judge_model, version, workload, planted, caught, missed FROM judge_checks")
      .all<{
        judge_model: string;
        version: string;
        workload: string;
        planted: number;
        caught: number;
        missed: string;
      }>();
    return new JudgeChecks(
      new Map(
        results.map((r) => [
          checkKey(r.judge_model, r.version, r.workload),
          { planted: r.planted, caught: r.caught, missed: JSON.parse(r.missed) as string[] },
        ]),
      ),
    );
  }

  /** The check of a run's judge on one workload; null when it was never made. */
  of(plan: Plan, workload: string): JudgeCheck | null {
    return plan.judgeModel && plan.judgeVersion
      ? (this.checks.get(checkKey(plan.judgeModel, plan.judgeVersion, workload)) ?? null)
      : null;
  }
}

export async function saveJudgeCheck(
  db: D1Database,
  key: { model: string; version: string; workload: string },
  check: JudgeCheck,
  runId: string,
  at: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO judge_checks (judge_model, version, workload, planted, caught, missed, run_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    )
    .bind(
      key.model,
      key.version,
      key.workload,
      check.planted,
      check.caught,
      JSON.stringify(check.missed),
      runId,
      at,
    )
    .run();
}

export interface CaseResult {
  workload: BenchWorkload;
  modelKey: string;
  caseId: string;
  status: Outcome["status"];
  score: number;
  parts: Record<string, number>;
  output: string;
  note: string | null;
  verdict: Outcome["verdict"];
  inputTokens: number;
  outputTokens: number;
  costMicroEur: number;
  latencyMs: number;
}

type CaseRow = {
  workload: BenchWorkload;
  model_key: string;
  case_id: string;
  status: Outcome["status"];
  score: number;
  parts: string;
  output: string;
  note: string | null;
  verdict: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_micro_eur: number;
  latency_ms: number;
};

const toCase = (r: CaseRow): CaseResult => ({
  workload: r.workload,
  modelKey: r.model_key,
  caseId: r.case_id,
  status: r.status,
  score: r.score,
  parts: JSON.parse(r.parts) as Record<string, number>,
  output: r.output,
  note: r.note,
  verdict: r.verdict ? (JSON.parse(r.verdict) as Outcome["verdict"]) : null,
  inputTokens: r.input_tokens,
  outputTokens: r.output_tokens,
  costMicroEur: r.cost_micro_eur,
  latencyMs: r.latency_ms,
});

/** Every result of one workload in a run, without the outputs (for the comparison table). */
export async function workloadResults(
  db: D1Database,
  runId: string,
  workload: string,
): Promise<CaseResult[]> {
  const { results } = await db
    .prepare(
      `SELECT workload, model_key, case_id, status, score, parts, '' AS output, note, NULL AS verdict,
         input_tokens, output_tokens, cost_micro_eur, latency_ms
       FROM results WHERE run_id = ? AND workload = ? ORDER BY case_id, model_key`,
    )
    .bind(runId, workload)
    .all<CaseRow>();
  return results.map(toCase);
}

/** One case's results across the run's models (for the side-by-side view). */
export async function caseResults(
  db: D1Database,
  runId: string,
  workload: string,
  caseId: string,
): Promise<CaseResult[]> {
  const { results } = await db
    .prepare(
      "SELECT * FROM results WHERE run_id = ? AND workload = ? AND case_id = ? ORDER BY model_key",
    )
    .bind(runId, workload, caseId)
    .all<CaseRow>();
  return results.map(toCase);
}

/** One model's results on one workload of a run, for History. */
export interface Past {
  runId: string;
  createdAt: number;
  workload: BenchWorkload;
  modelKey: string;
  score: number | null;
  /** The mean of the checks alone. */
  checks: number | null;
  cases: number;
  /** Answers the judge marked, and answers that need a mark and have none. */
  marked: number;
  unmarked: number;
}

/** Per workload, each run's candidates and their scores, newest first (History). */
export async function history(db: D1Database, limit = 200): Promise<Past[]> {
  const { results } = await db
    .prepare(
      `SELECT results.run_id AS runId, runs.created_at AS createdAt, workload, model_key AS modelKey,
         AVG(CASE WHEN results.status <> 'unavailable' THEN score END) AS score,
         AVG(CASE results.status WHEN 'ok' THEN COALESCE(json_extract(parts, '$.checks'), score)
           WHEN 'failed' THEN 0 END) AS checks,
         COUNT(*) AS cases, SUM(verdict IS NOT NULL) AS marked,
         SUM(results.status = 'ok' AND verdict IS NULL) AS unmarked
       FROM results JOIN runs ON runs.id = results.run_id
       GROUP BY results.run_id, workload, model_key
       ORDER BY runs.created_at DESC LIMIT ?`,
    )
    .bind(limit)
    .all<Past>();
  return results;
}
