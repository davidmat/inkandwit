/**
 * What is done with items from a list, and the row that offers it: one for the Library, a
 * Collection and a Topic (#878), so an item's moves are in its menu wherever it is listed. Each
 * says what it did in a notice with Undo, for one item or for several chosen ones (#872), and
 * tells the lists what changed so that none of them reads again (#869).
 */
import type { Item, Shelf } from "@library/schema";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Api } from "./api";
import { CHANGED, changedBy, libraryChanged } from "./events";
import { ItemCollections } from "./ItemCollections";
import { ItemRow, rowTitle } from "./ItemRow";
import { Dialog, Menu } from "./Layout";
import { movedNotice, movesFor } from "./Library";
import { closeNotice, notify } from "./notify";
import { useMedia } from "./use-media";

/** The width under which riso.css hides a row's main move (keep the two in step). */
export const NARROW = "(max-width: 800px)";

/** How many of the chosen items are sent at a time. */
const AT_ONCE = 6;

const named = (item: Item) => `“${rowTitle(item)}”`;
const itemsOf = (n: number) => (n === 1 ? "1 item" : `${n} items`);

const MOVED_ALL: Record<Shelf, (n: string) => string> = {
  done: (n) => `Marked ${n} as read.`,
  stacks: (n) => `Archived ${n}.`,
  reference: (n) => `Kept ${n} as reference.`,
  reading: (n) => `Moved ${n} to Reading.`,
};

/** Does one thing to each item, a few at a time, and says which it was done to. */
async function each<T>(items: Item[], action: (item: Item) => Promise<T>) {
  const done: { item: Item; answer: T }[] = [];
  const failed: { item: Item; message: string }[] = [];
  const queue = [...items];
  const work = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      try {
        done.push({ item, answer: await action(item) });
      } catch (e) {
        failed.push({ item, message: (e as Error).message });
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return { done, failed };
}

/** What did not work, in one sentence that names the items it is about. */
function whichStayed(failed: { item: Item; message: string }[], of: number): string {
  const [first] = failed;
  if (!first) return "";
  // One item asked for and refused: the reason is enough, the row is where the member looks.
  if (of === 1) return first.message;
  const names = failed.slice(0, 3).map(({ item }) => named(item));
  const more = failed.length - names.length;
  const list = more ? [...names, `${more} more`] : names;
  const said = list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list.at(-1)}` : list[0];
  return `${said} stayed as ${failed.length === 1 ? "it was" : "they were"}. ${first.message}`;
}

/** An Undo of several that did only part of it says so and can be pressed again for the rest. */
function undoing<T>(
  items: Item[],
  action: (item: Item) => Promise<T>,
  tell: (done: { item: Item; answer: T }[]) => void,
) {
  let left = items;
  return async () => {
    const { done, failed } = await each(left, action);
    if (done.length) tell(done);
    left = failed.map(({ item }) => item);
    if (failed.length) throw new Error(whichStayed(failed, items.length));
  };
}

export interface ItemActions {
  move: (items: Item[], to: Shelf) => Promise<void>;
  remove: (items: Item[]) => Promise<void>;
  /** Saving a failed item's address again starts its capture again (decision 466). */
  retry: (item: Item) => Promise<void>;
  /** Opens the item's Collections (issue #105). */
  collect: (item: Item) => void;
  /** The dialog `collect` opens; the page draws it once. */
  dialog: ReactNode;
}

export function useItemActions(api: Api): ItemActions {
  const [collecting, setCollecting] = useState<Item | null>(null);
  // A failure is said in the notices' place, in sight wherever the list is scrolled to (#874).
  const failure = useRef<number | null>(null);
  const actions = useMemo(() => {
    const say = (text: string) => {
      if (failure.current !== null) closeNotice(failure.current);
      failure.current = text ? notify({ name: "list-failed", text, stays: true }) : null;
    };
    return {
      async move(items: Item[], to: Shelf) {
        say("");
        const { done, failed } = await each(items, async (item) => ({
          ...item,
          // Without a network the answer may be the changed fields alone (`outbox-api.ts`).
          ...(await api.moveToShelf(item.id, to)),
        }));
        const [first] = done;
        if (first) {
          libraryChanged({ items: done.map(({ answer }) => answer) });
          notify({
            text:
              done.length === 1 ? movedNotice(to, first.item) : MOVED_ALL[to](itemsOf(done.length)),
            action: {
              label: "Undo",
              run: undoing(
                done.map(({ item }) => item),
                async (item) => ({ ...item, ...(await api.moveToShelf(item.id, item.shelf)) }),
                (back) => libraryChanged({ items: back.map(({ answer }) => answer) }),
              ),
            },
          });
        }
        say(whichStayed(failed, items.length));
      },
      async remove(items: Item[]) {
        say("");
        const { done, failed } = await each(items, (item) => api.deleteItem(item.id));
        const [first] = done;
        if (first) {
          libraryChanged({ gone: done.map(({ item }) => item.id) });
          notify({
            text:
              done.length === 1
                ? `Deleted ${named(first.item)}.`
                : `Deleted ${itemsOf(done.length)}.`,
            action: {
              label: "Undo",
              run: undoing(
                done.map(({ item }) => item),
                (item) => api.restoreItem(item.id),
                (back) => libraryChanged({ items: back.map(({ answer }) => answer) }),
              ),
            },
          });
        }
        say(whichStayed(failed, items.length));
      },
      async retry(item: Item) {
        say("");
        try {
          const { status } = await api.save(item.url);
          libraryChanged({ items: [{ ...item, status, error: null }] });
        } catch (e) {
          say((e as Error).message);
        }
      },
      collect: setCollecting,
    };
  }, [api]);
  return {
    ...actions,
    dialog: collecting ? (
      <Dialog title="Add to Collection" onClose={() => setCollecting(null)}>
        <p className="meta">{rowTitle(collecting)}</p>
        <ItemCollections
          api={api}
          itemId={collecting.id}
          className=""
          legendClass="visually-hidden"
        />
      </Dialog>
    ) : null,
  };
}

/**
 * A page's own items (a Collection's, a Topic's) with what was done to them since they were read:
 * a move, a delete and its Undo are drawn at once. Newly read items start again from themselves.
 */
export function useSettled(items: Item[]): Item[] {
  const [since, setSince] = useState<{ of: Item[]; now: Map<string, Item | null> }>({
    of: items,
    now: new Map(),
  });
  useEffect(() => {
    const onChanged = (event: Event) => {
      const change = changedBy(event);
      if (!change) return;
      setSince((was) => {
        const now = new Map(was.of === items ? was.now : []);
        for (const item of change.items ?? []) now.set(item.id, item);
        for (const id of change.gone ?? []) now.set(id, null);
        return { of: items, now };
      });
    };
    window.addEventListener(CHANGED, onChanged);
    return () => window.removeEventListener(CHANGED, onChanged);
  }, [items]);
  return useMemo(
    () =>
      since.of !== items || since.now.size === 0
        ? items
        : items.flatMap((item) => {
            const now = since.now.get(item.id);
            return now === null ? [] : [now ?? item];
          }),
    [items, since],
  );
}

/** A row's place among rows that are being chosen. */
export interface Picking {
  picked: boolean;
  /** `run` chooses every row from the last one pressed to this one (Shift). */
  onPick: (run: boolean) => void;
}

/**
 * One quiet row: the item as every list draws it (`ItemRow`), the primary move, then More. A save
 * that failed offers Retry, which is the row's one button (#378). `extra` is what only this list
 * can do with it. While rows are chosen, the row is a box to tick, named by its item.
 */
export function ActionRow({
  item,
  actions,
  showShelf = true,
  extra,
  picking,
}: {
  item: Item;
  actions: ItemActions;
  showShelf?: boolean;
  extra?: ReactNode;
  picking?: Picking | undefined;
}) {
  const failed = item.status === "failed";
  const upload = item.url.startsWith("upload:");
  const title = rowTitle(item);
  const [primary, ...rest] = movesFor(item.shelf);
  // On a phone the row's main move lives in its menu.
  const narrow = useMedia(NARROW);
  const shift = useRef(false);
  const move = (to: Shelf) => void actions.move([item], to);
  if (picking)
    return (
      <li className="card-row lib-row picking" data-row={item.id}>
        <label
          className="pick"
          // The press is the label's, and the box's own follows it without the key in some browsers.
          onClickCapture={(event) => {
            shift.current ||= event.shiftKey;
          }}
        >
          <input
            type="checkbox"
            aria-label={`Select: ${title}`}
            checked={picking.picked}
            onChange={() => {
              picking.onPick(shift.current);
              shift.current = false;
            }}
          />
          <ItemRow item={item} link={false} showShelf={showShelf} />
        </label>
      </li>
    );
  return (
    <li className="card-row lib-row" data-row={item.id}>
      <div className="grow">
        <ItemRow item={item} showShelf={showShelf} onFinish={() => move("done")} />
      </div>
      <div className="row-actions">
        {failed && !upload ? (
          // Retry saves the address again, and an uploaded file has none.
          <button
            type="button"
            className="small"
            aria-label={`Retry: ${title}`}
            onClick={() => void actions.retry(item)}
          >
            Retry
          </button>
        ) : primary && !failed ? (
          <button
            type="button"
            className="small row-primary"
            aria-label={`${primary.label}: ${title}`}
            onClick={() => move(primary.to)}
          >
            {primary.label}
          </button>
        ) : null}
        <Menu label={`More for ${title}`}>
          {/* Phones hide the row's button (riso.css), and a failed row's button is Retry, so
              the main move leads the menu there. */}
          {(narrow || failed) && primary ? (
            <button type="button" onClick={() => move(primary.to)}>
              {primary.label}
            </button>
          ) : null}
          {rest.map((m) => (
            <button
              key={m.to}
              type="button"
              aria-label={`${m.label}: ${title}`}
              onClick={() => move(m.to)}
            >
              {m.label}
            </button>
          ))}
          <button
            type="button"
            aria-label={`Add to Collection: ${title}`}
            onClick={() => actions.collect(item)}
          >
            Add to Collection…
          </button>
          {extra}
          {upload ? null : (
            <a href={item.url} rel="noopener noreferrer" target="_blank">
              Open original
            </a>
          )}
          <hr />
          <button
            type="button"
            className="danger"
            aria-label={`Delete ${title}`}
            onClick={() => void actions.remove([item])}
          >
            Delete
          </button>
        </Menu>
      </div>
    </li>
  );
}
