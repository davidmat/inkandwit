/**
 * Books posts read from X to the member whose save caused the read (milestone 19, criterion 14;
 * decision 840). X bills the owner for every post it returns, so a read counts in the member's
 * allowance like a model call, and a member has a number of posts for a day beside it.
 */
import { effectiveConfig } from "./ai";
import { xPostsLeft } from "./fair-use";
import { Ledger } from "./ledger";
import type { XReader } from "./x-api";

/** What X bills for one post read through its API, in dollars (decision 667). */
export const X_USD_A_POST = 0.005;

export function xReader(env: Pick<Env, "DB" | "WORKLOADS">, userId: string): XReader {
  return {
    left: () => xPostsLeft(env.DB, userId),
    async book(posts) {
      if (posts <= 0) return;
      const { eurPerUsd } = await effectiveConfig(env);
      const cost = Math.round(posts * X_USD_A_POST * eurPerUsd * 1_000_000);
      await new Ledger(env.DB, userId).recordX(posts, cost);
    },
  };
}
