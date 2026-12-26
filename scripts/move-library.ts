/**
 * Asks for libraries to be moved into their members' own stores, on staging (decision 1160), and
 * says how the moves stand. A move is a row of `store_moves` that says `asked`: the schedule's
 * step `moves` finds it within a quarter of an hour and the mover does the rest
 * (`apps/api/src/store/moves.ts`, decision 1158). Run by the "Move libraries" workflow:
 *
 *   node scripts/move-library.ts ask staging <wrangler.jsonc> <an account's name | all>
 *     Asks for the move of the one account of that name (of none when two carry the name), or of
 *     every account whose library is still in the database. Asking again changes nothing for a move that is under way.
 *   node scripts/move-library.ts look <staging|production> <wrangler.jsonc>
 *     Prints how many accounts are where, and how many moves are in each state: numbers and the
 *     app's own words only, since a run's output may be public.
 *
 * Production's libraries are not moved from here: that is asked in the admin portal, by the owner.
 */
import { execFileSync } from "node:child_process";

/** SQL string literal: the value in single quotes, each quote doubled. */
function quoted(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** What `askMove` sets anew in a move that ended, when it is asked for again. */
export const ASKED_ANEW =
  "state = 'asked', table_at = 0, row_at = 0, counts = '{}', sums = '', rows = 0, tries = 0, restarts = 0, lease_until = 0, asked_at = excluded.asked_at, began_at = NULL, touched_at = 0, turned_at = NULL, ended_at = NULL, reason = NULL";

/**
 * The statement that asks: the same as the API's `askMove`, but for the message, which the step
 * `moves` sends for a row that nothing has touched (`touched_at` 0). It adds nothing for an
 * account that is on its way out, in its store already or on its way there.
 */
export function askSql(environment: string, who: string, now: number): string {
  if (environment !== "staging") throw new Error("Libraries are moved from here on staging only");
  const name = who.trim();
  if (!name) throw new Error("Name an account, or say all");
  // A name is nobody's alone: it asks for one account, or for none when two carry it.
  const match =
    name === "all"
      ? "1 = 1"
      : `name = ${quoted(name)} AND (SELECT COUNT(*) FROM users WHERE name = ${quoted(name)}) = 1`;
  return `INSERT INTO store_moves (user_id, state, asked_at, touched_at) SELECT id, 'asked', ${now}, 0 FROM users WHERE store = 'shared' AND removal_at IS NULL AND ${match} ON CONFLICT (user_id) DO UPDATE SET ${ASKED_ANEW} WHERE store_moves.ended_at IS NOT NULL;`;
}

/** How the moves stand, as counts: nothing of an account is in it. */
export const LOOK_SQL =
  "SELECT 'accounts' AS what, store AS word, COUNT(*) AS n FROM users GROUP BY store UNION ALL SELECT 'moves', state || CASE WHEN reason IS NULL THEN '' ELSE ' (' || reason || ')' END, COUNT(*) FROM store_moves GROUP BY 2 ORDER BY 1, 2;";

const USAGE =
  "Usage: node scripts/move-library.ts ask staging <wrangler.jsonc> <an account's name | all> | look <staging|production> <wrangler.jsonc>";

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
  const [mode, environment, configPath, who] = process.argv.slice(2);
  if (environment !== "staging" && environment !== "production") throw new Error(USAGE);
  if (!configPath) throw new Error(USAGE);
  if (mode === "ask") {
    const asked = execute(environment, configPath, askSql(environment, who ?? "", Date.now()));
    console.log(`Asked for ${asked.meta?.changes ?? 0} moves on ${environment}.`);
  } else if (mode !== "look") throw new Error(USAGE);
  for (const row of execute(environment, configPath, LOOK_SQL).results ?? [])
    console.log(`${row.what}\t${row.word}\t${row.n}`);
}

if (import.meta.main) main();
