/**
 * Who pays for posts read from X (milestone 19, criterion 14; decisions 840 and 841). X bills the
 * owner for every post it returns. A read a member's save caused is booked to that member: it
 * counts in their allowance like a model call, and they have a number of posts for a day beside
 * it. A read the app makes by itself is booked to no member.
 */
import { effectiveConfig } from "./ai";
import { atCeiling, holdXPosts } from "./fair-use";
import { bookUpkeep, Ledger } from "./ledger";
import type { XReader } from "./x-api";

/** What X bills for one post read through its API, in dollars (decision 667). */
export const X_USD_A_POST = 0.005;

type Rates = Pick<Env, "DB" | "WORKLOADS">;

async function costOf(env: Rates, posts: number): Promise<number> {
  const { eurPerUsd } = await effectiveConfig(env);
  return Math.round(posts * X_USD_A_POST * eurPerUsd * 1_000_000);
}

/** The member whose save causes a read: their day's posts are held first, and the read is theirs. */
export function xReader(env: Rates, userId: string): XReader {
  return {
    async hold(posts) {
      const held = await holdXPosts(env.DB, userId, posts);
      if (!held) return null;
      return async (read) =>
        new Ledger(env.DB, userId).settleX(held, read, await costOf(env, read));
    },
  };
}

/**
 * The app's own upkeep, such as reading an old Article again in the current layout: no member's
 * save caused the read, so it counts in nobody's allowance and nobody's day, only in what
 * everyone spent this month. It waits while that is at the ceiling.
 */
export function xUpkeep(env: Rates): XReader {
  return {
    async hold() {
      if (await atCeiling(env.DB)) return null;
      return async (read) => bookUpkeep(env.DB, await costOf(env, read));
    },
  };
}
