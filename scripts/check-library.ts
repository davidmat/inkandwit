/**
 * What a deploy to staging proves before production may follow (decision 1536): that a member can
 * sign in, read their library and save a page. Signed in as the staging test account, it
 * 1. reads `/me`, `/shelves` and `/sync`, through the door and wherever the account's library lives,
 *    which is a store of its own: so a store that cannot wake on the new code or the new migrations
 *    stops the deploy here;
 * 2. saves staging's landing page and waits until the item has text: the queue, the fetch and the
 *    extraction;
 * 3. deletes the page for good, and whatever a run that was cut short left behind.
 * It fails with the step that failed, in fixed words, because the log is public.
 *
 * It talks to staging and never to production (decision 940): `targetFor` refuses any other place.
 * The passkey is the staging environment's secret STAGING_PASSKEY, the text of the account's passkey
 * file. Without it nothing can be proved: the run says so as a warning and the deploy goes on.
 *
 * Usage: node scripts/check-library.ts <staging's landing page>
 */
import { readFileSync } from "node:fs";
import { SESSION_COOKIE, signIn, targetFor, targets } from "./staging-account.ts";
import type { SavedPasskey } from "./staging-passkey.ts";

/** How long a saved page may take to have text; it took 16 seconds on 1 January 2027. */
export const TEXT_WITHIN_MS = 90_000;
const LOOK_EVERY_MS = 3_000;
/** A query of its own for each run: a page already saved would prove nothing of the queue. */
const MARK = "deploy-check";

type Wait = (ms: number) => Promise<unknown>;
const sleep: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

interface Seen {
  id: string;
  url: string;
  status: string;
}

export interface Library {
  /** The API's address. */
  api: string;
  /** The web app's origin, which a change must come from. */
  web: string;
  /** The session's token. */
  session: string;
}

/** Reads, saves and tidies up as the signed-in account; throws with the step that failed. */
export async function proveLibrary(
  { api, web, session }: Library,
  page: string,
  { fetchImpl = fetch, wait = sleep }: { fetchImpl?: typeof fetch; wait?: Wait } = {},
): Promise<void> {
  const ask = async <T>(step: string, path: string, method = "GET", body?: unknown): Promise<T> => {
    const response = await fetchImpl(new URL(path, api), {
      method,
      headers: {
        Cookie: `${SESSION_COOKIE}=${session}`,
        Origin: web,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }).catch(() => {
      throw new Error(`${step}: no answer`);
    });
    if (!response.ok) throw new Error(`${step}: answered ${response.status}`);
    return (await response.json().catch(() => null)) as T;
  };
  const holds = (step: string, whole: boolean | undefined) => {
    if (!whole) throw new Error(`${step}: the answer is not what the contract says`);
  };

  const me = await ask<{ id?: string } | null>("Read the account", "/me");
  holds("Read the account", typeof me?.id === "string");
  const shelves = await ask<{ all?: number } | null>("Count the shelves", "/shelves");
  holds("Count the shelves", typeof shelves?.all === "number");
  const synced = await ask<{ items?: unknown[]; cursor?: string } | null>(
    "Read the library",
    "/sync",
  );
  holds("Read the library", Array.isArray(synced?.items) && typeof synced?.cursor === "string");

  const own = new URL(page);
  own.searchParams.set(MARK, `${Date.now()}`);
  const isOwn = (url: string) => url.startsWith(`${own.origin}/?${MARK}=`);
  const tidy = async () => {
    // Only what is in Deleted can be deleted for good, so each goes there first.
    const each = async (list: string, step: string, query: string) => {
      const { items } = await ask<{ items: Seen[] }>("List what was saved", list);
      for (const { id } of items.filter(({ url }) => isOwn(url)))
        await ask(step, `/items/${id}${query}`, "DELETE");
    };
    await each("/items?limit=100", "Delete the page", "");
    await each("/items?view=deleted&limit=100", "Delete the page for good", "?permanently=true");
  };

  let failed: unknown;
  try {
    const { id } = await ask<Seen>("Save a page", "/items", "POST", { url: own.toString() });
    for (let waited = 0; ; waited += LOOK_EVERY_MS) {
      const { status } = await ask<Seen>("Read the saved page", `/items/${id}`);
      if (status === "failed") throw new Error("Save a page: the page could not be read");
      if (status === "ready") break;
      if (waited >= TEXT_WITHIN_MS)
        throw new Error(
          `Save a page: no text after ${TEXT_WITHIN_MS / 1000} seconds, still ${status}`,
        );
      await wait(LOOK_EVERY_MS);
    }
    const content = await ask<{ blocks?: unknown[] } | null>(
      "Read its text",
      `/items/${id}/content`,
    );
    holds("Read its text", Array.isArray(content?.blocks) && content.blocks.length > 0);
  } catch (error) {
    failed = error;
  }
  // Always, and what it meets never hides what failed before it.
  await tidy().catch((error) => {
    failed ??= error;
  });
  if (failed) throw failed;
}

/** One sign-in, the proof, and the end of the session. */
async function once(passkey: SavedPasskey, page: string): Promise<void> {
  const config = readFileSync(new URL("../apps/api/wrangler.jsonc", import.meta.url), "utf8");
  const target = targetFor(passkey.web, targets(config));
  const { session } = await signIn(target, passkey).catch(() => {
    throw new Error("Sign in: the test account was not let in");
  });
  try {
    await proveLibrary({ ...target, session: session.token }, page);
  } finally {
    await fetch(new URL("/auth/sign-out", target.api), {
      method: "POST",
      headers: { Cookie: `${SESSION_COOKIE}=${session.token}`, Origin: target.web },
    }).catch(() => {});
  }
}

export async function main(page = "", secret = "", prove = once, wait: Wait = sleep) {
  if (!page) throw new Error("Usage: node scripts/check-library.ts <staging's landing page>");
  if (!secret.trim()) {
    console.log(
      "::warning title=Staging was not proved::The staging environment has no secret STAGING_PASSKEY, so nobody signed in, read or saved (docs/staging-testing.md).",
    );
    return;
  }
  let passkey: SavedPasskey;
  try {
    passkey = JSON.parse(secret) as SavedPasskey;
  } catch {
    // Not the parser's own words: they quote what it read.
    throw new Error("The secret STAGING_PASSKEY is not the text of a passkey file");
  }
  try {
    await prove(passkey, page);
  } catch (error) {
    // Once more: one request that is lost is no broken deploy.
    console.log(`${(error as Error).message}; trying once more in 10 s`);
    await wait(10_000);
    await prove(passkey, page);
  }
  console.log("The test account signed in, read its library, saved a page and deleted it again.");
}

if (import.meta.main)
  await main(process.argv[2], process.env.STAGING_PASSKEY).catch((error: Error) => {
    console.log(`::error title=Staging does not work::${error.message}`);
    process.exit(1);
  });
