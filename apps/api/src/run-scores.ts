/**
 * The Librarian's runs with their scores (milestone 17, decision 322), as written by the agent's
 * object when each run ends (`run_scores`). The table also holds what each run cost: that is for
 * the admin's portal, and no part of what a member is answered (decision 840).
 */
import type { LibrarianRun, LibrarianRunList } from "@library/schema";

const DAY = 24 * 3600_000;
/** Runs listed, newest first. */
export const RUNS_LISTED = 50;

interface Row {
  run_id: string;
  kind: string;
  status: string;
  model: string | null;
  started_at: number;
  finished_at: number;
  items: number;
  revisions: number;
  pages: number;
  sentences: number;
  support: number | null;
  unsupported: number;
  churn: number | null;
  contradictions: number;
}

function run(row: Row): LibrarianRun {
  return {
    id: row.run_id,
    kind: row.kind,
    status: row.status,
    model: row.model,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    items: row.items,
    revisions: row.revisions,
    pages: row.pages,
    sentences: row.sentences,
    support: row.support,
    unsupported: row.unsupported,
    churn: row.churn,
    contradictions: row.contradictions,
  };
}

export async function librarianRuns(
  db: D1Database,
  userId: string,
  at = Date.now(),
): Promise<LibrarianRunList> {
  const [list, sum] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT run_id, kind, status, model, started_at, finished_at, items, revisions, pages,
           sentences, support, unsupported, churn, contradictions
         FROM run_scores WHERE user_id = ? ORDER BY finished_at DESC LIMIT ?`,
      )
      .bind(userId, RUNS_LISTED),
    db
      .prepare(
        `SELECT COUNT(*) AS runs,
           COALESCE(SUM(CASE WHEN kind = 'compile' AND status = 'done' THEN items END), 0) AS items,
           SUM(support * sentences) AS support_sum, COALESCE(SUM(sentences), 0) AS sentences,
           COALESCE(SUM(unsupported), 0) AS unsupported
         FROM run_scores WHERE user_id = ? AND finished_at >= ?`,
      )
      .bind(userId, at - 30 * DAY),
  ]);
  const s = (sum?.results[0] ?? {}) as {
    runs: number;
    items: number;
    support_sum: number | null;
    sentences: number;
    unsupported: number;
  };
  return {
    runs: ((list?.results ?? []) as unknown as Row[]).map(run),
    last30Days: {
      runs: s.runs ?? 0,
      items: s.items ?? 0,
      support:
        s.sentences && s.support_sum !== null
          ? Math.round((s.support_sum / s.sentences) * 1000) / 1000
          : null,
      unsupported: s.unsupported ?? 0,
    },
  };
}
