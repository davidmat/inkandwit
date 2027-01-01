/**
 * Asks for libraries to be moved into their members' own stores, on staging (decision 1160) or,
 * for the admin's own library alone, on production (decision 1166), and says how the moves
 * stand. A move is a row of `store_moves` that says `asked`: the schedule's step `moves` finds it
 * within a quarter of an hour and the mover does the rest
 * (`apps/api/src/store/moves.ts`, decision 1158). Run by the "Move libraries" workflow:
 *
 *   node scripts/move-library.ts ask staging <wrangler.jsonc> <test account | all>
 *     Asks for the move of the staging test account (of none when two carry its name), or of
 *     every account whose library is still in the database. Asking again changes nothing for a move that is under way.
 *   node scripts/move-library.ts ask production <wrangler.jsonc> admin "move production"
 *     Asks for the move of the admin's own library, and of no other: of none when two accounts
 *     are an admin's. The last argument is typed by whoever starts the run, so that no slip of
 *     the environment's choice moves a library that people use.
 *   node scripts/move-library.ts look <staging|production> <wrangler.jsonc>
 *     Prints how many accounts are where, and how many moves are in each state: numbers and the
 *     app's own words only, since a run's output may be public.
 *
 * The other libraries of production are not moved from here: those are asked for in the admin
 * portal, by the owner, once the owner's own has arrived (decision 1164).
 */
import { execFileSync } from "node:child_process";
import { TEST_ACCOUNT } from "./backup-run.ts";

/** What the workflow calls the one account of staging that is moved by itself. */
export const STAGING_WHO = "test account";

/** What `askMove` sets anew in a move that ended, when it is asked for again. */
export const ASKED_ANEW =
  "state = 'asked', table_at = 0, row_at = 0, counts = '{}', sums = '', rows = 0, tries = 0, restarts = 0, lease_until = 0, asked_at = excluded.asked_at, began_at = NULL, touched_at = 0, turned_at = NULL, ended_at = NULL, reason = NULL";

/** On production the one thing to ask for, and the words that confirm it (decision 1166). */
export const PRODUCTION_WHO = "admin";
export const PRODUCTION_CONFIRM = "move production";

/**
 * The statement that asks: the same as the API's `askMove`, but for the message, which the step
 * `moves` sends for a row that nothing has touched (`touched_at` 0). It adds nothing for an
 * account that is on its way out, in its store already or on its way there.
 */
export function askSql(environment: string, who: string, now: number, confirm = ""): string {
  const name = who.trim();
  let match: string;
  if (environment === "production") {
    if (name !== PRODUCTION_WHO)
      throw new Error("On production only the admin's own library is moved from here: say admin");
    if (confirm !== PRODUCTION_CONFIRM)
      throw new Error(`To move a library on production, type "${PRODUCTION_CONFIRM}" to confirm`);
    // The admin's own library, as the portal's first button moves it: nobody's when two are admins.
    match = "admin = 1 AND (SELECT COUNT(*) FROM users WHERE admin = 1) = 1";
  } else if (environment !== "staging") throw new Error("No such environment");
  else if (name === "all") match = "1 = 1";
  // Nobody else by name: what is typed for a run is there for everybody to read (decision 1535). A
  // name is nobody's alone, so it asks for none when two accounts carry it.
  else if (name === STAGING_WHO)
    match = `name = '${TEST_ACCOUNT}' AND (SELECT COUNT(*) FROM users WHERE name = '${TEST_ACCOUNT}') = 1`;
  else throw new Error(`On staging say "${STAGING_WHO}" or "all"`);
  return `INSERT INTO store_moves (user_id, state, asked_at, touched_at) SELECT id, 'asked', ${now}, 0 FROM users WHERE store = 'shared' AND removal_at IS NULL AND ${match} ON CONFLICT (user_id) DO UPDATE SET ${ASKED_ANEW} WHERE store_moves.ended_at IS NOT NULL;`;
}

/** How the moves stand, as counts: nothing of an account is in it. */
export const LOOK_SQL =
  "SELECT 'accounts' AS what, store AS word, COUNT(*) AS n FROM users GROUP BY store UNION ALL SELECT 'moves', state || CASE WHEN reason IS NULL THEN '' ELSE ' (' || reason || ')' END, COUNT(*) FROM store_moves GROUP BY 2 ORDER BY 1, 2;";

const USAGE =
  'Usage: node scripts/move-library.ts ask staging <wrangler.jsonc> <test account | all> | ask production <wrangler.jsonc> admin "move production" | look <staging|production> <wrangler.jsonc>';

interface Answer {
  results?: { what: string; word: string; n: number }[];
  meta?: { changes?: number };
}

function execute(environment: string, configPath: string, statement: string): Answer {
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
      configPath,
      "--json",
      "--command",
      statement,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  return (JSON.parse(output) as Answer[])[0] ?? {};
}

function main() {
  const [mode, environment, configPath, who, confirm] = process.argv.slice(2);
  if (environment !== "staging" && environment !== "production") throw new Error(USAGE);
  if (!configPath) throw new Error(USAGE);
  if (mode === "ask") {
    const asked = execute(
      environment,
      configPath,
      askSql(environment, who ?? "", Date.now(), confirm),
    );
    console.log(`Asked for ${asked.meta?.changes ?? 0} moves on ${environment}.`);
  } else if (mode !== "look") throw new Error(USAGE);
  for (const row of execute(environment, configPath, LOOK_SQL).results ?? [])
    console.log(`${row.what}\t${row.word}\t${row.n}`);
}

if (import.meta.main) main();
