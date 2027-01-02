import { env, runInDurableObject } from "cloudflare:test";
import { MEMBER_TABLES } from "../src/account-removal";
import { forgetSessions } from "../src/auth";
import type { Bound } from "../src/store/database";
import { storeOf } from "../src/store/door";
import { PLACE, tablesOf } from "../src/store/places";

/**
 * Copies a member's library from the database into their store and turns their flag, as the
 * mover will (#560), so that a test can hold a store to what the database answered for the same
 * library. It is a test's copy, not the mover: it stops nothing from writing meanwhile, checks
 * no count and leaves the rows in the database where they were.
 */
export async function moveToStore(userId: string): Promise<number> {
  // An account's removal deletes a table before every table it points to, so the other way
  // round fills each after what it points to. A store's table that removal does not name
  // (the search index) goes last.
  const ordered = [...MEMBER_TABLES].reverse().filter((table) => PLACE[table] === "store");
  const rest = tablesOf("store").filter((table) => !ordered.includes(table as never));
  const store = storeOf(env, userId);
  let copied = 0;
  for (const table of [...ordered, ...rest]) {
    // An entry of the search index is found by its row number, which the mover keeps for every table.
    const all = table === "search_index" ? "rowid, *" : "*";
    const { results } = await env.DB.prepare(`SELECT ${all} FROM ${table} WHERE user_id = ?`)
      .bind(userId)
      .all<Record<string, unknown>>();
    for (let from = 0; from < results.length; from += 50) {
      const asked = results.slice(from, from + 50).map((row) => {
        const columns = Object.keys(row);
        return {
          sql: `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
          // D1 reads a blob as an array of numbers.
          values: columns.map((column) => {
            const value = row[column];
            return (Array.isArray(value) ? new Uint8Array(value).buffer : value) as Bound;
          }),
        };
      });
      const answer: { failed?: string } = await store.statements(userId, asked);
      if (answer.failed !== undefined) throw new Error(`${table}: ${answer.failed}`);
    }
    copied += results.length;
  }
  await env.DB.prepare("UPDATE users SET store = 'own' WHERE id = ?").bind(userId).run();
  // This instance knows the session with the flag it had.
  forgetSessions();
  return copied;
}

/**
 * Empties the store of a test's member. The mover's own way refuses a store that says a library
 * lives in it (decision 1500), and nothing in the app but an account's removal empties one: so a
 * test that is done with a library takes the store's note away first, by hand.
 */
export async function emptyStore(userId: string): Promise<void> {
  await env.DB.prepare("UPDATE users SET store = 'shared' WHERE id = ?").bind(userId).run();
  const store = storeOf(env, userId);
  await runInDurableObject(store, (_, state) => state.storage.delete("holds"));
  if (!(await store.clear(userId))) throw new Error("the store was not emptied");
  forgetSessions();
}
