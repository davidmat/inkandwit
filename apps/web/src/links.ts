/**
 * The app's links are plain `<a href>` (decision 411): a click on one that stays in the app is
 * handed to the router, so the page changes without loading the app again. A pointer or the
 * keyboard that rests on one, and a tap, load that screen's code and, for an item, its data
 * before the click.
 * Links to other sites, links with a target or `download`, modified clicks (a new tab) and clicks
 * that a screen handled itself are left to the browser.
 */
import { takeUpdate } from "./service-worker";

export type LinkRouter = {
  navigate(options: { href: string }): Promise<unknown>;
  preloadRoute(options: { href: string }): Promise<unknown>;
};

/**
 * How long a link is pointed at before its screen is loaded: a pointer on its way elsewhere, or
 * `j` held down, crosses a row in less, and an item is three reads with its whole text in one.
 */
export const REST_MS = 80;

/** The member asked the browser to save data: nothing is loaded that may not be used. */
const savesData = () =>
  (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;

/** The app path an anchor leads to, or null when the browser should follow it. */
export function appHref(target: EventTarget | null, here: Location): string | null {
  const anchor = target instanceof Element ? target.closest("a[href]") : null;
  if (!(anchor instanceof HTMLAnchorElement)) return null;
  if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return null;
  let url: URL;
  try {
    url = new URL(anchor.href, here.href);
  } catch {
    // A malformed address (in an item's extracted text): left to the browser.
    return null;
  }
  if (url.origin !== here.origin) return null;
  // A file the web Worker serves (an icon, the manifest, a built asset), not a screen. Only at the
  // top level or under the asset folders: a screen's path may end in a dot and letters (a
  // Feeds folder named "Node.js", #273).
  if (/^\/(?:assets\/|screenshots\/)?[^/]+\.[a-z0-9]+$/i.test(url.pathname)) return null;
  // A jump within the page.
  if (url.pathname === here.pathname && url.search === here.search && url.hash) return null;
  return url.pathname + url.search + url.hash;
}

export function handleAppLinks(router: LinkRouter, root: Document = document): () => void {
  const here = root.defaultView?.location ?? location;
  let last: string | null = null;
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = appHref(event.target, here);
    if (!href) return;
    event.preventDefault();
    leave();
    last = null;
    // A new version that waits takes over here: the next screen loads as a new start, which hands
    // over before it renders (decisions 602 and 750). A link
    // within the same screen (a tab, a filter, ?add) stays in the app: what is open is kept.
    if (new URL(href, here.href).pathname !== here.pathname && takeUpdate(href)) return;
    void router.navigate({ href });
  };
  /** Waits for the pointer, or the keyboard, to rest on the link (#866). */
  let resting: { href: string; timer: ReturnType<typeof setTimeout> } | null = null;
  const leave = () => {
    if (resting) clearTimeout(resting.timer);
    resting = null;
  };
  const load = (href: string) => {
    if (href === last) return;
    last = href;
    void router.preloadRoute({ href }).catch(() => {});
  };
  const onPoint = (event: Event) => {
    if (savesData()) return;
    const href = appHref(event.target, here);
    if (href === resting?.href) return;
    leave();
    if (!href || href === last) return;
    resting = {
      href,
      timer: setTimeout(() => {
        resting = null;
        load(href);
      }, REST_MS),
    };
  };
  // A finger that only scrolls sends `touchmove` or `touchcancel`; one that lifts off a link is a
  // tap, whose click follows in a moment.
  let touched: string | null = null;
  const onTouch = (event: TouchEvent) => {
    touched = event.touches.length === 1 ? appHref(event.target, here) : null;
  };
  const onMove = () => {
    touched = null;
  };
  const onLift = () => {
    if (touched && !savesData()) load(touched);
    touched = null;
  };
  const listeners: [string, EventListener][] = [
    ["click", onClick as EventListener],
    ["mouseover", onPoint],
    ["mouseout", leave],
    ["focusin", onPoint],
    ["focusout", leave],
    ["touchstart", onTouch as EventListener],
    ["touchmove", onMove],
    ["touchcancel", onMove],
    ["touchend", onLift],
  ];
  for (const [name, listener] of listeners)
    root.addEventListener(name, listener, name.startsWith("touch") ? { passive: true } : undefined);
  return () => {
    leave();
    for (const [name, listener] of listeners) root.removeEventListener(name, listener);
  };
}
