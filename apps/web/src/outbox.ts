/**
 * The outbox (epic #131 part 4, decision 484): changes made while the network is away, kept in
 * IndexedDB and sent in order with an `Idempotency-Key` (decision 485). The app and the service
 * worker (Background Sync, decision 486) send it with this same code, one sender at a time under
 * a Web Lock. It holds no knowledge of screens: `outbox-api.ts` turns the app's calls into
 * changes, and this module stores and sends them.
 */

export type Method = "POST" | "PUT" | "PATCH" | "DELETE";

/** One queued change. `temp` is the id the app shows for what it creates until it is sent. */
export interface Change {
  seq?: number;
  user: string;
  key: string;
  method: Method;
  /** The API path; a `waiting-` id in it or in the body is swapped for the real one when sent. */
  path: string;
  body: unknown;
  /** What it was, for the notice when the API refuses it: `Highlight “…”`. */
  label: string;
  kind:
    | "save"
    | "highlight"
    | "note"
    | "note-edit"
    | "delete"
    | "progress"
    | "place"
    | "shelf"
    | "read";
  /** The item, note or highlight it is on, to replace an older change of the same kind. */
  subject: string;
  temp?: string;
  /** What the app shows for it until it is sent: the highlight, note or item as it will be. */
  shown?: unknown;
  /** Where a moved item was, or how an entry was marked, as the API last said: for the counts. */
  from?: string;
  /** It went out at least once: the API may have applied it although no answer came back. */
  tried?: boolean;
  /** Answers worth trying again (5xx, 408, 429, busy) it got in a row, and when the first came. */
  failures?: number;
  firstFailedAt?: number;
  createdAt: number;
}

/** A change the API refused for good, kept for the notice until the owner closes it. */
export interface Refused {
  id?: number;
  user: string;
  key: string;
  label: string;
  error: string;
  /** The API's status, so a caller that reads the refusal later throws what the API said. */
  status?: number;
  at: number;
}

export type Sent =
  | { state: "sent"; status: number; body: unknown }
  | { state: "refused"; status: number; error: string };

/** Why sending stopped: done, no network, a busy or failing API, or a session that ended. */
export type Stopped = "done" | "offline" | "later" | "signed-out";

export const WAITING = "waiting-";
export const isWaiting = (id: string | null | undefined) => !!id?.startsWith(WAITING);
export const waitingId = () => `${WAITING}${crypto.randomUUID()}`;

/** The Background Sync tag the service worker answers. */
export const SYNC_TAG = "library-outbox";
const LOCK = "library-outbox";
const DB_NAME = "library-outbox";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let opened: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => {
      const base = open.result;
      base.createObjectStore("changes", { keyPath: "seq", autoIncrement: true });
      base.createObjectStore("refused", { keyPath: "id", autoIncrement: true });
      // A waiting id and the id the API gave it, so later changes and screens can use it.
      base.createObjectStore("ids");
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  }).catch((error) => {
    opened = null;
    throw error;
  });
  return opened;
}

async function store(name: "changes" | "refused" | "ids", mode: IDBTransactionMode) {
  return (await db()).transaction(name, mode).objectStore(name);
}

/** The user's changes still waiting, oldest first. */
export async function waiting(user: string): Promise<Change[]> {
  const all = (await request((await store("changes", "readonly")).getAll())) as Change[];
  return all.filter((change) => change.user === user);
}

/** How many changes wait on this device, whoever made them: for a card where nobody is signed in. */
export async function waitingHere(): Promise<number> {
  return (await request((await store("changes", "readonly")).count())) as number;
}

/** Queues a change; its place in the queue. */
export async function add(change: Change): Promise<number> {
  const seq = (await request((await store("changes", "readwrite")).add(change))) as number;
  changed();
  return seq;
}

export async function put(change: Change): Promise<void> {
  await request((await store("changes", "readwrite")).put(change));
  changed();
}

export async function remove(seq: number): Promise<void> {
  await request((await store("changes", "readwrite")).delete(seq));
  changed();
}

/** Removes every change but this user's: another user signed in (decision 484). */
export async function keepOnly(user: string | null): Promise<void> {
  const changes = await store("changes", "readwrite");
  const all = (await request(changes.getAll())) as Change[];
  for (const change of all)
    if (change.user !== user && change.seq !== undefined) await request(changes.delete(change.seq));
  const refused = await store("refused", "readwrite");
  for (const item of (await request(refused.getAll())) as Refused[])
    if (item.user !== user && item.id !== undefined) await request(refused.delete(item.id));
  changed();
}

/**
 * Every change of the user is thrown away, with the notices of those the Library refused: the
 * owner chose to discard them at sign-out.
 */
export async function discard(user: string): Promise<void> {
  for (const change of await waiting(user)) if (change.seq !== undefined) await remove(change.seq);
  await clearRefused(user);
}

/**
 * After sign-out: the map of waiting ids to real ones goes once no change of anyone still needs it
 * (#249). The user's refused changes stay, like their waiting ones, until they are shown after the
 * same user signs in again, the owner discards them, or another user signs in (`keepOnly`).
 */
export async function forgetIds(): Promise<void> {
  const left = (await request((await store("changes", "readonly")).count())) as number;
  if (left === 0) await request((await store("ids", "readwrite")).clear());
}

export async function refusedList(user: string): Promise<Refused[]> {
  const all = (await request((await store("refused", "readonly")).getAll())) as Refused[];
  return all.filter((item) => item.user === user);
}

export async function clearRefused(user: string): Promise<void> {
  const refused = await store("refused", "readwrite");
  for (const item of (await request(refused.getAll())) as Refused[])
    if (item.user === user && item.id !== undefined) await request(refused.delete(item.id));
  changed();
}

/** The refusal of one change, if the API refused it (whoever sent it). */
export async function refusalOf(key: string): Promise<Refused | undefined> {
  const refused = await store("refused", "readonly");
  return ((await request(refused.getAll())) as Refused[]).find((item) => item.key === key);
}

/** Takes back the notice of a refusal the app already showed where the change was made. */
export async function forgetRefused(key: string): Promise<void> {
  const refused = await store("refused", "readwrite");
  for (const item of (await request(refused.getAll())) as Refused[])
    if (item.key === key && item.id !== undefined) await request(refused.delete(item.id));
  changed();
}

/** The real id of a waiting one, once the API has made it. */
export async function realId(id: string): Promise<string | undefined> {
  if (!isWaiting(id)) return id;
  return (await request((await store("ids", "readonly")).get(id))) as string | undefined;
}

/** Swaps every waiting id the API has made by now, in a path or a JSON body. */
async function resolveIds(text: string): Promise<string> {
  const found = text.match(/waiting-[0-9a-f-]{36}/g) ?? [];
  let out = text;
  for (const id of new Set(found)) {
    const real = await realId(id);
    if (real) out = out.replaceAll(id, real);
  }
  return out;
}

/** The id the API gave to what a change created. */
function createdId(change: Change, body: unknown): string | undefined {
  const value = body as { id?: unknown; highlight?: { id?: unknown } } | null;
  const id = change.kind === "highlight" ? value?.highlight?.id : value?.id;
  return typeof id === "string" ? id : undefined;
}

/**
 * A change that has failed with answers worth trying again for a day, at least five times in a
 * row, is given up: it goes to the refused notice so the changes behind it are sent. A shorter
 * outage of the API only delays the outbox.
 */
export const GIVE_UP_AFTER_MS = 24 * 3600_000;
export const GIVE_UP_FAILURES = 5;
export function givesUp(change: Pick<Change, "failures" | "firstFailedAt">, at = Date.now()) {
  return (
    (change.failures ?? 0) >= GIVE_UP_FAILURES &&
    change.firstFailedAt !== undefined &&
    at - change.firstFailedAt >= GIVE_UP_AFTER_MS
  );
}

/** Answers that are worth sending again later (decision 485); every other refusal is final. */
export function sendAgain(response: Response): boolean {
  const { status } = response;
  if (status >= 500 || status === 408 || status === 429) return true;
  return status === 409 && response.headers.has("Retry-After");
}

export interface SendOptions {
  /** The API's base address. */
  api: string;
  user: string;
  /** How the request goes out: `fetch`, in the app through `api.ts`. */
  send: (request: Request) => Promise<Response>;
}

export interface Flushed {
  stopped: Stopped;
  /** Seconds the API asked to wait before the next try, when it did. */
  retryAfter?: number;
  results: Map<string, Sent>;
}

/**
 * Sends the user's waiting changes in order, until the outbox is empty or something stops it.
 * One sender at a time: a second call waits for the first, then sends what is left.
 */
export function flush(options: SendOptions): Promise<Flushed> {
  return locked(() => sendAll(options));
}

/**
 * What became of each change a sender in this context sent, by its key, until the caller that
 * queued it takes it (#271): another flush (a scroll's progress, a second change) may send a
 * change before the call that queued it flushes, and that call still needs the API's answer.
 */
const outcomes = new Map<string, Sent>();

/** The answer for a change sent by any sender in this context, once; undefined when none. */
export function takeOutcome(key: string): Sent | undefined {
  const outcome = outcomes.get(key);
  outcomes.delete(key);
  return outcome;
}

function settle(results: Map<string, Sent>, key: string, sent: Sent) {
  results.set(key, sent);
  outcomes.set(key, sent);
  // Bounded: an outcome nobody asked for (a change queued by an earlier page) is not kept forever.
  if (outcomes.size > 500) outcomes.delete(outcomes.keys().next().value as string);
}

/**
 * Runs `run` while no sender is at work: a change that is rewritten or dropped here cannot be
 * halfway out to the API.
 */
export function locked<T>(run: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  return locks ? (locks.request(LOCK, run) as Promise<T>) : run();
}

/**
 * Runs `run` holding the outbox lock only if no sender holds it now; `undefined` when one does.
 * For tidying the queue, which is never worth waiting on a send that may hang (#271).
 */
export function lockedIfFree<T>(run: () => Promise<T>): Promise<T | undefined> {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (!locks) return run();
  return locks.request(LOCK, { ifAvailable: true }, (lock) =>
    lock ? run() : undefined,
  ) as Promise<T | undefined>;
}

async function sendAll({ api, user, send }: SendOptions): Promise<Flushed> {
  const results = new Map<string, Sent>();
  let sentAny = false;
  const base = api.replace(/\/$/, "");
  if (!(await waiting(user)).length) return { stopped: "done", results };
  try {
    for (;;) {
      const [change] = await waiting(user);
      if (!change || change.seq === undefined) return { stopped: "done", results };
      const path = await resolveIds(change.path);
      const body = change.body === null ? null : await resolveIds(JSON.stringify(change.body));
      // A waiting id left after resolving, in the path or the body (a note on a highlight).
      if (/waiting-[0-9a-f-]{36}/.test(`${path} ${body ?? ""}`)) {
        // What it is on was never made (refused or discarded): it cannot be sent.
        await refuse(change, "what it was on could not be saved", 404);
        settle(results, change.key, { state: "refused", status: 404, error: "not found" });
        continue;
      }
      // The changes go only to the account they were made in: the API answers 401 when the
      // session now belongs to someone else, and they wait for their own user to sign in again.
      // Marked before it goes out: from now on it may exist on the API, so it is never dropped
      // or rewritten, only followed by further changes (outbox-api.ts).
      if (!change.tried) await put({ ...change, tried: true });
      // How long it waited: a later change made elsewhere is not undone by it (decision 1106).
      const age = String(Math.max(0, Date.now() - change.createdAt));
      const headers = new Headers({
        "Idempotency-Key": change.key,
        "Library-User": user,
        "Change-Age": age,
      });
      if (body !== null) headers.set("Content-Type", "application/json");
      let response: Response;
      try {
        response = await send(
          new Request(`${base}${path}`, {
            method: change.method,
            headers,
            credentials: "include",
            ...(body !== null ? { body } : {}),
          }),
        );
      } catch {
        return { stopped: "offline", results };
      }
      if (response.status === 401) return { stopped: "signed-out", results };
      if (sendAgain(response)) {
        const failed = {
          ...change,
          tried: true,
          failures: (change.failures ?? 0) + 1,
          firstFailedAt: change.firstFailedAt ?? Date.now(),
        };
        if (givesUp(failed)) {
          // A change the API keeps failing would hold back every change behind it.
          await refuse(
            failed,
            `the library could not apply this (${response.status})`,
            response.status,
          );
          settle(results, change.key, {
            state: "refused",
            status: response.status,
            error: "the library could not apply this",
          });
          sentAny = true;
          continue;
        }
        await put(failed);
        const retryAfter = Number(response.headers.get("Retry-After"));
        return {
          stopped: "later",
          results,
          ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter } : {}),
        };
      }
      const answer = await response
        .clone()
        .json()
        .catch(() => null);
      if (response.ok) {
        const id = createdId(change, answer);
        // The id it made and its removal from the queue in one transaction, as for a refusal.
        const tx = (await db()).transaction(["changes", "ids"], "readwrite");
        if (change.temp && id) tx.objectStore("ids").put(id, change.temp);
        tx.objectStore("changes").delete(change.seq);
        await committed(tx);
        changed();
        settle(results, change.key, { state: "sent", status: response.status, body: answer });
      } else {
        const error =
          typeof (answer as { error?: unknown } | null)?.error === "string"
            ? (answer as { error: string }).error
            : `refused (${response.status})`;
        await refuse(change, error, response.status);
        settle(results, change.key, { state: "refused", status: response.status, error });
      }
      sentAny = true;
    }
  } finally {
    if (sentAny) sent();
  }
}

/** Resolves when a transaction has committed. */
function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Records a refusal and takes the change out of the queue in one transaction: a caller that
 * finds the change gone always finds its refusal (#271).
 */
async function refuse(change: Change, error: string, status: number) {
  const tx = (await db()).transaction(["changes", "refused"], "readwrite");
  // An entry that Feeds let go of meanwhile needs no mark, and nobody has to hear of it (#960).
  const moot = change.kind === "read" && status === 404;
  if (!moot)
    tx.objectStore("refused").add({
      user: change.user,
      key: change.key,
      label: change.label,
      error,
      status,
      at: Date.now(),
    } satisfies Refused);
  if (change.seq !== undefined) tx.objectStore("changes").delete(change.seq);
  await committed(tx);
  changed();
}

/** Tells this window (and, from the service worker, every window) that the outbox changed. */
const CHANGED = "library:outbox-changed";
const SENT = "library:outbox-sent";
/** The window, in the app; none in the service worker. */
const page = (globalThis as { document?: unknown }).document
  ? (globalThis as unknown as EventTarget)
  : null;
function changed() {
  page?.dispatchEvent(new Event(CHANGED));
}
function sent() {
  if (page) page.dispatchEvent(new Event(SENT));
  else void broadcast();
}

async function broadcast() {
  const scope = globalThis as unknown as {
    clients?: { matchAll(): Promise<{ postMessage(message: unknown): void }[]> };
  };
  for (const client of (await scope.clients?.matchAll()) ?? [])
    client.postMessage({ type: "outbox-sent" });
}

export const OUTBOX_CHANGED = CHANGED;
export const OUTBOX_SENT = SENT;
