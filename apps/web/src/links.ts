/**
 * The app's links are plain `<a href>` (decision 411): a click on one that stays in the app is
 * handed to the router, so the page changes without loading the app again, and pointing at one
 * (hover, focus, touch) loads that screen's code and, for an item, its data before the click.
 * Links to other sites, links with a target or `download`, modified clicks (a new tab) and clicks
 * that a screen handled itself are left to the browser.
 */
import { takeUpdate } from "./service-worker";

export type LinkRouter = {
  navigate(options: { href: string }): Promise<unknown>;
  preloadRoute(options: { href: string }): Promise<unknown>;
};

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
  // Periodicals folder named "Node.js", #273).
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
    last = null;
    // A new version that waits takes over here: the next screen loads as a new start, which hands
    // over before it renders (decisions 602 and 750). A link
    // within the same screen (a tab, a filter, ?add) stays in the app: what is open is kept.
    if (new URL(href, here.href).pathname !== here.pathname && takeUpdate(href)) return;
    void router.navigate({ href });
  };
  const onPoint = (event: Event) => {
    const href = appHref(event.target, here);
    if (!href || href === last) return;
    last = href;
    void router.preloadRoute({ href }).catch(() => {});
  };
  root.addEventListener("click", onClick);
  root.addEventListener("mouseover", onPoint);
  root.addEventListener("focusin", onPoint);
  root.addEventListener("touchstart", onPoint, { passive: true });
  return () => {
    root.removeEventListener("click", onClick);
    root.removeEventListener("mouseover", onPoint);
    root.removeEventListener("focusin", onPoint);
    root.removeEventListener("touchstart", onPoint);
  };
}
