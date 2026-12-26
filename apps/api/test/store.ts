import { env, runInDurableObject } from "cloudflare:test";
import { storeDatabase } from "../src/store/database";
import { upToDate } from "../src/store/schema";
import { testEnv } from "./helpers";

/**
 * Runs `during` inside a member's store, with the store where the tests' D1 database was
 * (decision 998, #552).
 *
 * A store's storage answers only inside its own object, so the body runs there, and both `env.DB`
 * and `testEnv.DB` are the store spoken to as D1 until it ends. What then crosses into another
 * object (a run of the Librarian's) is refused by the runtime, so the body stays in the library.
 */
export async function inStore(name: string, during: (db: D1Database) => Promise<void>) {
  const stub = env.MEMBER_STORE.get(env.MEMBER_STORE.idFromName(name));
  const d1 = env.DB;
  await runInDurableObject(stub, async (_object, state) => {
    // A store makes its tables when it is first asked (decision 1005): here the test asks.
    upToDate(state.storage);
    const db = storeDatabase(state.storage);
    Object.defineProperty(env, "DB", { value: db, configurable: true, writable: true });
    testEnv.DB = db;
    try {
      await during(db);
    } finally {
      Object.defineProperty(env, "DB", { value: d1, configurable: true, writable: true });
      testEnv.DB = d1;
    }
  });
}
