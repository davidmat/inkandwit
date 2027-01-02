/**
 * A member's own store, as the keeper reaches it (decision 1156, docs/backups.md).
 *
 * A library that was moved is in none of the database's tables: it is in a Durable Object of the
 * API Worker, one for each member (docs/member-stores.md). The keeper is bound to that class
 * (`MEMBER_STORE`, by the API Worker's name) and asks a store to run each statement, through the
 * same method the API's own code outside a store uses (`MemberStore.statements`). So a store is
 * read and written here as the database is, through the D1 interface, and the code that copies
 * rows and puts them back is one for both.
 *
 * The keeper asks the store. The store, and the API it lives in, are given no way to the backups:
 * the bucket stays this Worker's alone.
 */
import { PLACE } from "@library/schema/table-places";

type Bound = string | number | null;
interface Asked {
  sql: string;
  values: Bound[];
}
type How = "rows" | "raw" | "raw-named";

/** The part of the API's `MemberStore` that is used here. */
interface Store {
  statements(
    member: string,
    asked: Asked[],
    how: How,
  ): Promise<{ rows?: unknown[]; failed?: string }>;
  /** Whether a library lives in the store, as the store itself noted (decision 1159). */
  holds(member: string): Promise<boolean>;
}
interface Stores {
  getByName(name: string): Store;
  jurisdiction?(name: string): Stores;
}

/** Where every store is, as the API makes them (`STORE_JURISDICTION` there). */
const JURISDICTION = "eu";

type Ask = (asked: Asked[], how: How) => Promise<unknown[]>;

class Statement {
  constructor(
    readonly ask: Ask,
    readonly sql: string,
    readonly values: Bound[] = [],
  ) {}

  bind(...values: Bound[]): D1PreparedStatement {
    return new Statement(this.ask, this.sql, values) as unknown as D1PreparedStatement;
  }

  async all<T>(): Promise<D1Result<T>> {
    const [result] = await this.ask([{ sql: this.sql, values: this.values }], "rows");
    return result as D1Result<T>;
  }

  run<T>(): Promise<D1Result<T>> {
    return this.all<T>();
  }

  async first<T>(column?: string): Promise<T | null> {
    const row = (await this.all<Record<string, unknown>>()).results[0];
    if (!row) return null;
    return (column === undefined ? row : row[column]) as T;
  }

  async raw<T>(): Promise<T[]> {
    return (await this.ask([{ sql: this.sql, values: this.values }], "raw")) as T[];
  }
}

/** The D1 interface over what a store is asked. A batch is one call, and one transaction there. */
export function asDatabase(ask: Ask): D1Database {
  return {
    prepare: (sql: string) => new Statement(ask, sql) as unknown as D1PreparedStatement,
    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const own = statements as unknown as Statement[];
      if (own.length === 0) return [];
      return (await ask(
        own.map(({ sql, values }) => ({ sql, values })),
        "rows",
      )) as D1Result<T>[];
    },
  } as unknown as D1Database;
}

/** The binding is a class of another Worker, so its methods are not in this Worker's types. */
const boundStores = (env: Env): Stores | undefined =>
  (env as unknown as { MEMBER_STORE?: Stores }).MEMBER_STORE;

let stand: ((member: string) => D1Database) | null = null;
let standHolds: (member: string) => boolean | Promise<boolean> = () => false;
/** Tests answer for the stores: the API's class cannot be loaded into the keeper's tests. */
export function useStores(
  of: ((member: string) => D1Database) | null,
  holds: (member: string) => boolean | Promise<boolean> = () => false,
): void {
  stand = of;
  standHolds = holds;
}

/** Whether this keeper can reach the stores: not on a developer's machine. */
export const reachesStores = (env: Env): boolean =>
  stand !== null || boundStores(env) !== undefined;

function storeOf(env: Env, member: string): Store {
  const stores = boundStores(env);
  if (!stores) throw new Error("this keeper is not bound to the members' stores");
  // The local runtime has no jurisdictions; everywhere else a store is never asked for outside it.
  return (
    env.ENVIRONMENT === "local" || !stores.jurisdiction ? stores : stores.jurisdiction(JURISDICTION)
  ).getByName(member);
}

/**
 * Whether a member's library lives in their store, as the store says. Asked when the register
 * cannot be: it was lost, and the backup it comes back from may be older than the move.
 */
export async function holdsLibrary(env: Env, member: string): Promise<boolean> {
  if (stand) return standHolds(member);
  return storeOf(env, member).holds(member);
}

/** One member's store as a database. What the store refuses or cannot do is thrown here. */
export function storeDatabase(env: Env, member: string): D1Database {
  if (stand) return stand(member);
  const stub = storeOf(env, member);
  return asDatabase(async (asked, how) => {
    const answer = await stub.statements(member, asked, how);
    if (answer.failed !== undefined) throw new Error(answer.failed);
    return answer.rows ?? [];
  });
}

/** A table of a library: its rows are in the member's store once the library was moved. */
export const inStore = (table: string): boolean => PLACE[table] === "store";

/** Stores looked for at once. */
const MEMBERS_A_STEP = 500;

/** The members whose library is in a store of its own, by id, after `after`; null at the end. */
export async function ownMembers(
  db: D1Database,
  after: string,
): Promise<{ ids: string[]; after: string | null }> {
  const { results } = await db
    .prepare(
      `SELECT id FROM users WHERE store = 'own' AND id > ? ORDER BY id LIMIT ${MEMBERS_A_STEP}`,
    )
    .bind(after)
    .all<{ id: string }>();
  const ids = results.map((row) => row.id);
  return { ids, after: ids.length < MEMBERS_A_STEP ? null : (ids.at(-1) as string) };
}

/** Whether one member's library is in a store of its own now. */
export async function isOwn(db: D1Database, member: string): Promise<boolean> {
  return (
    (await db.prepare("SELECT store FROM users WHERE id = ?").bind(member).first("store")) === "own"
  );
}

/** Those of these members whose account stays, with where the library of each is now. */
export async function membersAmong(
  db: D1Database,
  members: string[],
): Promise<{ id: string; store: string }[]> {
  if (!members.length) return [];
  const { results } = await db
    .prepare(
      `SELECT u.id, u.store FROM json_each(?) j CROSS JOIN users u ON u.id = j.value
       WHERE u.removal_at IS NULL OR u.removal_at > ?`,
    )
    .bind(JSON.stringify(members), Date.now())
    .all<{ id: string; store: string }>();
  return results;
}
