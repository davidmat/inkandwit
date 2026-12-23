/**
 * The first invite of a new environment, before it has an admin (decision 241), or a passkey link
 * that adds a passkey to an existing account (decision 578). Every later
 * invite is made in the admin portal. The link must never appear in Actions output, which may be
 * public, so the token is made on the owner's own computer and only its SHA-256 goes to Actions:
 *
 *   node scripts/create-invite.ts token <staging|production>
 *     On your computer: prints a new link to keep, and the hash to paste into the
 *     "Create first invite" workflow.
 *   node scripts/create-invite.ts insert <staging|production> <wrangler.jsonc> <hash> [passkey [account]]
 *     In that workflow: stores the hash as a one-day invite, only if the environment has no
 *     account yet. With `passkey`, it is a link that adds a passkey to the account of that name,
 *     or to the admin's account when no name is given, and it is stored only if that account exists.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";

export const FIRST_INVITE_DAYS = 1;

export function webOrigin(configText: string, environment: string): string {
  const config = parse(configText) as { env?: Record<string, { vars?: { WEB_ORIGIN?: string } }> };
  const origin = config.env?.[environment]?.vars?.WEB_ORIGIN;
  if (!origin) throw new Error(`No WEB_ORIGIN for "${environment}" in wrangler config`);
  return origin;
}

/** A new token, its hash, and the link that carries it (in the fragment, never sent to a server). */
export function newToken(origin: string) {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  return { token, tokenHash, link: `${origin}/register#invite=${token}` };
}

export function isTokenHash(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

/** The statement that stores a first invite; it adds nothing once any account exists. */
export function firstInviteSql(tokenHash: string, now: number, days = FIRST_INVITE_DAYS): string {
  if (!isTokenHash(tokenHash)) throw new Error("Not a SHA-256 hash (64 lowercase hex characters)");
  const id = randomUUID();
  const expiresAt = now + days * 86_400_000;
  // Every value is checked or generated here, so the statement cannot be injected into.
  return `INSERT INTO invites (id, token_hash, note, created_at, expires_at) SELECT '${id}', '${tokenHash}', 'First invite', ${now}, ${expiresAt} WHERE NOT EXISTS (SELECT 1 FROM users);`;
}

/** SQL string literal: the value in single quotes, each quote doubled. */
function quoted(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * The statement that stores a passkey link for one existing account: the one named `account`, or
 * the admin's. It adds nothing unless exactly one open account matches.
 */
export function passkeyInviteSql(
  tokenHash: string,
  now: number,
  account?: string,
  days = FIRST_INVITE_DAYS,
): string {
  if (!isTokenHash(tokenHash)) throw new Error("Not a SHA-256 hash (64 lowercase hex characters)");
  const id = randomUUID();
  const expiresAt = now + days * 86_400_000;
  const match = account?.trim() ? `u.name = ${quoted(account.trim())}` : "u.admin = 1";
  // An open account only: a paused or leaving one would get a link that the API then refuses.
  const live = `FROM users u WHERE u.paused_at IS NULL AND ${match}`;
  return `INSERT INTO invites (id, token_hash, note, created_at, expires_at, user_id) SELECT '${id}', '${tokenHash}', 'Passkey link', ${now}, ${expiresAt}, u.id ${live} AND (SELECT COUNT(*) ${live}) = 1;`;
}

/**
 * The statement that stores an invite for a new ordinary member of staging: the staging test
 * account's (decision 940). It is made for staging only and never makes an admin, since staging
 * has its admin already. It adds nothing while any account carries the name (paused or leaving too), or while an invite
 * made by it for that name can still be used. The name it guards is the one the account is then
 * registered with (`scripts/staging-account.ts register --name`, "Claude (test)" by default).
 */
export function memberInviteSql(
  environment: string,
  tokenHash: string,
  now: number,
  account: string,
  days = FIRST_INVITE_DAYS,
): string {
  if (environment !== "staging") throw new Error("A member invite is made for staging only");
  if (!isTokenHash(tokenHash)) throw new Error("Not a SHA-256 hash (64 lowercase hex characters)");
  if (!account.trim()) throw new Error("A member invite names the account it is for");
  const id = randomUUID();
  const expiresAt = now + days * 86_400_000;
  const note = quoted(`Staging test account: ${account.trim()}`);
  // Not while any account has the name (a paused or leaving one may come back; a removed one has
  // no row), nor while an invite made for it can still be used.
  return `INSERT INTO invites (id, token_hash, note, created_at, expires_at) SELECT '${id}', '${tokenHash}', ${note}, ${now}, ${expiresAt} WHERE EXISTS (SELECT 1 FROM users WHERE admin = 1) AND NOT EXISTS (SELECT 1 FROM users WHERE name = ${quoted(account.trim())}) AND NOT EXISTS (SELECT 1 FROM invites WHERE note = ${note} AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ${now});`;
}

const USAGE =
  "Usage: node scripts/create-invite.ts token <staging|production> | insert <staging|production> <wrangler.jsonc> <hash> [first | passkey [account] | member <account>]";

function main() {
  const [mode, environment, ...rest] = process.argv.slice(2);
  if (environment !== "staging" && environment !== "production") throw new Error(USAGE);
  if (mode === "token") {
    const config = readFileSync(new URL("../apps/api/wrangler.jsonc", import.meta.url), "utf8");
    const { link, tokenHash } = newToken(webOrigin(config, environment));
    console.log(`Keep this link to yourself; it works once:\n\n  ${link}\n`);
    console.log(`Paste this into the "Create first invite" workflow:\n\n  ${tokenHash}\n`);
    return;
  }
  const [configPath, tokenHash, purpose = "first", account] = rest;
  if (mode !== "insert" || !configPath || !tokenHash) throw new Error(USAGE);
  if (purpose !== "first" && purpose !== "passkey" && purpose !== "member") throw new Error(USAGE);
  const passkey = purpose === "passkey";
  const member = purpose === "member";
  const statement = member
    ? memberInviteSql(environment, tokenHash, Date.now(), account ?? "")
    : passkey
      ? passkeyInviteSql(tokenHash, Date.now(), account)
      : firstInviteSql(tokenHash, Date.now());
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
  const changes = (JSON.parse(output) as { meta?: { changes?: number } }[])[0]?.meta?.changes ?? 0;
  if (changes !== 1)
    throw new Error(
      member
        ? `${environment} has no admin yet, or an open account named ${account} exists already.`
        : passkey
          ? `${environment} has no single account ${account ? "of that name" : "with admin rights"}.`
          : `${environment} already has an account: make invites in its admin portal instead.`,
    );
  console.log(
    `Stored a ${member ? "member invite" : passkey ? "passkey link" : "first invite"} for ${environment}, valid for one day.`,
  );
}

if (import.meta.main) main();
