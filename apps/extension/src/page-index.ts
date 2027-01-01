/**
 * Which pages are in the library: a map from page key (packages/schema, urls.ts) to item, kept in
 * extension storage and brought up to date from the API's change log. The extension can then tell
 * whether a page is saved without sending the address of every page the owner visits to the API
 * (decision 119).
 */
import { pageKey } from "@library/schema";
import { api } from "./api";

interface IndexState {
  /** The rule its page keys were made by (`KEYS`). */
  keys: number;
  cursor: number;
  /** Page key to item ID. */
  pages: Record<string, string>;
  /** Item ID to page key, to forget a page when its item is deleted. */
  items: Record<string, string>;
  syncedAt: number;
}

const KEY = "pageIndex";
/** Raised when `pageKey` changes: an index made by another rule is read from the start again. */
const KEYS = 3;
/** How stale the index may be before a lookup pulls the change log again. */
const MAX_AGE_MS = 30_000;

async function load(): Promise<IndexState> {
  const stored = (await chrome.storage.local.get(KEY))[KEY] as IndexState | undefined;
  return stored?.keys === KEYS
    ? stored
    : { keys: KEYS, cursor: 0, pages: {}, items: {}, syncedAt: 0 };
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
      for (const change of page.changes) {
        if (change.entity !== "item") continue;
        if (change.op === "delete") {
          const key = state.items[change.id];
          // The page may have been saved again since, as another item: that one stays.
          if (key && state.pages[key] === change.id) delete state.pages[key];
          delete state.items[change.id];
        } else if (typeof change.fields.url === "string") {
          const key = pageKey(change.fields.url);
          state.pages[key] = change.id;
          state.items[change.id] = key;
        }
      }
      state.cursor = page.cursor;
      if (!page.more) break;
    }
    state.syncedAt = Date.now();
    if (started === generation) await store(state);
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
  return state.pages[pageKey(url)] ?? null;
}

/** Records a save at once, before the change log is pulled again. */
export function remember(url: string, itemId: string): Promise<void> {
  const started = generation;
  return serially(async () => {
    if (started !== generation) return;
    const state = await load();
    const key = pageKey(url);
    state.pages[key] = itemId;
    state.items[itemId] = key;
    // Forgotten while the index was read: nothing goes back (#268).
    if (started !== generation) return;
    await store(state);
  });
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
