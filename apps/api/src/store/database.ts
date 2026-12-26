/**
 * A member's store, spoken to as the library's code already speaks to D1 (decision 998, #552).
 *
 * The API's statements are written against `D1Database`: `prepare`, `bind`, `first`, `all`,
 * `run`, `raw` and `batch`. A Durable Object's SQLite is the same engine behind another interface
 * (`ctx.storage.sql`, synchronous), so this file gives it D1's, and the library's code runs in a
 * store unchanged. It works only inside the object whose storage it was given: the runtime refuses
 * the storage of one object to any other caller.
 *
 * Where the two differ, D1 is what is imitated: a batch is one transaction, a blob is read as an
 * array of numbers, a boolean is bound as 1 or 0, and `meta.changes` counts the statement's own
 * rows and not those of its triggers.
 */

import { PLACE } from "./places";

export type Bound = string | number | null | ArrayBuffer;

/**
 * The tables a statement names after `FROM`, `JOIN`, `UPDATE` or `INTO`, each further one of a
 * list (`FROM items i, usage u`) among them. It reads the statement's own words, as the
 * inventory does (`test/places.test.ts`).
 */
export function tablesIn(sql: string): string[] {
  const named = /\b(?:FROM|JOIN|UPDATE|INTO)\s+(\w+)((?:(?:\s+(?:AS\s+)?\w+)?\s*,\s*\w+)*)/gi;
  const tables: string[] = [];
  for (const match of sql.matchAll(named)) {
    tables.push(match[1] as string);
    for (const more of (match[2] ?? "").matchAll(/,\s*(\w+)/g)) tables.push(more[1] as string);
  }
  return tables;
}

/**
 * The first table of another place a statement reaches, or null. A guard against a route
 * brought into a store too early, not a wall: the wall is that a store holds one member's rows
 * only.
 */
export function outsideStore(sql: string): string | null {
  for (const table of tablesIn(sql)) {
    const place = PLACE[table];
    if (place !== undefined && place !== "store") return table;
  }
  return null;
}

export const bindable = (value: unknown, at: number): Bound => {
  if (value === undefined) throw new Error(`D1_TYPE_ERROR: undefined bound at position ${at}`);
  if (value === null || typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    const copy = new Uint8Array(value.byteLength);
    copy.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    return copy.buffer;
  }
  throw new Error(`D1_TYPE_ERROR: a ${typeof value} cannot be bound at position ${at}`);
};

/** D1 answers a blob as an array of numbers. */
const readable = (value: unknown): unknown =>
  value instanceof ArrayBuffer ? Array.from(new Uint8Array(value)) : value;

const readableRow = (row: Record<string, unknown>): Record<string, unknown> => {
  for (const key in row) if (row[key] instanceof ArrayBuffer) row[key] = readable(row[key]);
  return row;
};

/** A statement that cannot change anything changed nothing, whatever the count before it says. */
const READS_ONLY = /^\s*(SELECT|EXPLAIN)\b/i;

interface Ran {
  rows: Record<string, unknown>[];
  meta: D1Meta & Record<string, unknown>;
}

class StoreStatement {
  constructor(
    readonly storage: DurableObjectStorage,
    private readonly sql: string,
    private readonly values: Bound[] = [],
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new StoreStatement(
      this.storage,
      this.sql,
      values.map((value, index) => bindable(value, index + 1)),
    ) as unknown as D1PreparedStatement;
  }

  /** Runs the statement now. Synchronous, so that a batch can be one transaction. */
  execute(): Ran {
    const sql = this.storage.sql;
    const started = Date.now();
    const counted = !READS_ONLY.test(this.sql);
    const before = counted ? (sql.exec("SELECT total_changes() AS n").one().n as number) : 0;
    let cursor: SqlStorageCursor<Record<string, SqlStorageValue>>;
    let rows: Record<string, unknown>[];
    try {
      cursor = sql.exec(this.sql, ...this.values);
      rows = cursor.toArray().map(readableRow);
    } catch (error) {
      // D1 names its errors so; code that tells a constraint apart reads the rest of the message.
      throw new Error(`D1_ERROR: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    // D1 gives the last row made on this connection after a read too.
    const after = sql
      .exec("SELECT total_changes() AS n, changes() AS c, last_insert_rowid() AS r")
      .one();
    // `changes()` still holds an earlier statement's count when this one wrote nothing.
    const changes = counted && after.n !== before ? (after.c as number) : 0;
    const lastRowId = after.r as number;
    ran?.(this.sql, cursor.rowsRead, cursor.rowsWritten, Date.now() - started);
    return {
      rows,
      meta: {
        served_by: "store",
        duration: Date.now() - started,
        changes,
        last_row_id: lastRowId,
        changed_db: changes > 0,
        size_after: sql.databaseSize,
        rows_read: cursor.rowsRead,
        rows_written: cursor.rowsWritten,
      },
    };
  }

  result<T>(): D1Result<T> {
    const { rows, meta } = this.execute();
    return { success: true, meta, results: rows as T[] };
  }

  async first<T>(column?: string): Promise<T | null> {
    const row = this.execute().rows[0];
    if (!row) return null;
    if (column === undefined) return row as T;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: no column ${column}`);
    return row[column] as T;
  }

  async all<T>(): Promise<D1Result<T>> {
    return this.result<T>();
  }

  async run<T>(): Promise<D1Result<T>> {
    return this.result<T>();
  }

  async raw<T>(options?: { columnNames?: boolean }): Promise<T[]> {
    let cursor: SqlStorageCursor<Record<string, SqlStorageValue>>;
    try {
      cursor = this.storage.sql.exec(this.sql, ...this.values);
    } catch (error) {
      throw new Error(`D1_ERROR: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    const names = cursor.columnNames;
    const rows = [...cursor.raw()].map((row) => row.map(readable));
    return (options?.columnNames ? [names, ...rows] : rows) as T[];
  }
}

type Heard = (sql: string, rowsRead: number, rowsWritten: number, ms: number) => void;
let ran: Heard | null = null;

/**
 * Lets the load rig hear each statement a store ran, with the rows SQLite says it read and
 * wrote: a store's statements run inside its object, where no counting binding can be put.
 */
export function hearStatements(hear: Heard | null): void {
  ran = hear;
}

let refused: ((table: string, sql: string) => void) | null = null;

/**
 * Lets a test hear each statement a store refused. Much of what a route does beside its answer
 * catches its own failures, so a refusal there is otherwise only a line in the log.
 */
export function hearRefusals(hear: ((table: string, sql: string) => void) | null): void {
  refused = hear;
}

/** The register beside each database that is a member's store. */
const REGISTERS = new WeakMap<D1Database, D1Database>();

/**
 * The register's database for code that holds a library's: the ledger and the settings are
 * there, wherever the library is. For a library in the shared database it is that database.
 */
export const registerOf = (library: D1Database): D1Database => REGISTERS.get(library) ?? library;

/** Says which register a store's database belongs beside. */
export function besideRegister(library: D1Database, register: D1Database | undefined): D1Database {
  if (register) REGISTERS.set(library, register);
  return library;
}

/** The D1 interface over one Durable Object's SQLite. Use it only inside that object. */
export function storeDatabase(
  storage: DurableObjectStorage,
  options: { only?: "store"; register?: D1Database; heard?: (sql: string) => void } = {},
): D1Database {
  const database = {
    prepare: (sql: string) => {
      options.heard?.(sql);
      const outside = options.only ? outsideStore(sql) : null;
      if (outside) {
        refused?.(outside, sql);
        throw new Error(`D1_ERROR: ${outside} is not in a member's store (decision 1004)`);
      }
      return new StoreStatement(storage, sql) as unknown as D1PreparedStatement;
    },

    /** Every statement or none, as in D1. */
    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const own = statements as unknown as StoreStatement[];
      for (const statement of own)
        if (!(statement instanceof StoreStatement) || statement.storage !== storage)
          throw new Error("D1_ERROR: a statement of another database in a batch");
      return storage.transactionSync(() => own.map((statement) => statement.result<T>()));
    },

    async exec(sql: string): Promise<D1ExecResult> {
      const started = Date.now();
      try {
        storage.sql.exec(sql).toArray();
      } catch (error) {
        throw new Error(`D1_ERROR: ${error instanceof Error ? error.message : String(error)}`, {
          cause: error,
        });
      }
      return {
        count: sql.split("\n").filter((line) => line.trim()).length,
        duration: Date.now() - started,
      };
    },

    withSession() {
      throw new Error("A store has no sessions: it is one place");
    },

    dump() {
      throw new Error("A store is not dumped through this interface");
    },
  };
  return besideRegister(database as unknown as D1Database, options.register);
}
