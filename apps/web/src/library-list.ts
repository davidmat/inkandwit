/**
 * The Library's list, as it is held while it is on screen (#869, #871): read a page at a time,
 * changed in place by what the member does, and looked at again with as little as will do. The
 * rules are functions of their own; `useLibraryList` is who calls the API and when.
 */
import type { Item, ItemOrder, ShelfCounts, UpNextEntry } from "@library/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "./api";
import { CHANGED, type Changed, changedBy, SEEN_AGAIN } from "./events";
import { failureKind } from "./failures";
import type { AllFilter, LibraryView } from "./Library";
import { inOrderOf } from "./list-order";
import { closeNotice, notify } from "./notify";
import { whileVisible } from "./visible";

/** Items read at a time, and added by each press of "Show more". */
export const PAGE_SIZE = 50;
/** The most the API answers at once; only a list that is put back as it was asks for so many. */
const MOST_AT_ONCE = 500;
/** How often the rows still being read are looked at, in the first minute. */
export const POLL_MS = 2000;
/** After a minute each look waits twice as long as the one before, up to this. */
export const POLL_SLOWEST_MS = 30_000;
const POLL_EAGER_MS = 60_000;
/** With more rows than this being read, the first page is asked for instead of each of them. */
const LOOK_AT_EACH = 5;

/** What a list was read for: a view, for All its filters, and which way round. */
export interface Listing {
  /** The same for the same view, filters and order. */
  key: string;
  view: LibraryView;
  filter: AllFilter;
  order: ItemOrder;
}

export interface Held extends Listing {
  items: Item[];
  /** Where the next page starts; null at the list's end. */
  next: string | null;
}

/** Whether an item is being read: its row changes by itself. */
export const inProcess = (item: Pick<Item, "status">) =>
  item.status === "queued" || item.status === "extracting";

/** Newest save first, as the API lists them; oldest first is the same turned round. */
const newestFirst = (a: Item, b: Item) =>
  b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const sorter = (order: ItemOrder) =>
  order === "oldest" ? (a: Item, b: Item) => newestFirst(b, a) : newestFirst;

/** Where the list goes on after an item, as the API writes it. */
export const cursorAfter = (item: Item) => `${item.createdAt}.${item.id}`;

/** Whether an item is in a list, as far as the item alone can say: a Collection it cannot. */
function fits(item: Item, { view, filter }: Listing): boolean {
  if (view !== "all") return item.shelf === view;
  return (
    (!filter.shelf || item.shelf === filter.shelf) && (!filter.type || item.type === filter.type)
  );
}

/**
 * The list after a change, with no read: a row that is gone or no longer fits leaves, one that is
 * still here is drawn as it is now, and one that fits again (Undo) is back where it was. Null when
 * only the API can say: an item that came back to a list of one Collection.
 */
export function settle(held: Held, { items = [], gone = [] }: Changed): Held | null {
  const inOrder = sorter(held.order);
  const changed = new Map(items.map((item) => [item.id, item]));
  const out = new Set(gone);
  // A row that stays keeps its place: one that moves in the page takes the scroll with it.
  const rows = held.items.flatMap((item) => {
    const as = changed.get(item.id) ?? item;
    return out.has(item.id) || (as !== item && !fits(as, held)) ? [] : [as];
  });
  const here = new Set(held.items.map((item) => item.id));
  const last = held.items.at(-1);
  for (const item of changed.values()) {
    if (here.has(item.id) || out.has(item.id) || !fits(item, held)) continue;
    if (held.filter.collection) return null;
    // Further down than what was read: its page brings it.
    if (held.next !== null && last && inOrder(item, last) > 0) continue;
    const at = rows.findIndex((row) => inOrder(item, row) < 0);
    rows.splice(at < 0 ? rows.length : at, 0, item);
  }
  return { ...held, items: rows };
}

/**
 * The list with its first page read again. The rows after that page stay, unless so much is new
 * that there may be rows between: then the list starts again from the page.
 */
export function withFirstPage(held: Held, page: { items: Item[]; next: string | null }): Held {
  const inOrder = sorter(held.order);
  const end = page.items.at(-1);
  if (page.next === null || !end) return { ...held, ...page };
  const first = held.items[0];
  if (!first || inOrder(first, end) > 0) return { ...held, ...page };
  const read = new Set(page.items.map((item) => item.id));
  const rest = held.items.filter((item) => !read.has(item.id) && inOrder(item, end) > 0);
  if (!rest.length) return { ...held, ...page };
  return { ...held, items: [...page.items, ...rest] };
}

/** Whether two lists show the same: a look that found nothing new asks for nothing more. */
const same = (a: Item[], b: Item[]) =>
  a.length === b.length &&
  a.every((item, i) => {
    const other = b[i] as Item;
    return (
      item.id === other.id && item.updatedAt === other.updatedAt && item.status === other.status
    );
  });

/** How many more a list holds than are shown, where the tabs' counts say how many it holds. */
export function leftToShow(held: Held, counts: ShelfCounts | null): number | null {
  if (!counts || held.filter.type || held.filter.collection) return null;
  const all = counts[held.filter.shelf ?? held.view];
  return all > held.items.length ? all - held.items.length : null;
}

export interface LibraryList {
  held: Held | null;
  counts: ShelfCounts | null;
  upNext: UpNextEntry[];
  /** Why the list could not be read, while there is nothing of it to show. */
  failure: string | null;
  /** A next page is on its way. */
  adding: boolean;
  more: () => void;
  /** Reads the list again, as long as it is now. */
  reload: () => void;
}

export function useLibraryList({
  api,
  listing,
  rows,
  counts: first,
}: {
  api: Api;
  listing: Listing;
  /** How many rows to start with: a list that is come back to is as long as it was left. */
  rows: number;
  /** The tabs' counts as they were last, until they are read. */
  counts: ShelfCounts | null;
}): LibraryList {
  const [held, setHeld] = useState<Held | null>(null);
  const [counts, setCounts] = useState(first);
  const [upNext, setUpNext] = useState<UpNextEntry[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  // What the reads below go by. An answer may arrive long after the member went on, so each asks
  // here what is on screen now and never what was there when it was sent.
  const now = useRef({ held, listing });
  now.current.listing = listing;
  const put = useCallback((next: Held) => {
    now.current.held = next;
    setHeld(next);
  }, []);
  /** The list on screen, when it is the one that is asked for. */
  const shown = useCallback(() => {
    const { held, listing } = now.current;
    return held?.key === listing.key ? held : null;
  }, []);

  // Each whole read takes a number, and only the latest may answer. What the member changed while
  // it was on its way is done to its answer too: it may have been read before the change.
  const latest = useRef(0);
  const reading = useRef(0);
  const changes = useRef<Changed[]>([]);
  const failed = useRef(false);
  const notice = useRef<number | null>(null);
  const addingFrom = useRef<string | null>(null);

  const asks = useCallback(
    (page: { limit: number; before?: string }) => {
      const { view, filter, order } = now.current.listing;
      return api.listItems({
        ...page,
        ...(view === "all" ? filter : { shelf: view }),
        ...inOrderOf(order),
      });
    },
    [api],
  );

  /** What stands around the list: the tabs' counts, and on Reading the Librarian's five. */
  const readAround = useCallback(() => {
    const ranked = now.current.listing.view === "reading";
    return Promise.all([
      api.shelves(),
      ranked ? api.upNext() : Promise.resolve({ entries: [] as UpNextEntry[] }),
    ]);
  }, [api]);
  const around = useRef(0);
  const refreshAround = useCallback(async () => {
    const turn = ++around.current;
    const [shelves, ranked] = await readAround();
    if (turn !== around.current) return;
    setCounts(shelves);
    setUpNext(ranked.entries);
  }, [readAround]);

  /** Runs a read, with the changes made meanwhile done to what it answers. */
  const during = useCallback(async <T>(read: () => Promise<T>) => {
    const from = changes.current.length;
    reading.current++;
    try {
      const answer = await read();
      return { answer, since: changes.current.slice(from) };
    } finally {
      reading.current--;
      if (reading.current === 0) changes.current = [];
    }
  }, []);

  /** How many rows the read on its way is for, so that one asked in its place is for as many. */
  const wants = useRef(0);
  const load = useCallback(
    async (wanted: number) => {
      wants.current = wanted;
      const turn = ++latest.current;
      const aroundTurn = ++around.current;
      addingFrom.current = null;
      setAdding(false);
      const asked = now.current.listing;
      try {
        const { answer, since } = await during(async () => {
          const rest = readAround();
          // Its failure is the list's, said once, whichever fails first.
          rest.catch(() => {});
          const page = await asks({ limit: Math.min(Math.max(wanted, PAGE_SIZE), MOST_AT_ONCE) });
          const items = [...page.items];
          let next = page.next;
          while (next !== null && items.length < wanted && turn === latest.current) {
            const before = next;
            const more = await asks({
              limit: Math.min(wanted - items.length, MOST_AT_ONCE),
              before,
            });
            items.push(...more.items);
            next = more.next;
          }
          return { items, next, rest: await rest };
        });
        if (turn !== latest.current) return;
        let list: Held = { ...asked, items: answer.items, next: answer.next };
        for (const change of since) list = settle(list, change) ?? list;
        put(list);
        failed.current = false;
        setFailure(null);
        if (notice.current !== null) closeNotice(notice.current);
        notice.current = null;
        if (aroundTurn !== around.current) return;
        const [shelves, ranked] = answer.rest;
        setCounts(shelves);
        setUpNext(ranked.entries);
      } catch (e) {
        if (turn !== latest.current) return;
        failed.current = true;
        const message = (e as Error).message;
        // With rows on screen the page goes on, and the notice says it where it is seen (#874).
        if (shown())
          notice.current = notify({
            name: "list-failed",
            text: message,
            stays: true,
            action: { label: "Try again", run: async () => void load(wanted) },
          });
        else setFailure(message);
      }
    },
    [asks, readAround, during, put, shown],
  );

  const reload = useCallback(
    () => void load(shown()?.items.length ?? wants.current),
    [load, shown],
  );

  const more = useCallback(async () => {
    const list = shown();
    if (!list?.next || addingFrom.current === list.next) return;
    const before = list.next;
    addingFrom.current = before;
    setAdding(true);
    try {
      const { answer, since } = await during(() => asks({ limit: PAGE_SIZE, before }));
      const held = shown();
      // The list was read again, or is another one, since this page was asked for.
      if (addingFrom.current !== before || held?.next !== before) return;
      const here = new Set(held.items.map((item) => item.id));
      let list: Held = {
        ...held,
        items: [...held.items, ...answer.items.filter((item) => !here.has(item.id))],
        next: answer.next,
      };
      for (const change of since) list = settle(list, change) ?? list;
      put(list);
    } catch (e) {
      if (addingFrom.current === before)
        notify({ name: "list-failed", text: (e as Error).message, stays: true });
    } finally {
      if (addingFrom.current === before) {
        addingFrom.current = null;
        setAdding(false);
      }
    }
  }, [asks, during, put, shown]);

  /**
   * Reads the first page alone, and what stands around the list only when something is new. Oldest
   * first, what is new comes at the end: a list that was read to there is asked for what follows.
   */
  const look = useCallback(async () => {
    const list = shown();
    if (!list) return load(wants.current);
    const turn = latest.current;
    try {
      const last = list.order === "oldest" && list.next === null ? list.items.at(-1) : undefined;
      const { answer, since } = await during(async () => {
        const first = await asks({ limit: PAGE_SIZE });
        const after =
          last && first.next !== null
            ? await asks({ limit: PAGE_SIZE, before: cursorAfter(last) })
            : null;
        return { first, after };
      });
      const held = shown();
      if (!held || turn !== latest.current || held.key !== list.key) return;
      let next = withFirstPage(held, answer.first);
      // Not when the rows after the page were let go: the page's own end is where it goes on then.
      if (answer.after && next.next === null) {
        const here = new Set(next.items.map((item) => item.id));
        const added = answer.after.items.filter((item) => !here.has(item.id));
        next = { ...next, items: [...next.items, ...added], next: answer.after.next };
      }
      for (const change of since) next = settle(next, change) ?? next;
      const news = !same(held.items, next.items);
      put(next);
      if (news) await refreshAround();
    } catch {
      // Nobody asked for this look: what is on screen stays, and the next look may do.
    }
  }, [asks, during, load, put, shown, refreshAround]);

  /** Looks at the rows still being read, and says whether one of them is done. */
  const lookAt = useCallback(
    async (ids: string[]) => {
      const list = shown();
      if (!list) return;
      if (ids.length > LOOK_AT_EACH) return look();
      const answers = await Promise.allSettled(ids.map((id) => api.getItem(id)));
      const held = shown();
      if (!held) return;
      const change: Changed = { items: [], gone: [] };
      for (const [i, answer] of answers.entries()) {
        const id = ids[i] as string;
        const row = held.items.find((item) => item.id === id);
        // Gone from the list, or changed by the member, since it was asked for.
        if (!row) continue;
        if (answer.status === "fulfilled") {
          if (answer.value.updatedAt >= row.updatedAt) change.items?.push(answer.value);
        } else if (failureKind((answer.reason as Error).message) === "gone") change.gone?.push(id);
      }
      const next = settle(held, change);
      if (next && !same(held.items, next.items)) put(next);
      const done = change.gone?.length || change.items?.some((item) => !inProcess(item));
      if (done) await refreshAround().catch(() => {});
    },
    [api, look, put, shown, refreshAround],
  );

  // A list of its own for each view and filter. The one before stays on screen until it is here.
  const start = useRef(rows);
  start.current = rows;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again for another listing only.
  useEffect(() => {
    setFailure(null);
    void load(start.current);
    return () => {
      latest.current++;
    };
  }, [load, listing.key]);

  useEffect(() => {
    const onChanged = (event: Event) => {
      const change = changedBy(event);
      if (!change) return reload();
      if (reading.current) changes.current.push(change);
      const list = shown();
      // Its list is on its way, and takes the change as it comes.
      if (!list) return reading.current ? undefined : reload();
      const next = settle(list, change);
      // Every row shown was moved and there are more: the shelf is not empty, so it is read.
      if (!next || (!next.items.length && next.next)) return reload();
      put(next);
      void refreshAround().catch(() => {});
    };
    const onLook = () => void look();
    // A list that could not be read for want of a network is read once there is one.
    const onOnline = () => {
      if (failed.current) reload();
    };
    window.addEventListener(CHANGED, onChanged);
    // A link saved from the Add dialog, or dropped on the page, shows up here at once.
    window.addEventListener("library:saved", onLook);
    window.addEventListener(SEEN_AGAIN, onLook);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener(CHANGED, onChanged);
      window.removeEventListener("library:saved", onLook);
      window.removeEventListener(SEEN_AGAIN, onLook);
      window.removeEventListener("online", onOnline);
    };
  }, [look, put, reload, refreshAround, shown]);

  const waiting = (held?.items ?? [])
    .filter(inProcess)
    .map((item) => item.id)
    .join(" ");
  useEffect(() => {
    if (!waiting) return;
    const ids = waiting.split(" ");
    const since = Date.now();
    let wait = POLL_MS;
    let stop = () => {};
    let over = false;
    let looking = false;
    // Only while the window is seen, and once as its member comes back to it (#858).
    const arm = () => {
      stop = whileVisible(() => void tick(), wait);
    };
    const tick = async () => {
      if (looking) return;
      looking = true;
      await lookAt(ids);
      looking = false;
      if (over || Date.now() - since < POLL_EAGER_MS || wait === POLL_SLOWEST_MS) return;
      wait = Math.min(wait * 2, POLL_SLOWEST_MS);
      stop();
      arm();
    };
    arm();
    return () => {
      over = true;
      stop();
    };
  }, [waiting, lookAt]);

  return { held, counts, upNext, failure, adding, more: () => void more(), reload };
}
