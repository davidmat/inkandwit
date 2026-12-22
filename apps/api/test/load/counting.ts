/**
 * A D1 binding that counts what goes through it (issue #438): the statements, the rows D1 says
 * they read and wrote, and the time they took. The load rig hands it to the API in place of the
 * database, so a route's cost is what D1 itself reports for it, which is what Cloudflare bills
 * and what grows when a query reads more than one member's rows.
 */
export interface Tally {
  statements: number;
  rowsRead: number;
  rowsWritten: number;
  /** The time the database spent on the statements, by its own clock. */
  sqlMs: number;
}

const empty = (): Tally => ({ statements: 0, rowsRead: 0, rowsWritten: 0, sqlMs: 0 });

class Counted {
  constructor(
    readonly real: D1PreparedStatement,
    private readonly note: (meta: D1Meta | undefined) => void,
  ) {}
  bind(...values: unknown[]) {
    return new Counted(this.real.bind(...values), this.note);
  }
  /** `first` answers no figures, so it is asked as `all`, which reads the same rows. */
  async first(column?: string) {
    const answer = await this.real.all<Record<string, unknown>>();
    this.note(answer.meta);
    const row = answer.results[0] ?? null;
    if (column === undefined) return row;
    return row ? (row[column] ?? null) : null;
  }
  async all() {
    const answer = await this.real.all();
    this.note(answer.meta);
    return answer;
  }
  async run() {
    const answer = await this.real.run();
    this.note(answer.meta);
    return answer;
  }
  async raw(options?: { columnNames?: boolean }) {
    this.note(undefined);
    return this.real.raw(options as never);
  }
}

export function counting(db: D1Database): { db: D1Database; take: () => Tally } {
  let tally = empty();
  const note = (meta: D1Meta | undefined) => {
    tally.statements++;
    tally.rowsRead += meta?.rows_read ?? 0;
    tally.rowsWritten += meta?.rows_written ?? 0;
    tally.sqlMs += meta?.duration ?? 0;
  };
  const counted = {
    prepare: (sql: string) => new Counted(db.prepare(sql), note),
    async batch(statements: Counted[]) {
      const answers = await db.batch(statements.map((statement) => statement.real));
      for (const answer of answers) note(answer.meta);
      return answers;
    },
    exec: (sql: string) => db.exec(sql),
    dump: () => db.dump(),
    withSession: () => {
      throw new Error("the load rig's database has no sessions");
    },
  };
  return {
    db: counted as unknown as D1Database,
    /** What was counted since the last take. */
    take: () => {
      const taken = tally;
      tally = empty();
      return taken;
    },
  };
}
