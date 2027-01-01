/**
 * The keeper (apps/keeper) as the API reaches it: what it knows of errors and backups, for the
 * admin portal (decision 1079). It holds counts and the program's own names; only why a backup
 * or a restore failed is an error's text, so that goes the way of every such text in the portal.
 */
import type { Failed, KeeperApi, KeeperHealth } from "@library/schema";
import { withoutLibraryWords } from "@library/schema/logs";

let stand: KeeperApi | null = null;
/** Tests answer for the keeper. */
export function useKeeper(api: KeeperApi | null) {
  stand = api;
}

const scrubbed = <T extends { error: string | null }>(run: T): T =>
  run.error ? { ...run, error: withoutLibraryWords(run.error) } : run;

export async function keeperHealth(env: Pick<Env, "KEEPER">): Promise<KeeperHealth | Failed> {
  try {
    const known = await (stand ?? (env.KEEPER as unknown as KeeperApi)).health();
    return {
      ...known,
      backups: known.backups.map(scrubbed),
      restores: known.restores.map(scrubbed),
    };
  } catch {
    // The page that shows what is wrong must open when this is it.
    return {
      error: "The keeper does not answer, so nothing is known of errors or backups.",
      kind: "away",
    };
  }
}
