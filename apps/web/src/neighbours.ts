/**
 * The texts before and after this one, in the list it was opened from (#888). The list is the one
 * the Library reads, with the same words, so without a connection its kept copy answers. Nothing of
 * it is kept here (decision 832): it is read when the end of the text comes near, or when a key
 * asks.
 */
import { WORDS_A_MINUTE, wordsToRead } from "@library/reader";
import type { Item, ItemOrder } from "@library/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "./api";
import { filterFrom, libraryPlace, viewFrom } from "./Library";
import { cursorAfter, PAGE_SIZE, sorter } from "./library-list";
import { inOrderOf, orderOf } from "./list-order";

export interface Neighbours {
  next: Item | null;
  previous: Item | null;
}

type Query = Omit<NonNullable<Parameters<Api["listItems"]>[0]>, "limit" | "before">;

/** What the Library asks for at this address; null where items are looked up, not read through. */
export function listAt(place: string): Query | null {
  const { pathname, search } = new URL(place, "https://library.invalid");
  if (pathname !== "/") return null;
  const view = viewFrom(search);
  return {
    ...(view === "all" ? filterFrom(search) : { shelf: view }),
    ...inOrderOf(orderOf(view)),
  };
}

/** Whether `a` stands above `b` in a list of that order. */
const aboveIn = (order: ItemOrder) => {
  const compare = sorter(order);
  return (a: Item, b: Item) => compare(a, b) < 0;
};

/**
 * The ready items on either side of this one. Found by its place and not by its row, which is gone
 * from Unread once it is marked as read.
 */
export async function neighboursOf(api: Api, item: Item, query: Query): Promise<Neighbours> {
  const above = aboveIn(query.order ?? "newest");
  const { items, next } = await api.listItems({ limit: PAGE_SIZE, ...query });
  const ready = items.filter((other) => other.status === "ready" && other.id !== item.id);
  const last = items.at(-1);
  // Further down than the first page, what stands above it there is not its neighbour.
  const isHere = !next || (last !== undefined && !above(last, item));
  let after = ready.find((other) => above(item, other)) ?? null;
  if (!after && next) {
    const rest = await api.listItems({
      limit: 10,
      before: cursorAfter(item),
      ...query,
    });
    after = rest.items.find((other) => other.status === "ready") ?? null;
  }
  return {
    next: after,
    previous: isHere ? (ready.findLast((other) => above(other, item)) ?? null) : null,
  };
}

/** What is read, and not watched or listened to. */
const READ = ["article", "pdf", "epub"];

export function useNeighbours(api: Api, item: Item | null) {
  const query = useRef(listAt(libraryPlace()));
  const asked = useRef<{ id: string; answer: Promise<Neighbours | null> } | null>(null);
  const [shown, setShown] = useState<{ next: Item; length: string | null } | null>(null);
  const id = item?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another item has other neighbours
  useEffect(() => setShown(null), [id]);

  const ask = useCallback((): Promise<Neighbours | null> => {
    if (!item || !query.current) return Promise.resolve(null);
    if (asked.current?.id !== item.id) {
      const answer = neighboursOf(api, item, query.current).catch(() => {
        // Not answered (the device is offline): asked again the next time.
        asked.current = null;
        return null;
      });
      asked.current = { id: item.id, answer };
    }
    return asked.current.answer;
  }, [api, item]);

  /** Names the next text, and how long it is once its text was read ahead. */
  const show = useCallback(async () => {
    const of = item?.id;
    const next = (await ask())?.next;
    if (!next || asked.current?.id !== of) return;
    setShown((now) => (now?.next.id === next.id ? now : { next, length: null }));
    if (!READ.includes(next.type)) return;
    const content = await api.getContent(next.id).catch(() => null);
    const minutes = content ? Math.ceil(wordsToRead(content.blocks) / WORDS_A_MINUTE) : 0;
    if (minutes < 2) return;
    setShown((now) => (now?.next.id === next.id ? { next, length: `${minutes} min` } : now));
  }, [api, item, ask]);

  return { ask, show, shown };
}
