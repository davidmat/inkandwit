/**
 * Publishes the Chrome extension on the Chrome Web Store through its API, version 2
 * (decisions 500 to 504). The Deploy workflow runs it after production; threads never run it.
 *
 *   node scripts/chrome-web-store.ts fingerprint <dir>   prints a hash of a built extension
 *   node scripts/chrome-web-store.ts publish <zip>       uploads the package and submits it
 *
 * `publish` reads the service account's JSON key from CHROME_WEB_STORE_SERVICE_ACCOUNT and the
 * IDs from CHROME_WEB_STORE_PUBLISHER_ID and CHROME_WEB_STORE_ITEM_ID. With neither the key nor
 * the publisher it says so and stops without failing, as in a fork; with a part of the three it
 * fails and names what is missing, because a green run that uploads nothing hid for two weeks that
 * the store stood still (decision 1470). Every run says which version the store serves and which
 * one was built, and warns when the store has fallen behind. It
 * stops without uploading when a version is still in review (a second submission would cancel
 * it) or when the store already has this version or a later one. It writes `published=true` to
 * GITHUB_OUTPUT when it submitted a version, so the workflow can remember the fingerprint.
 */
import { execFileSync } from "node:child_process";
import { createHash, createSign } from "node:crypto";
import { appendFile, readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const API = "https://chromewebstore.googleapis.com";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const SCOPE = "https://www.googleapis.com/auth/chromewebstore";

/**
 * A hash of every file of a built extension, with the manifest's `version` and `version_name`
 * left out: they change with every build, and the code does not. Two builds with the same
 * fingerprint are the same extension.
 */
export async function fingerprint(dir: string): Promise<string> {
  const files: string[] = [];
  const walk = async (at: string) => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(path);
    }
  };
  await walk(dir);
  files.sort();
  const hash = createHash("sha256");
  for (const path of files) {
    const name = relative(dir, path).split("\\").join("/");
    let body: Buffer | string = await readFile(path);
    if (name === "manifest.json") {
      const manifest = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
      delete manifest.version;
      delete manifest.version_name;
      body = JSON.stringify(manifest);
    }
    hash.update(`${name}\0${body.length}\0`);
    hash.update(body);
  }
  return hash.digest("hex");
}

/** Compares two dotted versions as Chrome does: part by part, missing parts are 0. */
export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

export interface ServiceAccount {
  client_email: string;
  private_key: string;
}

const base64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/** A signed JWT asking Google for an access token with the store's scope (RFC 7523). */
export function assertion(account: ServiceAccount, now = Date.now()): string {
  const issued = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: issued,
      exp: issued + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${base64url(signer.sign(account.private_key))}`;
}

type Fetch = typeof fetch;

export interface ItemRevisionStatus {
  state?: string;
  distributionChannels?: { crxVersion?: string; deployPercentage?: number }[];
}

export interface ItemStatus {
  lastAsyncUploadState?: string;
  publishedItemRevisionStatus?: ItemRevisionStatus;
  submittedItemRevisionStatus?: ItemRevisionStatus;
  takenDown?: boolean;
  warned?: boolean;
}

export interface Store {
  status(): Promise<ItemStatus>;
  upload(zip: Uint8Array): Promise<{ uploadState?: string; crxVersion?: string }>;
  publish(): Promise<{ state?: string }>;
}

async function answer<T>(response: Response, what: string): Promise<T> {
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`The Chrome Web Store refused to ${what}: ${response.status} ${text}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/** The store's API for one item, signed in as the service account. */
export async function connect(
  config: { account: ServiceAccount; publisher: string; item: string },
  fetchImpl: Fetch = fetch,
): Promise<Store> {
  const token = await answer<{ access_token: string }>(
    await fetchImpl(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: assertion(config.account),
      }),
    }),
    "sign in the service account",
  );
  const auth = { Authorization: `Bearer ${token.access_token}` };
  const name = `publishers/${encodeURIComponent(config.publisher)}/items/${encodeURIComponent(config.item)}`;
  return {
    async status() {
      return answer(
        await fetchImpl(`${API}/v2/${name}:fetchStatus`, { headers: auth }),
        "report the item's status",
      );
    },
    async upload(zip) {
      return answer(
        await fetchImpl(`${API}/upload/v2/${name}:upload`, {
          method: "POST",
          headers: { ...auth, "Content-Type": "application/zip" },
          body: new Uint8Array(zip),
        }),
        "take the package",
      );
    },
    async publish() {
      return answer(
        await fetchImpl(`${API}/v2/${name}:publish`, {
          method: "POST",
          headers: { ...auth, "Content-Type": "application/json" },
          // Published by itself once it passes review, with the visibility set in the dashboard.
          body: JSON.stringify({ publishType: "DEFAULT_PUBLISH" }),
        }),
        "submit the item",
      );
    },
  };
}

const versionOf = (status?: ItemRevisionStatus) => status?.distributionChannels?.[0]?.crxVersion;

export type Outcome = { published: true; state: string } | { published: false; reason: string };

/** Uploads a package and submits it for review, unless something above says to wait. */
export async function release(
  store: Store,
  zip: Uint8Array,
  version: string,
  options: {
    sleep?: (ms: number) => Promise<void>;
    log?: (message: string) => void;
    pollMs?: number;
    waitMs?: number;
    /** What the store reported, when the caller asked already. */
    status?: ItemStatus;
    /** The same code was submitted before, under another version. */
    submittedBefore?: boolean;
  } = {},
): Promise<Outcome> {
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const log = options.log ?? ((message) => console.log(message));
  const status = options.status ?? (await store.status());
  if (status.takenDown)
    throw new Error("The item has been taken down: see the Developer Dashboard");
  if (status.warned)
    log("The store has warned the item about a policy: see the Developer Dashboard");

  if (options.submittedBefore) {
    return { published: false, reason: "this build was submitted before" };
  }
  const submitted = status.submittedItemRevisionStatus;
  if (submitted?.state === "PENDING_REVIEW") {
    return {
      published: false,
      reason: `version ${versionOf(submitted) ?? "?"} is still in review; the next production deploy tries again`,
    };
  }
  for (const known of [versionOf(status.publishedItemRevisionStatus), versionOf(submitted)]) {
    if (known && compareVersions(known, version) >= 0) {
      return { published: false, reason: `the store already has version ${known}` };
    }
  }

  log(`Uploading version ${version}`);
  let upload: { uploadState?: string | undefined } = await store.upload(zip);
  const until = Date.now() + (options.waitMs ?? 5 * 60_000);
  while (upload.uploadState === "IN_PROGRESS") {
    if (Date.now() > until) throw new Error("The store did not finish processing the upload");
    await sleep(options.pollMs ?? 5000);
    upload = { uploadState: (await store.status()).lastAsyncUploadState };
  }
  if (upload.uploadState !== "SUCCEEDED") {
    throw new Error(`The upload ended in state ${upload.uploadState ?? "unknown"}`);
  }
  const submission = await store.publish();
  return { published: true, state: submission.state ?? "submitted" };
}

/** How long the store may serve an older build than `main`'s before a run warns about it. */
export const BEHIND_DAYS = 5;
const DAY_MS = 24 * 60 * 60_000;

/**
 * When a store version was built: its fourth part is the number of commits `main` had (decision
 * 500), and pull requests are squashed, so it names a commit of `main`, or one beside it where old
 * history has a merge. The store's API gives no date. Null when the history does not hold that
 * commit.
 */
export function builtAt(version: string, git = gitLines): number | null {
  const count = Number(version.split(".")[3]);
  if (!Number.isInteger(count) || count < 1) return null;
  try {
    const seconds = Number(git()[count - 1]);
    return seconds > 0 ? seconds * 1000 : null;
  } catch {
    return null;
  }
}

/** The time of every commit of this checkout, oldest first. */
const gitLines = (): string[] =>
  execFileSync("git", ["log", "--topo-order", "--reverse", "--format=%ct"], { encoding: "utf8" })
    .trim()
    .split("\n");

/** What the store serves beside what was built, and whether that is worth a warning. */
export function standing(
  status: ItemStatus,
  version: string,
  options: {
    submittedBefore?: boolean;
    builtAt?: (version: string) => number | null;
    now?: number;
  },
): { line: string; warning: string | null } {
  const served = versionOf(status.publishedItemRevisionStatus);
  const submitted = status.submittedItemRevisionStatus;
  const waiting = submitted?.state && submitted.state !== "PUBLISHED" ? submitted : undefined;
  const line = [
    `The store serves ${served ? `version ${served}` : "no version yet"}; main builds version ${version}.`,
    waiting ? `Version ${versionOf(waiting) ?? "?"} is ${waiting.state}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  // The same code under an older number: the store is not behind, `main` changed something else.
  // And a store that serves this version already is level with it, whatever the cache remembers.
  if (!served || compareVersions(served, version) >= 0 || (options.submittedBefore && !waiting))
    return { line, warning: null };
  const built = (options.builtAt ?? builtAt)(served);
  const days = built === null ? null : Math.floor(((options.now ?? Date.now()) - built) / DAY_MS);
  if (days !== null && days <= BEHIND_DAYS) return { line, warning: null };
  // A version no commit counts, as a package uploaded by hand may have, is no reason for silence.
  const age =
    days === null ? "built on a day this history does not tell" : `built ${days} days ago`;
  return {
    line,
    warning: `The Chrome Web Store serves version ${served}, ${age}, and main has a newer extension: see docs/chrome-web-store.md.`,
  };
}

/** The command line; `env` and `connectTo` are parameters for the tests. */
export async function main(
  [command, path]: string[],
  env: Record<string, string | undefined> = process.env,
  connectTo: typeof connect = connect,
  options: Parameters<typeof release>[3] = {},
): Promise<void> {
  if (command === "fingerprint" && path) {
    console.log(await fingerprint(path));
    return;
  }
  if (command !== "publish" || !path) {
    throw new Error("Usage: chrome-web-store.ts fingerprint <dir> | publish <zip>");
  }
  const key = env.CHROME_WEB_STORE_SERVICE_ACCOUNT;
  const publisher = env.CHROME_WEB_STORE_PUBLISHER_ID;
  const item = env.CHROME_WEB_STORE_ITEM_ID;
  const summary = async (line: string) => {
    console.log(line);
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  };
  // The item's ID alone is no sign of a store: it may be set for the API only (decision 501).
  if (!key && !publisher) {
    await summary(
      "Chrome Web Store: not set up yet (docs/chrome-web-store.md), so nothing was uploaded.",
    );
    return;
  }
  if (!key || !publisher || !item) {
    const missing = [
      key ? "" : "the secret CHROME_WEB_STORE_SERVICE_ACCOUNT",
      publisher ? "" : "the variable CHROME_WEB_STORE_PUBLISHER_ID",
      item ? "" : "the variable CHROME_WEB_STORE_ITEM_ID",
    ].filter(Boolean);
    const line = `Chrome Web Store: nothing was uploaded, because the repository lacks ${missing.join(" and ")} (docs/chrome-web-store.md, "Setting it up").`;
    await summary(line);
    throw new Error(line);
  }
  const zip = await readFile(path);
  const version = env.EXTENSION_VERSION;
  if (!version) throw new Error("EXTENSION_VERSION is missing");
  const store = await connectTo({
    account: JSON.parse(key) as ServiceAccount,
    publisher,
    item,
  });
  const status = await store.status();
  const submittedBefore = env.ALREADY_SUBMITTED === "true";
  const { line, warning } = standing(status, version, { submittedBefore });
  await summary(`Chrome Web Store: ${line}`);
  if (warning) {
    await summary(`Warning: ${warning}`);
    console.log(`::warning title=Chrome Web Store::${warning}`);
  }
  const outcome = await release(store, zip, version, { ...options, status, submittedBefore });
  if (outcome.published) {
    await summary(`Chrome Web Store: version ${version} submitted (${outcome.state}).`);
    if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, "published=true\n");
  } else {
    await summary(`Chrome Web Store: nothing uploaded, because ${outcome.reason}.`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
