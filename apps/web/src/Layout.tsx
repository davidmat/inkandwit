/**
 * Page structure and states shared by every section (milestone 15, decisions 294 and 295): a page
 * header, the loading, error and empty states, and the menu behind a row's or a page's More button.
 */
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { SIGNED_IN } from "./events";
import { failureKind } from "./failures";
import { Icon } from "./Icon";
import { isEscape } from "./keys";
import { giveBack, isTopLayer, useModalLayer } from "./layer";
import { sessionEnded } from "./session-end";

export function PageHeader({
  title,
  lede,
  children,
  tab = false,
}: {
  title: ReactNode;
  /** One short line under the title; what a page is for belongs in its empty state. */
  lede?: ReactNode;
  children?: ReactNode;
  /**
   * The page is a place of the phone's tab bar, which names it: on a phone its title is said to a
   * screen reader and not drawn (decision 791).
   */
  tab?: boolean;
}) {
  return (
    <header className={tab ? "page-header tab-place" : "page-header"}>
      <div className="page-title">
        <h1>{title}</h1>
        {children ? <div className="page-actions">{children}</div> : null}
      </div>
      {lede ? <p className="lede">{lede}</p> : null}
    </header>
  );
}

/** What an empty page says, and what to do about it. */
export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <p>{children}</p>
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

/** Rows drawn as halftone bars while a list loads; screen readers hear "Loading…". */
export function Loading({ rows = 5, label = "Loading…" }: { rows?: number; label?: string }) {
  return (
    <div className="loading" role="status">
      <span className="visually-hidden">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity.
        <div key={i} className="skeleton-row" aria-hidden="true">
          <span className="skeleton-line" style={{ width: `${70 - ((i * 13) % 30)}%` }} />
          <span className="skeleton-line short" />
        </div>
      ))}
    </div>
  );
}

/**
 * A failed load, in one of three ways (`failureKind`, decision 906). A fault says what went wrong
 * and, when it can be retried, offers Try again. Being offline or out of reach is no fault (#382):
 * the page says so calmly, as a status and without the frame of an error, with the same Try again
 * for when the network is back. What is not there will not come by trying again: that one leads to
 * the Library. A session that ended offers Sign in, and a page too old for the API a reload.
 */
export function Failure({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const kind = failureKind(message);
  // A page whose session ended reads again by itself once its member has signed in.
  const retry = useRef(onRetry);
  retry.current = onRetry;
  useEffect(() => {
    if (kind !== "signed-out") return;
    const again = () => retry.current?.();
    window.addEventListener(SIGNED_IN, again);
    return () => window.removeEventListener(SIGNED_IN, again);
  }, [kind]);
  return (
    <div className={kind === "fault" ? "failure" : "failure calm"}>
      <p role={kind === "fault" ? "alert" : "status"}>{message}</p>
      {kind === "gone" ? (
        <a className="button" href="/">
          Go to your Library
        </a>
      ) : kind === "signed-out" ? (
        <button type="button" onClick={() => void sessionEnded("member")}>
          Sign in
        </button>
      ) : kind === "old" ? (
        <button type="button" onClick={() => window.location.reload()}>
          Reload
        </button>
      ) : onRetry ? (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

/** What a form says when it did not work: an alert, or a calm line where nothing went wrong. */
export function Said({ message }: { message: string | null }) {
  if (!message) return null;
  return <p role={failureKind(message) === "away" ? "status" : "alert"}>{message}</p>;
}

/** The gap between a menu and its button, and the room its offset shadow needs at the far end. */
const MENU_GAP = 6;
const MENU_EDGE = 8;

/**
 * Where an open menu goes (decision 784): below its button, or above it when it does not fit
 * below and there is more room above. The room ends at the phone's top bar and tab bar, which
 * stay over the page. Where neither side fits, the menu takes the larger one and scrolls.
 */
export function menuPlacement(
  button: { top: number; bottom: number },
  menuHeight: number,
  clear: { top: number; bottom: number },
): { side: "below" | "above"; maxHeight: number | null } {
  const below = clear.bottom - button.bottom - MENU_GAP - MENU_EDGE;
  const above = button.top - clear.top - MENU_GAP - MENU_EDGE;
  if (menuHeight <= below) return { side: "below", maxHeight: null };
  if (menuHeight <= above) return { side: "above", maxHeight: null };
  const side = above > below ? "above" : "below";
  return { side, maxHeight: Math.max(Math.floor(Math.max(above, below)), 0) };
}

/** The part of the window a menu may cover: under the phone's top bar and above its tab bar. */
function clearOfBars(): { top: number; bottom: number } {
  const edge = (selector: string, side: "top" | "bottom") => {
    const box = document.querySelector(selector)?.getBoundingClientRect();
    return box && box.height > 0 ? box[side] : null;
  };
  return {
    top: Math.max(edge(".topbar", "bottom") ?? 0, 0),
    bottom: Math.min(edge(".tabbar", "top") ?? window.innerHeight, window.innerHeight),
  };
}

/**
 * The keys of an open menu: the focus goes to its first item, the arrows move along the items,
 * and Escape closes the menu alone, not the dialog or the sheet it is in.
 */
export function useMenuKeys(
  open: boolean,
  items: RefObject<HTMLElement | null>,
  button: RefObject<HTMLElement | null>,
  close: () => void,
) {
  const closing = useRef(close);
  closing.current = close;
  useEffect(() => {
    if (!open) return;
    const all = () => [
      ...(items.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]") ?? []),
    ];
    all()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (isEscape(event)) {
        event.stopPropagation();
        closing.current();
        button.current?.focus();
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const list = all();
        const at = list.indexOf(document.activeElement as HTMLElement);
        const next = event.key === "ArrowDown" ? at + 1 : Math.max(at, 0) - 1;
        list[(next + list.length) % list.length]?.focus();
        event.preventDefault();
      }
    };
    // Ahead of everybody: a menu's Escape closes the menu alone, and not the details it opened in,
    // which listen on the document too.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, items, button]);
}

/** Whether a click in a menu is a choice, and not on a line of text between the items. */
export function isChoice(event: ReactMouseEvent): boolean {
  return (event.target as Element).closest("button, a[href]") !== null;
}

/**
 * A menu behind a button: opens below it, or above it where there is no room below, closes on
 * Escape, on a click outside and after a choice, and gives focus back to the button. `label` names
 * the button for screen readers.
 *
 * To a screen reader it is a button that shows and hides a set of buttons and links (it says
 * whether it is open, and what it opens), which is what it holds. It does not call itself a menu
 * (`aria-haspopup`): that promises items with the menu roles, and these are ordinary controls, a
 * link among them and sometimes a line of text (decision 830).
 */
export function Menu({
  label,
  children,
  button,
  align = "end",
}: {
  label: string;
  /** The menu's items; each is closed over by a click. */
  children: ReactNode;
  /** What the button shows; three dots by default. */
  button?: ReactNode;
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<ReturnType<typeof menuPlacement> | null>(null);

  // Measured before the menu is painted, so it never shows below and then jumps.
  useLayoutEffect(() => {
    if (!open || !trigger.current || !items.current) return setPlaced(null);
    setPlaced(
      menuPlacement(
        trigger.current.getBoundingClientRect(),
        items.current.offsetHeight,
        clearOfBars(),
      ),
    );
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onClick = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);
  useMenuKeys(open, items, trigger, () => setOpen(false));

  return (
    <div className="menu" ref={root}>
      <button
        ref={trigger}
        type="button"
        className={button ? "menu-button" : "icon-button menu-button"}
        aria-label={button ? undefined : label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        {button ?? <Icon name="more" size={18} />}
      </button>
      {open ? (
        // A click on an item runs it, then the menu closes.
        // biome-ignore lint/a11y/useKeyWithClickEvents: keys reach the items themselves.
        // biome-ignore lint/a11y/noStaticElementInteractions: the items are buttons and links.
        <div
          ref={items}
          id={id}
          className={`menu-items ${align}`}
          data-side={placed?.side}
          data-scrolls={placed?.maxHeight == null ? undefined : ""}
          style={placed?.maxHeight == null ? undefined : { maxHeight: placed.maxHeight }}
          // Before the choice's own work runs: a dialog it opens takes the button for its opener,
          // and the keyboard keeps its place when the menu goes (#862).
          onClickCapture={(event) => {
            if (isChoice(event)) trigger.current?.focus();
          }}
          onClick={() => setOpen(false)}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A click on the dimmed page closes the dialog over it (decision 830): one that was pressed and
 * let go on the backdrop itself, so a selection dragged out of a field, or a press that ends on
 * the card, closes nothing. For the backdrop's own element.
 */
export function useBackdropClose(close: () => void) {
  const pressed = useRef(false);
  return {
    onMouseDown: (event: ReactMouseEvent) => {
      pressed.current = event.target === event.currentTarget;
    },
    onClick: (event: ReactMouseEvent) => {
      const here = pressed.current && event.target === event.currentTarget;
      pressed.current = false;
      if (here) close();
    },
  };
}

/**
 * A modal dialog: the one focal card over a dimmed page, a bottom sheet on phones (milestone 15).
 * Focus starts on its first field, stays inside it (Tab wraps), and goes back to the opener when it
 * closes, or to the page when the opener is gone; Escape closes it, and so does a click on the
 * dimmed page. The page behind it is out of reach while it is open, and does not scroll.
 */
export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // Read before the page goes out of reach, which takes the focus from what opened this.
  const [opener] = useState(() => document.activeElement);
  useModalLayer(backdropRef);
  useEffect(() => {
    const focusable = () => [
      ...(box.current?.querySelectorAll<HTMLElement>(
        "input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button:not(:disabled), a[href]",
      ) ?? []),
    ];
    // The first field, or the first control after the Close button, or else the dialog itself
    // until its content arrives (the effect below then moves focus to the first field).
    const first =
      box.current?.querySelector<HTMLElement>("input, select, textarea") ??
      focusable()[1] ??
      box.current;
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      // A dialog over this one (the sign-in of an ended session) has the keys.
      if (!isTopLayer(backdropRef)) return;
      if (isEscape(e)) close.current();
      if (e.key !== "Tab") return;
      const all = focusable();
      const head = all[0];
      const tail = all[all.length - 1];
      // Focus on the dialog itself (or anywhere outside its controls) enters at an end.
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
    return () => {
      window.removeEventListener("keydown", onKey);
      giveBack(opener);
    };
  }, [opener]);
  // Content that loads after the dialog opens (such as a form built from the server's answer)
  // takes focus from the dialog itself once it is there.
  useEffect(() => {
    if (document.activeElement !== box.current) return;
    box.current?.querySelector<HTMLElement>("input, select, textarea")?.focus();
  });
  const backdrop = useBackdropClose(onClose);
  return (
    // The dimmed page: Escape and Close are the keyboard's way.
    <div ref={backdropRef} className="dialog-backdrop" {...backdrop}>
      <div
        ref={box}
        tabIndex={-1}
        className="card focal add-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="dialog-head">
          <h2>{title}</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
