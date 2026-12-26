/**
 * A library on its way into its member's own store (decision 1157, `docs/member-stores.md`,
 * "Moving the members").
 *
 * While an account's `store` is `moving`, its rows are copied from the shared database into the
 * store, and nothing may change them: a change made in the database after its table was copied
 * would be lost, and one made in the store would be written over. So every way to that member's
 * library is given the database through `closed`, which refuses a statement that changes a table
 * of a library. It is one place under all the doors: a route, a tool of an assistant, a stage of
 * the queue, the Librarian and the schedule's steps all reach the library through a database
 * they were handed. What they read still works, and what they ask of the register (a session, the
 * ledger) is not refused.
 */
import { PLACE } from "./places";

/** What a member is told while their library is moved. */
export const MOVING = "Your library is being moved. Try again in a moment.";

/** How long a caller is asked to wait: a library of today is moved in seconds. */
export const MOVING_RETRY_SECONDS = 30;

/** Thrown where a statement would change a library that is being moved. */
export class LibraryMoving extends Error {
  constructor() {
    super(MOVING);
    this.name = "LibraryMoving";
  }
}

/** A statement's keyword that changes a table, and what follows it where the table's name is. */
const CHANGED =
  /\b(INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+([^\s(,;]+)/gi;

/**
 * Whether a statement changes a table of a member's library. A table this cannot place (a name
 * no list of ours has) counts as one: the guard is all that holds a library still, so what it
 * does not know it refuses.
 */
export function changesLibrary(sql: string): boolean {
  for (const [, keyword, named] of sql.matchAll(CHANGED)) {
    // `ON CONFLICT ... DO UPDATE SET` names no table: its statement's `INSERT INTO` did.
    if (/^UPDATE$/i.test(keyword as string) && /^SET$/i.test(named as string)) continue;
    // `main.items`, `"items"`, `[items]` and `` `items` `` are all the table `items`.
    const table = (named as string)
      .split(".")
      .at(-1)
      ?.replace(/["`[\]]/g, "");
    if (PLACE[table ?? ""] !== "register" && PLACE[table ?? ""] !== "shared") return true;
  }
  return false;
}

const CLOSED = new WeakSet<D1Database>();
const MADE = new WeakMap<D1Database, D1Database>();

/**
 * The shared database for a member whose library is being moved: it reads, it writes the
 * register's tables, and it refuses a statement that changes a library's table, when the
 * statement is prepared.
 */
export function closed(db: D1Database): D1Database {
  if (CLOSED.has(db)) return db;
  const made = MADE.get(db);
  if (made) return made;
  const database = {
    prepare(sql: string) {
      if (changesLibrary(sql)) throw new LibraryMoving();
      return db.prepare(sql);
    },
    batch: (statements: D1PreparedStatement[]) => db.batch(statements),
    exec() {
      throw new LibraryMoving();
    },
    // A session is another way to the same database, and is held to the same.
    withSession(...given: Parameters<D1Database["withSession"]>) {
      const session = db.withSession(...given);
      return {
        prepare(sql: string) {
          if (changesLibrary(sql)) throw new LibraryMoving();
          return session.prepare(sql);
        },
        batch: (statements: D1PreparedStatement[]) => session.batch(statements),
        getBookmark: () => session.getBookmark(),
      } as D1DatabaseSession;
    },
    dump: () => db.dump(),
  } as unknown as D1Database;
  CLOSED.add(database);
  MADE.set(db, database);
  return database;
}

/** Whether this is a library that is being moved. */
export const isClosed = (db: D1Database): boolean => CLOSED.has(db);

/** For a caller that answers with a value: the refusal, or the error thrown on. */
export function libraryMoving(error: unknown): { error: string } {
  if (error instanceof LibraryMoving) return { error: MOVING };
  throw error;
}
