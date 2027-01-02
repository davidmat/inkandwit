/**
 * Work done once for everybody (decision 999, docs/member-stores.md): what the save pipeline asks
 * the shared work Worker before it does public work itself. Only content of a public origin ever
 * comes here, and the Worker is given hashes alone: never an address, a member or an item.
 * Shared work is a cache, so nothing here may fail a save: a call that throws is a miss.
 */
import { botWall } from "@library/extractor/server";
import {
  mayBeShared,
  type Origin,
  type SharedKind,
  type SharedWorkApi,
  sharedAddress,
  sharedKey,
  withoutFragment,
} from "@library/schema";

import { effectiveConfig } from "./ai";
import type { Once } from "./enrichment";
import type { Library } from "./library";
import type { Page, Unrendered } from "./page-fetch";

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

/**
 * The address a page's shared work is known by, or null when it has none. A post on X has none:
 * X's own rules say when a copy of one must go (decision 667), and its copies are in `x_captures`.
 */
function shareable(url: string): string | null {
  const address = sharedAddress(url);
  return address?.startsWith("x:") ? null : address;
}

/**
 * The hash all work made from one address is linked to, or null for an address shared work never
 * holds. It is what the admin removes that work by (`admin-shared.ts`).
 */
export async function sharedSource(url: string): Promise<string | null> {
  const address = shareable(url);
  return address ? sharedKey("fetch", address) : null;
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

/** A kept page with the address it ended at in front, as a comment: an address has no `>`. */
const withAddress = ({ html, address }: Page) => `<!--address:${address}-->\n${html}`;
const ADDRESS = /^<!--address:(\S+)-->\n/;

function keptPage(value: string, asked: string): Page {
  const address = ADDRESS.exec(value);
  // One without is of before the address was kept.
  return address?.[1]
    ? { html: value.slice(address[0].length), address: address[1] }
    : { html: value, address: asked };
}

/**
 * A page as our own servers read it, read once a day for everybody. Only an address that may be
 * shared is looked up (`sharedAddress`: https on its own port, no query string, no name or
 * password, no made-up id in its path, no fragment that chooses what is shown); any other is read
 * for its member alone, as it is written. A shared page is read at the address without its
 * fragment, so that what is kept is the same whoever asked first. A read that had to do without a
 * browser (`unrendered` was called, whatever the reason) is the member's and is not kept: the page
 * may hold more than it got. A kept page that turns out to be a bot check is dropped and read
 * again. The address the page ended at is kept with it (decision 1871), and one that led to an
 * address that may not be shared is its member's alone: that address can have been made for the
 * one who asked. The page is linked to both, so the admin's removal by either takes it away.
 */
export async function fetchedOnce(
  env: Pick<Env, "SHARED">,
  url: string,
  /** Gives the page, or its text alone when it was read at the address itself. */
  read: (address: string, unrendered: Unrendered) => Promise<Page | string>,
  unrendered: Unrendered,
): Promise<Page> {
  const api = sharedWork(env);
  const address = api && shareable(url);
  if (!api || !address) return asPage(await read(url, unrendered), url);
  const key = await sharedKey("fetch", address);
  const before = await found(api, "fetch", key, key);
  const known = before === null ? null : keptPage(before, url);
  if (known && !botWall(known.html)) return known;
  if (known) await dropped(api, key);
  let whole = true;
  const asked = withoutFragment(url);
  const page = asPage(
    await read(asked, async (why) => {
      whole = false;
      await unrendered(why);
    }),
    asked,
  );
  const source = await sharedSource(page.address);
  if (whole && source) {
    await kept(api, "fetch", key, key, withAddress(page));
    // Asking links it to the other address, and finds nothing when the admin had that one removed.
    if (source !== key && (await found(api, "fetch", key, source)) === null)
      await dropped(api, key);
  }
  return page;
}

const asPage = (page: Page | string, address: string): Page =>
  typeof page === "string" ? { html: page, address } : page;

async function dropped(api: SharedWorkApi, key: string): Promise<void> {
  try {
    await api.drop("fetch", key);
  } catch (error) {
    console.warn("shared work dropped nothing", { error: (error as Error).name });
  }
}

/**
 * Forgets what was read at an address, when extraction found that it was no page (a block page),
 * so that the next save or Retry reads it again (decision 1510). Only for a read of our own.
 */
export async function dropFetched(env: Pick<Env, "SHARED">, url: string): Promise<void> {
  const api = sharedWork(env);
  const key = api && (await sharedSource(url));
  if (api && key) await dropped(api, key);
}

/**
 * Work made from an item's content, done once for everybody who has the same content from the
 * same public address. `origin` is the item's (`Library.origin`): anything private does the work
 * for its member alone and never asks, so a lookup cannot tell a member that their own text
 * matches somebody's. `input` is all the work depends on (the content's hash, the version of what
 * does the work, the model), and the work must be plain JSON. A result `whole` says no to (one
 * a model broke off) is its member's alone, so the next to ask has the work done over.
 */
export async function workedOnce<T>(
  env: Pick<Env, "SHARED">,
  kind: Exclude<SharedKind, "fetch">,
  from: { origin: Origin; url: string },
  input: string[],
  work: () => Promise<T>,
  whole: (result: T) => boolean = () => true,
): Promise<T> {
  const api = mayBeShared(from.origin) ? sharedWork(env) : null;
  const address = api && shareable(from.url);
  if (!api || !address) return work();
  const [key, source] = await Promise.all([
    sharedKey(kind, address, ...input),
    sharedKey("fetch", address),
  ]);
  const done = await found(api, kind, key, source);
  if (done !== null) {
    try {
      return JSON.parse(done) as T;
    } catch {
      // Kept badly: done again, for this member.
      return work();
    }
  }
  const result = await work();
  if (whole(result)) await kept(api, kind, key, source, JSON.stringify(result));
  return result;
}

/**
 * `workedOnce` for one item's enrichment: its summary's first call and its vector, each keyed
 * with the model that makes it. The origin is read once, here, so an item a browser sent asks
 * nothing whatever the stage goes on to do.
 */
export async function onceFor(env: Env, library: Library, itemId: string): Promise<Once> {
  const item = await library.getItem(itemId);
  const origin = item ? await library.origin(itemId) : "private";
  if (!item || !mayBeShared(origin) || !sharedWork(env)) return (_kind, _input, work) => work();
  const config = await effectiveConfig(env);
  // The fallback stays in the key only because what is kept was kept under it: its own answers are
  // never kept (decision 1802).
  const models = {
    gist: `${config.summarise?.model ?? ""}|${config.summarise?.fallback ?? ""}`,
    embed: config.embed?.model ?? "",
  };
  return (kind, input, work, whole) =>
    workedOnce(env, kind, { origin, url: item.url }, [...input, models[kind]], work, whole);
}
