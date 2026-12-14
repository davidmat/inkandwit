/**
 * Registers the service worker and brings new versions in quietly (epic #131, part 2; decisions
 * 524, 601 and 602). Only a production build registers it (`main.tsx`); `vite dev`, the screens
 * harness and the tests never do. A new version found while the app is starting, before the
 * owner has touched it, takes over at once (decision 601): a browser reload alone never hands
 * over, as the old page and the new one overlap. Once the owner is using a screen, a new version
 * never swaps it and nothing is shown: it waits, and takes over at the owner's next move to
 * another screen, which loads that screen from the new version (decision 602), or at the next
 * start.
 */

/** How often an open app asks whether a new version is out, besides when it comes to the front. */
export const UPDATE_CHECK_MS = 30 * 60_000;

/** The first check, a moment after the app starts (Chrome skips one made while it loads). */
export const START_CHECK_MS = 2_000;

/** How long a hand-over waits for the new version to take over before loading the page anyway. */
export const HAND_OVER_MS = 3_000;

/** Hands a waiting version over and loads `href` from it; set once the app has registered. */
let handOverTo: ((href: string) => boolean) | null = null;

/**
 * Called by the app's link handling (`links.ts`) as the owner moves to another screen: when a new
 * version waits, it takes over and the screen is loaded from it, and this returns true.
 */
export function takeUpdate(href: string): boolean {
  return handOverTo?.(href) ?? false;
}

export async function registerServiceWorker(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const container = navigator.serviceWorker;
  // Where to go once this window has asked for the new version; null until then.
  let target: string | null = null;
  // While the app starts, until the owner presses a key, touches the page or turns its wheel,
  // nothing on it is theirs to lose. The start ends with the first update check.
  // A window opened with a file ("Open with") counts as in use from the start: the browser hands
  // the file over once, through the launch queue, and a reload would lose it.
  let used = new URLSearchParams(location.search).get("open") === "file";
  const markUsed = () => {
    used = true;
  };
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"])
    window.addEventListener(type, markUsed, { capture: true, once: true, passive: true });
  // The latest place asked for wins: a click while a hand-over is under way changes where it goes.
  const handOver = (worker: ServiceWorker, href: string) => {
    const asked = target !== null;
    target = href;
    // Already in charge (another window of the app let it take over): this window's
    // controllerchange may have gone by, so the screen is loaded now (#272).
    if (worker.state === "activated" || container.controller === worker) return go(href);
    if (!asked) worker.postMessage({ type: "skip-waiting" });
  };
  // A version that waits takes over by itself only while nothing on the page is the owner's yet.
  const offer = (worker: ServiceWorker) => {
    if (!used) handOver(worker, location.href);
  };
  // Load only when this window asked for the new version, never by itself.
  let gone = false;
  const go = (href: string) => {
    if (gone) return;
    gone = true;
    if (new URL(href, location.href).href === location.href) location.reload();
    else location.assign(href);
  };
  container.addEventListener("controllerchange", () => {
    if (target !== null) go(target);
  });

  const registration = await container.register("/sw.js", { updateViaCache: "none" });
  // Asked as the owner moves to another screen: the waiting version, if any, is read then.
  let timed = false;
  handOverTo = (href) => {
    const worker = registration.waiting;
    if (!worker || !container.controller || gone) return false;
    handOver(worker, href);
    // The new version takes over once the old one has answered what this page is still loading
    // (a slow picture can hold it). Past a moment the screen is loaded anyway; if the old version
    // answers it, the new one takes over as that page starts, untouched. Only here, never at the
    // start, so a picture that never answers cannot make the app load again and again.
    if (!timed) {
      timed = true;
      setTimeout(() => go(target ?? href), HAND_OVER_MS);
    }
    return true;
  };
  // A version that waits is new only when an older one controls this window.
  const watch = (worker: ServiceWorker) =>
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" && container.controller) offer(worker);
    });
  if (registration.waiting && container.controller) offer(registration.waiting);
  if (registration.installing) watch(registration.installing);
  registration.addEventListener("updatefound", () => {
    if (registration.installing) watch(registration.installing);
  });

  // Ask at every start, as the browser's own check after a navigation can wait a day; a build
  // with the service worker off is found the same way.
  // A version already waiting is looked at again after each check: at a reload the browser can
  // report it only once the page has started.
  const check = () =>
    registration
      .update()
      .catch(() => {})
      .then(() => {
        if (registration.waiting && container.controller) offer(registration.waiting);
      });
  // The start ends once the first check's new version, if any, has finished installing.
  setTimeout(
    () =>
      void check()
        .then(() => installed(registration.installing))
        .then(() => {
          markUsed();
          // Read by the browser tests, which wait for the start to end instead of sleeping.
          document.documentElement.dataset.appStarted = "";
        }),
    START_CHECK_MS,
  );
  setInterval(() => void check(), UPDATE_CHECK_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void check();
  });
}

/**
 * Resolves once a worker that is installing has installed or failed (after the app's own
 * `statechange` listener has offered it), or after 30 seconds.
 */
function installed(worker: ServiceWorker | null): Promise<void> {
  return new Promise((resolve) => {
    if (worker?.state !== "installing") return resolve();
    const done = () => setTimeout(resolve, 0);
    worker.addEventListener("statechange", () => {
      if (worker.state !== "installing") done();
    });
    setTimeout(resolve, 30_000);
  });
}

/** A build with the service worker off removes any that an earlier build registered. */
export async function removeServiceWorker(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  for (const registration of await navigator.serviceWorker.getRegistrations()) {
    await registration.unregister();
  }
}
