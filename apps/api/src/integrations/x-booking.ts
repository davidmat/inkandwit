/**
 * Who pays for posts read from X (milestone 19, criterion 14; decisions 840 and 841). X bills the
 * owner for every post it returns. A read a member's save caused is booked to that member: it
 * counts in their allowance like a model call, and they have a number of posts for a day beside
 * it. A read the app makes by itself is booked to no member.
 */
import { workloadConfig } from "../ai";
import { atCeiling, holdXPosts } from "../fair-use";
import { bookUpkeep, Ledger } from "../ledger";
import type { XReader } from "./x-api";

/** What X bills for one post read through its API, in dollars (decision 667). */
export const X_USD_A_POST = 0.005;

type Rates = Pick<Env, "DB" | "WORKLOADS">;

/**
 * What `posts` cost, in millionths of a euro. The rate is the Worker's own variable, which no
 * setting of the admin's changes, so nothing is read from the database here: a booking has as
 * little as possible that can fail. Should the variable be unreadable, a dollar is booked as a
 * euro, a little more than it cost, because money spent is never booked as nothing.
 */
function costOf(env: Rates, posts: number): number {
  let eurPerUsd = 1;
  try {
    eurPerUsd = workloadConfig(env).eurPerUsd;
  } catch (error) {
    console.error(
      "X booking: the euro's rate could not be read, a dollar is booked as a euro",
      error,
    );
  }
  return Math.round(posts * X_USD_A_POST * eurPerUsd * 1_000_000);
}

/** The member whose save causes a read: their day's posts are held first, and the read is theirs. */
export function xReader(env: Rates, userId: string): XReader {
  return {
    async hold(posts) {
      const held = await holdXPosts(env.DB, userId, posts);
      if (held === null || held === "full") return held;
      const hold = held.id;
      return async (read) => {
        const ledger = new Ledger(env.DB, userId);
        const cost = costOf(env, read);
        // D1 tries no write again by itself, and settling is safe to do twice (`settleX`): one
        // more try before the read's posts are left held and their cost booked nowhere.
        await ledger.settleX(hold, read, cost).catch(() => ledger.settleX(hold, read, cost));
      };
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
      return async (read) => bookUpkeep(env.DB, read, costOf(env, read));
    },
  };
}
