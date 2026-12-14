/**
 * What a run has done so far that its tools limit: web searches, pages read, and the open comments
 * it was shown (issue #257). Kept in the Librarian's own SQLite storage, so an eviction in the
 * middle of a run does not reset a cap or forget a comment the run read, and removed when the run
 * is scored.
 */
export interface RunNotes {
  /** Counts one more `what` for a run, or counts nothing and answers false when it has `cap`. */
  take(runId: string, what: string, cap: number): boolean;
  /** Notes values of `what` for a run. */
  add(runId: string, what: string, values: string[]): void;
  /** Whether a value of `what` was noted for a run. */
  has(runId: string, what: string, value: string): boolean;
}

/** Creates the table the notes live in. */
export function migrateRunNotes(sql: SqlStorage): void {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS librarian_run_notes (
       run_id TEXT NOT NULL, what TEXT NOT NULL, value TEXT NOT NULL,
       PRIMARY KEY (run_id, what, value))`,
  );
}

/** Notes in a Durable Object's SQLite storage. Every call is synchronous, so a take is atomic. */
export function storedRunNotes(sql: SqlStorage): RunNotes {
  const count = (runId: string, what: string) =>
    sql
      .exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM librarian_run_notes WHERE run_id = ? AND what = ?",
        runId,
        what,
      )
      .one().n;
  const insert = (runId: string, what: string, value: string) =>
    sql.exec(
      "INSERT OR IGNORE INTO librarian_run_notes (run_id, what, value) VALUES (?, ?, ?)",
      runId,
      what,
      value,
    );
  return {
    take(runId, what, cap) {
      const made = count(runId, what);
      if (made >= cap) return false;
      insert(runId, what, String(made));
      return true;
    },
    add(runId, what, values) {
      for (const value of values) insert(runId, what, value);
    },
    has(runId, what, value) {
      return (
        sql
          .exec(
            "SELECT 1 FROM librarian_run_notes WHERE run_id = ? AND what = ? AND value = ?",
            runId,
            what,
            value,
          )
          .toArray().length > 0
      );
    },
  };
}

/** Notes in memory, for tests that call the tools without a Librarian. */
export function memoryRunNotes(): RunNotes {
  const notes = new Map<string, Set<string>>();
  const set = (runId: string, what: string) => {
    const key = `${runId}\n${what}`;
    const values = notes.get(key) ?? new Set<string>();
    notes.set(key, values);
    return values;
  };
  return {
    take(runId, what, cap) {
      const values = set(runId, what);
      if (values.size >= cap) return false;
      values.add(String(values.size));
      return true;
    },
    add(runId, what, values) {
      for (const value of values) set(runId, what).add(value);
    },
    has(runId, what, value) {
      return set(runId, what).has(value);
    },
  };
}
