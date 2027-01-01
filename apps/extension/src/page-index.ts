/**
 * Which pages are in the library: a map from page to item, kept in extension storage and brought
 * up to date from the API's change log. The extension can then tell whether a page is saved
 * without sending the address of every page the owner visits to the API (decision 119).
 *
 * A page is kept as a short hash of its key (packages/schema, urls.ts), not as its address
 * (decision 1475): the list is a fraction of the size, far under the 10 MB Chrome gives an
 * extension, and nobody who opens this computer's files reads from it what was saved.
 */
import { pageKey } from "@library/schema/urls";
import { api } from "./api";

interface IndexState {
  /** The rule its page keys were made by (`KEYS`). */
  keys: number;
  cursor: number;
  /** The hash of a page's key to its item's ID. */
  pages: Record<string, string>;
  syncedAt: number;
}

const KEY = "pageIndex";
/**
 * Raised when `pageKey` or how a page is kept changes: an index made by another rule is dropped
 * and read from the start again. Since 3 a page is kept as a hash (decision 1475).
 */
const KEYS = 3;
/** How stale the index may be before a lookup pulls the change log again. */
const MAX_AGE_MS = 30_000;

/** 72 bits of SHA-256 in 12 characters: two pages of one library never share it in practice. */
export async function pageHash(url: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pageKey(url)));
  return btoa(String.fromCharCode(...new Uint8Array(digest).slice(0, 9)));
}

async function load(): Promise<IndexState> {
  const stored = (await chrome.storage.local.get(KEY))[KEY] as IndexState | undefined;
  return stored?.keys === KEYS ? stored : { keys: KEYS, cursor: 0, pages: {}, syncedAt: 0 };
}

async function store(state: IndexState): Promise<void> {
  await chrome.storage.local.set({ [KEY]: state });
}

/**
 * Every read-modify-write of the index runs one after another (#268): a save remembered while
 * the change log is pulled would otherwise be lost when the pull stores what it read before.
 */
let queue: Promise<unknown> = Promise.resolve();
function serially<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => {});
  return run;
}

/**
 * Bumped when the index is forgotten: a pull or a save that began for the account before cannot
 * store what it read after the session ended (#268).
 */
let generation = 0;

let syncing: Promise<IndexState> | null = null;

/** Pulls every change since the stored cursor. */
export function sync(): Promise<IndexState> {
  if (syncing) return syncing;
  const pull: Promise<IndexState> = serially(async () => {
    const started = generation;
    const state = await load();
    for (;;) {
      const page = await api.changes(state.cursor);
      const deleted = new Set<string>();
      for (const change of page.changes) {
        if (change.entity !== "item") continue;
        if (change.op === "delete") deleted.add(change.id);
        else if (typeof change.fields.url === "string") {
          deleted.delete(change.id);
          state.pages[await pageHash(change.fields.url)] = change.id;
        }
      }
      // By the item, so a page saved again since as another item stays.
      if (deleted.size)
        for (const [page, item] of Object.entries(state.pages))
          if (deleted.has(item)) delete state.pages[page];
      state.cursor = page.cursor;
      if (!page.more) break;
    }
    state.syncedAt = Date.now();
    // With no room for the list, what was read still answers this lookup.
    if (started === generation) await store(state).catch(() => {});
    return state;
  }).finally(() => {
    if (syncing === pull) syncing = null;
  });
  syncing = pull;
  return pull;
}

/** The item saved from this page, if any. */
export async function lookup(url: string): Promise<string | null> {
  let state = await load();
  if (Date.now() - state.syncedAt > MAX_AGE_MS) state = await sync();
  return state.pages[await pageHash(url)] ?? null;
}

/** How long an act on a page waits to hear whether the page is saved already. */
const KNOWN_WAIT_MS = 1000;

/**
 * The same for an act that cannot wait or fail for it (#781): what the list on this computer says
 * when the API is slow or does not answer. A first pull of a long history can take minutes.
 */
export async function known(url: string): Promise<string | null> {
  const stored = async () => (await load()).pages[await pageHash(url)] ?? null;
  const fresh = lookup(url).catch(() => null);
  const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), KNOWN_WAIT_MS));
  return (await Promise.race([fresh, late])) ?? (await stored().catch(() => null));
}

/**
 * Records a save at once, before the change log is pulled again. It never fails the save it
 * records: with no room left in the extension's storage, the page is only not known here (#781).
 */
export function remember(url: string, itemId: string): Promise<void> {
  const started = generation;
  return serially(async () => {
    if (started !== generation) return;
    const state = await load();
    state.pages[await pageHash(url)] = itemId;
    // Forgotten while the index was read: nothing goes back (#268).
    if (started !== generation) return;
    await store(state);
  }).catch(() => {});
}

/**
 * Forgets every page: the index belongs to the account that was connected, so it goes when the
 * session does (signed out, or another account connected; #268).
 */
export function forgetPages(): Promise<void> {
  // Not queued: a pull waiting on the API may be what ended the session. Whatever began before
  // sees the generation change and stores nothing.
  generation++;
  // A pull still running for the old account stores nothing: the next sync starts a new one.
  syncing = null;
  return chrome.storage.local.remove(KEY);
}
