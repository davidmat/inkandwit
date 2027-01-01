/**
 * Starts a backup or a restore of the keeper and waits for its end (docs/backups.md): what the
 * "Back up or restore" workflow runs. Nothing of a library passes through here: the keeper copies
 * between the database and its bucket, and answers with counts.
 *
 * Runs only in GitHub Actions. What was asked is in the event's file, but for whose library: that is
 * the secret RESTORE_MEMBER, because a run's inputs are there for everybody to read. A secret stays
 * until it is changed, so its last four characters are typed with the words that confirm.
 *
 * `rehearse` is the restore of a member tried on staging (decision 1162): the library of the
 * staging test account (docs/staging-testing.md) is put back as it was in a backup, in the place of
 * what is there, and the account is opened again, since the test account cannot open the portal.
 * Its id is looked up here by its name, so it needs no secret, and is hidden in the run's log.
 *
 *   node scripts/backup-run.ts [<wrangler.jsonc of the API, for rehearse>]
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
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

const RESTORES = ["test", "member", "files", "database", "register"];

/** The staging test account's name (docs/staging-testing.md). */
export const TEST_ACCOUNT = "Claude (test)";

/**
 * The test account's id, and whether it is paused: of a member who is no admin and is not
 * leaving, and only while one account has the name.
 */
export const TEST_MEMBER_SQL = `SELECT id, paused_at FROM users WHERE name = '${TEST_ACCOUNT}' AND admin = 0 AND removal_at IS NULL AND (SELECT COUNT(*) FROM users WHERE name = '${TEST_ACCOUNT}') = 1;`;

/**
 * Opens the test account again after its restore, which left it paused for an admin to look at:
 * what **Resume** in the portal sets, for that one account. Only a pause this run's restore made:
 * the run asks for it only when the account was open before, and the statement takes no pause
 * from before the run began (`since`), so one an admin made on purpose stays.
 */
export function resumeSql(environment: string, member: string, since: number): string {
  if (environment !== "staging") throw new Error("A restore is rehearsed on staging only");
  if (!/^[0-9A-Za-z-]{8,64}$/.test(member)) throw new Error("That is no account id");
  if (!Number.isSafeInteger(since) || since <= 0) throw new Error("That is no time");
  return `UPDATE users SET paused_at = NULL, paused_by = NULL WHERE id = '${member}' AND name = '${TEST_ACCOUNT}' AND admin = 0 AND paused_by = 'admin' AND paused_at >= ${since} AND removal_at IS NULL;`;
}

/** What to start, or an error that says what is missing. */
export function startOf(asked: Asked): Start {
  const { environment } = asked;
  if (environment !== "staging" && environment !== "production")
    throw new Error("The environment is staging or production");
  // A rehearsal is a member's restore with replace on, of the test account, on staging.
  const rehearsed = asked.what === "rehearse";
  if (rehearsed && environment !== "staging")
    throw new Error("A restore is rehearsed on staging only");
  const what = rehearsed ? "member" : (asked.what ?? "");
  if (what === "backup") return { workflow: `library-backup-${environment}`, params: {} };
  if (!RESTORES.includes(what)) throw new Error(`There is no "${what}" to run`);
  const member = asked.member?.trim() ?? "";
  const backup = asked.backup?.trim() ?? "";
  const replace = rehearsed || asked.replace === true || asked.replace === "true";
  const deleted = !rehearsed && (asked.deleted === true || asked.deleted === "true");
  if (member && !/^[0-9A-Za-z-]{8,64}$/.test(member)) throw new Error("That is no account id");
  if (backup && !/^[0-9A-Za-z-]{4,80}$/.test(backup)) throw new Error("That is no backup's name");
  if (rehearsed && !member) throw new Error(`No one account is named ${TEST_ACCOUNT} here`);
  if (what === "member" && !member)
    throw new Error("Restoring a member needs the account's id in the secret RESTORE_MEMBER");
  if (replace && what !== "member") throw new Error("Only a member's library can be replaced");
  if (deleted && what !== "member" && what !== "database")
    throw new Error("Only a member's library or everything can come back with what was deleted");
  // A test writes to the trial database only. Everything else changes the library itself.
  const words = `restore ${environment}`;
  // The id of a rehearsal is looked up in this run, so there is none of the time before.
  const ending = what === "member" && !rehearsed ? ` ${member.slice(-4)}` : "";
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

interface Rows {
  results?: { id?: string; paused_at?: number | null }[];
  meta?: { changes?: number };
}

/** One statement on the environment's database, through Wrangler. */
function execute(environment: string, configPath: string, statement: string): Rows {
  const output = execFileSync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "d1",
      "execute",
      "DB",
      "--env",
      environment,
      "--remote",
      "--config",
      resolve(configPath),
      "--json",
      "--command",
      statement,
    ],
    // Wrangler is the API's own dependency.
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], cwd: dirname(resolve(configPath)) },
  );
  return (JSON.parse(output) as Rows[])[0] ?? {};
}

async function main() {
  const { GITHUB_EVENT_PATH, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, RESTORE_MEMBER } =
    process.env;
  if (!GITHUB_EVENT_PATH || !CLOUDFLARE_API_TOKEN || !CLOUDFLARE_ACCOUNT_ID)
    throw new Error("This runs in GitHub Actions, with the Cloudflare secrets");
  const event = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8")) as { inputs?: Asked };
  const api = cloudflareApi(CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID);
  const asked = event.inputs ?? {};
  if (asked.what !== "rehearse") {
    console.log(
      `Done: ${await run(api, startOf({ ...asked, member: RESTORE_MEMBER ?? "" }), console.log)}`,
    );
    return;
  }
  const configPath = process.argv[2];
  if (!configPath) throw new Error("A rehearsal needs the API's wrangler.jsonc");
  // Refused before anything is looked up, when it is not staging or the words are missing.
  startOf({ ...asked, member: "00000000" });
  const found = execute("staging", configPath, TEST_MEMBER_SQL).results?.[0];
  const member = found?.id ?? "";
  // GitHub then prints stars in its place, in every line after this one.
  if (member) console.log(`::add-mask::${member}`);
  // The database's clock and this machine's may differ by a little: a minute is left for it.
  const since = Date.now() - 60_000;
  console.log(`Done: ${await run(api, startOf({ ...asked, member }), console.log)}`);
  if (found?.paused_at != null) {
    console.log("The test account was paused before the rehearsal, and stays so.");
    return;
  }
  const opened =
    execute("staging", configPath, resumeSql("staging", member, since)).meta?.changes ?? 0;
  console.log(
    opened === 1 ? "The test account is open again." : "The test account was not paused.",
  );
}

if (import.meta.main) await main();
