/**
 * Whether staging and production each deploy with a Cloudflare token of their own (decision 1091):
 * what the "Check Cloudflare tokens" workflow runs. `look` asks Cloudflare which token a job was
 * given and whether it opens what a deploy uses, reading only; `compare` sets the jobs' answers side
 * by side. The log is public, so it holds fixed words and a mark made of a token's id, never the
 * token, its id, or a name Cloudflare answered with.
 *
 * `node scripts/cloudflare-token.ts links` prints the two links that open Cloudflare's form with the
 * name and the permissions filled in.
 *
 * `left` names the other secrets the repository still has and should not.
 *
 * Usage: node scripts/cloudflare-token.ts <look <where>|left|compare|links>
 */
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";

/**
 * What a deploy needs, by the name in Cloudflare's form and the id its links take. A read-only list
 * of each is how `look` tries it; that a token may write shows in a deploy, and staging's comes first.
 */
export const PERMISSIONS = [
  // Also the queues, the Workflows, the custom domains' list, secrets and static files.
  {
    name: "Workers Scripts Write",
    id: "e086da7e2179491d91ee5f35b3ca210a",
    read: "/workers/scripts",
  },
  { name: "Queues Write", id: "366f57075ffc42689627bcf8242a1b6d", read: "/queues" },
  { name: "D1 Write", id: "09b2857d1c31407795e75e3fed8617a1", read: "/d1/database?per_page=10" },
  { name: "Workers R2 Storage Write", id: "bf7481a1826f439697cb59a20b22293e", read: "/r2/buckets" },
  {
    name: "Vectorize Write",
    id: "64156ba5be47441096c83c7fc17c488b",
    read: "/vectorize/v2/indexes",
  },
  {
    name: "Workers KV Storage Write",
    id: "f7f0eda5697f475c90846e879bab8666",
    read: "/storage/kv/namespaces?per_page=10",
  },
  // Of the zone, for the custom domains: read through the zone's id, which their list names.
  { name: "Workers Routes Write", id: "28f4b596e7d643029c524985477ae49a", read: null },
] as const;

/** The link that opens Cloudflare's form for a token of the account, filled in. */
export function tokenLink(environment: string): string {
  const keys = JSON.stringify(PERMISSIONS.map(({ id }) => ({ key: id, type: "edit" })));
  return `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=${encodeURIComponent(keys)}&name=${encodeURIComponent(`Ink & Wit ${environment} deploys`)}`;
}

/** A short mark that tells two tokens apart and gives neither away. */
export function markOf(tokenId: string): string {
  return createHash("sha256").update(`library-token:${tokenId}`).digest("hex").slice(0, 10);
}

export interface Look {
  mark: string;
  /** The permissions whose list Cloudflare refused. */
  missing: string[];
}

type Answer = { ok: boolean; status: number; result: unknown };

export async function look(token: string, account: string, fetchImpl = fetch): Promise<Look> {
  const get = async (path: string): Promise<Answer> => {
    const response = await fetchImpl(`https://api.cloudflare.com/client/v4${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    // An outage is no answer about the token.
    if (response.status === 429 || response.status >= 500)
      throw new Error(`Cloudflare answered ${response.status}: try again later`);
    const body = (await response.json().catch(() => null)) as { result?: unknown } | null;
    return { ok: response.ok, status: response.status, result: body?.result ?? null };
  };
  const mine = `/accounts/${account}`;
  // A token belongs to the account or to a person, and each kind has its own address to ask.
  let verified = await get(`${mine}/tokens/verify`);
  if (!verified.ok) verified = await get("/user/tokens/verify");
  const { id, status } = (verified.result ?? {}) as { id?: string; status?: string };
  if (!verified.ok || !id || status !== "active")
    throw new Error("Cloudflare does not know this token, or it is no longer active");

  const missing: string[] = [];
  for (const { name, read } of PERMISSIONS) {
    if (read && !(await get(`${mine}${read}`)).ok) missing.push(name);
  }
  const domains = (await get(`${mine}/workers/domains`)).result;
  const zone = Array.isArray(domains)
    ? (domains as { zone_id?: string }[]).find((domain) => domain.zone_id)?.zone_id
    : undefined;
  if (!zone || !(await get(`/zones/${zone}/workers/routes`)).ok)
    missing.push("Workers Routes Write");
  return { mark: markOf(id), missing };
}

export interface Marks {
  /** Of the repository's own secret; empty once that is deleted. */
  repository: string;
  staging: string;
  production: string;
}

/** What is still to do, in fixed words; empty when each environment has a token of its own. */
export function compare({ repository, staging, production }: Marks): string[] {
  const todo: string[] = [];
  for (const [environment, mark] of Object.entries({ staging, production })) {
    if (!mark) todo.push(`${environment} has no token that works`);
    else if (mark === repository) todo.push(`${environment} uses the repository's token`);
  }
  if (staging && staging === production && staging !== repository)
    todo.push("staging and production were given the same token");
  if (repository) todo.push("the repository still has a token of its own: delete that secret");
  return todo;
}

/**
 * The secrets a deploy, a store or a run by hand uses, which belong to a GitHub environment: a
 * secret of the repository is given to a workflow on any branch (decision 1534).
 */
export const OF_AN_ENVIRONMENT = [
  "X_API_BEARER_TOKEN",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "APPLE_PUSH_KEY",
  "APPLE_PUSH_KEY_ID",
  "APPLE_TEAM_ID",
  "APP_STORE_KEY",
  "APP_STORE_KEY_ID",
  "APP_STORE_ISSUER_ID",
  "CHROME_WEB_STORE_SERVICE_ACCOUNT",
  "STAGING_PASSKEY",
  "RESTORE_MEMBER",
  "INVITE_ACCOUNT",
] as const;

/** What is still to move, of the names the repository has; the workflow gives names and no secret. */
export function left(names: string): string[] {
  const had = new Set(names.split(/\s+/));
  return OF_AN_ENVIRONMENT.filter((name) => had.has(name));
}

async function main() {
  const [what, where = ""] = process.argv.slice(2);
  const { env } = process;
  const say = (line: string) => {
    console.log(line);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `- ${line}\n`);
  };
  if (what === "links") {
    for (const environment of ["staging", "production"])
      console.log(`${environment}: ${tokenLink(environment)}`);
  } else if (what === "look") {
    const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = env;
    if (!token) {
      say(`${where}: no token`);
      // The repository is meant to have none; an environment is not.
      if (where !== "repository") process.exitCode = 1;
      return;
    }
    if (!account) throw new Error("CLOUDFLARE_ACCOUNT_ID is required");
    const { mark, missing } = await look(token, account);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `mark=${mark}\n`);
    say(
      `${where}: the token works, its mark is ${mark}${missing.length ? `, and it lacks ${missing.join(", ")}` : ""}`,
    );
    if (missing.length && where !== "repository") process.exitCode = 1;
  } else if (what === "left") {
    const still = left(env.LEFT ?? "");
    if (!still.length) say("The repository has no other secret that belongs to an environment.");
    else {
      say(
        `Still to do: move to an environment, and delete from the repository: ${still.join(", ")}.`,
      );
      process.exitCode = 1;
    }
  } else if (what === "compare") {
    const todo = compare({
      repository: env.REPOSITORY_MARK ?? "",
      staging: env.STAGING_MARK ?? "",
      production: env.PRODUCTION_MARK ?? "",
    });
    if (!todo.length) say("Staging and production each have a token of their own.");
    for (const line of todo) say(`Still to do: ${line}.`);
    if (todo.length) process.exitCode = 1;
  } else {
    throw new Error("Usage: node scripts/cloudflare-token.ts <look <where>|left|compare|links>");
  }
}

if (import.meta.main) await main();
