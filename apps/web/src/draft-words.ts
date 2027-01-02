/**
 * The words of a draft until the Library has them (decision 1540). A draft saves itself, and what
 * was typed is kept in this browser from the first key until a save of it was answered, so a
 * closed tab, a reload, a lost network or a failed save never costs a word. What a page could not
 * send is sent when the app starts, comes to the front or finds the network again.
 *
 * Words are always sent on the version they were written on (`basedOn`, decision 1115). Where the
 * draft was changed or deleted elsewhere meanwhile, they become a draft of their own and the other
 * one is left as it is.
 */
import type { CreateDraft, Draft, PitchFormat } from "@library/schema";
import { useEffect } from "react";
import { type Api, ApiError } from "./api";
import { UNREACHABLE } from "./failures";
import { notify } from "./notify";
import { OUTBOX_CHANGED } from "./outbox";

/** What the member writes: the three fields of a draft's page. */
export interface Words {
  title: string;
  body: string;
  format: PitchFormat;
}

/** One page's words on one draft, as they are kept in the browser while they are not sent. */
export interface KeptDraft {
  /** The page that wrote them. Two pages on one draft never write over each other's words. */
  page: string;
  user: string;
  draftId: string;
  topic: string;
  /** The title the draft has, for words whose title is empty just now. */
  title: string;
  /** The `updatedAt` of the version the words were written on. */
  basedOn: number;
  words: Words;
  /**
   * Marks of the texts this page knows the draft to have or may have given it: the version it
   * read, and each text it sent and got no answer for. A draft that holds one of them was not
   * changed by anybody else.
   */
  known: string[];
  /** The draft of their own these words are becoming. Its key makes it once, however often sent. */
  apart: { key: string; from: string; why: Apart; draft: CreateDraft } | null;
  at: number;
}

/** Why words became a draft of their own. */
export type Apart = "changed" | "deleted";

/** What came of sending: the draft as it is now, and the one it left when it is another. */
export interface SentWords {
  draft: Draft | null;
  apart: { from: string; why: Apart } | null;
}

export const draftHref = (id: string) => `/desk/drafts/${encodeURIComponent(id)}`;

/** The longest text the API takes. */
export const MOST_CHARACTERS = 100_000;
const PREFIX = "draft-words.";
const LOCK = "draft-words";

/** A short mark of a text (cyrb53), so that a long text is not kept once for every try. */
function markOf({ title, body, format }: Words): string {
  const text = JSON.stringify([title.trim(), body, format]);
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${text.length}.${(b >>> 0).toString(36)}.${(a >>> 0).toString(36)}`;
}

const sameWords = (a: Words, b: Words) =>
  a.title === b.title && a.body === b.body && a.format === b.format;

/** A page's words on a draft as it was just read. */
export function wordsOn(draft: Draft, page: string, user: string): KeptDraft {
  const words = { title: draft.title, body: draft.body, format: draft.format };
  return {
    page,
    user,
    draftId: draft.id,
    topic: draft.topic,
    title: draft.title,
    basedOn: draft.updatedAt,
    words,
    known: [markOf(words)],
    apart: null,
    at: Date.now(),
  };
}

/** Whether the words are those the draft is known to have: nothing is left to send. */
export const isSent = (kept: KeptDraft) =>
  !kept.apart && kept.known.length === 1 && kept.known[0] === markOf(toSend(kept));

/** The words as they go: an empty title is not sent, the draft keeps its own until it has one. */
const toSend = ({ words, title }: KeptDraft): Words => ({
  ...words,
  title: words.title.trim() || title,
});

// What is kept in the browser. A browser that keeps nothing (full, or not allowed) answers false
// or nothing here; the page then asks before it is closed.

function announce() {
  window.dispatchEvent(new Event(OUTBOX_CHANGED));
}

/** Keeps the words in the browser; false when it could not. */
export function keep(kept: KeptDraft): boolean {
  try {
    const fresh = localStorage.getItem(PREFIX + kept.page) === null;
    localStorage.setItem(PREFIX + kept.page, JSON.stringify(kept));
    if (fresh) announce();
    return true;
  } catch {
    return false;
  }
}

/** The words of a page are wanted no longer: its draft was deleted from it. */
export const forgetWords = (page: string) => drop(page);

function drop(page: string) {
  try {
    if (localStorage.getItem(PREFIX + page) === null) return;
    localStorage.removeItem(PREFIX + page);
    announce();
  } catch {
    // Nothing is kept there.
  }
}

/** Every page's words that wait, the newest first. */
function allKept(): KeptDraft[] {
  const all: KeptDraft[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (!name?.startsWith(PREFIX)) continue;
      all.push(JSON.parse(localStorage.getItem(name) ?? "") as KeptDraft);
    }
  } catch {
    // A browser that keeps nothing.
  }
  return all.sort((a, b) => b.at - a.at);
}

/** The member's words that were not sent yet. */
export const keptDrafts = (user: string) => allKept().filter((kept) => kept.user === user);

/** The member chose to discard them at sign-out. */
export function discardKeptDrafts(user: string) {
  for (const kept of keptDrafts(user)) drop(kept.page);
}

// The pages that are open. What an open page wrote is that page's to send: sent by another, its
// next words would find a version the page does not know.

const open = new Map<string, () => Promise<void>>();

/**
 * Says that a page is open, to this window and to the others; the answer says it was left.
 * `finish` has the page send what it wrote, after any save of it that is on its way.
 */
export function pageOpen(page: string, finish: () => Promise<void>): () => void {
  open.set(page, finish);
  let close = () => {};
  const closed = new Promise<void>((resolve) => {
    close = resolve;
  });
  void navigator.locks?.request(PREFIX + page, () => closed).catch(() => {});
  return () => {
    open.delete(page);
    close();
  };
}

async function openPages(): Promise<Set<string>> {
  const held = (await navigator.locks?.query().catch(() => null))?.held ?? [];
  return new Set([...open.keys(), ...held.map((lock) => (lock.name ?? "").slice(PREFIX.length))]);
}

/** One at a time over every window: those who send what was left, and a page that takes it over. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  return navigator.locks ? (navigator.locks.request(LOCK, run) as Promise<T>) : run();
}

/**
 * Reads a draft for a page that opens it, with what an earlier page wrote on it and could not
 * send: those words are the new page's from then on. No sender is at work meanwhile, so the
 * draft is not read just before a sender changes it.
 */
export function openDraft(
  api: Api,
  draftId: string,
  page: string,
  user: string,
): Promise<{ draft: Draft; kept: KeptDraft }> {
  return inTurn(async () => {
    const draft = await api.draft(draftId);
    const pages = await openPages();
    const left = keptDrafts(user).find((kept) => kept.draftId === draftId && !pages.has(kept.page));
    const fresh = wordsOn(draft, page, user);
    if (!left) return { draft, kept: fresh };
    const same = !left.apart && markOf(left.words) === markOf(fresh.words);
    const kept = same ? fresh : { ...left, page };
    // Kept under the new name before the old one goes.
    if (same || keep(kept)) drop(left.page);
    return { draft, kept };
  });
}

/**
 * Sends a page's words, one call at a time. `kept` may go on changing meanwhile: what came later
 * stays to be sent. An open page waits for no turn: its words are its own, and the last ones go
 * out as the page closes, when there is no time to ask for one.
 */
export async function sendWords(api: Api, kept: KeptDraft): Promise<SentWords> {
  const words = { ...kept.words };
  if (words.body.length > MOST_CHARACTERS)
    throw new Error("A draft holds 100,000 characters at most.");
  let draft: Draft | null = null;
  let apart: SentWords["apart"] = null;
  // Each round settles one thing: a draft of their own, the version they are on, the words.
  for (let round = 0; round < 5; round++) {
    if (kept.apart) {
      const { key, from, why, draft: made } = kept.apart;
      draft = await api.createDraft(made, key);
      apart = { from, why };
      const sent = { title: made.title, body: made.body, format: made.format };
      Object.assign(kept, { draftId: draft.id, apart: null });
      settled(kept, draft, sent);
      continue;
    }
    const going = toSend({ ...kept, words });
    const mark = markOf(going);
    if (kept.known.length === 1 && kept.known[0] === mark) {
      if (sameWords(kept.words, words)) drop(kept.page);
      return { draft, apart };
    }
    const before = [...kept.known];
    if (!before.includes(mark)) kept.known = [...before, mark];
    keep(kept);
    try {
      draft = await api.updateDraft(kept.draftId, { ...going, basedOn: kept.basedOn });
      settled(kept, draft, going);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      if (status !== 409 && status !== 404) throw error;
      const now = status === 404 ? null : await asItIs(api, kept.draftId);
      if (now && now.updatedAt === kept.basedOn)
        // What the device kept of it, read because the network went away just now.
        throw new ApiError(503, UNREACHABLE);
      if (now && [...before, mark].includes(markOf(now))) {
        // The same words: a save whose answer was lost, or a change that is not of its words.
        draft = now;
        settled(kept, now, now);
        continue;
      }
      kept.apart = {
        key: crypto.randomUUID(),
        from: kept.draftId,
        why: now ? "changed" : "deleted",
        draft: { ...going, ...(kept.topic.trim().length <= 200 ? { topic: kept.topic } : {}) },
      };
      keep(kept);
    }
  }
  throw new ApiError(503, UNREACHABLE);
}

/** The draft as the Library has it, or null when it was deleted. */
async function asItIs(api: Api, id: string): Promise<Draft | null> {
  try {
    return await api.draft(id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** The Library has these words now: what is typed next is written on this version. */
function settled(kept: KeptDraft, draft: Draft, sent: Words) {
  kept.basedOn = draft.updatedAt;
  kept.title = draft.title;
  kept.known = [markOf(sent)];
  keep(kept);
}

/** Says that what was written is a draft of its own, and leads to the one not on the screen. */
export function sayApart(
  draft: Draft,
  { from, why }: { from: string; why: Apart },
  shown: boolean,
) {
  const title = draft.title.length > 60 ? `${draft.title.slice(0, 57).trimEnd()}…` : draft.title;
  notify({
    name: `draft-apart-${draft.id}`,
    text: `“${title}” was ${why} elsewhere. What you wrote here is now a draft of its own.`,
    stays: true,
    ...(!shown
      ? { link: { label: "Open it", href: draftHref(draft.id) } }
      : why === "changed"
        ? { link: { label: "Open the other one", href: draftHref(from) } }
        : {}),
  });
}

/**
 * Sends what no open page is left to send. At sign-out the words of open pages go too, since
 * those pages close with it (`all`): a page of this window sends its own, in its own order. Sent
 * from here beside a save of the page's that is on its way, the two could arrive the other way
 * round, and the older words would become a draft of their own. What fails stays kept.
 */
export async function sendKeptDrafts(api: Api, user: string, all = false): Promise<void> {
  for (const { page } of keptDrafts(user)) {
    const finish = all ? open.get(page) : undefined;
    if (finish) {
      await finish().catch(() => {});
      continue;
    }
    await inTurn(async () => {
      if (!all && (await openPages()).has(page)) return;
      // Read again in its turn: a page may have opened the draft, or another window sent it.
      const kept = keptDrafts(user).find((k) => k.page === page);
      if (!kept) return;
      const { draft, apart } = await sendWords(api, kept);
      if (draft && apart) sayApart(draft, apart, false);
    }).catch(() => {});
  }
}

/** Sends what waits when the app starts, comes to the front and finds the network again. */
export function useKeptDrafts(api: Api, user: string | null) {
  useEffect(() => {
    if (!user) return;
    // Another member signed in on this browser: what the one before left is not theirs to keep.
    for (const kept of allKept()) if (kept.user !== user) drop(kept.page);
    const go = () => {
      if (navigator.onLine !== false) void sendKeptDrafts(api, user);
    };
    const front = () => {
      if (document.visibilityState === "visible") go();
    };
    go();
    window.addEventListener("online", go);
    document.addEventListener("visibilitychange", front);
    return () => {
      window.removeEventListener("online", go);
      document.removeEventListener("visibilitychange", front);
    };
  }, [api, user]);
}
