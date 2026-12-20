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
import { type Ref, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Api } from "./api";
import { DropZone } from "./DropZone";
import { askToAdd, CHANGED, libraryChanged } from "./events";
import { ItemCollections } from "./ItemCollections";
import { Dialog, Empty, Failure, Loading, Menu, PageHeader } from "./Layout";
import { notify } from "./notify";
import { Welcome } from "./Setup";
import { usePageTitle } from "./title";
import { useMedia } from "./use-media";
import { Time } from "./when";

const STATUS_LABEL: Record<Item["status"], string> = {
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

export const SHELF_LABEL: Record<Shelf, string> = {
  reading: "Reading",
  reference: "Reference",
  done: "Done",
  stacks: "Stacks",
};

/** The Library's views, as tabs: a shelf each except Done, and All, which includes Done. */
export type LibraryView = "reading" | "reference" | "stacks" | "all";
const VIEWS: { view: LibraryView; label: string; empty: string }[] = [
  {
    view: "reading",
    label: "Reading",
    empty:
      "Nothing to read. What you mean to read, watch or listen to lands here: add a link or a file, drop one on this page, or save from the browser extension.",
  },
  {
    view: "reference",
    label: "Reference",
    empty: "No reference items. Repos, tools and pages you use rather than read go here.",
  },
  {
    view: "stacks",
    label: "Stacks",
    empty:
      "Nothing in the Stacks. What you archive, or leave untouched for 30 days, is kept here and stays searchable.",
  },
  {
    view: "all",
    label: "All",
    empty: "Nothing saved yet. Add a link or a file, or drop one here.",
  },
];

/** The view a Library address asks for: `?shelf=` names it, Reading by default. */
export function viewFrom(search: string): LibraryView {
  const shelf = new URLSearchParams(search).get("shelf");
  return VIEWS.some((v) => v.view === shelf) ? (shelf as LibraryView) : "reading";
}

/** Reference is a section of its own (decision 850); the other views are tabs of Reading. */
export const viewHref = (view: LibraryView) =>
  view === "reading" ? "/" : view === "reference" ? "/reference" : `/?shelf=${view}`;

/** The All view's filters (issue #91): one shelf, Done included, and one type. */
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
  window.history.replaceState(null, "", href);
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

/** How often the list refreshes while any item is still being processed. */
export const POLL_MS = 2000;
/** Items fetched per page. */
export const PAGE_SIZE = 50;

/** The move each row and the reader offer, by the shelf an item is on. */
export function movesFor(shelf: Shelf): { to: Shelf; label: string }[] {
  switch (shelf) {
    case "reading":
      return [
        { to: "done", label: "Done" },
        { to: "stacks", label: "Archive" },
        { to: "reference", label: "Keep as reference" },
      ];
    case "reference":
      return [
        { to: "reading", label: "Move to Reading" },
        { to: "stacks", label: "Archive" },
      ];
    case "stacks":
    case "done":
      return [{ to: "reading", label: "Move to Reading" }];
  }
}

const MOVED: Record<Shelf, string> = {
  done: "Marked “%” Done.",
  stacks: "Archived “%” to the Stacks.",
  reference: "Kept “%” as reference.",
  reading: "Moved “%” to Reading.",
};

/**
 * What a notice says after a move. It names the item: the notice is still there on the next
 * page, where nothing else says which item it was (decision 827).
 */
export function movedNotice(to: Shelf, item: Pick<Item, "title" | "url">): string {
  return MOVED[to].replace("%", item.title ?? item.url);
}

/**
 * How far through an item a list says the owner is, from 0 to 1, or null where a bar would say
 * nothing (decision 820): Reference is looked up, not read through; Done says it already; and
 * under a tenth the item is not started. Once the end was reached the answer is the end, wherever
 * the owner scrolled back to since, so the bar and "Finished?" agree.
 */
export function shownProgress(item: Item): number | null {
  if (item.status !== "ready" || item.shelf === "reference" || item.shelf === "done") return null;
  if (item.progress === "finished") return 1;
  return item.readingFraction >= STARTED_FRACTION ? item.readingFraction : null;
}

/** A thin bar of how far the owner is through an item; "Finished?" once at the end. */
export function ProgressBar({ item }: { item: Item }) {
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
      {item.progress === "finished" ? <span className="finished">Finished?</span> : null}
    </span>
  );
}

/** Up next: the Librarian's five from the Reading shelf, a quiet rail with the first one marked. */
function UpNextBlock({ entries, measure }: { entries: UpNextEntry[]; measure?: Ref<HTMLElement> }) {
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
              <small className="meta">{reason}</small>
              <ProgressBar item={item} />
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
}

const kept = new WeakMap<Api, Kept>();

function keptFor(api: Api, user: string | null): Kept {
  const found = kept.get(api);
  if (found?.user === user) return found;
  const fresh: Kept = { user, counts: null, upNext: null };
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

/** The width under which riso.css hides a row's main move (keep the two in step). */
const NARROW = "(max-width: 800px)";

/** The address's host, for items saved without a site name. */
function hostOf(url: string): string {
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

/** The one move a row shows: Done on Reading, Move to Reading elsewhere. The rest are in More. */
export function primaryMove(shelf: Shelf) {
  return movesFor(shelf)[0];
}

/** True when a key press is meant for a field, not a shortcut. */
function typing(event: KeyboardEvent) {
  const target = event.target;
  return (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    (target instanceof Element &&
      !!target.closest("input, textarea, select, [contenteditable='true'], [role='dialog']"))
  );
}

/**
 * The Library's two sections (decision 850): Reading, the signed-in home page, with a tab per view
 * (Reading, Stacks, All) and Up next beside Reading; and Reference, one list of its own. Newest
 * save first. Rows are quiet (decision 300): title, source,
 * age and progress, with the primary move on hover or focus and the rest under More. `j` and `k`
 * move along the rows, `e` marks the focused row Done and `a` archives it.
 */
export function Library({
  api,
  me,
  view = viewFrom(typeof window === "undefined" ? "" : window.location.search),
  initialFilter = filterFrom(typeof window === "undefined" ? "" : window.location.search),
}: {
  api: Api;
  me?: Me;
  onSignOut?: () => void;
  view?: LibraryView;
  initialFilter?: AllFilter;
}) {
  const [filter, setFilter] = useState<AllFilter>(view === "all" ? initialFilter : {});
  // Reading and Reference are sections, named by the shell; a tab of Reading names its view.
  usePageTitle(
    view === "reading" || view === "reference" ? null : VIEWS.find((v) => v.view === view)?.label,
  );
  const [shown, setShown] = useState(PAGE_SIZE);
  // The Library stays on screen from one view to another (the same route), so a new view or new
  // filters in the address replace the ones shown, and the list starts again from its first page
  // (#273). Set while rendering, so nothing is kept or loaded for the view that is going.
  const asked = view === "all" ? `all ${filterHref(initialFilter)}` : view;
  const [shownFor, setShownFor] = useState(asked);
  if (shownFor !== asked) {
    setShownFor(asked);
    setFilter(view === "all" ? initialFilter : {});
    setShown(PAGE_SIZE);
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
  const [items, setItems] = useState<Item[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  // The tabs keep the counts they showed last while the list is read again, and when it cannot be.
  const last = keptFor(api, me?.id ?? null);
  const [counts, setCounts] = useState<ShelfCounts | null>(last.counts);
  const [upNext, setUpNext] = useState<UpNextEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The item whose Collections the row's More menu opened (issue #105).
  const [collecting, setCollecting] = useState<Item | null>(null);
  const list = useRef<HTMLUListElement>(null);
  // Only the latest request may update the list: an older one (another filter, a poll tick) that
  // answers late is dropped.
  const latest = useRef(0);
  // The view the list on screen was read for: from one view to another the list of the view
  // before stays until the new one answers. Up next's room is not measured from that, and until
  // Reading's own list is here its place is held, as when the Library is opened again (#382).
  const [answered, setAnswered] = useState<LibraryView | null>(null);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    try {
      // Refresh everything on screen in one request, so polling keeps pages already loaded.
      const [page, shelfCounts, ranked] = await Promise.all([
        api.listItems({ limit: shown, ...(view === "all" ? filter : { shelf: view }) }),
        api.shelves(),
        view === "reading" ? api.upNext() : Promise.resolve({ entries: [] }),
      ]);
      if (request !== latest.current) return;
      setAnswered(view);
      setItems(page.items);
      setNext(page.next);
      setCounts(shelfCounts);
      last.counts = shelfCounts;
      setUpNext(ranked.entries);
      setLoadError(null);
    } catch (e) {
      if (request === latest.current) setLoadError((e as Error).message);
    }
  }, [api, shown, view, filter, last]);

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

  // This page reads its list again after its own changes (`act`); a change made elsewhere, such
  // as Undo pressed in a notice once the page was left and opened again, is read here.
  const own = useRef(false);
  useEffect(() => {
    void refresh();
    // A link saved from the Add dialog shows up here at once.
    const onSaved = () => void refresh();
    const onChanged = () => {
      if (!own.current) void refresh();
    };
    window.addEventListener("library:saved", onSaved);
    window.addEventListener(CHANGED, onChanged);
    return () => {
      window.removeEventListener("library:saved", onSaved);
      window.removeEventListener(CHANGED, onChanged);
    };
  }, [refresh]);

  const processing =
    items?.some((item) => item.status === "queued" || item.status === "extracting") ?? false;
  useEffect(() => {
    if (!processing) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [processing, refresh]);

  async function act(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      own.current = true;
      libraryChanged();
      own.current = false;
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const move = (item: Item, to: Shelf) =>
    act(async () => {
      const from = item.shelf;
      await api.moveToShelf(item.id, to);
      notify({
        text: movedNotice(to, item),
        action: {
          label: "Undo",
          run: async () => {
            await api.moveToShelf(item.id, from);
            libraryChanged();
          },
        },
      });
    });

  // Saving a failed item's address again starts its capture again (decision 466).
  const retry = (item: Item) =>
    act(async () => {
      await api.save(item.url);
    });

  const remove = (item: Item) =>
    act(async () => {
      await api.deleteItem(item.id);
      notify({
        text: `Deleted “${item.title ?? item.url}”.`,
        action: {
          label: "Undo",
          run: async () => {
            await api.restoreItem(item.id);
            libraryChanged();
          },
        },
      });
    });

  // Row shortcuts: j and k move along the rows; e (Done) and a (Archive) act on the focused one.
  // The focused row is the one holding focus anywhere inside it (title, button or menu); after a
  // move takes it off the list, focus goes to the row that took its place.
  const lastRow = useRef(-1);
  // The key handler reads the latest items through a ref: a key pressed after a render but before
  // the effect below re-runs would otherwise see the items of the render before.
  const shownItems = useRef(items);
  shownItems.current = items;
  const refocus = useRef<number | null>(null);
  useEffect(() => {
    if (refocus.current === null || !list.current || !items) return;
    const links = list.current.querySelectorAll<HTMLAnchorElement>("a.item-title");
    links[Math.min(refocus.current, links.length - 1)]?.focus();
    refocus.current = null;
  }, [items]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: move reads the latest items.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (typing(event) || !list.current) return;
      if (!["j", "k", "e", "a"].includes(event.key)) return;
      const rows = [...list.current.querySelectorAll<HTMLElement>(":scope > li")];
      const inside = rows.findIndex((row) => row.contains(document.activeElement));
      if (inside >= 0) lastRow.current = inside;
      const links = rows.map((row) => row.querySelector<HTMLAnchorElement>("a.item-title"));
      if (event.key === "j" || event.key === "k") {
        const at = inside >= 0 ? inside : -1;
        const to =
          at < 0
            ? Math.min(Math.max(lastRow.current, 0), rows.length - 1)
            : event.key === "j"
              ? Math.min(at + 1, rows.length - 1)
              : Math.max(at - 1, 0);
        links[to]?.focus();
        lastRow.current = to;
        event.preventDefault();
        return;
      }
      const item = inside >= 0 ? shownItems.current?.[inside] : undefined;
      if (!item) return;
      const to = event.key === "e" ? "done" : "stacks";
      if (movesFor(item.shelf).some((m) => m.to === to)) {
        event.preventDefault();
        refocus.current = inside;
        void move(item, to);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [items]);

  /** The All view narrowed by a filter: what is empty then is the filter's answer, not the Library. */
  const filtered = view === "all" && Boolean(filter.shelf || filter.type || filter.collection);

  return (
    <DropZone api={api} onSaved={() => void refresh()}>
      <section>
        <PageHeader title={view === "reference" ? "Reference" : "Reading"} tab />
        {view === "reference" ? null : (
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
        )}
        {view === "all" ? (
          <AllFilters
            filter={filter}
            collections={collections ?? []}
            onChange={(next) => {
              setShown(PAGE_SIZE);
              setFilter(next);
            }}
          />
        ) : null}
        {error && <p role="alert">{error}</p>}
        {loadError && items !== null ? <p role="alert">{loadError}</p> : null}
        {/* Always two columns, so the list keeps its place and width when Up next is not shown
            (acceptance round 1: switching to Reference made the list jump). */}
        <div className="split">
          <div>
            {loadError && items === null ? (
              <Failure message={loadError} onRetry={() => void refresh()} />
            ) : items === null ? (
              <Loading rows={6} />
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
                  ) : view === "reference" || filtered ? undefined : (
                    // The empty shelf says to add a link or a file, so it offers to (#382).
                    <button type="button" aria-haspopup="dialog" onClick={askToAdd}>
                      Add a link or a file
                    </button>
                  )
                }
              >
                {filtered
                  ? "Nothing here matches these filters."
                  : VIEWS.find((v) => v.view === view)?.empty}
              </Empty>
            ) : (
              <ul aria-label="Saved items" className="cards lib-rows" ref={list}>
                {items.map((item) => (
                  <LibraryRow
                    key={item.id}
                    item={item}
                    showShelf={view === "all"}
                    onMove={(to) => void move(item, to)}
                    onRetry={() => void retry(item)}
                    onDelete={() => void remove(item)}
                    onCollections={() => setCollecting(item)}
                  />
                ))}
              </ul>
            )}
            {next && (
              <button type="button" onClick={() => setShown((n) => n + PAGE_SIZE)}>
                Show more
              </button>
            )}
            {view === "stacks" && items?.length ? (
              <p className="meta list-foot">
                Deleted items wait in <a href="/deleted">Deleted</a> until you empty it.
              </p>
            ) : null}
          </div>
          {view !== "reading" ? null : items !== null && answered === "reading" ? (
            <UpNextBlock entries={upNext} measure={upNextBlock} />
          ) : last.upNext && !loadError ? (
            <UpNextPlace was={last.upNext} />
          ) : null}
        </div>
        {collecting ? (
          <Dialog title="Add to Collection" onClose={() => setCollecting(null)}>
            <p className="meta">{collecting.title ?? collecting.url}</p>
            <ItemCollections
              api={api}
              itemId={collecting.id}
              className=""
              legendClass="visually-hidden"
            />
          </Dialog>
        ) : null}
      </section>
    </DropZone>
  );
}

/**
 * One quiet row: title, source, age, state and progress; the primary move, then More. A save that
 * failed says why on its meta line and offers Retry, which is the row's one button (#378).
 */
function LibraryRow({
  item,
  showShelf,
  onMove,
  onRetry,
  onDelete,
  onCollections,
}: {
  item: Item;
  showShelf: boolean;
  onMove: (to: Shelf) => void;
  onRetry: () => void;
  onDelete: () => void;
  onCollections: () => void;
}) {
  const failed = item.status === "failed";
  const upload = item.url.startsWith("upload:");
  const title = item.title ?? (failed && !upload ? addressTitle(item.url) : item.url);
  const [primary, ...rest] = movesFor(item.shelf);
  // On a phone the row's main move lives in its menu.
  const narrow = useMedia(NARROW);
  return (
    <li className="card-row lib-row">
      <div className="grow item-row">
        <a className="item-title" href={`/items/${encodeURIComponent(item.id)}`}>
          {title}
        </a>
        <small className="meta">
          {failed ? (
            // The title already names the address; the line says what went wrong.
            <>
              <span data-testid="status" className="failed">
                {upload ? "Couldn't read this file." : "Couldn't read this page."}
              </span>
              {item.error ? ` ${item.error.replace(/\.$/, "")}` : ""}
            </>
          ) : upload ? (
            "Uploaded file"
          ) : (
            // Text, not a second link under the title's: the reader and the row's menu open the
            // original (decision 820).
            (item.site ?? hostOf(item.url))
          )}
          {item.type !== "article" && (
            <>
              {" "}
              · <span data-testid="type">{TYPE_LABEL[item.type]}</span>
            </>
          )}
          {showShelf && (
            <>
              {" "}
              · <span data-testid="shelf">{SHELF_LABEL[item.shelf]}</span>
            </>
          )}
          {item.status === "queued" || item.status === "extracting" ? (
            <>
              {" "}
              · <span data-testid="status">{STATUS_LABEL[item.status]}</span>
            </>
          ) : (
            <>
              {" "}
              · <Time at={item.createdAt} />
            </>
          )}{" "}
          <ProgressBar item={item} />
        </small>
      </div>
      <div className="row-actions">
        {failed && !upload ? (
          // Retry saves the address again, and an uploaded file has none.
          <button type="button" className="small" aria-label={`Retry: ${title}`} onClick={onRetry}>
            Retry
          </button>
        ) : primary && !failed ? (
          <button
            type="button"
            className="small row-primary"
            aria-label={`${primary.label}: ${title}`}
            onClick={() => onMove(primary.to)}
          >
            {primary.label}
          </button>
        ) : null}
        <Menu label={`More for ${title}`}>
          {/* Phones hide the row's button (riso.css), and a failed row's button is Retry, so
              the main move leads the menu there. */}
          {(narrow || failed) && primary ? (
            <button type="button" onClick={() => onMove(primary.to)}>
              {primary.label}
            </button>
          ) : null}
          {rest.map((m) => (
            <button
              key={m.to}
              type="button"
              aria-label={`${m.label}: ${title}`}
              onClick={() => onMove(m.to)}
            >
              {m.label}
            </button>
          ))}
          <button type="button" aria-label={`Add to Collection: ${title}`} onClick={onCollections}>
            Add to Collection…
          </button>
          {item.url.startsWith("upload:") ? null : (
            <a href={item.url} rel="noopener noreferrer" target="_blank">
              Open original
            </a>
          )}
          <hr />
          <button
            type="button"
            className="danger"
            aria-label={`Delete ${title}`}
            onClick={onDelete}
          >
            Delete
          </button>
        </Menu>
      </div>
    </li>
  );
}
