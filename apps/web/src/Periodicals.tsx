import type {
  ConnectorInfo,
  Entry,
  EntryView,
  ImportedSource,
  Source,
  SourceContent,
} from "@library/schema";
import {
  type FormEvent,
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
import { Icon } from "./Icon";
import { Dialog, Empty, Failure, Loading, Menu, PageHeader } from "./Layout";
import { type ArticleActions, PeriodicalsArticle, SourceIcon } from "./PeriodicalsArticle";
import { type Place, placeHref, rememberView, sameList } from "./periodicals-place";
import { usePageTitle } from "./title";
import { Time } from "./when";

function sourceName(source: Source): string {
  return source.title ?? source.address;
}

function statusLine(source: Source): string {
  if (source.status === "pending") return "Checking for the first time…";
  if (source.status === "failing") return `Not working: ${source.error ?? "unknown error"}`;
  return `${source.unreadCount} unread`;
}

/** How often the page looks again while a new source is being checked for the first time. */
export const CHECK_POLL_MS = 3000;
/** How long the page keeps looking while a check is still pending. */
export const CHECK_POLL_LIMIT_MS = 2 * 60_000;
/** After `r`, the list is read again once the checks had time to run. */
export const REFRESH_AFTER_MS = 4000;
/** Folders the owner collapsed, remembered on the device. */
const COLLAPSED_KEY = "periodicals.collapsed";

const VIEWS: { view: EntryView; label: string }[] = [
  { view: "unread", label: "Unread" },
  { view: "all", label: "All" },
  { view: "saved", label: "Saved" },
];

const CONTENT_SETTINGS: { value: SourceContent; label: string; help: string }[] = [
  {
    value: "auto",
    label: "Automatic",
    help: "Whole posts open as the feed sends them; openings and links open as their page.",
  },
  { value: "feed", label: "Feed", help: "Always what the feed sends." },
  { value: "page", label: "Full page", help: "Always the page, as Ink & Wit reads it." },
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

function readCollapsed(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((f) => typeof f === "string") : [];
  } catch {
    return [];
  }
}

type SourceEdit = { source: Source; field: "title" | "folder" | "content" };

/**
 * How many panes Periodicals shows, from the width it has beside the sidebar (decision 786):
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
 * Periodicals as a feed reader (epic #152): sources and folders, the entry list and the open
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
  navigate: (href: string) => void;
}) {
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [kind, setKind] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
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
  const [confirmAll, setConfirmAll] = useState(false);
  const [imported, setImported] = useState<ImportedSource[] | null>(null);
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
  const { source: listSource, folder: listFolder, view: listView } = place;
  const list = useMemo<Place>(
    () => ({ source: listSource, folder: listFolder, view: listView, entry: null }),
    [listSource, listFolder, listView],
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

  const loadSources = useCallback(
    () =>
      api.sources().then((answer) => {
        setSources(answer.sources);
        setSourcesError(null);
      }),
    [api],
  );
  const query = useMemo(
    () => ({
      view: list.view,
      ...(list.source ? { source: list.source } : {}),
      ...(list.folder ? { folder: list.folder } : {}),
    }),
    [list],
  );
  // When the list's first page was answered, by the server's clock: Mark all as read takes what
  // had arrived by then.
  const [loadedAt, setLoadedAt] = useState(0);
  // The list on screen now: an answer for a list the owner has left is dropped.
  const currentList = useRef(list);
  currentList.current = list;
  // The next page being fetched: the button, its observer and j at the end can all ask for it.
  const loadingMore = useRef<string | null>(null);
  // Bumped by each fresh load of the list: a next page asked for before a refresh belongs to the
  // list the refresh replaced, and is dropped (#275).
  const loads = useRef(0);
  const loadEntries = useCallback(
    async (before?: string) => {
      if (before && loadingMore.current === before) return;
      if (before) loadingMore.current = before;
      const load = before ? loads.current : ++loads.current;
      let page: Awaited<ReturnType<Api["entries"]>>;
      try {
        page = await api.entries({ ...query, ...(before ? { before } : {}) });
      } finally {
        if (before && loadingMore.current === before) loadingMore.current = null;
      }
      if (!sameList(currentList.current, list) || load !== loads.current) return;
      if (!before) setLoadedAt(page.asOf ?? 0);
      setEntries((shown) => {
        if (!before || !shown) return page.entries;
        const ids = new Set(shown.map((e) => e.id));
        return [...shown, ...page.entries.filter((e) => !ids.has(e.id))];
      });
      setEntriesOf(list);
      setNext(page.next);
    },
    [api, query, list],
  );

  useEffect(() => {
    void run(async () => {
      const answer = await api.connectors();
      setConnectors(answer.connectors);
      setKind((current) => current || (answer.connectors[0]?.kind ?? ""));
    });
    loadSources().catch((e) => setSourcesError((e as Error).message));
  }, [api, run, loadSources]);

  // A new list starts again, so a failure shows in place of the entries.
  const firstEntries = useCallback(async () => {
    setEntriesError(null);
    setEntries(null);
    setNext(null);
    try {
      await loadEntries();
    } catch (e) {
      if (sameList(currentList.current, list)) setEntriesError((e as Error).message);
    }
  }, [loadEntries, list]);
  useEffect(() => {
    void firstEntries();
  }, [firstEntries]);

  // A source being checked for the first time fills in on its own: look again until it is done.
  const checking = sources?.some((s) => s.status === "pending") ?? false;
  useEffect(() => {
    if (!checking) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > CHECK_POLL_LIMIT_MS) return clearInterval(timer);
      void loadSources().catch(() => {});
    }, CHECK_POLL_MS);
    return () => clearInterval(timer);
  }, [checking, loadSources]);
  const wasChecking = useRef(false);
  useEffect(() => {
    if (wasChecking.current && !checking) void loadEntries().catch(() => {});
    wasChecking.current = checking;
  }, [checking, loadEntries]);

  const byId = useMemo(() => new Map((sources ?? []).map((s) => [s.id, s])), [sources]);
  const shown = entries && entriesOf && sameList(entriesOf, list) ? entries : null;

  /** An entry changed: its row and the unread counts follow. */
  const changed = useCallback((entry: Entry, before?: Entry | null) => {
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
      window.dispatchEvent(new Event("library:changed"));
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
    markedOpen.current = openId;
    if (opened.readAt !== null) return;
    const before = opened;
    api.markEntryRead(openId, true).then(
      (entry) => changed(entry, before),
      () => {},
    );
  }, [api, openId, opened, changed]);

  const rows = shown ?? [];
  const at = openId ? rows.findIndex((e) => e.id === openId) : -1;
  const entryHref = useCallback((entry: Entry) => placeHref({ ...list, entry: entry.id }), [list]);
  const prev = at > 0 ? rows[at - 1] : undefined;
  const nextRow = at >= 0 ? rows[at + 1] : openId ? undefined : rows[0];

  // Folders: each source has at most one; a folder exists while a source names it.
  const folders = useMemo(() => {
    const named = new Map<string, Source[]>();
    for (const source of sources ?? []) {
      if (!source.folder) continue;
      named.set(source.folder, [...(named.get(source.folder) ?? []), source]);
    }
    return [...named.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [sources]);
  const loose = (sources ?? []).filter((s) => !s.folder);
  const total = (sources ?? []).reduce((n, s) => n + s.unreadCount, 0);
  const unreadHere = list.source
    ? (byId.get(list.source)?.unreadCount ?? 0)
    : list.folder
      ? (folders.find(([name]) => name === list.folder)?.[1] ?? []).reduce(
          (n, s) => n + s.unreadCount,
          0,
        )
      : total;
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
  async function markAllRead() {
    setConfirmAll(false);
    await run(async () => {
      await api.markAllRead({
        before: newest,
        ...(list.source ? { source: list.source } : {}),
        ...(list.folder ? { folder: list.folder } : {}),
      });
      const at = Date.now();
      setEntries(
        (all) =>
          all?.map((e) =>
            e.readAt === null && e.createdAt <= newest ? { ...e, readAt: at } : e,
          ) ?? null,
      );
      setOpened((open) =>
        open && open.readAt === null && open.createdAt <= newest ? { ...open, readAt: at } : open,
      );
      await loadSources();
      window.dispatchEvent(new Event("library:changed"));
    });
  }

  const checkList = useCallback(() => {
    const ids = list.source
      ? [list.source]
      : (sources ?? []).filter((s) => !list.folder || s.folder === list.folder).map((s) => s.id);
    void run(async () => {
      await Promise.all(ids.map((id) => api.checkSource(id)));
      setTimeout(() => {
        void loadSources().catch(() => {});
        void loadEntries().catch(() => {});
      }, REFRESH_AFTER_MS);
    });
  }, [api, list, sources, run, loadSources, loadEntries]);

  // Feedbin's keys, on the Periodicals screens only (decision 439): `/` and `n` stay the shell's.
  // The handler is replaced in a layout effect on every render, so it reads the latest rows from
  // the moment they are on screen; a passive effect left a gap where a key saw the rows before.
  const onKeyRef = useRef<(event: KeyboardEvent) => void>(() => {});
  useLayoutEffect(() => {
    onKeyRef.current = (event: KeyboardEvent) => {
      if (typing(event) || subscribing || editing || confirmAll || imported) return;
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
          if (forward && next && at === rows.length - 1)
            void run(() => loadEntries(next ?? undefined));
          return;
        }
        event.preventDefault();
        navigate(entryHref(target));
        // The list follows the open row.
        requestAnimationFrame(() =>
          document
            .querySelector(`[data-entry="${CSS.escape(target.id)}"]`)
            ?.scrollIntoView?.({ block: "nearest" }),
        );
        return;
      }
      if (key === "A" && event.shiftKey) {
        event.preventDefault();
        if (unreadHere > 0 && newest > 0) setConfirmAll(true);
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
          navigate(placeHref(list));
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
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onKeyRef.current(event);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const connector = connectors.find((c) => c.kind === kind);
  const lists = connectors.filter((c) => c.listFormat);
  const askToSubscribe = () => {
    setError(null);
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

  async function subscribe(event: FormEvent) {
    event.preventDefault();
    if (!connector) return;
    await run(async () => {
      await api.subscribe(connector.kind, values);
      setValues({});
      setSubscribing(false);
      await loadSources();
    });
  }

  async function importFile(file: File) {
    await run(async () => {
      const report = await api.importSources(importKind.current, file);
      setImported(report.sources);
      await loadSources();
    });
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
    await run(async () => {
      await api.unsubscribe(source.id);
      if (list.source === source.id) navigate(placeHref({ ...list, source: null, entry: null }));
      await loadSources();
      await loadEntries();
    });
  }

  const subscribeForm = connector ? (
    <form onSubmit={subscribe} aria-label="Subscribe" className="stack-form">
      {connectors.length > 1 && (
        <label>
          Kind{" "}
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setValues({});
            }}
          >
            {connectors.map((c) => (
              <option key={c.kind} value={c.kind}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <small>{connector.description}</small>
      {connector.fields.map((field) => (
        <label key={field.name}>
          {field.label}
          <input
            type="text"
            inputMode={field.type === "url" ? "url" : "text"}
            required={field.required}
            placeholder={field.placeholder}
            value={values[field.name] ?? ""}
            onChange={(e) => setValues({ ...values, [field.name]: e.target.value })}
          />
          {field.help && <small>{field.help}</small>}
        </label>
      ))}
      {error && <p role="alert">{error}</p>}
      <div className="page-actions">
        <button type="submit" className="primary">
          Subscribe
        </button>
      </div>
    </form>
  ) : (
    <Loading rows={2} />
  );

  const sourceRow = (source: Source) => {
    const href = placeHref({ ...list, source: source.id, folder: null, entry: null });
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
          <button type="button" onClick={() => void run(() => api.checkSource(source.id))}>
            Check now
          </button>
          <button type="button" className="danger" onClick={() => void unsubscribe(source)}>
            Unsubscribe
          </button>
        </Menu>
      </li>
    );
  };

  const allHref = placeHref({ ...list, source: null, folder: null, entry: null });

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
                    href={placeHref({ ...list, source: null, folder, entry: null })}
                    aria-current={current ? "page" : undefined}
                  >
                    <span className="source-name">{folder}</span>
                    {count > 0 ? <Count n={count} /> : null}
                  </a>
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

  const emptyList =
    list.view === "unread" ? (
      <Empty>
        You have read everything.{" "}
        <a href={placeHref({ ...list, view: "all", entry: null })}>Show all entries</a>. Entries
        leave 30 days after they arrive unless you save them.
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
          <button
            type="button"
            className="small"
            disabled={unreadHere === 0 || newest === 0}
            onClick={() => setConfirmAll(true)}
          >
            Mark all as read
          </button>
        )}
      </div>
      {pickingSource ? sourcesPane : null}
      {/* The entries stay in the page while a source is picked, so the list keeps its place. */}
      <div className="feed-entries" hidden={pickingSource}>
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
              const name = source ? sourceName(source) : (entry.sourceTitle ?? "");
              const unread = entry.readAt === null;
              const current = entry.id === openId;
              return (
                <li
                  key={entry.id}
                  data-entry={entry.id}
                  className={[
                    "entry-row",
                    unread ? "unread" : "read",
                    current ? "current" : "",
                  ].join(" ")}
                >
                  <small className="meta">
                    <SourceIcon url={source?.iconUrl ?? null} name={name} />
                    <span className="entry-source">{name}</span>
                    <Time className="entry-age" at={entry.publishedAt ?? entry.createdAt} />
                  </small>
                  <a
                    className="item-title"
                    href={entryHref(entry)}
                    aria-current={current ? "true" : undefined}
                  >
                    {unread ? (
                      <span className="unread-dot">
                        <span className="visually-hidden">Unread: </span>
                      </span>
                    ) : null}
                    {entry.title ?? entry.url}
                  </a>
                  {entry.summary ? <p className="summary">{entry.summary}</p> : null}
                  {entry.state === "saved" ? <small className="entry-saved">Saved</small> : null}
                </li>
              );
            })}
          </ul>
        )}
        {next && shown ? <MoreRows onMore={() => void run(() => loadEntries(next))} /> : null}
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
      <PageHeader title="Periodicals">
        {/* With nothing subscribed the page is its empty state, which offers these itself; with
            nothing loaded there is nothing they could do. */}
        {offers && !down ? (
          <>
            <button type="button" className="primary" onClick={askToSubscribe}>
              Subscribe…
            </button>
            {lists.length ? (
              <Menu label="More for Periodicals">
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
      {error && !subscribing && !editing ? <p role="alert">{error}</p> : null}
      {subscribing ? (
        <Dialog
          title="Subscribe"
          onClose={() => {
            setError(null);
            setSubscribing(false);
          }}
        >
          {subscribeForm}
        </Dialog>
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
      {confirmAll ? (
        <Dialog title="Mark all as read" onClose={() => setConfirmAll(false)}>
          <div className="stack-form">
            <p>
              Mark {unreadHere} {unreadHere === 1 ? "entry" : "entries"} in {listTitle} as read?
              Entries that arrive from now on stay unread.
            </p>
            <div className="page-actions">
              <button type="button" onClick={() => setConfirmAll(false)}>
                Cancel
              </button>
              <button type="button" className="primary" onClick={() => void markAllRead()}>
                Mark as read
              </button>
            </div>
          </div>
        </Dialog>
      ) : null}
      {imported ? <ImportReport sources={imported} onClose={() => setImported(null)} /> : null}

      {down ? (
        // Nothing of Periodicals could be loaded: said once, where its panes would be, with one
        // Try again for all of it (decision 909). Each pane said it for itself before, up to
        // three times side by side, each with a button of its own.
        <Failure message={down} onRetry={loadAgain} />
      ) : waitingForNone ? (
        <Loading rows={3} label="Loading subscriptions…" />
      ) : none && !openId ? (
        // Nothing subscribed: no list, no tabs and no panes over nothing, only what Periodicals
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

/** Rename, folder or content setting of one source. */
function SourceDialog({
  source,
  field,
  folders,
  onClose,
  onSave,
}: {
  source: Source;
  field: SourceEdit["field"];
  folders: string[];
  onClose: () => void;
  onSave: (update: {
    title?: string | null;
    folder?: string | null;
    content?: SourceContent;
  }) => Promise<void>;
}) {
  const [title, setTitle] = useState(source.title === source.feedTitle ? "" : (source.title ?? ""));
  const [folder, setFolder] = useState(source.folder ?? "");
  const [content, setContent] = useState<SourceContent>(source.content);
  const [error, setError] = useState<string | null>(null);
  const name = sourceName(source);

  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      setError(null);
      if (field === "title") await onSave({ title: title.trim() || null });
      else if (field === "folder") await onSave({ folder: folder.trim() || null });
      else await onSave({ content });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const heading =
    field === "title" ? `Rename ${name}` : field === "folder" ? `Folder for ${name}` : name;
  return (
    <Dialog title={heading} onClose={onClose}>
      <form className="stack-form" onSubmit={submit} aria-label={heading}>
        {field === "title" ? (
          <label>
            Name
            <input
              type="text"
              maxLength={200}
              value={title}
              placeholder={source.feedTitle ?? source.address}
              onChange={(e) => setTitle(e.target.value)}
            />
            <small>Leave it empty to use the feed's own title.</small>
          </label>
        ) : field === "folder" ? (
          <label>
            Folder
            <input
              type="text"
              maxLength={100}
              list="periodicals-folders"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
            />
            <datalist id="periodicals-folders">
              {folders.map((f) => (
                <option key={f} value={f} />
              ))}
            </datalist>
            <small>A source is in one folder at most. Leave it empty to take it out.</small>
          </label>
        ) : (
          <fieldset className="choice-list">
            <legend>Open entries as</legend>
            {CONTENT_SETTINGS.map((option) => (
              <label key={option.value}>
                <input
                  type="radio"
                  name="content"
                  value={option.value}
                  checked={content === option.value}
                  onChange={() => setContent(option.value)}
                />
                <span>
                  <strong>{option.label}</strong> <small>{option.help}</small>
                </span>
              </label>
            ))}
          </fieldset>
        )}
        {error ? <p role="alert">{error}</p> : null}
        <div className="page-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const OUTCOME: Record<ImportedSource["outcome"], string> = {
  added: "Added",
  subscribed: "Already subscribed",
  refused: "Not added",
};

/** What an import did, per source in the file. */
function ImportReport({ sources, onClose }: { sources: ImportedSource[]; onClose: () => void }) {
  const added = sources.filter((s) => s.outcome === "added").length;
  return (
    <Dialog title="Import" onClose={onClose}>
      <div className="stack-form">
        <p role="status">
          {added} of {sources.length} {sources.length === 1 ? "subscription" : "subscriptions"}{" "}
          added. New ones fill in after their first check.
        </p>
        <ul className="import-report" aria-label="Imported subscriptions">
          {sources.map((s) => (
            <li key={s.address}>
              <span className="grow">{s.title ?? s.address}</span>
              <small className={s.outcome === "refused" ? "refused" : undefined}>
                {OUTCOME[s.outcome]}
                {s.reason ? `: ${s.reason}` : ""}
              </small>
            </li>
          ))}
        </ul>
        <div className="page-actions">
          <button type="button" className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Dialog>
  );
}
