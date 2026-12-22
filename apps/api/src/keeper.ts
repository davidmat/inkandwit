/**
 * The keeper (apps/keeper) as the API reaches it: what it knows of errors and backups, for the
 * admin portal (decision 1079). It holds counts and the program's own names, so the answer is
 * handed on as it is.
 */
import type { Failed, KeeperApi, KeeperHealth } from "@library/schema";

let stand: KeeperApi | null = null;
/** Tests answer for the keeper. */
export function useKeeper(api: KeeperApi | null) {
  stand = api;
}

export async function keeperHealth(env: Pick<Env, "KEEPER">): Promise<KeeperHealth | Failed> {
  try {
    return await (stand ?? (env.KEEPER as unknown as KeeperApi)).health();
  } catch {
    // The page that shows what is wrong must open when this is it.
    return { error: "The keeper does not answer, so nothing is known of errors or backups." };
  }
}
