/**
 * The app shell (milestone 15, decision 296). The app has four sections (decision 850): Reading,
 * Reference, Feeds and the Librarian, whose Bulletin, Chat and Encyclopedia sit under it. On
 * desktop the plate sidebar lists the four, with counts where they mean something, and below them
 * Collections and the Writing desk. On phones a top bar and a tab bar of the four and More. Signed out,
 * there is no shell at all, only the welcome screen. Add (`n`) and Search (`/`) work from anywhere.
 */
import type { Collection, Me } from "@library/schema";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AddDialog } from "./AddDialog";
import { Account } from "./account";
import { useAction } from "./action";
import { Status } from "./announce";
import type { Api } from "./api";
import { ApiCommitMark } from "./BuildInfo";
import { sharedText } from "./capture";
import { keptDrafts, sendKeptDrafts, useKeptDrafts } from "./draft-words";
import { ADD, CARDS_CHANGED, CHANGED, COLLECTIONS_CHANGED } from "./events";
import { SignIn } from "./Home";
import { Icon, type IconName } from "./Icon";
import { forPage, isEscape, useShortcuts } from "./keys";
import { Failure, useMenuKeys } from "./Layout";
import { libraryPlace } from "./Library";
import { onLaunchedFiles } from "./launch";
import { useModalLayer } from "./layer";
import { Notices } from "./Notices";
import { newestAction, runNotice } from "./notify";
import { OutboxNotice, SignOutCheck, useOutbox, useWaitingCount } from "./OutboxNotice";
import { useKeepReadingShelf, useOnline } from "./offline";
import { setBadge } from "./push";
import { signOutHere, signOutSteps } from "./sign-out";
import { placeFor, usePlaceTitle } from "./title";
import { typeAhead, typedAhead } from "./type-ahead";
import { Lockup, Wordmark } from "./Wordmark";

type Place = { href: string; label: string; icon: IconName; count?: keyof Counts };
type Counts = { reading: number; unread: number; cards: number };

/** The four sections (decision 850); the Librarian's three places are listed under it. */
const SECTIONS: (Place & { under?: Place[] })[] = [
  { href: "/", label: "Reading", icon: "library", count: "reading" },
  { href: "/reference", label: "Reference", icon: "book" },
  { href: "/periodicals", label: "Feeds", icon: "periodicals", count: "unread" },
  {
    href: "/bulletin",
    label: "Librarian",
    icon: "chat",
    under: [
      { href: "/bulletin", label: "Bulletin", icon: "bulletin", count: "cards" },
      { href: "/chat", label: "Chat", icon: "chat" },
      { href: "/encyclopedia", label: "Encyclopedia", icon: "book" },
    ],
  },
];

/** The Librarian's places: its section is current on any of them. */
export const LIBRARIAN_PLACES = ["/bulletin", "/chat", "/encyclopedia"];

/**
 * The phone's tab bar: the four sections and More (decision 850).
 * A tab with `news` carries a dot while there is something new behind it: unread entries, new
 * Bulletin cards (#378). The sidebar gives the numbers; the tab bar has room for a dot.
 */
const TABS: {
  href: string;
  label: string;
  icon: IconName;
  also?: string[];
  news?: { count: keyof Counts; word: string };
}[] = [
  { href: "/", label: "Reading", icon: "library" },
  { href: "/reference", label: "Reference", icon: "book" },
  {
    href: "/periodicals",
    label: "Feeds",
    icon: "periodicals",
    news: { count: "unread", word: "unread" },
  },
  {
    href: "/bulletin",
    label: "Librarian",
    icon: "chat",
    also: LIBRARIAN_PLACES,
    news: { count: "cards", word: "new on the Bulletin" },
  },
];

/**
 * Whether an address is in a place. An item is in the section it was opened from, Reading or
 * Reference (the place its Back button returns to, `from`).
 */
export function isCurrent(path: string, href: string, from = libraryPlace()) {
  const item = path.startsWith("/items/");
  if (href === "/") return path === "/" || (item && !from.startsWith("/reference"));
  if (href === "/reference" && item) return from.startsWith("/reference");
  return path === href || path.startsWith(`${href}/`);
}

const current = (path: string, href: string) => (isCurrent(path, href) ? "page" : undefined);

function AccountMenu({
  api,
  me,
  path,
  adminUrl,
}: {
  api: Api;
  me: Me;
  path: string;
  adminUrl?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState(false);
  const online = useOnline();
  const waitingCount = useWaitingCount(api, me.id);
  // A sign-out step that fails is said here, instead of rejecting unseen (#274).
  const { run: attempt, failed } = useAction({ say: "here" });
  const [signOutFailed, setSignOutFailed] = useState(false);
  async function signOut(discardWaiting = false) {
    setSignOutFailed(false);
    if (await signOutHere(signOutSteps(api, me.id), discardWaiting)) {
      window.location.assign("/");
      return;
    }
    // Offline, or the API did not answer: still signed in, and nothing on the device changed.
    setAsk(false);
    setSignOutFailed(true);
  }
  async function sendThenSignOut() {
    await api.outbox?.send();
    await sendKeptDrafts(api, me.id, true);
    const left = ((await api.outbox?.waitingCount()) ?? 0) + keptDrafts(me.id).length;
    if (left === 0) await signOut();
  }
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = useRef<HTMLDivElement>(null);
  // As any menu: the keyboard goes into it, and back to the button on Escape (#862).
  useMenuKeys(open, items, button, () => setOpen(false));
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes when the page changes.
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    // At the foot of a phone's menu, the opened account menu is scrolled into sight.
    root.current?.scrollIntoView?.({ block: "nearest" });
    const onClick = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    // On click, not on press: closing the menu moves what is under the pointer in a phone's menu,
    // and the press would then land on something else.
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [open]);
  return (
    <div className="account" ref={root}>
      {/* Drawn at the end of the document, not here in the sidebar (decision 913): in here it
          took the plate's white for its words and its focus ring, on its own white card, and on
          a phone the sheet it would be part of slides and clips it. */}
      {ask && waitingCount > 0
        ? createPortal(
            <SignOutCheck
              count={waitingCount}
              online={online}
              onSend={() => void attempt(sendThenSignOut)}
              onStay={() => setAsk(false)}
              onDiscard={() => void attempt(() => signOut(true))}
            />,
            document.body,
          )
        : null}
      {signOutFailed ? (
        <p role="alert" className="failure sign-out-failed">
          Could not sign out: signing out needs the network. Try again when you are online.
        </p>
      ) : null}
      {/* One panel: open, the menu and the button share a surface, so it reads as popping out. */}
      <div className="account-panel" data-open={open}>
        {open ? (
          // A link of the same page (Membership, from one of its parts) closes it too.
          // biome-ignore lint/a11y/useKeyWithClickEvents: keys reach the items themselves.
          // biome-ignore lint/a11y/noStaticElementInteractions: the items are buttons and links.
          <div
            className="account-menu"
            ref={items}
            onClick={(event) => {
              if ((event.target as Element).closest("a[href]")) setOpen(false);
            }}
          >
            <a className="nav" href="/membership" aria-current={current(path, "/membership")}>
              Membership
            </a>
            <a className="nav" href="/activity" aria-current={current(path, "/activity")}>
              Activity
            </a>
            <a className="nav" href="/deleted" aria-current={current(path, "/deleted")}>
              Deleted
            </a>
            {/* The admin's work is on a site of its own, which asks for the passkey again
                (decision 762): the app only points there, and has no admin page (decision 871). */}
            {me.admin && adminUrl ? (
              <a className="nav" href={adminUrl}>
                Admin portal
              </a>
            ) : null}
            <button
              type="button"
              className="nav"
              onClick={() => {
                // What asks about them gives the keyboard back to the button.
                button.current?.focus();
                // Changes waiting to be sent are never thrown away without asking (decision 484).
                if (waitingCount > 0) setAsk(true);
                else void attempt(() => signOut());
              }}
            >
              Sign out
            </button>
            {failed ? <p role="alert">Could not sign out: {failed}</p> : null}
          </div>
        ) : null}
        <button
          ref={button}
          type="button"
          className="account-button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="avatar" aria-hidden="true">
            {me.name.slice(0, 1).toUpperCase()}
          </span>
          <span className="account-name">{me.name}</span>
          <Icon name="down" size={16} />
        </button>
      </div>
    </div>
  );
}

/** How often the counts refresh while the app is open. */
export const COUNTS_MS = 60_000;

/**
 * Reading count, unread entries and new cards; each is left out when it cannot be read. They are
 * read when the account loads, every minute, when the window regains focus and after a save, not
 * on every page change; they are cleared when the account goes. The count of new cards is also
 * read again when the board says cards were seen or one left it.
 */
function useCounts(api: Api, me: Me | null | undefined): Partial<Counts> {
  const [counts, setCounts] = useState<Partial<Counts>>({});
  useEffect(() => {
    setCounts({});
    if (!me) return;
    let live = true;
    const set = (patch: Partial<Counts>) => live && setCounts((c) => ({ ...c, ...patch }));
    // A card is new until the board has shown it (decision 823), so this is what is unread.
    const loadCards = () => {
      api.bulletin().then(
        // The day's changes card is not shown (it is under Recent changes), so it is not counted.
        (b) =>
          set({
            cards: b.cards.filter((c) => c.state === "new" && c.kind !== "changes").length,
          }),
        () => {},
      );
    };
    const load = () => {
      api.shelves().then(
        (s) => set({ reading: s.reading }),
        () => {},
      );
      api.sources().then(
        (s) => set({ unread: s.sources.reduce((n, source) => n + source.unreadCount, 0) }),
        () => {},
      );
      loadCards();
    };
    load();
    const timer = setInterval(load, COUNTS_MS);
    window.addEventListener("focus", load);
    window.addEventListener("library:saved", load);
    window.addEventListener(CHANGED, load);
    window.addEventListener(CARDS_CHANGED, loadCards);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", load);
      window.removeEventListener("library:saved", load);
      window.removeEventListener(CHANGED, load);
      window.removeEventListener(CARDS_CHANGED, loadCards);
    };
  }, [api, me]);
  return counts;
}

/** The width under which riso.css makes the sidebar a sheet behind More (keep the two in step). */
const PHONE = "(max-width: 800px)";

export function Shell({
  api,
  path,
  search = "",
  children,
  navigate = (to, options) =>
    options?.replace ? window.location.replace(to) : window.location.assign(to),
  adminUrl,
}: {
  api: Api;
  path: string;
  /** The address's query (`?url=...` on `/share`), so a second share while on `/share` is read. */
  search?: string;
  children: ReactNode;
  /** The admin portal's address, which an admin's account menu links to. */
  adminUrl?: string;
  /**
   * Goes to a page inside the app without reloading it (the router's navigate). With `replace`
   * the page left gives up its place in the history.
   */
  navigate?: (to: string, options?: { replace: boolean }) => void;
}) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  // A failed account check that is not "signed out" (a network or server error): Try again.
  const [meError, setMeError] = useState<string | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [saving, setSaving] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const counts = useCounts(api, me);
  // The tab's title names the place (decision 785); signed out, it names the form on the card.
  usePlaceTitle(
    me === null
      ? path.startsWith("/register")
        ? "Join"
        : path === "/confirm" ||
            path === "/confirm-email" ||
            path === "/recover" ||
            path === "/sign-up"
          ? placeFor(path)
          : "Sign in"
      : me
        ? placeFor(path)
        : null,
  );
  // The app badge is the number of new Bulletin cards (decision 528).
  useEffect(() => {
    if (counts.cards !== undefined) setBadge(counts.cards);
  }, [counts.cards]);
  const online = useOnline();
  const keys = useShortcuts();
  useKeepReadingShelf(api, me?.id ?? null);
  useOutbox(api, me?.id ?? null);
  useKeptDrafts(api, me?.id ?? null);
  // Shown in the phone's top bar and the sidebar; said once, by the status line in the content.
  const offlineBadge = online ? null : (
    <span className="offline-badge" aria-hidden="true">
      Offline
    </span>
  );

  useEffect(() => {
    const load = () =>
      api.me().then(
        (m) => {
          setMeError(null);
          setMe(m ?? null);
        },
        (e: Error) => setMeError(e.message),
      );
    void load();
    window.addEventListener("library:signed-in", load);
    return () => window.removeEventListener("library:signed-in", load);
  }, [api]);

  // Collections are listed most recently used first; reload when the page changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloads when the page changes.
  useEffect(() => {
    if (!me) return;
    // An older list that comes late is not shown, and a list that cannot be read (offline) keeps
    // the one shown (#275).
    let current = true;
    const load = () =>
      void api
        .listCollections()
        .then((list) => current && setCollections(list.collections))
        .catch(() => {});
    load();
    window.addEventListener(COLLECTIONS_CHANGED, load);
    return () => {
      current = false;
      window.removeEventListener(COLLECTIONS_CHANGED, load);
    };
  }, [api, me, path]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: closes when the page changes.
  useEffect(() => setDrawer(false), [path]);
  // The Add dialog opens over the page, never over the drawer (#276).
  useEffect(() => {
    if (saving) setDrawer(false);
  }, [saving]);

  // The phone's drawer (#276): focus goes into it, Tab stays in it, Escape closes it, and focus
  // goes back to More. What it lies over is out of reach meanwhile (#865), More among it, so the
  // focus goes back once the drawer is closed and not at the press that closes it.
  const sidebar = useRef<HTMLElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  useModalLayer(sidebar, drawer);
  useEffect(() => {
    if (!drawer) return;
    const nav = sidebar.current;
    nav?.querySelector<HTMLElement>(".drawer-close")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (isEscape(e)) {
        setDrawer(false);
        return;
      }
      if (e.key !== "Tab" || !nav) return;
      const all = [
        ...nav.querySelectorAll<HTMLElement>(
          "a[href], button:not(:disabled), input:not(:disabled), [tabindex='0']",
        ),
      ].filter((el) => !el.closest("[hidden]"));
      const head = all[0];
      const tail = all[all.length - 1];
      if (!all.includes(document.activeElement as HTMLElement)) {
        (e.shiftKey ? tail : head)?.focus();
        e.preventDefault();
      } else if (e.shiftKey && document.activeElement === head) {
        tail?.focus();
        e.preventDefault();
      } else if (!e.shiftKey && document.activeElement === tail) {
        head?.focus();
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    // The window grew past the phone's width (a tablet turned, a window widened): the sidebar is
    // the desktop's again, so the drawer and its Tab trap close.
    const phone = typeof window.matchMedia === "function" ? window.matchMedia(PHONE) : null;
    const widened = () => {
      if (!phone?.matches) setDrawer(false);
    };
    phone?.addEventListener("change", widened);
    return () => {
      window.removeEventListener("keydown", onKey);
      phone?.removeEventListener("change", widened);
      // Closed with focus inside (a link followed): it would fall to the page's start once the
      // drawer is hidden, so it goes back to More.
      if (nav?.contains(document.activeElement)) more.current?.focus();
    };
  }, [drawer]);

  // `/share` is Add as an address (the app's "Add" shortcut and its share target): it opens the
  // Add dialog with what was shared filled in, and saves nothing until Save (decision 487).
  const [addInitial, setAddInitial] = useState<{ text?: string; files?: File[]; save?: boolean }>(
    {},
  );
  const [addKey, setAddKey] = useState(0);
  const addOpen = useRef(false);
  addOpen.current = saving;
  useEffect(() => {
    if (!me || path !== "/share") return;
    const params = new URLSearchParams(search);
    // Opened to open a file: the launch queue opens the dialog with it.
    if (params.get("open") === "file") return;
    // A new share replaces what the dialog holds: it is the owner's latest act.
    setAddInitial({ text: sharedText(params) });
    setAddKey((k) => k + 1);
    setSaving(true);
  }, [me, path, search]);
  // Files the installed app was asked to open (PDF, EPUB): uploaded as if dropped (decision 488).
  // Files opened while the Add dialog is open wait until it closes, so neither what is typed in
  // it nor its answer for earlier files is lost.
  const launched = useRef<File[][]>([]);
  const openFiles = useCallback((files: File[]) => {
    setAddInitial({ files, save: true });
    setAddKey((k) => k + 1);
    setSaving(true);
  }, []);
  useEffect(() => {
    if (!me) return;
    return onLaunchedFiles((files) => {
      if (addOpen.current) launched.current.push(files);
      else openFiles(files);
    });
  }, [me, openFiles]);
  const closeAdd = () => {
    const next = launched.current.shift();
    if (next) return openFiles(next);
    setSaving(false);
    setAddInitial({});
    // Its address leaves the history with it: Back would open the dialog again with the same link
    // (#867).
    if (window.location.pathname === "/share") navigate("/", { replace: true });
  };

  // A page that offers Add itself (an empty shelf) asks for the same dialog.
  useEffect(() => {
    if (!me) return;
    const open = () => setSaving(true);
    window.addEventListener(ADD, open);
    return () => window.removeEventListener(ADD, open);
  }, [me]);

  // No key is caught for a Search that will not come.
  useEffect(() => () => void typedAhead(), []);
  const openSearch = useCallback(() => {
    if (window.location.pathname === "/search") {
      document.querySelector<HTMLInputElement>("input[type='search']")?.focus();
    } else {
      typeAhead();
      navigate("/search");
    }
  }, [navigate]);

  // Shortcuts: `/` searches and `n` adds, from anywhere but a field (decision 298); `z` does what
  // the newest notice offers, which is Undo (decision 827).
  useEffect(() => {
    if (!me) return;
    const onKey = (event: KeyboardEvent) => {
      if (!forPage(event) || saving) return;
      if (event.key === "/") {
        event.preventDefault();
        openSearch();
      } else if (event.key === "n") {
        event.preventDefault();
        setSaving(true);
      } else if (event.key === "z") {
        const notice = newestAction();
        if (!notice) return;
        event.preventDefault();
        // One press undoes one thing: a key held down repeats, and would undo the next move too.
        if (event.repeat) return;
        void runNotice(notice.id);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [me, saving, openSearch]);

  // The account check failed for another reason than being signed out: say so, with Try again.
  if (meError && me === undefined) {
    return (
      <main className="welcome">
        <div className="welcome-card">
          <Lockup />
          {/* The client's own sentence (decision 906): a lead before it said the same twice. */}
          <Failure
            message={meError}
            onRetry={() => {
              setMeError(null);
              window.dispatchEvent(new Event("library:signed-in"));
            }}
          />
        </div>
      </main>
    );
  }

  // Until the account is known, draw nothing, so no shell flashes for a visitor.
  if (me === undefined) return <div className="app-pending" aria-busy="true" />;

  // Signed out: no shell, only the welcome screen with the page's sign-in or register form.
  if (me === null) {
    return (
      <main className="welcome">
        <div className="welcome-card">
          <Lockup />
          {path === "/" ||
          path.startsWith("/register") ||
          path === "/confirm" ||
          path === "/confirm-email" ||
          path === "/recover" ||
          path === "/sign-up" ? (
            <Account.Provider value={me}>{children}</Account.Provider>
          ) : (
            <SignIn api={api} />
          )}
        </div>
        <ApiCommitMark api={api} />
      </main>
    );
  }

  const count = (place: Place) => {
    const n = place.count ? counts[place.count] : undefined;
    return n ? (
      <span className="count">
        {n}
        <span className="visually-hidden"> {place.count === "cards" ? "new" : place.count}</span>
      </span>
    ) : null;
  };

  return (
    <div className="app" data-drawer={drawer ? "open" : undefined}>
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <header className="topbar">
        <a className="wordmark" href="/">
          <Wordmark />
        </a>
        {offlineBadge}
        <a className="icon-button" href="/search" aria-label="Search">
          <Icon name="search" />
        </a>
        <button
          type="button"
          className="icon-button save-button"
          aria-label="Add links or files"
          onClick={() => setSaving(true)}
        >
          <Icon name="plus" />
        </button>
      </header>

      <nav className="sidebar" aria-label="Sections" ref={sidebar}>
        <div className="sidebar-head">
          <a className="wordmark" href="/">
            <Wordmark />
          </a>
          {offlineBadge}
          <button
            type="button"
            className="icon-button drawer-close"
            aria-label="Close menu"
            onClick={() => setDrawer(false)}
          >
            <Icon name="close" />
          </button>
        </div>
        <div className="sidebar-actions">
          <button
            type="button"
            className="save-button"
            aria-haspopup="dialog"
            aria-expanded={saving}
            aria-keyshortcuts={keys ? "n" : undefined}
            onClick={() => setSaving(true)}
          >
            <Icon name="plus" size={16} /> <span className="nav-label">Add</span>
          </button>
          <a
            className="icon-button"
            href="/search"
            aria-label="Search"
            aria-keyshortcuts={keys ? "/" : undefined}
            aria-current={current(path, "/search")}
          >
            <Icon name="search" />
          </a>
        </div>

        <div className="nav-section sections">
          {SECTIONS.map((place) =>
            place.under ? (
              <div key={place.href} className="nav-parent">
                {/* The section's name leads to its first place; the place itself is marked. */}
                <a
                  className="nav"
                  href={place.href}
                  aria-current={
                    LIBRARIAN_PLACES.some((href) => isCurrent(path, href)) ? "true" : undefined
                  }
                >
                  <Icon name={place.icon} /> <span className="nav-label">{place.label}</span>
                </a>
                {place.under.map((sub) => (
                  <a
                    key={sub.href}
                    className="nav sub"
                    href={sub.href}
                    aria-current={current(path, sub.href)}
                  >
                    <span className="nav-label">{sub.label}</span> {count(sub)}
                  </a>
                ))}
              </div>
            ) : (
              <a
                key={place.href}
                className="nav"
                href={place.href}
                aria-current={current(path, place.href)}
              >
                <Icon name={place.icon} /> <span className="nav-label">{place.label}</span>{" "}
                {count(place)}
              </a>
            ),
          )}
        </div>

        <div className="nav-section">
          <a
            className="nav"
            href="/collections"
            aria-current={path === "/collections" ? "page" : undefined}
          >
            <Icon name="collection" /> <span className="nav-label">Collections</span>
          </a>
          {collections.slice(0, 6).map((c) => (
            <a
              key={c.id}
              className="nav sub"
              href={`/collections/${encodeURIComponent(c.id)}`}
              aria-current={current(path, `/collections/${encodeURIComponent(c.id)}`)}
            >
              {c.name}
            </a>
          ))}
          <a className="nav" href="/desk" aria-current={current(path, "/desk")}>
            <Icon name="pen" /> <span className="nav-label">Writing desk</span>
          </a>
        </div>

        {me ? <AccountMenu api={api} me={me} path={path} adminUrl={adminUrl} /> : null}
      </nav>

      <button
        type="button"
        className="scrim"
        aria-label="Close menu"
        tabIndex={-1}
        onClick={() => setDrawer(false)}
      />

      <main className="content" id="content" tabIndex={-1}>
        {online ? null : (
          <Status className="visually-hidden">
            Offline: what is kept on this device can be read.
          </Status>
        )}
        <Account.Provider value={me}>{children}</Account.Provider>
        <Notices>
          <OutboxNotice api={api} user={me?.id ?? null} />
        </Notices>
      </main>
      {saving && me ? (
        <AddDialog key={addKey} api={api} onClose={closeAdd} initial={addInitial} />
      ) : null}

      <nav className="tabbar" aria-label="Main">
        {TABS.map((tab) => (
          <a
            key={tab.href}
            href={tab.href}
            aria-current={
              isCurrent(path, tab.href) || tab.also?.some((href) => isCurrent(path, href))
                ? "page"
                : undefined
            }
          >
            <span className="tab-icon">
              <Icon name={tab.icon} size={20} />
              {tab.news && counts[tab.news.count] ? <span className="tab-dot" /> : null}
            </span>
            {tab.label}
            {tab.news && counts[tab.news.count] ? (
              <span className="visually-hidden">
                , {counts[tab.news.count]} {tab.news.word}
              </span>
            ) : null}
          </a>
        ))}
        <button ref={more} type="button" aria-expanded={drawer} onClick={() => setDrawer(true)}>
          <span className="tab-icon">
            <Icon name="more" size={20} />
          </span>
          More
        </button>
      </nav>
    </div>
  );
}
