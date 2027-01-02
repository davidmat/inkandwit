/**
 * What a run has done so far that its tools limit: web searches, pages read, the open comments
 * it was shown (issue #257), and the entries and addresses it was shown (decision 1593). Kept in the Librarian's own SQLite storage, so an eviction in the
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
  /** The values of `what` noted for a run, in the order they were noted. */
  all(runId: string, what: string): string[];
}

/** What a run was shown that it may suggest: a feed's entries, and addresses with their titles. */
export interface Shown {
  entries?: string[];
  addresses?: { url: string; title: string | null }[];
}

/** Notes what a run was shown, before it reads it. */
export function noteShown(notes: RunNotes, runId: string, shown: Shown): void {
  notes.add(runId, "entry", shown.entries ?? []);
  notes.add(
    runId,
    "address",
    (shown.addresses ?? []).map(({ url, title }) => JSON.stringify({ url, title })),
  );
}

/** The addresses a run was shown. */
export function shownAddresses(
  notes: RunNotes,
  runId: string,
): { url: string; title: string | null }[] {
  return notes.all(runId, "address").map((value) => JSON.parse(value));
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
    all(runId, what) {
      return sql
        .exec<{ value: string }>(
          "SELECT value FROM librarian_run_notes WHERE run_id = ? AND what = ? ORDER BY rowid",
          runId,
          what,
        )
        .toArray()
        .map((row) => row.value);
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
    all(runId, what) {
      return [...set(runId, what)];
    },
  };
}
