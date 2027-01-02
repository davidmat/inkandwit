/**
 * The keeper (apps/keeper) as the API reaches it: what it knows of errors and backups, for the
 * admin portal (decision 1079). It holds counts and the program's own names; only why a backup
 * or a restore failed is an error's text, so that goes the way of every such text in the portal.
 */
import type { Failed, KeeperApi, KeeperHealth, Trouble } from "@library/schema";
import { withoutLibraryWords } from "@library/schema/logs";

/** How long the count beside Health in the portal's menu may be old: it is asked on every page. */
const KNOWN_MS = 60_000;
let known: { wrong: Trouble[] | null; until: number } | null = null;

let stand: KeeperApi | null = null;
/** Tests answer for the keeper. */
export function useKeeper(api: KeeperApi | null) {
  stand = api;
  known = null;
}

const scrubbed = <T extends { error: string | null }>(run: T): T =>
  run.error ? { ...run, error: withoutLibraryWords(run.error) } : run;

export async function keeperHealth(env: Pick<Env, "KEEPER">): Promise<KeeperHealth | Failed> {
  try {
    const health = await (stand ?? (env.KEEPER as unknown as KeeperApi)).health();
    known = { wrong: health.troubles, until: Date.now() + KNOWN_MS };
    return {
      ...health,
      backups: health.backups.map(scrubbed),
      restores: health.restores.map(scrubbed),
    };
  } catch {
    // The page that shows what is wrong must open when this is it.
    return {
      error: "The keeper does not answer, so nothing is known of errors or backups.",
      kind: "away",
    };
  }
}

/** What the keeper finds wrong, as it said at most a minute ago; null when it does not answer. */
export async function keeperTroubles(env: Pick<Env, "KEEPER">): Promise<Trouble[] | null> {
  if (known && known.until > Date.now()) return known.wrong;
  const health = await keeperHealth(env);
  if (!("error" in health)) return health.troubles;
  // Not asked again by every page while it is away.
  known = { wrong: null, until: Date.now() + KNOWN_MS };
  return null;
}
