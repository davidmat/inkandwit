import type { Item } from "@library/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAction } from "./action";
import type { Api } from "./api";
import { CHANGED, changedBy, libraryChanged } from "./events";
import { NOT_DONE } from "./failures";
import { ItemRow, rowTitle } from "./ItemRow";
import { Empty, Failure, Loading, PageHeader } from "./Layout";
import { PAGE_SIZE } from "./library-list";
import { notify } from "./notify";
import { number } from "./numbers";
import { useRowFocus } from "./row-focus";

/** Where a restored item is again. */
const BACK_TO: Record<Item["shelf"], string> = {
  reading: "to Reading",
  reference: "to Reference",
  done: "as read",
  stacks: "to the Archive",
};

const itemsOf = (n: number) => (n === 1 ? "1 item" : `${number(n)} items`);

/**
 * Deleted items (decision 197): restore one, or delete it permanently, which also removes its
 * stored copy. Permanent deletion asks once more before it happens. The list is read a page at a
 * time, and the page says how many wait in all (#875).
 */
export function DeletedPage({ api }: { api: Api }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  /** How many are still to go while Deleted is being emptied. */
  const [left, setLeft] = useState<number | null>(null);
  const { run, busy } = useAction({ name: "list-failed" });
  const list = useRef<HTMLUListElement>(null);
  useRowFocus(list);

  const latest = useRef(0);
  const load = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const [page, counts] = await Promise.all([
        api.listItems({ view: "deleted", limit: PAGE_SIZE }),
        api.shelves(),
      ]);
      if (turn !== latest.current) return;
      setItems(page.items);
      setNext(page.next);
      setTotal(counts.deleted);
      setUnread(null);
    } catch (e) {
      if (turn === latest.current) setUnread((e as Error).message);
    }
  }, [api]);
  const shown = useRef(items);
  shown.current = items;
  /** Takes rows away, and off the number in the title. */
  const drop = useCallback((ids: string[]) => {
    const gone = new Set(ids);
    const here = shown.current?.filter((item) => gone.has(item.id)).length ?? 0;
    setItems((rows) => rows?.filter((item) => !gone.has(item.id)) ?? null);
    setTotal((n) => (n === null ? n : Math.max(0, n - here)));
  }, []);
  useEffect(() => {
    void load();
    const onChanged = (event: Event) => {
      const change = changedBy(event);
      const known = (id: string) => shown.current?.some((item) => item.id === id);
      // Restored, or deleted for good, from here or from a notice; anything else is newly here.
      const ids = [...(change?.items ?? []).map((item) => item.id), ...(change?.gone ?? [])];
      if (change && ids.every(known)) drop(ids);
      else void load();
    };
    window.addEventListener(CHANGED, onChanged);
    return () => window.removeEventListener(CHANGED, onChanged);
  }, [load, drop]);

  const more = () =>
    run(async () => {
      if (!next || busy) return;
      const page = await api.listItems({ view: "deleted", limit: PAGE_SIZE, before: next });
      const here = new Set(shown.current?.map((item) => item.id));
      setItems((rows) => [...(rows ?? []), ...page.items.filter((item) => !here.has(item.id))]);
      setNext(page.next);
    });

  const restore = (item: Item) =>
    run(async () => {
      const back = await api.restoreItem(item.id);
      notify({
        text: `Restored “${rowTitle(back)}” ${BACK_TO[back.shelf]}.`,
        link: { label: "Open it", href: `/items/${encodeURIComponent(back.id)}` },
      });
      // Shelf counts and the sidebar read the library again (#275).
      libraryChanged({ items: [back] });
    });

  const purge = (item: Item) =>
    run(async () => {
      await api.deleteItemPermanently(item.id);
      setConfirming(null);
      libraryChanged({ gone: [item.id] });
    });

  /**
   * Empties Deleted, as it was when it was asked for: what is deleted elsewhere meanwhile stays.
   * Each request does as much as it has time for, so a tab that is closed has lost only time.
   */
  const empty = () =>
    run(async () => {
      setConfirming(null);
      const upTo = shown.current?.[0]?.deletedAt ?? Date.now();
      try {
        // The page's own number may be an old one, so only the API's answers are compared.
        let before = Number.POSITIVE_INFINITY;
        setLeft(total);
        for (;;) {
          const now = await api.emptyDeleted(upTo);
          if (now === 0) break;
          // None went: trying on would never end.
          if (now >= before) throw new Error(NOT_DONE);
          before = now;
          setLeft(now);
        }
      } finally {
        setLeft(null);
        // Also when it stopped half-way: those before it are gone (#275).
        libraryChanged();
      }
    });

  // Every row shown left and there are more: Deleted is not empty, so it is read.
  const short = items?.length === 0 && next !== null;
  useEffect(() => {
    if (short) void load();
  }, [short, load]);

  const waiting = Math.max(total ?? 0, items?.length ?? 0);
  return (
    <div>
      <PageHeader
        title="Deleted"
        // Said as it goes down, without the role of a status: the notices say what was done.
        lede={
          <span aria-live="polite">
            {left !== null
              ? `Deleting for good. ${itemsOf(left)} left.`
              : items?.length
                ? itemsOf(waiting)
                : null}
          </span>
        }
      >
        {items && items.length > 1 && left === null ? (
          confirming === "all" ? (
            <>
              <span>Delete all {number(waiting)} permanently?</span>
              <button type="button" className="danger" onClick={() => void empty()}>
                Yes, delete all
              </button>
              <button type="button" onClick={() => setConfirming(null)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirming("all")}>
              Empty Deleted
            </button>
          )
        ) : null}
      </PageHeader>
      {items === null ? (
        unread ? (
          <Failure message={unread} onRetry={() => void load()} />
        ) : (
          <Loading rows={3} />
        )
      ) : null}
      {items?.length === 0 && !short ? (
        <Empty>
          Nothing deleted. Deleted items are out of the library, out of search and out of the
          Librarian's reach until you restore them or delete them permanently.
        </Empty>
      ) : null}
      {items?.length ? (
        <ul aria-label="Deleted items" className="cards" ref={list}>
          {items.map((item) => (
            <li key={item.id} className="card-row wide-actions" data-row={item.id}>
              <div className="grow">
                <ItemRow item={item} link={false} progress={false} />
              </div>
              <div className="row-actions">
                <button type="button" className="small" onClick={() => void restore(item)}>
                  Restore
                </button>
                {confirming === item.id ? (
                  <>
                    <button type="button" className="small danger" onClick={() => void purge(item)}>
                      Yes, delete permanently
                    </button>
                    <button type="button" className="small" onClick={() => setConfirming(null)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button type="button" className="small" onClick={() => setConfirming(item.id)}>
                    Delete permanently
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {items && next && left === null ? (
        <button type="button" disabled={busy} onClick={() => void more()}>
          {waiting > items.length
            ? `Show ${Math.min(PAGE_SIZE, waiting - items.length)} more (${number(waiting - items.length)} left)`
            : "Show more"}
        </button>
      ) : null}
    </div>
  );
}
