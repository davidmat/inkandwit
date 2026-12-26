import { DurableObject } from "cloudflare:workers";
import { storeDatabase } from "./database";
import { schemaOf, standInFor, upToDate } from "./schema";

/** The header in which the door names the member a request is for. Only the door writes it. */
export const MEMBER_HEADER = "Library-Member";

/** What answers a library's request inside a store: the API's own routes, given by `index.ts`. */
type LibraryApp = (
  request: Request,
  env: Env,
  ctx: ExecutionContext,
) => Response | Promise<Response>;
let library: LibraryApp | null = null;

/** The API's routes, for a store to answer with. Set once, where the routes are made. */
export function serveLibraryWith(app: LibraryApp): void {
  library = app;
}

/**
 * One member's library, in a Durable Object of its own (decisions 998 and 1005, #555).
 *
 * Its SQLite holds the tables the database has, kept up to date by the store itself
 * (`schema.ts`). A request reaches it only through the door (`door.ts`), which names the member
 * from the session; the store then answers with the API's own routes, given its SQLite where they
 * expect the database. A statement there that reaches a table of the register is refused
 * (`storeDatabase`'s `only`), so a route answers from a store only once it reads nothing else.
 *
 * Nothing makes a member's library live here yet: `users.store` is `shared` for everybody until
 * the mover (#560).
 */
export class MemberStore extends DurableObject<Env> {
  private awake = false;

  /**
   * Brings the tables up to date, once in this object's life, before anything is answered from
   * them. An object runs one call at a time until it waits, and this does not wait, so no other
   * call sees the tables half made. It is not done when the object is made: emptying the store
   * of an account that never had a library there must not first fill it.
   */
  private wake(): void {
    if (this.awake) return;
    upToDate(this.ctx.storage);
    this.awake = true;
  }

  /**
   * Whose store this is. A store is found by its member's id, so its name says it; the first
   * member it was opened for is kept as well, for a runtime that does not tell an object its name.
   */
  private async isOf(member: string): Promise<boolean> {
    const name = this.ctx.id.name;
    if (name !== undefined) return name === member;
    const kept = await this.ctx.storage.get<string>("member");
    if (kept === undefined) {
      await this.ctx.storage.put("member", member);
      return true;
    }
    return kept === member;
  }

  async fetch(request: Request): Promise<Response> {
    const member = request.headers.get(MEMBER_HEADER);
    if (!member || !(await this.isOf(member)))
      return Response.json({ error: "not this member's store" }, { status: 403 });
    this.wake();
    standInFor(this.ctx.storage, member);
    if (!library) return Response.json({ error: "the library is not ready" }, { status: 503 });
    const env: Env = {
      ...this.env,
      DB: storeDatabase(this.ctx.storage, { only: "store" }),
      REGISTER: this.env.DB,
      MEMBER: member,
    };
    return library(request, env, {
      waitUntil: (promise) => this.ctx.waitUntil(promise),
      passThroughOnException: () => {},
      props: {},
    } as ExecutionContext);
  }

  /**
   * Empties the store of an account that is being deleted (decision 805). As the Librarian's
   * object does, it asks the register for itself whether the account's time to undo has passed,
   * so no caller can empty a library that is still somebody's. False: it has not, or this is
   * another member's store, and nothing was deleted.
   */
  async forget(member: string): Promise<boolean> {
    const due = await this.env.DB.prepare(
      "SELECT 1 AS due FROM users WHERE id = ? AND removal_at IS NOT NULL AND removal_at <= ?",
    )
      .bind(member, Date.now())
      .first<{ due: number }>();
    if (!due || !(await this.isOf(member))) return false;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.awake = false;
    return true;
  }

  /** The migrations this store has applied, and the place it lives in. */
  async state(): Promise<{ schema: string[]; jurisdiction: string | null }> {
    this.wake();
    return { schema: schemaOf(this.ctx.storage), jurisdiction: this.ctx.id.jurisdiction ?? null };
  }
}
