/**
 * Puts every Worker of an environment on one commit (decision 1532; docs/operations.md, "When a
 * deploy goes wrong"). The commit is the one given, or the last that went live before the one that is
 * live now. Running it again for the same commit changes nothing, and running it again without one
 * finishes the rollback that is there and never takes another step back: each deployment it makes
 * says which commit it went back to.
 *
 * For production it first opens an issue that holds every deploy, and stops one that is under way, or
 * the next merge would put the broken commit back.
 *
 * Usage: node scripts/rollback.ts <staging|production> [commit], with REASON.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { type GitHub, githubApi, HOLD, heldBy } from "./github.ts";
import {
  type Environment,
  isEnvironment,
  type Live,
  live,
  scriptOf,
  tagOf,
  type Version,
  WORKERS,
  type Worker,
} from "./live.ts";
import { type Api, cloudflareApi } from "./provision.ts";

export type Deps = {
  api: Api;
  github: GitHub;
  fetch: typeof fetch;
  pause: (ms: number) => Promise<unknown>;
  log: (line: string) => void;
};

const WENT_BACK = /^Rolled back to ([0-9a-f]{40})/;
const DEPLOYS = "/actions/workflows/deploy.yml/runs";
type Run = { id: number; head_sha: string };
type Job = { name: string; status: string; conclusion: string | null };

const jobsOf = async (github: GitHub, run: Run) =>
  ((await github("GET", `/actions/runs/${run.id}/jobs?per_page=100`)) as { jobs: Job[] }).jobs;

/** The commit that went live before the one that is live, from the runs of Deploy. */
export async function before(
  github: GitHub,
  environment: Environment,
  running: (string | null)[],
): Promise<string> {
  const { workflow_runs: runs } = (await github("GET", `${DEPLOYS}?branch=main&per_page=50`)) as {
    workflow_runs: Run[];
  };
  // After a deploy that stopped halfway two commits are live: the newer one is the one to leave.
  const now = runs.findIndex((run) => running.includes(run.head_sha));
  if (now < 0) throw new Error("No recent deploy put live what is live now: name the commit");
  for (const run of runs.slice(now + 1)) {
    if (run.head_sha === runs[now]?.head_sha) continue;
    const jobs = await jobsOf(github, run);
    if (
      jobs.some(
        ({ name, conclusion }) =>
          name.endsWith(`Deploy to ${environment}`) && conclusion === "success",
      )
    )
      return run.head_sha;
  }
  throw new Error("No earlier deploy that went through was found: name the commit");
}

/** Cloudflare's answer may be lost after the work was done; asking again for the same is harmless. */
async function again<T>(deps: Deps, ask: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++)
    try {
      return await ask();
    } catch (error) {
      if (attempt === 3) throw error;
      await deps.pause(5_000 * attempt);
    }
}

/** Opens the issue that holds the deploys, unless one is open. */
async function hold({ github, log }: Deps, commit: string, reason: string) {
  const open = await heldBy(github);
  const issue =
    open ??
    ((await github("POST", "/issues", {
      title: "Deploys are held: production was rolled back",
      labels: [HOLD],
      body: [
        `Production was put back on ${commit}. Why: ${reason}`,
        "While this issue is open no deploy goes out, because every merge would put the newest commit of `main` live again, and with it what was wrong.",
        "**To go on:** merge the pull request that puts it right, with `Closes #<this issue>` in its description. Its own deploy is then the first to go out. Or close this issue by hand and run the newest deploy again.",
        "---\n_Written by the Roll back workflow._",
      ].join("\n\n"),
    })) as Awaited<ReturnType<typeof heldBy>>);
  log(`Deploys are held until ${issue?.html_url} is closed`);
}

/** Waits until no deploy is changing anything: production's rollback stops one, staging's refuses. */
async function quiet({ github, log, pause }: Deps, environment: Environment) {
  const stopped = new Set<number>();
  for (let look = 0; look < 60; look++) {
    const { workflow_runs: runs } = (await github(
      "GET",
      `${DEPLOYS}?status=in_progress&per_page=20`,
    )) as { workflow_runs: Run[] };
    const busy: Run[] = [];
    for (const run of runs)
      if (
        (await jobsOf(github, run)).some(
          ({ name, status }) => name.includes("Deploy to ") && status === "in_progress",
        )
      )
        busy.push(run);
    if (!busy.length) return;
    if (environment === "staging")
      throw new Error("A deploy is under way. Nothing was changed: start this again once it ended");
    for (const run of busy)
      if (!stopped.has(run.id)) {
        stopped.add(run.id);
        await github("POST", `/actions/runs/${run.id}/cancel`);
        log(`Stopped the deploy of ${run.head_sha}`);
      }
    await pause(5_000);
  }
  throw new Error("The deploy that is under way did not stop. Nothing was put back");
}

const ADDRESSES: Partial<Record<Worker, { host: string; page?: true }>> = {
  api: { host: "api." },
  mcp: { host: "mcp." },
  bench: { host: "bench." },
  admin: { host: "admin." },
  feeds: { host: "feeds." },
  keeper: { host: "keeper." },
  web: { host: "members.", page: true },
  site: { host: "", page: true },
};

/** The commit an address reports, in its health answer or in its page. */
async function reported(deps: Deps, worker: Worker, environment: Environment) {
  const at = ADDRESSES[worker];
  if (!at) return null;
  const domain = environment === "production" ? "inkandwit.app" : "stage.inkandwit.app";
  const url = `https://${at.host}${domain}${at.page ? "/" : "/health"}`;
  const answer = await deps.fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (at.page)
    return (await answer.text()).match(/<meta name="library-commit" content="([^"]*)"/)?.[1] ?? "";
  return ((await answer.json()) as { commit?: string }).commit ?? "";
}

/** Does it, and returns the Workers that are not on the commit afterwards. */
export async function rollBack(
  deps: Deps,
  environment: Environment,
  asked: string | undefined,
  reason: string,
): Promise<{ commit: string; failed: Worker[] }> {
  const { api, github, log } = deps;
  const look = () =>
    Promise.all(WORKERS.map((worker) => again(deps, () => live(api, worker, environment))));
  const running: (Live | null)[] = await look();
  const went = running.map((now) => now?.message.match(WENT_BACK)?.[1]).find(Boolean);
  const commit =
    asked ??
    went ??
    (await before(
      github,
      environment,
      running.map((now) => now?.commit ?? null),
    ));
  // Every version is found before anything is changed.
  // `deployable` ignores paging: the answer is every version that can still go live, the newest 100.
  const targets = await Promise.all(
    WORKERS.map(async (worker) => {
      const list = await again(deps, () =>
        api("GET", `${scriptOf(worker, environment)}/versions?deployable=true`),
      );
      if (list.status === 404) return null;
      // The newest first: a deploy that was run again made two of the same commit.
      const { items } = list.result as { items: Version[] };
      return items.find((version) => tagOf(version) === commit)?.id ?? null;
    }),
  );
  if (!targets[WORKERS.indexOf("api")])
    throw new Error(
      `The API has no version of ${commit} to go back to (Cloudflare keeps the newest 100). Nothing was changed`,
    );

  if (environment === "production") await hold(deps, commit, reason);
  await quiet(deps, environment);

  const failed: Worker[] = [];
  const now = await look();
  for (const [at, worker] of WORKERS.entries()) {
    const version = targets[at];
    if (!version) {
      failed.push(worker);
      log(`${worker}: has no version of ${commit}; left as it is`);
      continue;
    }
    if (now[at]?.version === version) {
      log(`${worker}: runs ${commit} already`);
      continue;
    }
    try {
      // `force` lets a version go live whose secrets have changed since; it brings back its own.
      await again(deps, () =>
        api("POST", `${scriptOf(worker, environment)}/deployments?force=true`, {
          strategy: "percentage",
          versions: [{ version_id: version, percentage: 100 }],
          annotations: { "workers/message": `Rolled back to ${commit}: ${reason}`.slice(0, 500) },
        }),
      );
      log(`${worker}: put back on ${commit}`);
    } catch (error) {
      failed.push(worker);
      log(`${worker}: could not be put back: ${(error as Error).message}`);
    }
  }
  for (const worker of WORKERS) {
    if (failed.includes(worker) || !ADDRESSES[worker]) continue;
    let says: string | null = null;
    for (let look = 0; look < 12 && says !== commit; look++) {
      if (look) await deps.pause(5_000);
      says = await reported(deps, worker, environment).catch(() => "nothing");
    }
    if (says !== commit) {
      failed.push(worker);
      log(`${worker}: its address reports "${says}"`);
    }
  }
  return { commit, failed };
}

/** A commit as somebody types it, written out; only one of `main`'s. */
function whole(typed: string): string {
  const git = (...args: string[]) => spawnSync("git", args, { encoding: "utf8" });
  const found = git("rev-parse", "--verify", "--end-of-options", `${typed}^{commit}`);
  const commit = found.stdout.trim();
  if (found.status !== 0 || git("merge-base", "--is-ancestor", commit, "HEAD").status !== 0)
    throw new Error("That is no commit of main");
  return commit;
}

async function main() {
  const [environment, typed] = process.argv.slice(2);
  const { CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, REASON, GITHUB_STEP_SUMMARY } = process.env;
  if (!isEnvironment(environment) || !REASON || !CLOUDFLARE_API_TOKEN || !CLOUDFLARE_ACCOUNT_ID)
    throw new Error("Usage: REASON=<why> node scripts/rollback.ts <staging|production> [commit]");
  const log = (line: string) => {
    console.log(line);
    if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `- ${line}\n`);
  };
  const deps = {
    api: cloudflareApi(CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID),
    github: githubApi(),
    fetch,
    pause: wait,
    log,
  };
  const { commit, failed } = await rollBack(
    deps,
    environment,
    typed ? whole(typed) : undefined,
    REASON,
  );
  if (failed.length) throw new Error(`Not on ${commit}: ${failed.join(", ")}`);
  log(`Every Worker of ${environment} runs ${commit}`);
}

if (import.meta.main)
  await main().catch((error: Error) => {
    console.log(`::error title=Roll back::${error.message}`);
    process.exitCode = 1;
  });
