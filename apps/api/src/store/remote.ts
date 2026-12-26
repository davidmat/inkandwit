import { type Bound, besideRegister, bindable, outsideStore } from "./database";
import { storeOf } from "./door";
import { closed } from "./moving";

/**
 * A member's library, for code that is not in the member's store (decision 1006, #555).
 *
 * One object cannot read another's storage, and the Worker cannot read an object's at all. So
 * the Librarian's object, a stage of the queue or a step of the schedule reaches a library that
 * lives in a store by asking the store to run each statement: `remoteDatabase` is the D1
 * interface once more, and every `first`, `all`, `run` and `batch` on it is one call to the
 * store. A batch is one call and one transaction there, as it is in D1.
 *
 * The code that uses a library is written against `D1Database`, so it runs unchanged on this,
 * as it does on `storeDatabase` inside the store. What it costs is a call for each statement,
 * where a route answered inside the store pays one for the whole request: a member's own
 * requests go through the door, and this is for work that happens beside them.
 */

interface Asked {
  sql: string;
  values: Bound[];
}

/** What a store is asked: `MemberStore.statements`. */
type Ask = (asked: Asked[], how: "rows" | "raw" | "raw-named") => Promise<unknown[]>;

class RemoteStatement {
  constructor(
    readonly ask: Ask,
    readonly sql: string,
    readonly values: Bound[] = [],
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new RemoteStatement(
      this.ask,
      this.sql,
      values.map((value, index) => bindable(value, index + 1)),
    ) as unknown as D1PreparedStatement;
  }

  async result<T>(): Promise<D1Result<T>> {
    const [result] = await this.ask([{ sql: this.sql, values: this.values }], "rows");
    return result as D1Result<T>;
  }

  async first<T>(column?: string): Promise<T | null> {
    const row = (await this.result<Record<string, unknown>>()).results[0];
    if (!row) return null;
    if (column === undefined) return row as T;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: no column ${column}`);
    return row[column] as T;
  }

  all<T>(): Promise<D1Result<T>> {
    return this.result<T>();
  }

  run<T>(): Promise<D1Result<T>> {
    return this.result<T>();
  }

  async raw<T>(options?: { columnNames?: boolean }): Promise<T[]> {
    return (await this.ask(
      [{ sql: this.sql, values: this.values }],
      options?.columnNames ? "raw-named" : "raw",
    )) as T[];
  }
}

/** The D1 interface over a member's store, from outside it. */
export function remoteDatabase(ask: Ask, register?: D1Database): D1Database {
  const database = {
    prepare: (sql: string) => {
      // Refused here as it would be there, before a call is spent on it.
      const outside = outsideStore(sql);
      if (outside)
        throw new Error(`D1_ERROR: ${outside} is not in a member's store (decision 1004)`);
      return new RemoteStatement(ask, sql) as unknown as D1PreparedStatement;
    },

    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const own = statements as unknown as RemoteStatement[];
      for (const statement of own)
        if (!(statement instanceof RemoteStatement) || statement.ask !== ask)
          throw new Error("D1_ERROR: a statement of another database in a batch");
      if (own.length === 0) return [];
      return (await ask(
        own.map(({ sql, values }) => ({ sql, values })),
        "rows",
      )) as D1Result<T>[];
    },

    exec() {
      throw new Error("A store is given whole files only by its own schema");
    },

    withSession() {
      throw new Error("A store has no sessions: it is one place");
    },

    dump() {
      throw new Error("A store is not dumped through this interface");
    },
  };
  return besideRegister(database as unknown as D1Database, register);
}

/**
 * The database a member's library is in, for code outside the door: the shared database while
 * the library is `shared`, the same one closed to changes while it is `moving`, and the member's
 * store once it is their `own`. The flag
 * is read from the register by the caller, with whatever else it reads of the account.
 */
export function libraryOf(
  env: Pick<Env, "DB" | "MEMBER_STORE" | "ENVIRONMENT">,
  member: string,
  store: "shared" | "moving" | "own",
): D1Database {
  // A library on its way into its store is read where it still is, and not changed (#560).
  if (store === "moving") return closed(env.DB);
  if (store !== "own") return env.DB;
  const stub = storeOf(env, member);
  return remoteDatabase(async (asked, how) => {
    const answer: { rows?: unknown[]; failed?: string } = await stub.statements(member, asked, how);
    if (answer.failed !== undefined) throw new Error(answer.failed);
    return answer.rows ?? [];
  }, env.DB);
}

/**
 * The environment for work done for one member outside the door (a stage of the queue, a step
 * of the schedule): the same environment while the member's library is in the shared database,
 * and for a library in its store one whose `DB` is that library, as it is inside the store.
 * Code that needs the register asks `registerOf(env.DB)`, which finds it either way.
 */
export async function memberEnv<E extends Pick<Env, "DB" | "MEMBER_STORE" | "ENVIRONMENT">>(
  env: E,
  member: string,
): Promise<E> {
  const flag = await env.DB.prepare("SELECT store FROM users WHERE id = ?")
    .bind(member)
    .first<"shared" | "moving" | "own">("store");
  if (flag === "moving") return { ...env, DB: closed(env.DB) };
  if (flag !== "own") return env;
  return { ...env, DB: libraryOf(env, member, flag), REGISTER: env.DB, MEMBER: member };
}
