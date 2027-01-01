/**
 * Writes the API Worker's secrets to a file for `wrangler deploy --secrets-file`, so that they go
 * live with the code, in one version (decision 1533). Wrangler adds them to what the Worker has: one
 * that is not in the file stays as it is.
 *
 * Usage: node scripts/api-secrets.ts <staging|production> <file>
 */
import { writeFileSync } from "node:fs";
import { newVapidKey } from "../apps/api/src/web-push.ts";
import { isEnvironment, scriptOf } from "./live.ts";
import { type Api, cloudflareApi } from "./provision.ts";

/**
 * Made by the deploy itself, once: the VAPID key for push notifications (decision 489). One that is
 * there is never replaced, since browsers' subscriptions are tied to it.
 */
export const GENERATED: Record<string, () => Promise<string>> = { VAPID_KEY: newVapidKey };

/**
 * Kept by the owner in GitHub and given to the Worker on every deploy, so a new value reaches it by
 * itself (decision 666). The Google client is what signing in with Google needs (decision 816):
 * without both there is none. The same goes for Apple's key and the iPhone app's notifications
 * (decision 1116).
 */
export const COPIED = [
  "X_API_BEARER_TOKEN",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "APPLE_PUSH_KEY",
  "APPLE_PUSH_KEY_ID",
  "APPLE_TEAM_ID",
];

export async function secretsFor(
  api: Api,
  script: string,
  log: (line: string) => void,
  values: Record<string, string | undefined> = process.env,
  generated = GENERATED,
): Promise<Record<string, string>> {
  const secrets: Record<string, string> = {};
  // A Worker that was never deployed has none (404): it gets them with its first version.
  const listed = await api("GET", `${script}/secrets`);
  const have = new Set(((listed.result as { name: string }[] | null) ?? []).map((s) => s.name));
  for (const [name, make] of Object.entries(generated)) {
    if (!have.has(name)) secrets[name] = await make();
    log(`Secret ${name}: ${have.has(name) ? "exists" : "made"}`);
  }
  for (const name of COPIED) {
    const value = values[name];
    if (value) secrets[name] = value;
    log(`Secret ${name}: ${value ? "copied" : "not set in GitHub; left as it is"}`);
  }
  return secrets;
}

if (import.meta.main) {
  const [environment, file] = process.argv.slice(2);
  const { CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID } = process.env;
  if (!isEnvironment(environment) || !file || !CLOUDFLARE_API_TOKEN || !CLOUDFLARE_ACCOUNT_ID)
    throw new Error("Usage: node scripts/api-secrets.ts <staging|production> <file>");
  const api = cloudflareApi(CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID);
  const secrets = await secretsFor(api, scriptOf("api", environment), console.log);
  writeFileSync(file, JSON.stringify(secrets), { mode: 0o600, flag: "wx" });
}
