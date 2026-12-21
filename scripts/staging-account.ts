/**
 * The staging test account (decision 940, `docs/staging-testing.md`): an ordinary member of
 * staging that Claude threads sign in as, to see a change working in the real app. It signs in
 * through the app's own passkey sign-in with a passkey kept in a file, so the API has no door of
 * its own for it. The passkey is bound to staging's web host, and this script talks to staging, or
 * to a local `pnpm dev`, and to nothing else: never to production.
 *
 *   node scripts/staging-account.ts register '<invite link>' --passkey <file> [--name <name>]
 *     Once: makes the account from an invite of staging, and writes its passkey to the file.
 *   node scripts/staging-account.ts sign-in --passkey <file> [--storage-state <file>]
 *     Signs in and prints the account and the session's Cookie header. With --storage-state it
 *     writes the session as a Playwright storage state instead, for a browser.
 *
 * The passkey file may also be named by STAGING_PASSKEY_FILE. It is a way into the account: keep
 * it out of this repository.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "jsonc-parser";
import { createPasskey, type SavedPasskey, usePasskey } from "./staging-passkey.ts";

export const SESSION_COOKIE = "__Host-session";

type Target = { web: string; api: string };

/** Where the account may be: staging, from the API's Wrangler configuration, and a local dev run. */
export function targets(configText: string): Record<"staging" | "local", Target> {
  const config = parse(configText) as {
    vars?: { WEB_ORIGIN?: string };
    env?: Record<string, { vars?: { WEB_ORIGIN?: string }; routes?: { pattern: string }[] }>;
  };
  const staging = config.env?.staging;
  const web = staging?.vars?.WEB_ORIGIN;
  const host = staging?.routes?.[0]?.pattern;
  if (!web || !host) throw new Error("No staging WEB_ORIGIN or route in the API's wrangler config");
  return {
    staging: { web, api: `https://${host}` },
    local: {
      web: config.vars?.WEB_ORIGIN ?? "http://localhost:5173",
      api: "http://localhost:8787",
    },
  };
}

/** The target a web origin belongs to; anything else, production first of all, is refused. */
export function targetFor(web: string, known: Record<string, Target>): Target {
  const origin = new URL(web).origin;
  const target = Object.values(known).find((t) => t.web === origin);
  if (!target)
    throw new Error(
      `${origin} is not staging or a local run. The test account is never used anywhere else.`,
    );
  return target;
}

/** The invite's token, from a link such as `<web>/register#invite=<token>`. */
export function inviteToken(link: string): { web: string; token: string } {
  const url = new URL(link);
  const token = new URLSearchParams(url.hash.slice(1)).get("invite");
  if (!token) throw new Error("The link carries no invite (#invite=...)");
  return { web: url.origin, token };
}

/** The session a response started, from its Set-Cookie. */
export function sessionFrom(response: Response): { token: string; maxAge: number } {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...attributes] = line.split(";");
    const [name, ...value] = (pair ?? "").split("=");
    if (name?.trim() !== SESSION_COOKIE) continue;
    const maxAge = attributes
      .map((a) => a.trim().split("="))
      .find(([key]) => key?.toLowerCase() === "max-age")?.[1];
    return { token: value.join("="), maxAge: Number(maxAge ?? 0) };
  }
  throw new Error("The API started no session");
}

/** A Playwright storage state that holds the session, for `browser.newContext({ storageState })`. */
export function storageState(target: Target, session: { token: string; maxAge: number }) {
  const api = new URL(target.api);
  return {
    cookies: [
      {
        name: SESSION_COOKIE,
        value: session.token,
        domain: api.hostname,
        path: "/",
        expires: Math.floor(Date.now() / 1000) + session.maxAge,
        httpOnly: true,
        secure: true,
        sameSite: "Lax" as const,
      },
    ],
    origins: [],
  };
}

async function post(target: Target, path: string, body: unknown): Promise<Response> {
  return fetch(new URL(path, target.api), {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: target.web },
    body: JSON.stringify(body),
  });
}

async function answer<T>(response: Response, step: string): Promise<T> {
  const text = await response.text();
  if (!response.ok) throw new Error(`${step}: ${response.status} ${text}`);
  return JSON.parse(text) as T;
}

/**
 * Makes the account from an invite, through the app's registration, and returns its passkey.
 * `keep` is handed the passkey before it is sent to the API, without the account, which is not
 * known yet: from that moment the account may exist, so the passkey must already be kept.
 */
export async function register(
  target: Target,
  token: string,
  name: string,
  keep: (passkey: SavedPasskey) => void = () => {},
): Promise<SavedPasskey> {
  const started = await answer<{
    challengeId: string;
    options: { challenge: string; user: { id: string } };
  }>(await post(target, "/auth/register/options", { token, name }), "register options");
  const made = await createPasskey(target.web, started.options);
  const passkey: SavedPasskey = {
    web: target.web,
    api: target.api,
    credentialId: made.credentialId,
    userHandle: made.userHandle,
    privateKey: made.privateKey,
  };
  keep(passkey);
  const verified = await post(target, "/auth/register/verify", {
    challengeId: started.challengeId,
    response: made.response,
    name,
  });
  const account = await answer<{ id: string; name: string }>(verified, "register");
  return { ...passkey, account };
}

/** Signs in with the saved passkey, through the app's passkey sign-in. */
export async function signIn(target: Target, passkey: SavedPasskey) {
  const started = await answer<{ challengeId: string; options: { challenge: string } }>(
    await post(target, "/auth/sign-in/options", {}),
    "sign-in options",
  );
  const response = await usePasskey(passkey, started.options);
  const signedIn = await post(target, "/auth/sign-in/verify", {
    challengeId: started.challengeId,
    response,
  });
  const account = await answer<{ id: string; name: string }>(signedIn, "sign-in");
  return { account, session: sessionFrom(signedIn) };
}

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

async function main(args: string[]) {
  const usage =
    "Usage: node scripts/staging-account.ts register '<invite link>' --passkey <file> [--name <name>] | sign-in --passkey <file> [--storage-state <file>]";
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const known = targets(readFileSync(join(root, "apps/api/wrangler.jsonc"), "utf8"));
  const file = option(args, "--passkey") ?? process.env.STAGING_PASSKEY_FILE;
  if (!file) throw new Error(usage);

  if (args[0] === "register" && args[1]) {
    const invite = inviteToken(args[1]);
    const target = targetFor(invite.web, known);
    const name = option(args, "--name") ?? "Claude (test)";
    // The file is made first, and only if it is new: an invite is spent once, so a passkey that
    // could not be written afterwards would leave an account nobody can sign in to.
    try {
      writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    } catch (error) {
      throw new Error(`${file} cannot be made: ${(error as Error).message}`);
    }
    const save = (passkey: SavedPasskey) =>
      writeFileSync(file, `${JSON.stringify(passkey, null, 2)}\n`, { mode: 0o600 });
    let sent = false;
    let passkey: SavedPasskey;
    try {
      passkey = await register(target, invite.token, name, (kept) => {
        save(kept);
        sent = true;
      });
    } catch (error) {
      // Before the passkey went to the API nothing was made, and the empty file goes. After it,
      // the account may exist: the file keeps the passkey, which can still sign in.
      if (!sent) rmSync(file);
      else console.error(`The passkey is kept in ${file}; try signing in with it.`);
      throw error;
    }
    save(passkey);
    console.log(`Made "${passkey.account?.name}" (${passkey.account?.id}) on ${target.web}.`);
    return;
  }
  if (args[0] === "sign-in") {
    const passkey = JSON.parse(readFileSync(file, "utf8")) as SavedPasskey;
    const target = targetFor(passkey.web, known);
    const { account, session } = await signIn(target, passkey);
    const state = option(args, "--storage-state");
    if (state) {
      writeFileSync(state, `${JSON.stringify(storageState(target, session), null, 2)}\n`, {
        mode: 0o600,
      });
      console.log(`Signed in as "${account.name}" on ${target.web}; session in ${state}.`);
    } else {
      console.log(JSON.stringify({ account, web: target.web, api: target.api }));
      console.log(`Cookie: ${SESSION_COOKIE}=${session.token}`);
    }
    return;
  }
  throw new Error(usage);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
