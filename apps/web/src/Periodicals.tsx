import {
  type ConnectorInfo,
  type Entry,
  type EntryView,
  type ImportedSource,
  MAX_ENTRIES_READ,
  type Source,
} from "@library/schema";
import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Api, ApiError } from "./api";
import { type EntryAct, EntryRow } from "./EntryRow";
import { hasPlaceFor, merged, newIn, type Rows, reaches, withRow } from "./entry-list";
import { libraryChanged, unreadChanged } from "./events";
import { Icon } from "./Icon";
import { Dialog, Empty, Failure, Loading, Menu, PageHeader } from "./Layout";
import { notify } from "./notify";
import {
  type ArticleActions,
  PeriodicalsArticle,
  SourceIcon,
  sayEntrySaved,
} from "./PeriodicalsArticle";
import { type Place, placeHref, rememberView, sameList } from "./periodicals-place";
import {
  FolderDialog,
  ImportReport,
  SourceDialog,
  type SourceEdit,
  sourceName,
  UnsubscribeDialog,
} from "./SourceDialogs";
import { SubscribeDialog } from "./Subscribe";
import { usePageTitle } from "./title";

function statusLine(source: Source): string {
  if (source.status === "pending") return "Checking for the first time…";
  if (source.status === "failing") return `Not working: ${source.error ?? "unknown error"}`;
  return `${source.unreadCount} unread`;
}

/**
 * How soon the page looks again while a new source is being checked for the first time; each look
 * waits twice as long as the one before, up to `LOOK_MS` (decision 1683).
 */
export const CHECK_POLL_MS = 3000;
/** How often an open page asks whether its sources have something new. */
export const LOOK_MS = 60_000;
/** After a check was asked for, the list is read again once it had time to run. */
export const REFRESH_AFTER_MS = 4000;
/** How many times that is done while some of the checks have not ended. */
const REFRESH_ROUNDS = 3;
/** A list is searched this long after the last key. */
export const FIND_AFTER_MS = 300;
/** A row this far from the window's ends is clear of the phone's bars. */
const ROW_CLEAR = 96;
/** An entry reached with the keyboard is read and marked once it was the open one this long. */
export const SETTLE_MS = 200;
/** The most one request lists, and the most requests that read a long list again. */
const MOST_ROWS = 200;
const MOST_ASKS = 5;
/** Folders the owner collapsed, remembered on the device. */
const COLLAPSED_KEY = "periodicals.collapsed";

const VIEWS: { view: EntryView; label: string }[] = [
  { view: "unread", label: "Unread" },
  { view: "all", label: "All" },
  { view: "saved", label: "Saved" },
];

/** Keys that belong to fields, menus and dialogs, not to the reader. */
function typing(event: KeyboardEvent) {
  const target = event.target;
  return (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.defaultPrevented ||
    event.isComposing ||
    (target instanceof HTMLElement && target.isContentEditable) ||
    (target instanceof Element &&
      !!target.closest(
        "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='dialog'], .menu-items",
      ))
  );
}

/**
 * Keys a player, a slider or a selection in the text uses itself (#911): with focus on a
 * recording the arrows change its volume, and Shift with an arrow extends what is selected.
 */
function usedOnThePage(event: KeyboardEvent) {
  return (
    (event.shiftKey && event.key !== "A") ||
    (event.target instanceof Element &&
      !!event.target.closest("audio, video, summary, [role='slider']"))
  );
}

/** Names in the order a person looks for them, as the iPhone app lists them. */
const byName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** The sources whose entries a list shows. */
function sourcesOf(list: Place, sources: Source[]): Source[] {
  if (list.source) return sources.filter((s) => s.id === list.source);
  if (list.folder) return sources.filter((s) => s.folder === list.folder);
  return sources;
}
const unreadOf = (sources: Source[]) => sources.reduce((n, s) => n + s.unreadCount, 0);
const pendingOf = (sources: Source[]) => sources.filter((s) => s.status === "pending").length;

/** What Mark all as read takes: a source, a folder or everything, and how it is said. */
interface Scope {
  source?: string;
  folder?: string;
  title: string;
  unread: number;
}

/** What scrolls the list: its pane, or the page where the list is the page. */
const listScroller = (): Element | null =>
  document.querySelector('.periodicals:not([data-panes="1"]) .feed-list') ??
  document.scrollingElement;

const newEntries = (n: number) => `${n} new ${n === 1 ? "entry" : "entries"}`;

function readCollapsed(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((f) => typeof f === "string") : [];
  } catch {
    return [];
  }
}

/**
 * How many panes Feeds shows, from the width it has beside the sidebar (decision 786):
 * sources, entries and the open entry from 1130 pixels; entries and the entry from 780, with the
 * sources behind the list's title; below that one pane at a time. The article keeps a column of
 * 520 pixels or more in each.
 */
export type Panes = 1 | 2 | 3;
export function panesFor(width: number): Panes {
  return width >= 1130 ? 3 : width >= 780 ? 2 : 1;
}

/** The panes that fit the block now; three where it cannot be measured. */
function usePanes(block: RefObject<HTMLElement | null>): Panes {
  const [panes, setPanes] = useState<Panes>(3);
  // Measured before the first paint, so the page never shows three panes and then folds.
  useLayoutEffect(() => {
    const element = block.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () => setPanes(panesFor(element.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [block]);
  return panes;
}

/**
 * Whether nothing was subscribed the last time the page was drawn, in memory and for this
 * session's API: the one thing of its shape the header needs before the sources are read again.
 */
const hadNone = new WeakMap<Api, boolean>();

/**
 * Feeds, the feed reader (epic #152): sources and folders, the entry list and the open
 * entry, in three panes on a wide screen and list then article on a phone (decision 453). Where
 * the owner is lives in the address (`place`), so a reload and the back button keep it. Entries
 * are not items; saving one adds it to the library. The subscription form, import and export are
 * built from the connector's description, so a new kind of source needs no change here.
 */
export function PeriodicalsPage({
  api,
  place,
  navigate,
}: {
  api: Api;
  place: Place;
  /**
   * `keepScroll` leaves the window where it is scrolled to: the page puts it right itself.
   * `replace` makes no new step for the browser's back.
   */
  navigate: (href: string, options?: { keepScroll?: boolean; replace?: boolean }) => void;
}) {
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  /** Why the kinds of source could not be read: said where they are needed, in Subscribe. */
  const [connectorsError, setConnectorsError] = useState<string | null>(null);
  const [sources, setSources] = useState<Source[] | null>(null);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  /** The list the entries belong to, so a new list does not show the old one's rows. */
  const [entriesOf, setEntriesOf] = useState<Place | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [subscribing, setSubscribing] = useState(false);
  const [entriesError, setEntriesError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Entry | null>(null);
  const [editing, setEditing] = useState<SourceEdit | null>(null);
  const [confirmAll, setConfirmAll] = useState<Scope | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<Source | null>(null);
  const [imported, setImported] = useState<ImportedSource[] | "working" | null>(null);
  const importing = useRef(false);
  /** Entries the server has that the list on screen does not: offered, never put in by themselves. */
  const [waiting, setWaiting] = useState<{ count: number; more: boolean } | null>(null);
  /** Checks were asked for and the list is read again when they end. */
  const [refreshing, setRefreshing] = useState(false);
  /** The entry the keyboard moved to last: it is read once it has been the open one a moment. */
  const [steppedTo, setSteppedTo] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<string[]>(readCollapsed);
  const importKind = useRef("");
  const fileInput = useRef<HTMLInputElement>(null);
  const article = useRef<ArticleActions | null>(null);
  const block = useRef<HTMLElement>(null);
  const panes = usePanes(block);
  /** With fewer than three panes the sources are behind the list's title: open or not. */
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const sourcesToggle = useRef<HTMLButtonElement>(null);
  const sourcesId = useId();

  // The list stays the same object while only the open entry changes.
  const { source: listSource, folder: listFolder, view: listView, q: listWords } = place;
  const list = useMemo<Place>(
    () => ({
      source: listSource,
      folder: listFolder,
      view: listView,
      entry: null,
      ...(listWords ? { q: listWords } : {}),
    }),
    [listSource, listFolder, listView, listWords],
  );

  useEffect(() => rememberView(place.view), [place.view]);
  // Another list was picked: its entries take the sources' place again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the list changes.
  useEffect(() => setSourcesOpen(false), [list]);
  // So they do when an entry opens, and when the sources get a pane of their own: sources left
  // open where nobody sees them would come back open by themselves, and take the next Escape.
  const entryOpen = place.entry !== null;
  useEffect(() => {
    if (entryOpen || panes === 3) setSourcesOpen(false);
  }, [entryOpen, panes]);
  /** With fewer than three panes the list's title opens the sources in the list's place. */
  const pickingSource = panes < 3 && sourcesOpen;

  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      setError(null);
      await action();
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  const query = useMemo(
    () => ({
      view: list.view,
      ...(list.source ? { source: list.source } : {}),
      ...(list.folder ? { folder: list.folder } : {}),
      ...(list.q ? { q: list.q } : {}),
    }),
    [list],
  );
  // When the list's first page was answered, by the server's clock: Mark all as read takes what
  // had arrived by then.
  const [loadedAt, setLoadedAt] = useState(0);
  // What is on screen now, for an answer that comes later: the list, its rows and the sources.
  const currentList = useRef(list);
  currentList.current = list;
  const nowShown = useRef<Rows | null>(null);
  nowShown.current = entries && entriesOf && sameList(entriesOf, list) ? { entries, next } : null;
  const sourcesNow = useRef(sources);
  sourcesNow.current = sources;
  // The next page being fetched: the button, its observer and j at the end can all ask for it.
  const loadingMore = useRef<string | null>(null);
  // Bumped by each fresh load of the list, so that only the last one asked for is shown.
  const loads = useRef(0);

  const show = useCallback(
    (rows: Rows) => {
      setEntries(rows.entries);
      setNext(rows.next);
      setEntriesOf(list);
    },
    [list],
  );

  /**
   * Reads the list afresh. What is on screen stays: new entries go to their places among the rows
   * (decision 1680). A list that was left asks for nothing and counts for nothing (#903).
   * Answers how many entries are new.
   */
  const loadEntries = useCallback(async (): Promise<number> => {
    if (!sameList(currentList.current, list)) return 0;
    const load = ++loads.current;
    const stale = () => !sameList(currentList.current, list) || load !== loads.current;
    const had = nowShown.current?.entries ?? [];
    const first = await api.entries({
      ...query,
      ...(had.length > 50 ? { limit: Math.min(had.length, MOST_ROWS) } : {}),
    });
    const fresh: Rows = { entries: first.entries, next: first.next };
    // As far down as the list on screen goes: a feed that is new has old entries too.
    for (let asks = 1; asks < MOST_ASKS && !stale() && fresh.next; asks++) {
      if (reaches(fresh, had)) break;
      const more = await api.entries({ ...query, limit: MOST_ROWS, before: fresh.next });
      fresh.entries = [...fresh.entries, ...more.entries];
      fresh.next = more.next;
    }
    if (stale()) return 0;
    const shown = nowShown.current;
    setLoadedAt(first.asOf ?? 0);
    setWaiting(null);
    if (!shown?.entries.length) {
      show(fresh);
      return fresh.entries.length;
    }
    show(merged(shown.entries, shown.next, fresh));
    return newIn(shown.entries, shown.next, fresh).length;
  }, [api, query, list, show]);

  /** The next page, under the rows; dropped when the list goes on from elsewhere by then (#275). */
  const loadMore = useCallback(
    async (before: string) => {
      if (loadingMore.current === before) return;
      loadingMore.current = before;
      try {
        const page = await api.entries({ ...query, before });
        const shown = nowShown.current;
        if (!sameList(currentList.current, list) || !shown || shown.next !== before) return;
        const ids = new Set(shown.entries.map((e) => e.id));
        show({
          entries: [...shown.entries, ...page.entries.filter((e) => !ids.has(e.id))],
          next: page.next,
        });
      } finally {
        if (loadingMore.current === before) loadingMore.current = null;
      }
    },
    [api, query, list, show],
  );

  /** Whether the server has entries the list on screen does not: they are offered above it. */
  const lookForNew = useCallback(async () => {
    if (list.view === "saved" || !nowShown.current) return;
    // An empty list has no row to move: what came is shown.
    if (!nowShown.current.entries.length) return void (await loadEntries());
    const load = loads.current;
    const fresh = await api.entries(query);
    const shown = nowShown.current;
    if (!sameList(currentList.current, list) || load !== loads.current || !shown) return;
    const count = newIn(shown.entries, shown.next, fresh).length;
    setWaiting(
      count ? { count, more: fresh.next !== null && count === fresh.entries.length } : null,
    );
  }, [api, list, query, loadEntries]);

  // What runs later (after a check, on a timer) uses the page as it is then, not as it was.
  const latest = useRef({ loadEntries, lookForNew });
  latest.current = { loadEntries, lookForNew };
  const busy = useRef(false);
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  /** Reads the subscriptions; when the list on screen has more unread, its new entries are found. */
  const reads = useRef({ asked: 0, shown: 0, at: 0 });
  const loadSources = useCallback(async () => {
    const read = ++reads.current.asked;
    reads.current.at = performance.now();
    const { sources: now } = await api.sources();
    if (read < reads.current.shown) return;
    reads.current.shown = read;
    const before = sourcesNow.current;
    sourcesNow.current = now;
    setSources(now);
    setSourcesError(null);
    if (!before || busy.current) return;
    const unread = (all: Source[]) => unreadOf(sourcesOf(currentList.current, all));
    if (unread(now) > unread(before) || pendingOf(now) < pendingOf(before))
      latest.current.lookForNew().catch(() => {});
  }, [api]);

  // An open page shows what is new without a reload: it looks each minute and when its window is
  // looked at again, and asks nothing while nobody sees it (decision 1681).
  useEffect(() => {
    const look = () => {
      // The window's focus and its being seen again come together.
      if (document.hidden || performance.now() - reads.current.at < 1000) return;
      loadSources().catch(() => {});
    };
    const timer = setInterval(look, LOOK_MS);
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [loadSources]);

  const loadConnectors = useCallback(() => {
    setConnectorsError(null);
    api.connectors().then(
      (answer) => setConnectors(answer.connectors),
      (e) => setConnectorsError((e as Error).message),
    );
  }, [api]);

  useEffect(() => {
    loadConnectors();
    loadSources().catch((e) => setSourcesError((e as Error).message));
  }, [loadConnectors, loadSources]);

  // The list as it was before it was searched, with where it was scrolled to: clearing the words
  // brings it back as it stood (decision 1688).
  const aside = useRef<{ list: Place; rows: Rows; top: number } | null>(null);

  // A new list starts again, so a failure shows in place of the entries.
  const firstEntries = useCallback(async () => {
    setEntriesError(null);
    const kept = aside.current;
    if (!list.q) aside.current = null;
    if (kept && sameList(kept.list, list)) {
      nowShown.current = kept.rows;
      setWaiting(null);
      show(kept.rows);
      requestAnimationFrame(() => listScroller()?.scrollTo?.({ top: kept.top }));
      await loadEntries().catch(() => {});
      return;
    }
    setEntries(null);
    setNext(null);
    setWaiting(null);
    nowShown.current = null;
    try {
      await loadEntries();
    } catch (e) {
      if (sameList(currentList.current, list)) setEntriesError((e as Error).message);
    }
  }, [loadEntries, list, show]);
  useEffect(() => {
    void firstEntries();
  }, [firstEntries]);

  // A source being checked for the first time fills in on its own: the page looks again until it is
  // done, less and less often, and from the start again whenever one of them ended.
  const pending = pendingOf(sources ?? []);
  useEffect(() => {
    if (!pending) return;
    let wait = CHECK_POLL_MS;
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      if (!document.hidden) loadSources().catch(() => {});
      wait = Math.min(wait * 2, LOOK_MS);
      timer = setTimeout(look, wait);
    };
    timer = setTimeout(look, wait);
    return () => clearTimeout(timer);
  }, [pending, loadSources]);

  const byId = useMemo(() => new Map((sources ?? []).map((s) => [s.id, s])), [sources]);
  const shown = entries && entriesOf && sameList(entriesOf, list) ? entries : null;

  /** An entry changed: its row and the unread counts follow. */
  const changed = useCallback((entry: Entry, before?: Entry | null) => {
    if (aside.current)
      aside.current.rows.entries = aside.current.rows.entries.map((row) =>
        row.id === entry.id ? entry : row,
      );
    setEntries((rows) => rows?.map((row) => (row.id === entry.id ? entry : row)) ?? null);
    setOpened((open) => (open?.id === entry.id ? entry : open));
    const wasRead = before ? before.readAt !== null : null;
    const isRead = entry.readAt !== null;
    if (wasRead !== null && wasRead !== isRead) {
      setSources(
        (all) =>
          all?.map((s) =>
            s.id === entry.sourceId
              ? { ...s, unreadCount: Math.max(0, s.unreadCount + (isRead ? -1 : 1)) }
              : s,
          ) ?? null,
      );
    }
  }, []);

  // The open entry: from the list when it is there, else fetched on its own (a reload).
  const openId = place.entry;
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const [openError, setOpenError] = useState<string | null>(null);
  const [openAttempt, setOpenAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: openAttempt is Try again.
  useEffect(() => {
    setOpenError(null);
    if (!openId) {
      setOpened(null);
      return;
    }
    const row = entries?.find((e) => e.id === openId);
    if (row) {
      setOpened((open) => (open?.id === openId ? open : row));
      return;
    }
    // Wait for the list (the entry may be in it), unless the list failed: then fetch it alone.
    // Meanwhile the entry open before is not left on screen as if it were this one (#275).
    if (entries === null && !entriesError) {
      setOpened((open) => (open?.id === openId ? open : null));
      return;
    }
    // Already fetched: a change to the list (marking it read, Save) must not fetch it again.
    if (openedRef.current?.id === openId) return;
    let live = true;
    setOpened(null);
    api.entry(openId).then(
      (entry) => live && setOpened(entry),
      (e) => {
        if (!live) return;
        setOpenError(e instanceof ApiError && e.status === 404 ? "gone" : (e as Error).message);
      },
    );
    return () => {
      live = false;
    };
  }, [api, openId, entries, entriesError, openAttempt]);

  // Opening an entry marks it read (decision 434), once per opening: an entry marked unread by
  // hand stays unread until it is opened again. The list is loaded first, so the Unread view
  // still lists the entry it opened.
  const markedOpen = useRef<string | null>(null);
  useEffect(() => {
    if (!openId) {
      markedOpen.current = null;
      return;
    }
    if (!opened || opened.id !== openId || markedOpen.current === openId) return;
    const mark = () => {
      markedOpen.current = openId;
      if (opened.readAt !== null) return;
      api.markEntryRead(openId, true).then(
        (entry) => changed(entry, opened),
        () => {},
      );
    };
    // One the keyboard only passed on its way was not read (decision 1685).
    if (steppedTo !== openId) return mark();
    const timer = setTimeout(mark, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [api, openId, opened, changed, steppedTo]);

  // An entry opened by its address is in the list as well, in its place: the Unread list that
  // comes back after a reload no longer holds it, and the steps need a before and an after (#902).
  useEffect(() => {
    if (!opened || opened.id !== openId || opened.state === "expired") return;
    const shown = nowShown.current;
    // A searched list holds what was found, and nothing else.
    if (list.q || !entries || !shown) return;
    if (shown.entries.some((row) => row.id === opened.id)) return;
    const here =
      (!list.source || opened.sourceId === list.source) &&
      (!list.folder || byId.get(opened.sourceId)?.folder === list.folder) &&
      (list.view !== "saved" || opened.state === "saved");
    if (here && shown.entries.length && hasPlaceFor(shown.entries, shown.next, opened))
      setEntries(withRow(shown.entries, opened));
  }, [opened, openId, entries, list, byId]);

  const rows = shown ?? [];
  const at = openId ? rows.findIndex((e) => e.id === openId) : -1;
  const entryHref = useCallback((entry: Entry) => placeHref({ ...list, entry: entry.id }), [list]);
  const prev = at > 0 ? rows[at - 1] : undefined;
  // An entry whose place the list does not know (it is further down than what was loaded) goes on
  // with the first row; with no list around it there is no step (decisions 901 and 1680).
  const nextRow = at >= 0 ? rows[at + 1] : !openId || opened?.id === openId ? rows[0] : undefined;

  // Folders: each source has at most one; a folder exists while a source names it.
  const inOrder = useMemo(
    () => [...(sources ?? [])].sort((a, b) => byName(sourceName(a), sourceName(b))),
    [sources],
  );
  const folders = useMemo(() => {
    const named = new Map<string, Source[]>();
    for (const source of inOrder) {
      if (!source.folder) continue;
      named.set(source.folder, [...(named.get(source.folder) ?? []), source]);
    }
    return [...named.entries()].sort(([a], [b]) => byName(a, b));
  }, [inOrder]);
  const loose = inOrder.filter((s) => !s.folder);
  const total = unreadOf(inOrder);
  // The sidebar's count is this page's own while it is open: no step asks the API for it (#913).
  const known = sources !== null;
  useEffect(() => {
    if (known) unreadChanged(total);
  }, [known, total]);
  const here = sourcesOf(list, inOrder);
  const unreadHere = unreadOf(here);
  const listTitle = list.source
    ? (() => {
        const source = byId.get(list.source);
        return source ? sourceName(source) : "Source";
      })()
    : (list.folder ?? "All entries");
  // The tab names the open entry, or else the source or folder whose list is shown.
  usePageTitle(
    place.entry ? (opened?.title ?? null) : list.source || list.folder ? listTitle : null,
  );

  const toggleFolder = (folder: string) => {
    setCollapsed((current) => {
      const nextFolders = current.includes(folder)
        ? current.filter((f) => f !== folder)
        : [...current, folder];
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(nextFolders));
      } catch {
        // Storage may be off: the folder is collapsed until a reload.
      }
      return nextFolders;
    });
  };

  // Mark all as read takes the entries that had arrived when the list was loaded (decision 452),
  // in every view: the rows shown (Saved, or All with old entries) may be older than unread ones.
  const newest = Math.max(
    loadedAt,
    rows.reduce((n, e) => Math.max(n, e.createdAt), 0),
  );
  const listScope: Scope = {
    ...(list.source ? { source: list.source } : {}),
    ...(list.folder ? { folder: list.folder } : {}),
    title: listTitle,
    unread: unreadHere,
  };
  /** At once, since it can be undone; only more than Undo can name is asked about first. */
  function askMarkAll(scope: Scope) {
    if (scope.unread === 0 || newest === 0) return;
    if (scope.unread > MAX_ENTRIES_READ) setConfirmAll(scope);
    else void markAllRead(scope);
  }
  async function markAllRead({ source, folder }: Scope) {
    setConfirmAll(null);
    await run(async () => {
      const { marked, ids } = await api.markAllRead({
        before: newest,
        ...(source ? { source } : {}),
        ...(folder ? { folder } : {}),
      });
      const named = ids && new Set(ids);
      showRead(
        (e) =>
          named
            ? named.has(e.id)
            : e.readAt === null &&
              e.createdAt <= newest &&
              (!source || e.sourceId === source) &&
              (!folder || byId.get(e.sourceId)?.folder === folder),
        true,
      );
      await loadSources();
      sayMarked(marked, ids ?? []);
    });
  }

  /** Shows rows, the open entry and the list behind a search as read or unread. */
  function showRead(which: (entry: Entry) => boolean, read: boolean) {
    const readAt = read ? Date.now() : null;
    const marked = (e: Entry) => (which(e) ? { ...e, readAt } : e);
    setEntries((all) => all?.map(marked) ?? null);
    setOpened((open) => open && marked(open));
    if (aside.current) aside.current.rows.entries = aside.current.rows.entries.map(marked);
  }

  /** Says how many were marked as read, with Undo where it is known which (decision 1687). */
  function sayMarked(marked: number, ids: string[]) {
    notify({
      text: `${marked} ${marked === 1 ? "entry" : "entries"} marked as read`,
      ...(ids.length
        ? {
            action: {
              label: "Undo",
              run: async () => {
                await markThese(ids, false);
                const back = new Set(ids);
                showRead((e) => back.has(e.id), false);
                await loadSources();
                libraryChanged();
              },
            },
          }
        : {}),
    });
  }
  async function markThese(ids: string[], read: boolean) {
    for (let i = 0; i < ids.length; i += MAX_ENTRIES_READ)
      await api.markTheseRead(ids.slice(i, i + MAX_ENTRIES_READ), read);
  }

  /** Marks the unread rows under one as read. */
  async function markOlder(entry: Entry) {
    const from = rows.findIndex((row) => row.id === entry.id);
    const ids = rows.slice(from + 1).flatMap((row) => (row.readAt === null ? [row.id] : []));
    if (from < 0 || !ids.length) return void notify({ text: "Nothing older here is unread" });
    await markThese(ids, true);
    const these = new Set(ids);
    showRead((e) => these.has(e.id), true);
    await loadSources();
    sayMarked(ids.length, ids);
  }

  /** Takes a folder's sources out of it; Undo puts each back (decision 1689). */
  async function takeApart(folder: string, members: Source[]) {
    await api.updateFolder(folder, null);
    if (list.folder === folder)
      navigate(placeHref({ ...place, folder: null }), { keepScroll: true, replace: true });
    await loadSources();
    notify({
      text: `${folder} was taken apart`,
      action: {
        label: "Undo",
        run: async () => {
          for (const { id } of members) await api.updateSource(id, { folder });
          await loadSources();
        },
      },
    });
  }

  // Finding in the list (decision 1688): the address holds the words, a moment after the last key.
  const [words, setWords] = useState(list.q ?? "");
  const [findOpen, setFindOpen] = useState(false);
  const finding = findOpen || !!list.q;
  const findButton = useRef<HTMLButtonElement>(null);
  const sentWords = useRef(list.q ?? "");
  const wordsTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    // The browser's back, or another list: the field says what the address does.
    const now = list.q ?? "";
    if (now === sentWords.current) return;
    sentWords.current = now;
    setWords(now);
  }, [list.q]);
  useEffect(() => () => clearTimeout(wordsTimer.current), []);
  function find(text: string) {
    clearTimeout(wordsTimer.current);
    const q = text.trim();
    if (q === (list.q ?? "")) return;
    if (!list.q && nowShown.current)
      aside.current = { list, rows: nowShown.current, top: listScroller()?.scrollTop ?? 0 };
    sentWords.current = q;
    const { q: _, ...rest } = place;
    navigate(placeHref(q ? { ...rest, q } : rest), { keepScroll: true, replace: true });
  }
  function typeWords(text: string) {
    setWords(text);
    clearTimeout(wordsTimer.current);
    wordsTimer.current = setTimeout(() => findRef.current(text), FIND_AFTER_MS);
  }
  const findRef = useRef(find);
  findRef.current = find;
  function stopFinding() {
    setWords("");
    setFindOpen(false);
    find("");
    findButton.current?.focus();
  }

  /**
   * Checks sources now and reads the list again when they were checked, as `r`, Refresh and a
   * source's Check now do. One request asks for all of them, and a second press waits for the
   * first to end (decision 1681).
   */
  async function check(scope: { source?: string; folder?: string }, named?: Source) {
    if (busy.current) return;
    busy.current = true;
    setRefreshing(true);
    const say = (text: string) => notify({ name: "feeds-check", text });
    if (named) say(`Checking ${sourceName(named)}…`);
    await run(async () => {
      const before = new Map(sourcesNow.current?.map((s) => [s.id, s]));
      const { sources: asked } = await api.checkSources(scope);
      const ended = () =>
        asked.every((id) => {
          const now = sourcesNow.current?.find((s) => s.id === id);
          return !now || now.lastCheckedAt !== before.get(id)?.lastCheckedAt;
        });
      let arrived = 0;
      for (let round = 0; round < REFRESH_ROUNDS; round++) {
        if (asked.length) await new Promise((resolve) => setTimeout(resolve, REFRESH_AFTER_MS));
        if (left.current) return;
        await loadSources();
        arrived += await latest.current.loadEntries();
        if (ended()) break;
      }
      if (!named) return void say(arrived ? newEntries(arrived) : "Nothing new");
      const now = sourcesNow.current?.find((s) => s.id === named.id);
      const more = (now?.unreadCount ?? 0) - named.unreadCount;
      const name = sourceName(named);
      say(
        now?.status === "failing"
          ? `${name} could not be read`
          : more > 0
            ? `${newEntries(more)} in ${name}`
            : ended()
              ? `Nothing new in ${name}`
              : `${name} is still being checked`,
      );
    });
    busy.current = false;
    if (!left.current) setRefreshing(false);
  }
  const checkList = () =>
    void check({
      ...(list.source ? { source: list.source } : {}),
      ...(list.folder ? { folder: list.folder } : {}),
    });

  /** Shows the entries that were offered, from the top of the list. */
  async function showNew() {
    await loadEntries();
    requestAnimationFrame(() => {
      const first = document.querySelector<HTMLElement>(".entry-rows .item-title");
      first?.focus({ preventScroll: true });
      first?.closest("li")?.scrollIntoView?.({ block: "center" });
    });
  }

  // With one pane the list and the entry are one page that scrolls, so the page keeps the list's
  // place and puts it back (decision 1686): Back, Escape and the browser's own back lead to the row
  // that was open. Focus goes with the reader: to the entry's title, and back to its row (#909).
  const wasOpen = useRef(openId);
  const listAt = useRef<number | null>(null);
  const focusTitle = useRef(false);
  // Read while the list is still drawn: once it gives way, the window has nowhere to be scrolled to.
  if (panes === 1 && openId && wasOpen.current === null) listAt.current = window.scrollY;
  useLayoutEffect(() => {
    const last = wasOpen.current;
    wasOpen.current = openId;
    if (panes !== 1 || last === openId) return;
    if (openId) {
      // Next and Previous in the toolbar keep the focus: they are pressed again.
      focusTitle.current = last === null || steppedTo === openId;
      return;
    }
    window.scrollTo?.({ top: listAt.current ?? 0 });
    listAt.current = null;
    const row = document.querySelector<HTMLElement>(
      `[data-entry="${CSS.escape(last ?? "")}"] .item-title`,
    );
    if (!row) return;
    const { top, bottom } = row.getBoundingClientRect();
    if (top < ROW_CLEAR || bottom > window.innerHeight - ROW_CLEAR)
      row.scrollIntoView?.({ block: "center" });
    row.focus({ preventScroll: true });
  }, [openId, panes, steppedTo]);
  useEffect(() => {
    if (!focusTitle.current || !openId || opened?.id !== openId) return;
    focusTitle.current = false;
    document.querySelector<HTMLElement>(".feed-article-header h1")?.focus({ preventScroll: true });
  }, [opened, openId]);
  const backToList = () => navigate(placeHref(list), { keepScroll: true });

  // Feedbin's keys, on the Feeds screens only (decision 439): `/` and `n` stay the shell's.
  // The handler is replaced in a layout effect on every render, so it reads the latest rows from
  // the moment they are on screen; a passive effect left a gap where a key saw the rows before.
  const onKeyRef = useRef<(event: KeyboardEvent) => void>(() => {});
  useLayoutEffect(() => {
    onKeyRef.current = (event: KeyboardEvent) => {
      if (typing(event) || usedOnThePage(event)) return;
      if (subscribing || editing || renaming || leaving || confirmAll || imported) return;
      const key = event.key;
      if (pickingSource) {
        if (key === "Escape") {
          event.preventDefault();
          setSourcesOpen(false);
          sourcesToggle.current?.focus();
          return;
        }
        // The entries are out of sight while a source is picked: the list's keys wait.
        if (["j", "k", "ArrowDown", "ArrowUp", "r"].includes(key)) return;
        if (key === "A" && event.shiftKey) return;
      }
      if (key === "j" || key === "ArrowDown" || key === "k" || key === "ArrowUp") {
        const forward = key === "j" || key === "ArrowDown";
        const target = forward ? nextRow : prev;
        // The arrows scroll the article when there is nowhere to go.
        if (!target) {
          if (forward && next && at === rows.length - 1) void run(() => loadMore(next));
          return;
        }
        event.preventDefault();
        setSteppedTo(target.id);
        navigate(entryHref(target));
        // The list and the focus follow the open row; where it is out of sight its title takes it.
        requestAnimationFrame(() => {
          const row = document.querySelector(`[data-entry="${CSS.escape(target.id)}"]`);
          row?.scrollIntoView?.({ block: "nearest" });
          if (panes > 1)
            row?.querySelector<HTMLElement>(".item-title")?.focus({ preventScroll: true });
        });
        return;
      }
      // A key that is held down moves along the list, and does nothing else twice.
      if (event.repeat) return;
      if (key === "A" && event.shiftKey) {
        event.preventDefault();
        if (!list.q) askMarkAll(listScope);
        return;
      }
      if (key === "r") {
        event.preventDefault();
        checkList();
        return;
      }
      if (key === "Escape" && openId) {
        // With one pane the article is its own screen: Escape goes back to the list.
        if (panes === 1) {
          event.preventDefault();
          backToList();
        }
        return;
      }
      if (!openId || !article.current) return;
      const action = { m: "toggleRead", s: "save", v: "openOriginal", c: "toggleOrigin" }[key] as
        | keyof ArticleActions
        | undefined;
      if (!action) return;
      event.preventDefault();
      article.current[action]();
    };
  });
  const actRef = useRef<(act: EntryAct, entry: Entry) => void>(() => {});
  useLayoutEffect(() => {
    actRef.current = (act, entry) =>
      void run(async () => {
        if (act === "older") return markOlder(entry);
        if (act === "read") {
          // Read by hand: an open entry marked unread stays so.
          changed(await api.markEntryRead(entry.id, entry.readAt === null), entry);
          return;
        }
        const saved = await api.saveEntry(entry.id);
        changed(saved.entry, entry);
        window.dispatchEvent(new Event("library:saved"));
        sayEntrySaved(saved.itemId);
      });
  });
  const onAct = useCallback((act: EntryAct, entry: Entry) => actRef.current(act, entry), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onKeyRef.current(event);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const lists = connectors.filter((c) => c.listFormat);
  const askToSubscribe = () => {
    setError(null);
    if (!connectors.length) loadConnectors();
    setSubscribing(true);
  };
  /** Opens the file picker for one kind of list (an OPML file, for feeds). */
  const pickList = (connector: ConnectorInfo) => {
    importKind.current = connector.kind;
    if (!fileInput.current) return;
    fileInput.current.accept = connector.listFormat?.accept ?? "";
    fileInput.current.click();
  };
  /** Nothing is subscribed: the page is its empty state alone, and that offers what to do. */
  const none = sources !== null && sources.length === 0;
  useEffect(() => {
    if (sources !== null) hadNone.set(api, sources.length === 0);
  }, [api, sources]);
  // While the sources are read, the page is drawn as it was the last time (decision 832). The
  // first time it knows nothing, and its header offers nothing yet: a Subscribe that showed for
  // a moment and left for the empty state's own would be pressed where it no longer is.
  const before = sources === null && !sourcesError ? hadNone.get(api) : undefined;
  const waitingForNone = before === true && !openId;
  const offers = openId !== null || (sources === null ? before === false : !none);

  async function importFile(file: File) {
    if (importing.current) return;
    importing.current = true;
    setImported("working");
    await run(async () => {
      const report = await api.importSources(importKind.current, file);
      setImported(report.sources);
      await loadSources();
    });
    importing.current = false;
    setImported((shown) => (shown === "working" ? null : shown));
  }

  async function exportList(kindToExport: string) {
    await run(async () => {
      const { blob, filename } = await api.exportSources(kindToExport);
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    });
  }

  async function unsubscribe(source: Source) {
    await api.unsubscribe(source.id);
    setLeaving(null);
    const elsewhere = list.source === source.id;
    if (elsewhere)
      navigate(placeHref({ source: null, folder: null, view: list.view, entry: null }));
    else if (opened?.sourceId === source.id) backToList();
    // Its rows and its line go at once; nothing is asked of a source that is gone (#903).
    setEntries((rows) => rows?.filter((row) => row.sourceId !== source.id) ?? null);
    setSources((all) => all?.filter((s) => s.id !== source.id) ?? null);
    notify({ text: `Unsubscribed from ${sourceName(source)}` });
    requestAnimationFrame(() =>
      (
        document.querySelector<HTMLElement>(".feed-sources .source-pick") ?? sourcesToggle.current
      )?.focus(),
    );
    await run(loadSources);
    if (!elsewhere) await latest.current.loadEntries().catch(() => {});
  }

  const sourceRow = (source: Source) => {
    const href = placeHref({ source: source.id, folder: null, view: list.view, entry: null });
    const current = list.source === source.id;
    return (
      <li key={source.id} className={current ? "current" : undefined}>
        <a
          className="source-pick"
          href={href}
          aria-current={current ? "page" : undefined}
          title={statusLine(source)}
        >
          <SourceIcon url={source.iconUrl} name={sourceName(source)} />
          {source.status === "failing" ? (
            <span className="status-dot failing">
              <span className="visually-hidden">Not working:</span>
            </span>
          ) : null}{" "}
          <span className="source-name">{sourceName(source)}</span>
          {source.unreadCount > 0 ? <Count n={source.unreadCount} /> : null}
          {source.status !== "ok" ? " " : null}
          {/* Why a source is not working is long: the row shows the dot, a screen reader hears
              the line, and the More menu and the link's title show it (#376). */}
          {source.status !== "ok" ? (
            <small
              data-testid="source-status"
              className={source.status === "failing" ? "visually-hidden" : "source-status"}
            >
              {statusLine(source)}
            </small>
          ) : null}
        </a>
        <Menu label={`More for ${sourceName(source)}`}>
          {source.status === "failing" ? <p className="menu-note">{statusLine(source)}</p> : null}
          <button type="button" onClick={() => setEditing({ source, field: "title" })}>
            Rename…
          </button>
          <button type="button" onClick={() => setEditing({ source, field: "folder" })}>
            Folder…
          </button>
          <button type="button" onClick={() => setEditing({ source, field: "content" })}>
            Content…
          </button>
          <button type="button" onClick={() => void check({ source: source.id }, source)}>
            Check now
          </button>
          <button type="button" className="danger" onClick={() => setLeaving(source)}>
            Unsubscribe…
          </button>
        </Menu>
      </li>
    );
  };

  const allHref = placeHref({ source: null, folder: null, view: list.view, entry: null });

  const sourcesPane = (
    // A click on a source closes the sources where they share the list's pane, also on the list
    // already shown, which changes no address.
    // biome-ignore lint/a11y/useKeyWithClickEvents: keys reach the links themselves.
    <nav
      id={sourcesId}
      className="feed-sources"
      aria-label="Sources"
      onClick={(event) => {
        if ((event.target as Element).closest?.("a.source-pick")) setSourcesOpen(false);
      }}
    >
      {sources === null ? (
        sourcesError ? (
          <Failure message={sourcesError} onRetry={() => void loadSources().catch(() => {})} />
        ) : (
          <Loading rows={3} label="Loading subscriptions…" />
        )
      ) : sources.length === 0 ? (
        <p className="muted">No subscriptions yet.</p>
      ) : (
        <ul aria-label="Subscriptions" className="source-list">
          <li className={!list.source && !list.folder ? "current" : undefined}>
            <a
              className="source-pick"
              href={allHref}
              aria-current={!list.source && !list.folder ? "page" : undefined}
            >
              <span className="source-name">All entries</span>
              {total > 0 ? <Count n={total} /> : null}
            </a>
          </li>
          {folders.map(([folder, members]) => {
            const open = !collapsed.includes(folder);
            const count = members.reduce((n, s) => n + s.unreadCount, 0);
            const current = list.folder === folder;
            return (
              <li key={`folder:${folder}`} className="folder">
                <div className={current ? "folder-row current" : "folder-row"}>
                  <button
                    type="button"
                    className="icon-button folder-toggle"
                    aria-expanded={open}
                    aria-label={`${open ? "Collapse" : "Expand"} ${folder}`}
                    onClick={() => toggleFolder(folder)}
                  >
                    <Icon name="down" size={14} />
                  </button>
                  <a
                    className="source-pick"
                    href={placeHref({ source: null, folder, view: list.view, entry: null })}
                    aria-current={current ? "page" : undefined}
                  >
                    <span className="source-name">{folder}</span>
                    {count > 0 ? <Count n={count} /> : null}
                  </a>
                  <Menu label={`More for ${folder}`}>
                    <button type="button" onClick={() => setRenaming(folder)}>
                      Rename…
                    </button>
                    <button
                      type="button"
                      onClick={() => void run(() => takeApart(folder, members))}
                    >
                      Take apart
                    </button>
                    <button
                      type="button"
                      disabled={count === 0 || newest === 0}
                      onClick={() => askMarkAll({ folder, title: folder, unread: count })}
                    >
                      Mark all as read
                    </button>
                    <button type="button" onClick={() => void check({ folder })}>
                      Check now
                    </button>
                  </Menu>
                </div>
                {open ? (
                  <ul className="source-list nested" aria-label={folder}>
                    {members.map(sourceRow)}
                  </ul>
                ) : null}
              </li>
            );
          })}
          {loose.map(sourceRow)}
        </ul>
      )}
    </nav>
  );

  const emptyList = list.q ? (
    <Empty>
      Nothing here holds “{list.q}” in its title or source. What you saved is in{" "}
      <a href={`/search?q=${encodeURIComponent(list.q)}`}>Search</a>.
    </Empty>
  ) : pendingOf(here) && list.view !== "saved" ? (
    <Empty>A new subscription is being read. Its entries appear here in a moment.</Empty>
  ) : list.view === "unread" ? (
    <Empty>
      You have read everything.{" "}
      <a href={placeHref({ ...list, view: "all", entry: null })}>Show all entries</a>. Entries leave
      30 days after they arrive unless you save them.
    </Empty>
  ) : list.view === "saved" ? (
    <Empty>Nothing saved from here yet. Saved entries become items in your library.</Empty>
  ) : list.source ? (
    <Empty>No entries from this source yet. New ones appear here after its next check.</Empty>
  ) : (
    <Empty>No entries yet. New ones appear here after the next check.</Empty>
  );

  const listPane = (
    <div className="feed-list">
      <div className="feed-list-head">
        {panes < 3 ? (
          <h2>
            <button
              ref={sourcesToggle}
              type="button"
              className="sources-toggle"
              aria-expanded={sourcesOpen}
              aria-controls={sourcesId}
              onClick={() => setSourcesOpen((open) => !open)}
            >
              <span className="visually-hidden">Sources:</span>{" "}
              <span className="list-title">{listTitle}</span>
              <Icon name="down" size={16} />
            </button>
          </h2>
        ) : (
          <h2>{listTitle}</h2>
        )}
        {pickingSource ? null : (
          <div className="feed-list-actions">
            <button
              type="button"
              className="icon-button"
              aria-label="Check for new entries"
              title="Check for new entries"
              aria-keyshortcuts="r"
              aria-busy={refreshing}
              disabled={refreshing}
              onClick={checkList}
            >
              <Icon name="refresh" size={18} />
            </button>
            {/* It takes the whole list, which a searched one does not show. */}
            {list.q ? null : (
              <button
                type="button"
                className="small"
                disabled={unreadHere === 0 || newest === 0}
                onClick={() => askMarkAll(listScope)}
              >
                Mark all as read
              </button>
            )}
          </div>
        )}
      </div>
      {pickingSource ? sourcesPane : null}
      {/* The entries stay in the page while a source is picked, so the list keeps its place. */}
      <div className="feed-entries" hidden={pickingSource}>
        <div className="feed-views">
          <nav className="view-tabs" aria-label="Entry views">
            {VIEWS.map((v) => (
              <a
                key={v.view}
                href={placeHref({ ...list, view: v.view, entry: null })}
                aria-current={v.view === list.view ? "page" : undefined}
              >
                {v.label}
                {v.view === "unread" && unreadHere > 0 ? (
                  <span className="count"> {unreadHere}</span>
                ) : null}
              </a>
            ))}
          </nav>
          <button
            ref={findButton}
            type="button"
            className="icon-button"
            aria-label={`Find in ${listTitle}`}
            title="Find in this list"
            aria-expanded={finding}
            onClick={() => (finding ? stopFinding() : setFindOpen(true))}
          >
            <Icon name="search" size={18} />
          </button>
        </div>
        {finding ? (
          <search className="feed-find">
            <label>
              <span className="visually-hidden">Find in {listTitle}</span>
              <input
                // biome-ignore lint/a11y/noAutofocus: it was asked for with the button beside it.
                autoFocus={findOpen}
                type="search"
                placeholder="Words of a title or a source"
                maxLength={200}
                autoComplete="off"
                enterKeyHint="search"
                value={words}
                onChange={(event) => typeWords(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  event.preventDefault();
                  stopFinding();
                }}
              />
            </label>
          </search>
        ) : null}
        {/* In the page before it has words, so a screen reader hears them. */}
        <div role="status" className="new-entries">
          {waiting && shown ? (
            <button type="button" onClick={() => void run(showNew)}>
              {waiting.more ? `More than ${newEntries(waiting.count)}` : newEntries(waiting.count)}
            </button>
          ) : null}
        </div>
        {shown === null ? (
          entriesError ? (
            <Failure message={entriesError} onRetry={() => void firstEntries()} />
          ) : (
            <Loading rows={6} />
          )
        ) : shown.length === 0 ? (
          emptyList
        ) : (
          <ul aria-label="Entries" className="entry-rows">
            {shown.map((entry) => {
              const source = byId.get(entry.sourceId);
              return (
                <EntryRow
                  key={entry.id}
                  entry={entry}
                  href={entryHref(entry)}
                  current={entry.id === openId}
                  source={source ? sourceName(source) : (entry.sourceTitle ?? "")}
                  iconUrl={source?.iconUrl ?? null}
                  onAct={onAct}
                />
              );
            })}
          </ul>
        )}
        {next && shown ? <MoreRows onMore={() => void run(() => loadMore(next))} /> : null}
      </div>
    </div>
  );

  const articlePane = openId ? (
    <PeriodicalsArticle
      api={api}
      entryId={openId}
      entry={opened}
      source={opened ? byId.get(opened.sourceId) : undefined}
      sourcesKnown={sources !== null || sourcesError !== null}
      listHref={placeHref(list)}
      prevHref={prev ? entryHref(prev) : null}
      nextHref={nextRow && openId ? entryHref(nextRow) : null}
      actions={article}
      onEntry={(entry) => changed(entry, opened)}
      onePane={panes === 1}
      wait={steppedTo === openId ? SETTLE_MS : 0}
      onBack={backToList}
      navigate={navigate}
      entryError={openError}
      onRetryEntry={() => setOpenAttempt((n) => n + 1)}
    />
  ) : (
    <div className="feed-article feed-article-empty">
      <p className="muted">
        {rows.length
          ? "Pick an entry to read it here. j and k move along the list."
          : "Entries open here."}
      </p>
    </div>
  );

  const editingSource = editing ? (byId.get(editing.source.id) ?? editing.source) : null;

  /** Why nothing is here, when neither the subscriptions nor the entries could be loaded. */
  const down = sources === null && sourcesError && shown === null && !opened ? entriesError : null;
  const loadAgain = () => {
    setSourcesError(null);
    loadSources().catch((e) => setSourcesError((e as Error).message));
    void firstEntries();
    setOpenAttempt((n) => n + 1);
  };

  return (
    <section
      ref={block}
      // With nothing loaded the page is its title over the one failure, at an entry's address
      // too: on a phone an open entry is the whole screen, and there is no entry to be that.
      className={openId && !down ? "periodicals entry-open" : "periodicals"}
      data-panes={panes}
    >
      <PageHeader title="Feeds">
        {/* With nothing subscribed the page is its empty state, which offers these itself; with
            nothing loaded there is nothing they could do. */}
        {offers && !down ? (
          <>
            <button type="button" className="primary" onClick={askToSubscribe}>
              Subscribe…
            </button>
            {lists.length ? (
              <Menu label="More for Feeds">
                {lists.map((c) => (
                  <button key={`import:${c.kind}`} type="button" onClick={() => pickList(c)}>
                    Import {c.listFormat?.name}…
                  </button>
                ))}
                {lists.map((c) => (
                  <button
                    key={`export:${c.kind}`}
                    type="button"
                    onClick={() => void exportList(c.kind)}
                  >
                    Export {c.listFormat?.name}
                  </button>
                ))}
              </Menu>
            ) : null}
          </>
        ) : null}
      </PageHeader>
      <input
        ref={fileInput}
        type="file"
        hidden
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void importFile(file);
        }}
      />
      {error && !subscribing && !editing && !renaming ? <p role="alert">{error}</p> : null}
      {subscribing ? (
        <SubscribeDialog
          api={api}
          connectors={connectors}
          problem={connectors.length ? null : connectorsError}
          onRetry={loadConnectors}
          onClose={() => setSubscribing(false)}
          sources={sources ?? []}
          onSubscribed={loadSources}
          onShow={(id) =>
            navigate(
              placeHref({
                source: id,
                folder: null,
                // Nothing of a new source is saved yet.
                view: list.view === "saved" ? "unread" : list.view,
                entry: null,
              }),
            )
          }
        />
      ) : null}
      {editingSource && editing ? (
        <SourceDialog
          source={editingSource}
          field={editing.field}
          folders={folders.map(([name]) => name)}
          onClose={() => setEditing(null)}
          onSave={async (update) => {
            const saved = await api.updateSource(editingSource.id, update);
            setSources((all) => all?.map((s) => (s.id === saved.id ? saved : s)) ?? null);
            setEditing(null);
            if (update.content !== undefined) setOpened((open) => (open ? { ...open } : open));
          }}
        />
      ) : null}
      {renaming ? (
        <FolderDialog
          folder={renaming}
          folders={folders.map(([name]) => name)}
          onClose={() => setRenaming(null)}
          onSave={async (name) => {
            await api.updateFolder(renaming, name);
            setRenaming(null);
            setSources(
              (all) =>
                all?.map((s) => (s.folder === renaming ? { ...s, folder: name } : s)) ?? null,
            );
            if (collapsed.includes(renaming) && !collapsed.includes(name)) toggleFolder(name);
            if (list.folder === renaming)
              navigate(placeHref({ ...place, folder: name }), { keepScroll: true, replace: true });
            await loadSources();
          }}
        />
      ) : null}
      {confirmAll ? (
        <Dialog title="Mark all as read" onClose={() => setConfirmAll(null)}>
          <div className="stack-form">
            <p>
              Mark {confirmAll.unread} entries in {confirmAll.title} as read? That many cannot be
              undone. Entries that arrive from now on stay unread.
            </p>
            <div className="page-actions">
              <button type="button" onClick={() => setConfirmAll(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => void markAllRead(confirmAll)}
              >
                Mark as read
              </button>
            </div>
          </div>
        </Dialog>
      ) : null}
      {leaving ? (
        <UnsubscribeDialog
          source={leaving}
          onClose={() => setLeaving(null)}
          onUnsubscribe={() => unsubscribe(leaving)}
        />
      ) : null}
      {imported ? (
        <ImportReport
          sources={imported === "working" ? null : imported}
          onClose={() => setImported(null)}
        />
      ) : null}

      {down ? (
        // Nothing of Feeds could be loaded: said once, where its panes would be, with one
        // Try again for all of it (decision 909). Each pane said it for itself before, up to
        // three times side by side, each with a button of its own.
        <Failure message={down} onRetry={loadAgain} />
      ) : waitingForNone ? (
        <Loading rows={3} label="Loading subscriptions…" />
      ) : none && !openId ? (
        // Nothing subscribed: no list, no tabs and no panes over nothing, only what Feeds
        // is and the two ways to begin (decision 901).
        <Empty
          action={
            <>
              <button type="button" className="primary" onClick={askToSubscribe}>
                Subscribe…
              </button>
              {lists.map((c) => (
                <button key={`import:${c.kind}`} type="button" onClick={() => pickList(c)}>
                  Import {c.listFormat?.name}…
                </button>
              ))}
            </>
          }
        >
          No subscriptions yet. Subscribe to feeds and sites, or import a list from another reader:
          the Librarian reads every entry and promotes its picks to Acquisitions, and you can save
          anything yourself. Entries leave after 30 days unless you save them.
        </Empty>
      ) : (
        <div className="feed-panes">
          {panes === 3 ? sourcesPane : null}
          {listPane}
          {articlePane}
        </div>
      )}
    </section>
  );
}

/** An unread count: the number, read out as "3 unread". */
function Count({ n }: { n: number }) {
  return (
    <>
      {" "}
      <span className="count">
        {n}
        <span className="visually-hidden"> unread</span>
      </span>
    </>
  );
}

/** More rows load when the end of the list comes into view; the button is there for keys. */
function MoreRows({ onMore }: { onMore: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const latest = useRef(onMore);
  latest.current = onMore;
  useEffect(() => {
    const element = button.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((seen) => {
      if (seen.some((s) => s.isIntersecting)) latest.current();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <button ref={button} type="button" className="more-rows" onClick={onMore}>
      More entries
    </button>
  );
}
