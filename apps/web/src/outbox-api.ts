/**
 * The app's changes through the outbox (epic #131 part 4, decision 484). Saving a link,
 * highlights and notes (made, changed, removed), reading progress, places in
 * what an item plays, shelf moves and what was read in Feeds are written to
 * the outbox first and sent from there, each with its `Idempotency-Key`. With the network up the
 * call answers as before; without it, the call answers at once with the change as it will be,
 * under a `waiting-` id the screens mark as waiting, and the outbox sends it later. Every other
 * call goes to the API as before, and fails with "You are offline" without a network.
 */
import {
  type CreateHighlight,
  type CreateNote,
  Entry,
  type EntryList,
  type Highlight,
  HighlightCreated,
  Item,
  type ItemHighlights,
  type ItemQuery,
  type MediaPlace,
  type Note,
  Note as NoteSchema,
  type ProgressUpdate,
  SaveResponse,
  type Shelf,
  type ShelfCounts,
  type Source,
  type UpNextEntry,
  withPlace,
} from "@library/schema";
import { type Api, ApiError } from "./api";
import {
  add,
  type Change,
  flush,
  forgetRefused,
  isWaiting,
  keepOnly,
  lockedIfFree,
  OUTBOX_SENT,
  realId,
  refusalOf,
  remove,
  type Sent,
  SYNC_TAG,
  takeOutcome,
  waiting,
  waitingId,
} from "./outbox";
import { sessionEnded } from "./session-end";

export interface OutboxApiOptions {
  /** The API's base address. */
  api: string;
  /** How a change goes out (`network` in `api.ts`). */
  send: (request: Request) => Promise<Response>;
}

/** What the app does with the outbox besides the calls themselves. */
export interface OutboxControl {
  /** Who is signed in: another user's changes are discarded (decision 484). */
  signedIn(user: string | null): Promise<void>;
  /** Sends what is waiting, when there is a network. */
  send(): Promise<void>;
  /** How many changes are waiting. */
  waitingCount(): Promise<number>;
}

let user: string | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
/** When a send that found the session ended last heard that the member is signed in again. */
let signedInAgainAt = 0;
const ASK_AGAIN_MS = 60_000;

const shortQuote = (text: string) => (text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text);

export function withOutbox(inner: Api, options: OutboxApiOptions): Api & { outbox: OutboxControl } {
  // Notes the app has seen, so a change made offline answers with the whole note.
  const notes = new Map<string, Note>();
  const remember = (note: Note) => {
    notes.set(note.id, note);
    return note;
  };
  // Items the app has opened, so a shelf move or progress made offline answers without a fetch.
  const items = new Map<string, Item>();
  // Entries the app has listed or opened, for the same.
  const entries = new Map<string, Entry>();

  /**
   * Whose changes these are. A page's first read or change can come before the shell said so:
   * then the account is asked, or the page would be drawn without what waits and stay so, and a
   * change made offline would be lost (#958).
   */
  const member = async (): Promise<string | null> => {
    if (user) return user;
    const me = await inner.me().catch(() => null);
    user ??= me?.id ?? null;
    return user;
  };
  /** The user's waiting changes, oldest first; none where they cannot be read. */
  const now = async (): Promise<Change[]> => {
    const id = await member();
    return id ? waiting(id).catch(() => []) : [];
  };
  /** Where a thing was before the changes of a kind that wait on it, if the API said. */
  const before = async (kind: Change["kind"], subject: string, asKnown?: string) =>
    (await now()).find((c) => c.kind === kind && c.subject === subject)?.from ?? asKnown;

  async function sendNow(): Promise<Map<string, Sent>> {
    if (!user) return new Map();
    const result = await flush({ api: options.api, user, send: options.send });
    clearTimeout(retry);
    // The session ended: the changes wait, and the member is asked to sign in again (decision
    // 1640). The shell sends what waits once they have.
    // Refused again right after that, signing in is not what it lacks: it waits as for an API
    // that is busy, and does not ask round and round.
    const again = result.stopped === "signed-out" && Date.now() - signedInAgainAt < ASK_AGAIN_MS;
    if (result.stopped === "signed-out" && !again)
      void sessionEnded("change").then((signedIn) => {
        if (signedIn) signedInAgainAt = Date.now();
      });
    if (again || result.stopped === "later" || (result.stopped === "offline" && navigator.onLine))
      retry = setTimeout(() => void sendNow().catch(() => {}), (result.retryAfter ?? 30) * 1000);
    return result.results;
  }

  /**
   * Queues a change and sends the outbox. The API's answer when it was sent now, the change as it
   * will be when it waits, or the API's refusal as an error.
   */
  async function queue<T>(
    change: Omit<Change, "user" | "key" | "createdAt">,
    parse: (body: unknown) => T,
    shown: () => T | Promise<T>,
    /** Replaces an older waiting change of this kind on the same thing, once this one is queued. */
    replaces?: Change["kind"],
    /** Runs with the change queued, before any sender can take it (dropping what it outdates). */
    also?: () => Promise<void>,
  ): Promise<T> {
    const current = user as string;
    const value = await shown();
    const full: Change = {
      ...change,
      user: current,
      key: crypto.randomUUID(),
      createdAt: Date.now(),
      shown: value,
    };
    // Queued at once, whatever a sender is doing: a change is kept even if the window closes while
    // a send hangs (#271). What it outdates is dropped only while no sender is at work, so a change
    // halfway out is never dropped; with a sender at work everything goes, in order, instead.
    const seq = await add(full);
    if (replaces || also)
      await lockedIfFree(async () => {
        if (replaces) await dropOlder(replaces, change.subject, seq);
        await also?.();
      });
    // Offline, nothing is tried now: a creation stays untried, so removing it while still
    // offline drops it instead of sending it and its removal (#271).
    const results =
      navigator.onLine === false
        ? new Map<string, Sent>()
        : await sendNow().catch(() => new Map<string, Sent>());
    const result = results.get(full.key) ?? takeOutcome(full.key);
    takeOutcome(full.key);
    if (!result) {
      const stillWaiting = (await waiting(current)).some((queued) => queued.key === full.key);
      if (stillWaiting) {
        // Sent later, by this window or the service worker.
        void askForSync();
        return value;
      }
      // Another sender (the service worker) sent it first: its refusal, or the id it made.
      const refusal = await refusalOf(full.key);
      if (refusal) {
        await forgetRefused(full.key);
        throw new ApiError(refusal.status ?? 422, refusal.error);
      }
      const made = full.temp ? await realId(full.temp) : undefined;
      return made && full.temp
        ? (JSON.parse(JSON.stringify(value).replaceAll(full.temp, made)) as T)
        : value;
    }
    if (result.state === "refused") {
      // Refused here and now: the screen says so, so the notice for later refusals does not.
      await forgetRefused(full.key);
      throw new ApiError(result.status, result.error);
    }
    return parse(result.body);
  }

  /** A change to something still waiting: the waiting change itself, if it is still queued. */
  async function queuedCreate(id: string): Promise<Change | undefined> {
    if (!isWaiting(id) || !user) return undefined;
    return (await waiting(user)).find((change) => change.temp === id);
  }

  /**
   * Removes waiting changes of a kind on one thing that were queued before `before`. Run inside
   * `lockedIfFree`. A change already tried is kept: it may be on the API, and the newer change follows it.
   */
  async function dropOlder(kind: Change["kind"], subject: string | string[], before: number) {
    if (!user) return;
    const subjects = new Set(Array.isArray(subject) ? subject : [subject]);
    for (const change of await waiting(user))
      if (
        change.kind === kind &&
        subjects.has(change.subject) &&
        !change.tried &&
        change.seq !== undefined &&
        change.seq < before
      )
        await remove(change.seq);
  }

  /** Removes a waiting creation and every waiting change that names it. */
  async function dropAll(temp: string) {
    if (!user) return;
    for (const change of await waiting(user)) {
      const names =
        change.temp === temp ||
        change.subject === temp ||
        JSON.stringify(change.body ?? null).includes(temp) ||
        change.path.includes(temp);
      if (names && change.seq !== undefined) await remove(change.seq);
    }
  }

  /**
   * The item with a change applied, for the screens while the change waits. The change is queued
   * whether or not the item can be found: an item never opened here and not kept offline answers
   * with only the changed fields, which is all `getItem` and the lists read from it.
   */
  async function itemAsWillBe(
    id: string,
    changed: Partial<Item>,
    apply: (item: Item) => Item,
  ): Promise<Item> {
    const known = items.get(id) ?? (await inner.getItem(id).catch(() => undefined));
    return known ? apply(known) : ({ id, ...changed } as Item);
  }

  /**
   * Changes a waiting creation that never went out, while no sender is at work. `undefined` when
   * it was sent, or tried once (the API may have it): the caller then queues a change on it.
   */
  function whileWaiting<T>(id: string, change: (created: Change) => Promise<T>) {
    if (!isWaiting(id)) return Promise.resolve(undefined);
    // A sender at work may be sending it: then it is treated as sent (#271).
    return lockedIfFree(async () => {
      const created = await queuedCreate(id);
      return created && !created.tried ? { done: await change(created) } : undefined;
    }).then((result) => result ?? undefined);
  }

  const outbox: OutboxControl = {
    async signedIn(id) {
      user = id;
      await keepOnly(id);
      if (id) await sendNow().catch(() => {});
    },
    async send() {
      await sendNow().catch(() => {});
    },
    async waitingCount() {
      return user ? (await waiting(user)).length : 0;
    },
  };

  const api: Api & { outbox: OutboxControl } = {
    ...inner,
    outbox,

    async save(url) {
      if (!(await member())) return inner.save(url);
      const temp = waitingId();
      return queue(
        {
          method: "POST",
          path: "/items",
          body: { url },
          kind: "save",
          subject: temp,
          temp,
          label: `Save ${url}`,
        },
        (body) => SaveResponse.parse(body),
        (): SaveResponse => ({ id: temp, type: "article", status: "queued" }),
      );
    },

    async createHighlight(itemId, highlight: CreateHighlight) {
      if (!(await member())) return inner.createHighlight(itemId, highlight);
      const temp = waitingId();
      const at = Date.now();
      const shown: Highlight = {
        id: temp,
        itemId,
        kind: "text",
        quote: highlight.quote,
        prefix: highlight.prefix ?? "",
        suffix: highlight.suffix ?? "",
        position: highlight.position ?? null,
        time: null,
        rects: null,
        capture: null,
        createdAt: at,
        updatedAt: at,
      };
      return queue(
        {
          method: "POST",
          path: `/items/${encodeURIComponent(itemId)}/highlights`,
          body: highlight,
          kind: "highlight",
          subject: itemId,
          temp,
          label: `Highlight “${shortQuote(highlight.quote)}”`,
        },
        (body) => {
          const created = HighlightCreated.parse(body);
          if (created.note) remember(created.note);
          return created;
        },
        () => ({ highlight: shown, note: null }),
      );
    },

    async addNote(note: CreateNote) {
      if (!(await member())) return remember(await inner.addNote(note));
      const temp = waitingId();
      const at = Date.now();
      const shown: Note = {
        id: temp,
        itemId: note.targetType === "item" ? note.targetId : null,
        targetType: note.targetType,
        targetId: note.targetId,
        body: note.body,
        createdAt: at,
        updatedAt: at,
      };
      return remember(
        await queue(
          {
            method: "POST",
            path: "/notes",
            body: note,
            kind: "note",
            subject: note.targetId,
            temp,
            label: `Note “${shortQuote(note.body)}”`,
          },
          (body) => NoteSchema.parse(body),
          () => shown,
        ),
      );
    },

    async editNote(noteId, body) {
      if (!(await member())) return remember(await inner.editNote(noteId, body));
      const before = notes.get(noteId);
      // A note still waiting gets a waiting edit too: its id is swapped for the real one when the
      // note is made. Rewriting the waiting note instead could make it twice, if it was sent once
      // and its answer was lost.
      const id = (await realId(noteId)) ?? noteId;
      const shown: Note = before
        ? { ...before, id, body, updatedAt: Date.now() }
        : {
            id,
            itemId: null,
            targetType: "item",
            targetId: "",
            body,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
      return remember(
        await queue(
          {
            method: "PATCH",
            path: `/notes/${encodeURIComponent(id)}`,
            body: { body },
            kind: "note-edit",
            subject: id,
            label: `Note “${shortQuote(body)}”`,
          },
          (answer) => NoteSchema.parse(answer),
          () => shown,
          "note-edit",
        ),
      );
    },

    async deleteNote(noteId) {
      if (!(await member())) return inner.deleteNote(noteId);
      if (await whileWaiting(noteId, () => dropAll(noteId))) return;
      const id = (await realId(noteId)) ?? noteId;
      const note = notes.get(noteId);
      await queue(
        {
          method: "DELETE",
          path: `/notes/${encodeURIComponent(id)}`,
          body: null,
          kind: "delete",
          subject: id,
          label: note ? `Removing the note “${shortQuote(note.body)}”` : "Removing a note",
        },
        () => undefined,
        () => undefined,
        undefined,
        // A waiting edit of a note now removed is of no use: dropped before anything is sent,
        // whether it names the note by its waiting id or its real one (#271).
        () => dropOlder("note-edit", [noteId, id], Number.MAX_SAFE_INTEGER),
      );
    },

    async deleteHighlight(highlightId) {
      if (!(await member())) return inner.deleteHighlight(highlightId);
      if (await whileWaiting(highlightId, () => dropAll(highlightId))) return;
      const id = (await realId(highlightId)) ?? highlightId;
      await queue(
        {
          method: "DELETE",
          path: `/highlights/${encodeURIComponent(id)}`,
          body: null,
          kind: "delete",
          subject: id,
          label: "Removing a highlight",
        },
        () => undefined,
        () => undefined,
      );
    },

    async saveProgress(itemId, update: ProgressUpdate, keepalive = false) {
      // Sent as the page closes: there is no time to queue it, so it goes out directly.
      if (keepalive || !(await member())) return inner.saveProgress(itemId, update, keepalive);
      return queue(
        {
          method: "PUT",
          path: `/items/${encodeURIComponent(itemId)}/progress`,
          body: update,
          kind: "progress",
          subject: itemId,
          label: "Reading progress",
        },
        (body) => {
          const item = Item.parse(body);
          items.set(itemId, item);
          return item;
        },
        () =>
          itemAsWillBe(
            itemId,
            update.progress === undefined ? {} : { progress: update.progress },
            (item) => ({
              ...item,
              progress: update.progress ?? item.progress,
            }),
          ),
        "progress",
      );
    },

    async savePlace(itemId, place) {
      if (!(await member())) return inner.savePlace(itemId, place);
      return queue(
        {
          method: "PUT",
          path: `/items/${encodeURIComponent(itemId)}/media/place`,
          body: place,
          kind: "place",
          // An item has a place for each of its players, and a newer one replaces its own.
          subject: `${itemId} ${place.src}`,
          label: "The place in a recording or a video",
        },
        () => undefined,
        () => undefined,
        "place",
      );
    },

    async moveToShelf(itemId, shelf: Shelf) {
      if (!(await member())) return inner.moveToShelf(itemId, shelf);
      const from = await before("shelf", itemId, items.get(itemId)?.shelf);
      return queue(
        {
          ...(from ? { from } : {}),
          method: "PUT",
          path: `/items/${encodeURIComponent(itemId)}/shelf`,
          body: { shelf },
          kind: "shelf",
          subject: itemId,
          label:
            shelf === "done"
              ? "Marking an item as read"
              : `Moving an item to ${shelf === "stacks" ? "the Archive" : shelf === "reference" ? "Reference" : "Reading"}`,
        },
        (body) => {
          const item = Item.parse(body);
          items.set(itemId, item);
          return item;
        },
        () => {
          const changed = { shelf, shelfChangedAt: Date.now() };
          return itemAsWillBe(itemId, changed, (item) => ({ ...item, ...changed }));
        },
        "shelf",
      );
    },

    async getItem(itemId) {
      const item = await inner.getItem(itemId);
      items.set(itemId, item);
      let shown = item;
      for (const change of await now())
        if (change.subject === itemId && (change.kind === "shelf" || change.kind === "progress"))
          shown = { ...shown, ...pick(change.shown as Item, change.kind) };
        else if (change.kind === "place" && change.subject.startsWith(`${itemId} `))
          shown = {
            ...shown,
            mediaPlaces: withPlace(shown.mediaPlaces, change.body as MediaPlace),
          };
      return shown;
    },

    async listItems(query) {
      const answer = await inner.listItems(query);
      for (const item of answer.items) items.set(item.id, item);
      return { ...answer, items: listAsWillBe(answer.items, query ?? {}, await now()) };
    },

    async shelves() {
      return countsAsWillBe(await inner.shelves(), await now());
    },

    async upNext() {
      const answer = await inner.upNext();
      for (const { item } of answer.entries) items.set(item.id, item);
      return { ...answer, entries: upNextAsWillBe(answer.entries, await now()) };
    },

    async markEntryRead(entryId, read) {
      if (!(await member())) return inner.markEntryRead(entryId, read);
      const known = entries.get(entryId) ?? (await inner.entry(entryId));
      const from = await before("read", entryId, known.readAt === null ? "unread" : "read");
      return queue(
        {
          ...(from ? { from } : {}),
          method: "POST",
          path: `/entries/${encodeURIComponent(entryId)}/read`,
          body: { read },
          kind: "read",
          subject: entryId,
          label: read ? "Marking an entry as read" : "Marking an entry as unread",
        },
        (body) => {
          const entry = Entry.parse(body);
          entries.set(entryId, entry);
          return entry;
        },
        () => ({ ...known, readAt: read ? (known.readAt ?? Date.now()) : null }),
        "read",
      );
    },

    async entries(query) {
      const answer = await inner.entries(query);
      for (const entry of answer.entries) entries.set(entry.id, entry);
      return entriesAsWillBe(answer, query?.view, await now());
    },

    async entry(entryId) {
      const entry = await inner.entry(entryId);
      entries.set(entryId, entry);
      return (
        entriesAsWillBe({ entries: [entry], next: null }, "all", await now()).entries[0] ?? entry
      );
    },

    async sources() {
      const answer = await inner.sources();
      return { ...answer, sources: sourcesAsWillBe(answer.sources, await now()) };
    },

    async page(pageId) {
      const page = await inner.page(pageId);
      for (const note of page.notes) remember(note);
      return { ...page, notes: notesAsWillBe(page.notes, pageId, await now()) };
    },

    async listHighlights(itemId) {
      const answer = await inner.listHighlights(itemId);
      for (const note of answer.notes) remember(note);
      return asWillBe(answer, itemId, await now());
    },
  };
  return api;
}

function pick(item: Item, kind: "shelf" | "progress"): Partial<Item> {
  return kind === "shelf"
    ? { shelf: item.shelf, shelfChangedAt: item.shelfChangedAt }
    : { progress: item.progress };
}

/** The last waiting change of a kind on each thing, in the order they were made. */
function newest(changes: Change[], kind: Change["kind"]): Map<string, Change> {
  const found = new Map<string, Change>();
  for (const change of changes) if (change.kind === kind) found.set(change.subject, change);
  return found;
}

/**
 * A list of the Library with the waiting moves applied (#959): what moved off the shelf that was
 * asked for is not on it, and what moved to it stands first, where its item is known whole.
 */
export function listAsWillBe(items: Item[], query: Partial<ItemQuery>, changes: Change[]): Item[] {
  const moves = newest(changes, "shelf");
  if (!moves.size || query.view === "deleted") return items;
  const shown = items
    .map((item) => {
      const move = moves.get(item.id);
      return move ? { ...item, ...pick(move.shown as Item, "shelf") } : item;
    })
    .filter((item) => !query.shelf || item.shelf === query.shelf);
  if (!query.shelf || query.before || query.collection) return shown;
  const listed = new Set(items.map((item) => item.id));
  const came = [...moves.values()]
    .map((move) => move.shown as Item)
    .filter(
      (item) =>
        item.shelf === query.shelf &&
        !listed.has(item.id) &&
        item.createdAt !== undefined &&
        (!query.type || item.type === query.type),
    );
  if (query.order !== "oldest") return [...came.reverse(), ...shown];
  // Oldest first each has its place by when it was saved. One that belongs after a full page is
  // left to the page that holds it, or it would stand in the middle of the list.
  const last = items.at(-1);
  const isWhole = items.length < (query.limit ?? 0);
  return [
    ...shown,
    ...came.filter((item) => isWhole || (last && item.createdAt <= last.createdAt)),
  ].sort((a, b) => a.createdAt - b.createdAt);
}

/** Up next without what moved off Reading meanwhile. */
export function upNextAsWillBe(entries: UpNextEntry[], changes: Change[]): UpNextEntry[] {
  const moves = newest(changes, "shelf");
  return entries.filter(
    ({ item }) =>
      ((moves.get(item.id)?.shown as Item | undefined)?.shelf ?? "reading") === "reading",
  );
}

/** The shelves' counts with the waiting moves applied, for those whose shelf before is known. */
export function countsAsWillBe(counts: ShelfCounts, changes: Change[]): ShelfCounts {
  const shown = { ...counts };
  for (const { from, shown: item } of newest(changes, "shelf").values()) {
    const to = (item as Item).shelf;
    if (!from || from === to) continue;
    shown[from as Shelf] = Math.max(0, shown[from as Shelf] - 1);
    shown[to] += 1;
  }
  return shown;
}

/** Entries as they will be marked; the unread ones are without those read meanwhile (#960). */
export function entriesAsWillBe(
  answer: EntryList,
  view: string | undefined,
  changes: Change[],
): EntryList {
  const marks = newest(changes, "read");
  if (!marks.size) return answer;
  const entries = answer.entries
    .map((entry) => {
      const mark = marks.get(entry.id);
      return mark ? { ...entry, readAt: (mark.shown as Entry).readAt } : entry;
    })
    .filter((entry) => view !== "unread" || entry.readAt === null);
  return { ...answer, entries };
}

/** The unread counts of the sources as they will be. */
export function sourcesAsWillBe(sources: Source[], changes: Change[]): Source[] {
  const less = new Map<string, number>();
  for (const { from, shown } of newest(changes, "read").values()) {
    const { sourceId, readAt } = shown as Entry;
    const is = readAt === null ? "unread" : "read";
    if (from && from !== is)
      less.set(sourceId, (less.get(sourceId) ?? 0) + (is === "read" ? 1 : -1));
  }
  if (!less.size) return sources;
  return sources.map((source) => ({
    ...source,
    unreadCount: Math.max(0, source.unreadCount - (less.get(source.id) ?? 0)),
  }));
}

/** The notes on a page of the Encyclopedia with the waiting changes applied. */
export function notesAsWillBe(notes: Note[], pageId: string, changes: Change[]): Note[] {
  return asWillBe({ highlights: [], notes }, pageId, changes).notes;
}

/** An item's highlights and notes with the waiting changes on them applied. */
export function asWillBe(
  answer: ItemHighlights,
  itemId: string,
  changes: Change[],
): ItemHighlights {
  let highlights = [...answer.highlights];
  let notes = [...answer.notes];
  for (const change of changes) {
    if (change.kind === "highlight" && change.subject === itemId)
      highlights.push(change.shown as Highlight);
    else if (change.kind === "note") {
      const note = change.shown as Note;
      const on = new Set([itemId, ...highlights.map((h) => h.id)]);
      if (on.has(note.targetId)) notes.push(note);
    } else if (change.kind === "note-edit") {
      const edited = change.shown as Note;
      notes = notes.map((n) => (n.id === edited.id ? { ...n, body: edited.body } : n));
    } else if (change.kind === "delete") {
      highlights = highlights.filter((h) => h.id !== change.subject);
      notes = notes.filter((n) => n.id !== change.subject && n.targetId !== change.subject);
    }
  }
  return { highlights, notes };
}

/** Asks the browser to send the outbox when the network returns, even with no page open. */
async function askForSync() {
  const registration = await navigator.serviceWorker?.getRegistration?.();
  const sync = (registration as { sync?: { register(tag: string): Promise<void> } } | undefined)
    ?.sync;
  await sync?.register(SYNC_TAG).catch(() => {});
}

/** The outbox was sent by the service worker: windows refresh what they show. */
export function listenForSent() {
  navigator.serviceWorker?.addEventListener("message", (event) => {
    if ((event.data as { type?: string } | null)?.type === "outbox-sent")
      window.dispatchEvent(new Event(OUTBOX_SENT));
  });
}
