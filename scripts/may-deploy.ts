/**
 * Whether this commit may go to an environment, asked before anything there is changed:
 *
 * - not while the deploys are held, which a rollback of production does (decision 1532), since any
 *   merge would put the broken commit back;
 * - not over newer code (decision 1531). A run of Deploy that is run again deploys the commit it was
 *   started for, whatever went live since, and older code beside a newer database is what no
 *   migration promises. So each commit that is live has to be one this commit comes after, or this one.
 *
 * Usage: node scripts/may-deploy.ts <staging|production>, with COMMIT, in a checkout with its history.
 */
import { spawnSync } from "node:child_process";
import { type GitHub, githubApi, heldBy } from "./github.ts";
import { type Environment, isEnvironment, live, WORKERS } from "./live.ts";
import { type Api, cloudflareApi } from "./provision.ts";

/** Whether `older` is `newer` or one of the commits it stands on; a commit git does not know is not. */
export type ComesAfter = (older: string, newer: string) => boolean;
export const inGit: ComesAfter = (older, newer) =>
  /^[0-9a-f]{40}$/.test(older) &&
  spawnSync("git", ["merge-base", "--is-ancestor", older, newer], { stdio: "ignore" }).status === 0;

/** Why it may not, in words; null when it may. */
export async function refusal(
  { api, github, comesAfter = inGit }: { api: Api; github: GitHub; comesAfter?: ComesAfter },
  environment: Environment,
  commit: string,
): Promise<string | null> {
  const hold = await heldBy(github);
  if (hold)
    return `Deploys are held: ${hold.html_url} says why. Nothing was deployed. Close that issue once main is right again, then run the newest deploy again.`;
  const running = await Promise.all(WORKERS.map((worker) => live(api, worker, environment)));
  const newer = WORKERS.filter((_, at) => {
    const now = running[at];
    return now?.commit && !comesAfter(now.commit, commit);
  });
  if (newer.length)
    return `${environment} already runs a commit that ${commit} does not come after (${newer.join(", ")}). Nothing was deployed. Run the newest deploy again instead of this one.`;
  return null;
}

async function main() {
  const [environment] = process.argv.slice(2);
  const { CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, COMMIT } = process.env;
  if (!isEnvironment(environment) || !COMMIT || !CLOUDFLARE_API_TOKEN || !CLOUDFLARE_ACCOUNT_ID)
    throw new Error("Usage: COMMIT=<sha> node scripts/may-deploy.ts <staging|production>");
  const api = cloudflareApi(CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID);
  const why = await refusal({ api, github: githubApi() }, environment, COMMIT);
  if (why) {
    console.log(`::error title=Nothing was deployed::${why}`);
    process.exitCode = 1;
  } else console.log(`${environment} may get ${COMMIT}`);
}

if (import.meta.main) await main();
