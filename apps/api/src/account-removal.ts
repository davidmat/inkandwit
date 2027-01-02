/**
 * Deleting an account for good (milestone 19, criterion 12; docs/accounts.md).
 *
 * The cron step `removals` takes each account whose 30 days to undo have passed and deletes
 * everything of it: the Librarian's own state (its Durable Object's storage), the stored files
 * (R2), the vectors, every row that carries its id, and last the account itself with the invite
 * it joined on. After that the member's id is in one place only: the audit log's records of what
 * an admin did to the account, which nothing changes (decision 775).
 *
 * A large library does not fit in one run, so the step works within a number of calls and goes on
 * in the next run. It needs no bookmark for that: each part deletes what it finds, so what is
 * left is what remains to do, and running it twice does nothing the second time. The account
 * stays closed all the while, and from the moment its time has passed neither the admin nor the
 * member can take the removal back (`members.ts`), so nothing is written for it meanwhile.
 *
 * The connector Worker keeps its own grants: it refuses a closed account's token at once and
 * revokes the grants of an account that is gone when one is next used (`apps/mcp/src/oauth.ts`).
 */
import { librarianOf, storeFlag } from "./agent/runtime";
import { A_MEMBER, countGone } from "./groups";
import { removeAllPassages } from "./passages";
import { countRemoval, rollUp } from "./statistics";
import { storeOf } from "./store/door";
import { now } from "./util";
import { deleteVectors, VECTOR_KINDS, type VectorKind } from "./vectors";

/**
 * Every table whose rows carry `user_id`, each before the tables its rows point to, so a foreign
 * key never holds a delete back. A test reads the tables and their keys from the database and
 * fails until a new table is in this list, and in its place.
 */
export const MEMBER_TABLES = [
  "acquisitions",
  "activities",
  "assistant_connections",
  "assistant_sign_ins",
  "auth_challenges",
  "bench_sign_ins",
  "bulletin_entries",
  "cards",
  "changes",
  "chat_messages",
  "collection_items",
  "concept_page_highlights",
  "concept_page_versions",
  "contents",
  "credentials",
  "data_requests",
  "dead_letters",
  "drafts",
  "email_confirmations",
  "encyclopedia_pending",
  "entry_contents",
  "events",
  "extension_sign_ins",
  "idempotency_keys",
  "identities",
  "interests",
  "invites",
  "item_tags",
  "item_topics",
  "jobs",
  "links",
  "member_storage",
  "memberships",
  "notes",
  "owner_memories",
  "page_citations",
  "page_comment_messages",
  "page_kinds",
  "page_links",
  "page_revisions",
  "push_devices",
  "push_sends",
  "recall",
  "reembeds",
  "renditions",
  "report_marks",
  "reports",
  "run_scores",
  "search_index",
  "search_entries",
  "sessions",
  "sign_in_flows",
  "snapshots",
  "store_moves",
  "usage",
  "collections",
  "concept_pages",
  "entries",
  "highlights",
  "page_comments",
  "pitches",
  "relation_types",
  "tags",
  "pages",
  "sources",
  "items",
  "topics",
] as const;
export type MemberTable = (typeof MEMBER_TABLES)[number];

/** The tables whose rows have a vector (`VECTOR_KINDS` in `vectors.ts`), as this file asks. */
const VECTORS_OF: Partial<Record<MemberTable, readonly VectorKind[]>> = VECTOR_KINDS;

/** Where a member's files are kept in R2, each followed by `/<user id>/`. */
export const FILE_PREFIXES = ["snapshots", "renditions", "media", "captures", "incoming"] as const;

/**
 * Where a body's file is while it is listened to (decision 1051). Not one of `FILE_PREFIXES`:
 * it is deleted within the stage, so it is nothing the member keeps, and takes no room.
 */
export const PASSING_PREFIX = "passing";

export const passingPrefix = (userId: string, itemId: string) =>
  `${PASSING_PREFIX}/${userId}/${itemId}/`;

/** Rows deleted by one statement. */
const ROWS = 500;
/** Rows whose vectors are deleted before the rows themselves, and vectors per call. */
const VECTOR_ROWS = 200;
const VECTORS_PER_CALL = 100;
/**
 * Calls to the database, R2 and Vectorize that delete something, in one run: well under what one
 * invocation of the Worker is allowed, which the cron's other steps share. What is left waits
 * for the next run, 15 minutes later. Looking and finding nothing is not counted, so a run always
 * gets further than the one before it, however small this number.
 */
export const CALLS_PER_RUN = 200;

type Counts = { removed: number; unfinished: number; rows: number; files: number; vectors: number };

class Budget {
  constructor(private left: number) {}
  spend(calls = 1): void {
    this.left -= calls;
  }
  get room(): number {
    return Math.max(this.left, 0);
  }
  get spent(): boolean {
    return this.left <= 0;
  }
}

/**
 * The `removals` step: deletes the accounts whose time to undo has passed, oldest first. Answers
 * how many are gone, how many are not finished yet, and what was deleted on the way.
 *
 * An account that cannot be deleted does not hold back the ones behind it: the step goes on with
 * the next, and fails at the end with what it did, so the run is recorded as failed and the
 * account is tried again on the next one.
 */
export async function runRemovals(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "VECTORS" | "LIBRARIAN" | "MEMBER_STORE" | "ENVIRONMENT">,
  at = now(),
  calls = CALLS_PER_RUN,
): Promise<Counts> {
  const counts: Counts = { removed: 0, unfinished: 0, rows: 0, files: 0, vectors: 0 };
  // Never an admin's account, which cannot be removed to begin with (`members.ts`).
  const { results } = await env.DB.prepare(
    `SELECT id, created_at, store, (${A_MEMBER}) AS member FROM users WHERE removal_at IS NOT NULL AND removal_at <= ? AND admin = 0
     ORDER BY removal_at, id LIMIT 20`,
  )
    .bind(at)
    .all<{ id: string; created_at: number; store: string; member: number }>();
  const budget = new Budget(calls);
  const failures: string[] = [];
  // A day that has ended is counted and closed before these accounts' rows go, so its totals
  // hold them (criterion 18): without this, a deletion in the half hour after midnight would
  // take an account out of the day before. Statistics never hold up a deletion.
  if (results.length)
    await rollUp(env.DB, at, false, true).catch((error) =>
      console.error("Statistics before removals", error),
    );
  for (const { id, created_at, store, member } of results) {
    try {
      if (!budget.spent && (await removeAccount(env, id, at, budget, counts))) {
        counts.removed++;
        await countRemoval(env.DB, at).catch(() => {});
        if (store === "own" && member === 1) await countGone(env.DB, created_at).catch(() => {});
      } else counts.unfinished++;
    } catch (error) {
      counts.unfinished++;
      failures.push((error as Error).message);
    }
  }
  if (failures.length) throw new RemovalsFailed(counts, results.length, failures);
  return counts;
}

/** A run in which some account could not be deleted, with what the run did all the same. */
export class RemovalsFailed extends Error {
  constructor(
    readonly counts: Counts,
    due: number,
    failures: string[],
  ) {
    super(
      `${failures.length} of ${due} accounts could not be deleted and will be tried again: ${failures[0]}. ` +
        `Deleted in this run: ${counts.removed} accounts, ${counts.rows} rows, ${counts.files} files, ${counts.vectors} vectors.`,
    );
    this.name = "RemovalsFailed";
  }
}

/** Deletes one account. False: the run's calls were spent first, and the next run goes on. */
async function removeAccount(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "VECTORS" | "LIBRARIAN" | "MEMBER_STORE" | "ENVIRONMENT">,
  userId: string,
  at: number,
  budget: Budget,
  counts: Counts,
): Promise<boolean> {
  // The Librarian's memory of its runs and sessions. The object checks for itself that this
  // account's time has passed.
  if (!(await librarianOf(env, userId, "shared").forget(userId)))
    throw new Error("the Librarian did not forget an account that is being deleted");
  // A member whose library is their own has a Librarian in the European Union as well (decision
  // 1006): it begins when the flag turns. An account whose library never moved, or was still
  // moving, has none there, and none is made only to be emptied.
  if (
    (await storeFlag(env.DB, userId)) === "own" &&
    !(await librarianOf(env, userId, "own").forget(userId))
  )
    throw new Error("the Librarian did not forget an account that is being deleted");
  // The member's own store, whether a library ever lived in it or not (decision 1005). It checks
  // the account's time for itself too.
  const emptied = await storeOf(env, userId).forget(userId);
  if (!emptied)
    throw new Error("the member's store was not emptied for an account that is being deleted");
  // A large library's vectors take the store more than one call: the next run goes on.
  if (emptied === "more") return false;

  // A file that was being listened to when the account closed is no file the member keeps, and
  // goes all the same.
  for (const prefix of [...FILE_PREFIXES, PASSING_PREFIX]) {
    for (;;) {
      if (budget.spent) return false;
      // Always from the start: what was listed last time is gone.
      const listed = await env.SNAPSHOTS.list({ prefix: `${prefix}/${userId}/`, limit: 1000 });
      if (!listed.objects.length) break;
      await env.SNAPSHOTS.delete(listed.objects.map((object) => object.key));
      budget.spend(2);
      counts.files += listed.objects.length;
    }
  }

  // The passages of its texts, before the items that tell how many there are.
  const passages = await removeAllPassages(env.DB, env.VECTORS, userId, budget.room);
  budget.spend(passages.calls);
  if (!passages.done) return false;

  for (const table of MEMBER_TABLES) {
    const kinds = VECTORS_OF[table];
    for (;;) {
      if (budget.spent) return false;
      const deleted = kinds
        ? await deleteWithVectors(env, table, kinds, userId, budget, counts)
        : await deleteRows(env.DB, table, userId, budget);
      counts.rows += deleted.rows;
      if (!deleted.more) break;
    }
  }

  // What names the account without holding its rows, then the account, then the invite it joined
  // on, whose note may name the person. One batch: the account is never left half deleted here.
  const [, , , , , account] = await env.DB.batch([
    // The invitations the account sent that were never used go with it, open or not: each holds
    // the address of a person who never joined, and nobody is left whose invitation it was.
    env.DB.prepare(
      `DELETE FROM invites WHERE created_by = ?1 AND used_at IS NULL
         AND EXISTS (SELECT 1 FROM users WHERE id = ?1 AND removal_at IS NOT NULL AND removal_at <= ?2 AND admin = 0)`,
    ).bind(userId, at),
    // One that was used made an account, which keeps it: only its sender's id goes.
    env.DB.prepare("UPDATE invites SET created_by = NULL WHERE created_by = ?").bind(userId),
    env.DB.prepare("UPDATE job_runs SET requested_by = NULL WHERE requested_by = ?").bind(userId),
    env.DB.prepare("DELETE FROM admin_sessions WHERE admin_id = ?").bind(userId),
    env.DB.prepare("DELETE FROM admin_sign_ins WHERE admin_id = ?").bind(userId),
    env.DB.prepare(
      "DELETE FROM users WHERE id = ? AND removal_at IS NOT NULL AND removal_at <= ? AND admin = 0",
    ).bind(userId, at),
    env.DB.prepare(
      "DELETE FROM invites WHERE used_by = ?1 AND NOT EXISTS (SELECT 1 FROM users WHERE id = ?1)",
    ).bind(userId),
  ]);
  return account?.meta.changes === 1;
}

type Deleted = { rows: number; more: boolean };

async function deleteRows(
  db: D1Database,
  table: MemberTable,
  userId: string,
  budget: Budget,
): Promise<Deleted> {
  const deleted = await db
    .prepare(
      `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE user_id = ? LIMIT ${ROWS})`,
    )
    .bind(userId)
    .run();
  if (deleted.meta.changes) budget.spend();
  // Until a statement finds nothing: a count is not relied on to say that a table is empty.
  return { rows: deleted.meta.changes, more: deleted.meta.changes > 0 };
}

/** Rows that have vectors: the vectors go first, so a row is never gone while its vector stays. */
async function deleteWithVectors(
  env: Pick<Env, "DB" | "VECTORS">,
  table: MemberTable,
  kinds: readonly VectorKind[],
  userId: string,
  budget: Budget,
  counts: Counts,
): Promise<Deleted> {
  const { results } = await env.DB.prepare(
    `SELECT id FROM ${table} WHERE user_id = ? LIMIT ${VECTOR_ROWS}`,
  )
    .bind(userId)
    .all<{ id: string }>();
  if (!results.length) return { rows: 0, more: false };
  budget.spend();
  const ids = results.map((row) => row.id);
  const vectors = ids.flatMap((id) => kinds.map((kind) => ({ kind, id })));
  for (let i = 0; i < vectors.length; i += VECTORS_PER_CALL) {
    await deleteVectors(env.VECTORS, vectors.slice(i, i + VECTORS_PER_CALL));
    budget.spend();
  }
  counts.vectors += ids.length;
  const deleted = await env.DB.prepare(
    `DELETE FROM ${table} WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
  )
    .bind(userId, JSON.stringify(ids))
    .run();
  budget.spend();
  return { rows: deleted.meta.changes, more: results.length === VECTOR_ROWS };
}
