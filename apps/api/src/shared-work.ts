/**
 * Work done once for everybody (decision 999, docs/member-stores.md): what the save pipeline asks
 * the shared work Worker before it does public work itself. Only content of a public origin ever
 * comes here, and the Worker is given hashes alone: never an address, a member or an item.
 * Shared work is a cache, so nothing here may fail a save: a call that throws is a miss.
 */
import { type SharedKind, type SharedWorkApi, sharedAddress, sharedKey } from "@library/schema";

let stand: SharedWorkApi | null | undefined;
/** Tests answer for the shared work Worker, or say there is none (null). */
export function useSharedWork(api: SharedWorkApi | null | undefined) {
  stand = api;
}
/** The shared work Worker, through its Service Binding. */
export function sharedWork(env: Pick<Env, "SHARED">): SharedWorkApi | null {
  if (stand !== undefined) return stand;
  return (env.SHARED as unknown as SharedWorkApi | undefined) ?? null;
}

async function found(
  api: SharedWorkApi,
  kind: SharedKind,
  key: string,
  source: string,
): Promise<string | null> {
  try {
    return await api.find(kind, key, source);
  } catch (error) {
    console.warn("shared work did not answer", { kind, error: (error as Error).name });
    return null;
  }
}

async function kept(
  api: SharedWorkApi,
  kind: SharedKind,
  key: string,
  source: string,
  value: string,
): Promise<void> {
  try {
    await api.keep(kind, key, source, value);
  } catch (error) {
    console.warn("shared work was not kept", { kind, error: (error as Error).name });
  }
}

/**
 * A page as our own servers read it, read once a day for everybody. Only an address that may be
 * shared is looked up (`sharedAddress`: no query string, no name or password, no made-up id in
 * its path); any other is read for its member alone. A read that had to do without a browser
 * (`unrendered` was called) is the member's and is not kept: the page may hold more than it got.
 */
export async function fetchedOnce(
  env: Pick<Env, "SHARED">,
  url: string,
  read: (unrendered: () => Promise<void>) => Promise<string>,
  unrendered: () => Promise<void>,
): Promise<string> {
  const api = sharedWork(env);
  const address = api && sharedAddress(url);
  if (!api || !address) return read(unrendered);
  const key = await sharedKey("fetch", address);
  const page = await found(api, "fetch", key, key);
  if (page !== null) return page;
  let whole = true;
  const html = await read(async () => {
    whole = false;
    await unrendered();
  });
  if (whole) await kept(api, "fetch", key, key, html);
  return html;
}
