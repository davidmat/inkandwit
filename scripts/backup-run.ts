/**
 * Starts a backup or a restore of the keeper and waits for its end (docs/backups.md): what the
 * "Back up or restore" workflow runs. Nothing of a library passes through here: the keeper copies
 * between the database and its bucket, and answers with counts.
 *
 * Runs only in GitHub Actions. What was asked is in the event's file, but for whose library: that is
 * the secret RESTORE_MEMBER, because a run's inputs are there for everybody to read. A secret stays
 * until it is changed, so its last four characters are typed with the words that confirm.
 */
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { type Api, cloudflareApi } from "./provision.ts";

export interface Asked {
  environment?: string;
  what?: string;
  backup?: string;
  member?: string;
  replace?: string | boolean;
  deleted?: string | boolean;
  confirm?: string;
}

export interface Start {
  workflow: string;
  params: Record<string, unknown>;
}

const RESTORES = ["test", "member", "files", "database"];

/** What to start, or an error that says what is missing. */
export function startOf(asked: Asked): Start {
  const { environment, what = "" } = asked;
  if (environment !== "staging" && environment !== "production")
    throw new Error("The environment is staging or production");
  if (what === "backup") return { workflow: `library-backup-${environment}`, params: {} };
  if (!RESTORES.includes(what)) throw new Error(`There is no "${what}" to run`);
  const member = asked.member?.trim() ?? "";
  const backup = asked.backup?.trim() ?? "";
  const replace = asked.replace === true || asked.replace === "true";
  const deleted = asked.deleted === true || asked.deleted === "true";
  if (member && !/^[0-9A-Za-z-]{8,64}$/.test(member)) throw new Error("That is no account id");
  if (backup && !/^[0-9A-Za-z-]{4,80}$/.test(backup)) throw new Error("That is no backup's name");
  if (what === "member" && !member)
    throw new Error("Restoring a member needs the account's id in the secret RESTORE_MEMBER");
  if (replace && what !== "member") throw new Error("Only a member's library can be replaced");
  if (deleted && what !== "member" && what !== "database")
    throw new Error("Only a member's library or everything can come back with what was deleted");
  // A test writes to the trial database only. Everything else changes the library itself.
  const words = `restore ${environment}`;
  const ending = what === "member" ? ` ${member.slice(-4)}` : "";
  if (what !== "test" && asked.confirm?.trim() !== `${words}${ending}`)
    throw new Error(
      `This writes to the library: type "${words}" under Confirm${ending && ", with the last four characters of the account's id behind it"}`,
    );
  return {
    workflow: `library-restore-${environment}`,
    params: {
      kind: what,
      ...(backup ? { backup } : {}),
      ...(what === "member" ? { member } : {}),
      ...(replace ? { replace } : {}),
      ...(deleted ? { deleted } : {}),
    },
  };
}

interface Instance {
  status: string;
  output?: Record<string, unknown> | null;
  error?: { message?: string } | string | null;
}

const OVER = ["complete", "errored", "terminated"];

/** Starts it and waits; what it answered, as one line of counts. Throws when it failed. */
export async function run(
  api: Api,
  { workflow, params }: Start,
  log: (line: string) => void,
  pause: () => Promise<unknown> = () => wait(15_000),
  tries = 1200,
): Promise<string> {
  const started = (await api("POST", `/workflows/${workflow}/instances`, { params })) as {
    status: number;
    result: { id?: string } | null;
  };
  const id = started.result?.id;
  if (!id) throw new Error(`${workflow} did not start (${started.status})`);
  log(`${workflow}: started as ${id}`);
  for (let i = 0; i < tries; i++) {
    await pause();
    const { result } = await api("GET", `/workflows/${workflow}/instances/${id}`);
    const { status, output, error } = result as Instance;
    if (!OVER.includes(status)) continue;
    if (status !== "complete")
      throw new Error(
        `${workflow} ${status}: ${(typeof error === "string" ? error : error?.message) ?? "no reason given"}`,
      );
    return Object.entries(output ?? {})
      .map(([name, value]) => `${name} ${value}`)
      .join(", ");
  }
  throw new Error(`${workflow} is still running; it goes on without this job`);
}

async function main() {
  const { GITHUB_EVENT_PATH, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, RESTORE_MEMBER } =
    process.env;
  if (!GITHUB_EVENT_PATH || !CLOUDFLARE_API_TOKEN || !CLOUDFLARE_ACCOUNT_ID)
    throw new Error("This runs in GitHub Actions, with the Cloudflare secrets");
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8")) as { inputs?: Asked };
  const api = cloudflareApi(CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID);
  console.log(
    `Done: ${await run(api, startOf({ ...event.inputs, member: RESTORE_MEMBER ?? "" }), console.log)}`,
  );
}

if (import.meta.main) await main();
