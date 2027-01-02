import { heard } from "@library/i18n";
import {
  type Collection,
  type Item,
  type ItemType,
  type Me,
  type Shelf,
  type ShelfCounts,
  STARTED_FRACTION,
  type UpNextEntry,
} from "@library/schema";
import { type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Api } from "./api";
import { DropZone } from "./DropZone";
import { askToAdd } from "./events";
import { ActionRow, type ItemActions, useItemActions } from "./ItemActions";
import { rowTitle } from "./ItemRow";
import { forPage, isEscape } from "./keys";
import { Empty, Failure, Loading, PageHeader } from "./Layout";
import { ListOptions } from "./ListOptions";
import { type Listing, leftToShow, PAGE_SIZE, useLibraryList } from "./library-list";
import { keepOrder, orderOf } from "./list-order";
import { number } from "./numbers";
import { entryKey, leftTheLibrary } from "./place";
import { rowsOf, rowTarget, useRowFocus } from "./row-focus";
import { SelectionBar, useSelection } from "./Selection";
import { Welcome } from "./Setup";
import { usePageTitle } from "./title";
import { NO_HOVER, useMedia } from "./use-media";

export const STATUS_LABEL: Record<Item["status"], string> = {
  queued: "Saving…",
  extracting: "Extracting…",
  ready: "Ready",
  failed: "Failed",
};

export const TYPE_LABEL: Record<Item["type"], string> = {
  article: "Article",
  video: "Video",
  audio: "Audio",
  tweet: "Thread",
  pdf: "PDF",
  epub: "EPUB",
  repo: "Repository",
  tool: "Tool",
};

/**
 * What an item is, by its shelf (decision 1183): the section Reading holds what is unread, so an
 * item there says so. The stored names are older: `done` is Read and `stacks` is the Archive.
 */
export const SHELF_LABEL: Record<Shelf, string> = {
  reading: "Unread",
  reference: "Reference",
  done: "Read",
  stacks: "Archive",
};

/** The Library's views: one for each shelf, and All. */
export type LibraryView = Shelf | "all";
/**
 * `emptyTouch` is the empty shelf's line on a device that cannot do what `empty` names: no file
 * is dropped on a phone, and no browser extension installed on one (decision 911).
 */
const VIEWS: { view: LibraryView; label: string; empty: string; emptyTouch?: string }[] = [
  {
    view: "reading",
    label: "Unread",
    empty:
      "Nothing to read. What you mean to read, watch or listen to lands here: add a link or a file, drop one on this page, or save from the browser extension.",
    emptyTouch: "Nothing to read. What you mean to read, watch or listen to lands here.",
  },
  {
    view: "reference",
    label: "Reference",
    empty: "No reference items. Repos, tools and pages you use rather than read go here.",
  },
  {
    view: "done",
    label: "Read",
    empty: "Nothing read yet. What you mark as read is kept here.",
  },
  {
    view: "stacks",
    label: "Archive",
    empty:
      "Nothing in the Archive. What you archive, or leave untouched for 30 days, is kept here and stays searchable.",
  },
  {
    view: "all",
    label: "All",
    empty: "Nothing saved yet. Add a link or a file, or drop one here.",
    emptyTouch: "Nothing saved yet.",
  },
];

/** What an empty shelf says, in the words of the device it is read on. */
function emptyLine(view: LibraryView, touch: boolean): string | undefined {
  const shelf = VIEWS.find((v) => v.view === view);
  return (touch ? shelf?.emptyTouch : undefined) ?? shelf?.empty;
}

/** The view a Library address asks for: `?shelf=` names it, Reading by default. */
export function viewFrom(search: string): LibraryView {
  const shelf = new URLSearchParams(search).get("shelf");
  return VIEWS.some((v) => v.view === shelf) ? (shelf as LibraryView) : "reading";
}

/** Reference is a section of its own (decision 850); the other views are tabs of Reading. */
export const viewHref = (view: LibraryView) =>
  view === "reading" ? "/" : view === "reference" ? "/reference" : `/?shelf=${view}`;

/** The All view's filters (issue #91): one shelf, Read included, and one type. */
export interface AllFilter {
  shelf?: Shelf;
  type?: ItemType;
  collection?: string;
}

/** The All view's filters an address asks for: `?shelf=all&in=done&type=repo`. */
export function filterFrom(search: string): AllFilter {
  const params = new URLSearchParams(search);
  const shelf = params.get("in");
  const type = params.get("type");
  const collection = params.get("collection");
  return {
    ...(shelf && Object.hasOwn(SHELF_LABEL, shelf) ? { shelf: shelf as Shelf } : {}),
    ...(type && Object.hasOwn(TYPE_LABEL, type) ? { type: type as ItemType } : {}),
    ...(collection ? { collection } : {}),
  };
}

function filterHref(filter: AllFilter): string {
  const params = new URLSearchParams({ shelf: "all" });
  if (filter.shelf) params.set("in", filter.shelf);
  if (filter.type) params.set("type", filter.type);
  if (filter.collection) params.set("collection", filter.collection);
  return `/?${params}`;
}

/** The Library view the owner was last in (with the All filters), for an item's Back button. */
const PLACE_KEY = "library:place";

/** Where an item's Back button goes: the Library view the owner came from, Reading by default. */
export function libraryPlace(): string {
  try {
    return window.sessionStorage.getItem(PLACE_KEY) ?? "/";
  } catch {
    return "/";
  }
}

function keepPlace(href: string) {
  try {
    window.sessionStorage.setItem(PLACE_KEY, href);
  } catch {}
}

/** The All view's last filters, kept for this tab so the All tab returns to them. */
const FILTER_KEY = "library:all-filter";

function savedFilterHref(): string {
  try {
    return window.sessionStorage.getItem(FILTER_KEY) ?? viewHref("all");
  } catch {
    return viewHref("all");
  }
}

function keepFilter(filter: AllFilter) {
  const href = filterHref(filter);
  // The entry stays the router's: its key is where the page was scrolled to (#870).
  window.history.replaceState(window.history.state, "", href);
  try {
    window.sessionStorage.setItem(FILTER_KEY, href);
  } catch {}
  keepPlace(href);
}

/** The filter without one key, so optional keys stay absent rather than undefined. */
function without(filter: AllFilter, key: keyof AllFilter): AllFilter {
  const { [key]: _gone, ...rest } = filter;
  return rest;
}

const SHELF_ORDER: Shelf[] = ["reading", "reference", "stacks", "done"];

/**
 * Above the All view: one row of selects for the shelf, the type and the Collection (acceptance
 * round 1: the rows of chips were too much). The choice is kept in the address and for the All tab.
 */
function AllFilters({
  filter,
  collections,
  onChange,
}: {
  filter: AllFilter;
  collections: Collection[];
  onChange: (f: AllFilter) => void;
}) {
  const choose = (next: AllFilter) => {
    keepFilter(next);
    onChange(next);
  };
  return (
    <div className="filters all-filters">
      <select
        aria-label="Shelf"
        value={filter.shelf ?? ""}
        onChange={(e) =>
          choose(
            e.target.value
              ? { ...filter, shelf: e.target.value as Shelf }
              : without(filter, "shelf"),
          )
        }
      >
        <option value="">Any shelf</option>
        {SHELF_ORDER.map((shelf) => (
          <option key={shelf} value={shelf}>
            {SHELF_LABEL[shelf]}
          </option>
        ))}
      </select>
      <select
        aria-label="Type"
        value={filter.type ?? ""}
        onChange={(e) =>
          choose(
            e.target.value
              ? { ...filter, type: e.target.value as ItemType }
              : without(filter, "type"),
          )
        }
      >
        <option value="">Any type</option>
        {(Object.keys(TYPE_LABEL) as ItemType[]).map((type) => (
          <option key={type} value={type}>
            {TYPE_LABEL[type]}
          </option>
        ))}
      </select>
      {collections.length ? (
        <select
          aria-label="Collection"
          value={filter.collection ?? ""}
          onChange={(e) =>
            choose(
              e.target.value
                ? { ...filter, collection: e.target.value }
                : without(filter, "collection"),
            )
          }
        >
          <option value="">Any Collection</option>
          {collections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}

/** The move each row and the reader offer, by the shelf an item is on. */
export function movesFor(shelf: Shelf): { to: Shelf; label: string }[] {
  switch (shelf) {
    case "reading":
      return [
        { to: "done", label: "Mark as read" },
        { to: "stacks", label: "Archive" },
        { to: "reference", label: "Keep as reference" },
      ];
    case "reference":
      return [
        { to: "reading", label: "Move to Reading" },
        { to: "stacks", label: "Archive" },
      ];
    case "stacks":
      return [{ to: "reading", label: "Move to Reading" }];
    case "done":
      return [{ to: "reading", label: "Mark as unread" }];
  }
}

const MOVED: Record<Shelf, string> = {
  done: "Marked “%” as read.",
  stacks: "Archived “%”.",
  reference: "Kept “%” as reference.",
  reading: "Moved “%” to Reading.",
};

/**
 * What a notice says after a move. It names the item: the notice is still there on the next
 * page, where nothing else says which item it was (decision 827). `item` is as it was before.
 */
export function movedNotice(to: Shelf, item: Pick<Item, "title" | "url" | "shelf">): string {
  const said = to === "reading" && item.shelf === "done" ? "Marked “%” as unread." : MOVED[to];
  return said.replace("%", () => item.title ?? item.url);
}

/**
 * How far through an item a list says the owner is, from 0 to 1, or null where a bar would say
 * nothing (decision 820): Reference is looked up, not read through; Read says it already; and
 * under a tenth the item is not started. Once the end was reached the answer is the end, wherever
 * the owner scrolled back to since, so the bar and "Finished?" agree.
 */
export function shownProgress(item: Item): number | null {
  if (item.status !== "ready" || item.shelf === "reference" || item.shelf === "done") return null;
  if (item.progress === "finished") return 1;
  return item.readingFraction >= STARTED_FRACTION ? item.readingFraction : null;
}

/**
 * A thin bar of how far the owner is through an item; "Finished?" once at the end, which is the
 * button that answers it where the list can mark the item as read (#879).
 */
export function ProgressBar({ item, onFinish }: { item: Item; onFinish?: () => void }) {
  const shown = shownProgress(item);
  if (shown === null) return null;
  const percent = Math.round(shown * 100);
  return (
    <span className="progress">
      <span
        className="progress-bar"
        role="progressbar"
        aria-label={`${percent}% through`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span style={{ width: `${percent}%` }} />
      </span>
      {item.progress !== "finished" ? null : onFinish ? (
        <button
          type="button"
          className="finished"
          aria-label={`Finished? Mark as read: ${rowTitle(item)}`}
          onClick={onFinish}
        >
          Finished?
        </button>
      ) : (
        <span className="finished">Finished?</span>
      )}
    </span>
  );
}

/** Up next: the Librarian's five from the Reading shelf, a quiet rail with the first one marked. */
function UpNextBlock({
  entries,
  actions,
  measure,
}: {
  entries: UpNextEntry[];
  actions: ItemActions;
  measure?: Ref<HTMLElement>;
}) {
  if (!entries.length) return null;
  return (
    <section className="up-next split-side" aria-label="Up next" ref={measure}>
      <h2>Up next</h2>
      <ol className="up-next-list">
        {entries.map(({ item, reason, rank }) => (
          <li key={item.id} className={rank === 1 ? "card focal" : undefined}>
            <span className="rank">{rank}</span>
            <div className="grow item-row">
              <a className="item-title" href={`/items/${encodeURIComponent(item.id)}`}>
                {item.title ?? item.url}
              </a>
              <small className="meta">{heard(reason)}</small>
              <ProgressBar item={item} onFinish={() => void actions.move([item], "done")} />
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * What the Library showed last, of its shape only, for the next time it is drawn (#382, decision
 * 832): the counts on its tabs, and the room Up next took. It is kept in this page's memory, by
 * the API it was read through and the member it was read for, so it is gone with the tab and is
 * never shown to another member (decision 760). No title and no item is kept: while the list is
 * read again, its place holds bars, never something that may no longer be there.
 */
interface Kept {
  user: string | null;
  counts: ShelfCounts | null;
  /** Up next as it was drawn: how many it named, and its height at a window of that width. */
  upNext: { entries: number; height: number; width: number } | null;
  /**
   * The lists that were left, by their entry in the history (#870): how many rows each had, and
   * the height they took, so that going back finds the page as long as it was.
   */
  places: Map<string, { key: string; rows: number; height: number; width: number }>;
}

const kept = new WeakMap<Api, Kept>();

function keptFor(api: Api, user: string | null): Kept {
  const found = kept.get(api);
  if (found?.user === user) return found;
  const fresh: Kept = { user, counts: null, upNext: null, places: new Map() };
  kept.set(api, fresh);
  return fresh;
}

/**
 * Up next's place while the Library is read again: as many bars as it named last time, at the
 * height it had, so the list under it (on one column) starts where it will start. Nothing is
 * drawn the first time, when a place kept for nothing would be the thing that jumps.
 */
function UpNextPlace({ was }: { was: NonNullable<Kept["upNext"]> }) {
  const same = typeof window !== "undefined" && window.innerWidth === was.width;
  return (
    <section
      className="up-next split-side"
      aria-hidden="true"
      style={same ? { minHeight: was.height } : undefined}
    >
      <h2>Up next</h2>
      <ol className="up-next-list">
        {Array.from({ length: was.entries }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity.
          <li key={i} className="skeleton-row">
            <span className="skeleton-line" />
            <span className="skeleton-line short" />
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The address's host, for items saved without a site name. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * A page's address as a title, for a save that failed before the page gave its own: the host and
 * the path, without the scheme, `www.`, the query or a closing slash.
 */
export function addressTitle(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    return decodeURI(`${hostname.replace(/^www\./, "")}${pathname.replace(/\/$/, "")}`);
  } catch {
    return url;
  }
}

/**
 * The Library's two sections (decision 850): Reading, the signed-in home page, with a tab per view
 * (Unread, Read, Archive, All) and Up next beside Unread; and Reference, one list of its own.
 * Newest save first, or oldest, which each view keeps for itself (#877). Rows are quiet (decision 300): title, source,
 * age and progress, with the primary move on hover or focus and the rest under More. `j` and `k`
 * move along the rows, `e` marks the focused row as read and `a` archives it. `x` chooses it, and
 * more rows after it, for one move of them all (#872).
 */
export function Library({
  api,
  me,
  view = viewFrom(typeof window === "undefined" ? "" : window.location.search),
  initialFilter = filterFrom(typeof window === "undefined" ? "" : window.location.search),
}: {
  api: Api;
  me?: Me;
  view?: LibraryView;
  initialFilter?: AllFilter;
}) {
  const [filter, setFilter] = useState<AllFilter>(view === "all" ? initialFilter : {});
  const touch = useMedia(NO_HOVER);
  // Reading and Reference are sections, named by the shell; a tab of Reading names its view.
  usePageTitle(
    view === "reading" || view === "reference" ? null : VIEWS.find((v) => v.view === view)?.label,
  );
  // The Library stays on screen from one view to another (the same route), so a new view or new
  // filters in the address replace the ones shown (#273). Set while rendering, so nothing is kept or loaded for the view that is going.
  const asked = view === "all" ? `all ${filterHref(initialFilter)}` : view;
  const [shownFor, setShownFor] = useState(asked);
  if (shownFor !== asked) {
    setShownFor(asked);
    setFilter(view === "all" ? initialFilter : {});
  }
  // An item's Back button returns here, to this view and its filters.
  useEffect(() => keepPlace(view === "all" ? filterHref(filter) : viewHref(view)), [view, filter]);
  // null until loaded; [] when there are none or they could not be loaded.
  const [collections, setCollections] = useState<Collection[] | null>(null);
  useEffect(() => {
    if (view !== "all") return;
    api.listCollections().then(
      (list) => setCollections(list.collections),
      () => setCollections([]),
    );
  }, [api, view]);
  // A Collection from the address or the saved filter that no longer exists, or that cannot be
  // checked because the Collections failed to load, is dropped, so the filters never hide it.
  useEffect(() => {
    if (!collections || !filter.collection) return;
    if (collections.some((c) => c.id === filter.collection)) return;
    const next = without(filter, "collection");
    keepFilter(next);
    setFilter(next);
  }, [collections, filter]);
  const [, setOrders] = useState(0);
  const order = orderOf(view);
  const listing: Listing = {
    key: `${view === "all" ? `all ${filterHref(filter)}` : view} ${order}`,
    view,
    filter,
    order,
  };
  const turn = () => {
    keepOrder(view, order === "oldest" ? "newest" : "oldest");
    setOrders((n) => n + 1);
  };
  // The tabs keep the counts they showed last while the list is read again, and when it cannot be.
  const last = keptFor(api, me?.id ?? null);
  // The list as it was when this entry of the history was left: as many rows are read at once, and
  // the room they took is held until they are here, for the router to scroll back into (#870).
  const entry = entryKey();
  const left = entry === null ? undefined : last.places.get(entry);
  const place = left?.key === listing.key ? left : undefined;
  const list = useLibraryList({ api, listing, rows: place?.rows ?? 0, counts: last.counts });
  const { held, counts, upNext } = list;
  // The list of the view before stays on screen until this one's is here; not when going back,
  // which has to find its own room, nor when this one's could not be read.
  const here = held?.key === listing.key;
  const items = held && (here || !(place || list.failure)) ? held.items : null;
  const answered = held?.view ?? null;
  if (counts) last.counts = counts;
  const rows = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (entry === null || !here || !held) return;
    last.places.set(entry, {
      key: held.key,
      rows: held.items.length,
      height: rows.current?.getBoundingClientRect().height ?? 0,
      width: window.innerWidth,
    });
  }, [entry, here, held, last]);
  useEffect(() => leftTheLibrary, []);

  const actions = useItemActions(api);
  const selection = useSelection(items ?? [], listing.key, actions);
  useRowFocus(rows);

  // The room Up next takes is kept for its place the next time (#382): measured when it is drawn,
  // and again whenever its size changes after that, because it settles later than it is drawn
  // (its fonts arrive, the window is resized). The room kept is the room it had when it was left.
  const upNextBlock = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (view !== "reading" || items === null || answered !== "reading") return;
    const block = upNextBlock.current;
    if (!block) {
      last.upNext = null;
      return;
    }
    const measure = () => {
      const height = block.getBoundingClientRect().height;
      // Nothing to keep of a block that is not laid out (a page being put away).
      if (height === 0 && last.upNext) return;
      last.upNext = { entries: upNext.length, height, width: window.innerWidth };
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(block);
    return () => observer.disconnect();
  }, [view, items, answered, upNext, last]);

  // Row shortcuts: j and k move along the rows; e (Mark as read) and a (Archive) act on the
  // focused one, or on the chosen ones; x chooses. The focused row is the one holding focus
  // anywhere inside it (title, button or menu).
  const lastRow = useRef(-1);
  // The key handler reads the latest draw through a ref: a key pressed after a render but before
  // an effect re-runs would otherwise see the items of the render before.
  const latest = useRef({ items, actions, selection });
  latest.current = { items, actions, selection };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { items, actions, selection } = latest.current;
      if (!forPage(event) || !rows.current || !items) return;
      if (isEscape(event) && selection.on) {
        event.preventDefault();
        selection.end();
        return;
      }
      if (!["j", "k", "e", "a", "x"].includes(event.key)) return;
      const shown = rowsOf(rows.current);
      const inside = shown.findIndex((row) => row.contains(document.activeElement));
      if (inside >= 0) lastRow.current = inside;
      if (event.key === "j" || event.key === "k") {
        const to =
          inside < 0
            ? Math.min(Math.max(lastRow.current, 0), shown.length - 1)
            : event.key === "j"
              ? Math.min(inside + 1, shown.length - 1)
              : Math.max(inside - 1, 0);
        rowTarget(shown[to])?.focus();
        lastRow.current = to;
        event.preventDefault();
        return;
      }
      const item = inside >= 0 ? items[inside] : undefined;
      if (event.key === "x") {
        if (!item) return;
        event.preventDefault();
        selection.toggle(item.id);
        return;
      }
      const to = event.key === "e" ? "done" : "stacks";
      if (selection.on) {
        if (!selection.moves.some((m) => m.to === to)) return;
        event.preventDefault();
        void selection.move(to);
      } else if (item && movesFor(item.shelf).some((m) => m.to === to)) {
        event.preventDefault();
        void actions.move([item], to);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /** The All view narrowed by a filter: what is empty then is the filter's answer, not the Library. */
  const filtered = view === "all" && Boolean(filter.shelf || filter.type || filter.collection);
  const remaining = held && here ? leftToShow(held, counts) : null;
  const options =
    items?.length === 0 || (list.failure && !items) ? null : (
      <ListOptions selection={selection} order={order} onTurn={turn} ready={items !== null} />
    );

  return (
    <DropZone api={api}>
      <section>
        <PageHeader title={view === "reference" ? "Reference" : "Reading"} tab>
          {view === "reference" ? options : null}
        </PageHeader>
        {view === "reference" ? null : (
          <div className="view-head">
            <nav className="view-tabs" aria-label="Reading views">
              {VIEWS.filter((v) => v.view !== "reference").map((v) => (
                <a
                  key={v.view}
                  href={v.view === "all" ? savedFilterHref() : viewHref(v.view)}
                  aria-current={v.view === view ? "page" : undefined}
                >
                  {v.label}
                  {counts ? <span className="count"> {counts[v.view]}</span> : null}
                </a>
              ))}
            </nav>
            {options}
          </div>
        )}
        {view === "all" ? (
          <AllFilters filter={filter} collections={collections ?? []} onChange={setFilter} />
        ) : null}
        {/* Always two columns, so the list keeps its place and width when Up next is not shown
            (acceptance round 1: switching to Reference made the list jump). */}
        <div className="split">
          <div>
            {list.failure && items === null ? (
              <Failure message={list.failure} onRetry={list.reload} />
            ) : items === null ? (
              <div
                style={
                  place && place.width === window.innerWidth
                    ? { minHeight: place.height }
                    : undefined
                }
              >
                <Loading rows={6} />
              </div>
            ) : items.length === 0 &&
              view === "reading" &&
              counts?.all === 0 &&
              counts.deleted === 0 ? (
              // Nothing saved at all, and nothing waiting in Deleted: a new member's first screen
              // (decision 848). A member who emptied their library gets the shelf's own line.
              <Welcome api={api} />
            ) : items.length === 0 ? (
              <Empty
                action={
                  view === "stacks" ? (
                    <a className="button" href="/deleted">
                      Open Deleted
                    </a>
                  ) : view === "reference" || view === "done" || filtered ? undefined : (
                    // The empty shelf says to add a link or a file, so it offers to (#382).
                    <button type="button" aria-haspopup="dialog" onClick={askToAdd}>
                      Add a link or a file
                    </button>
                  )
                }
              >
                {filtered ? "Nothing here matches these filters." : emptyLine(view, touch)}
              </Empty>
            ) : (
              <>
                {selection.on ? <SelectionBar selection={selection} /> : null}
                {order === "oldest" ? <p className="meta list-order">Oldest first</p> : null}
                <ul aria-label="Saved items" className="cards lib-rows" ref={rows}>
                  {items.map((item) => (
                    <ActionRow
                      key={item.id}
                      item={item}
                      actions={actions}
                      showShelf={view === "all"}
                      picking={selection.forRow(item.id)}
                    />
                  ))}
                </ul>
              </>
            )}
            {here && held.next ? (
              <button type="button" disabled={list.adding} onClick={list.more}>
                {list.adding
                  ? "Loading…"
                  : remaining === null
                    ? "Show more"
                    : `Show ${Math.min(remaining, PAGE_SIZE)} more (${number(remaining)} left)`}
              </button>
            ) : null}
            {view === "stacks" && items?.length ? (
              <p className="meta list-foot">
                Deleted items wait in <a href="/deleted">Deleted</a> until you empty it.
              </p>
            ) : null}
          </div>
          {view !== "reading" ? null : items !== null && answered === "reading" ? (
            <UpNextBlock entries={upNext} actions={actions} measure={upNextBlock} />
          ) : last.upNext && !list.failure ? (
            <UpNextPlace was={last.upNext} />
          ) : null}
        </div>
        {actions.dialog}
      </section>
    </DropZone>
  );
}
