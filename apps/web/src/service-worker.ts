/**
 * Registers the service worker and brings new versions in quietly (epic #131, part 2; decisions
 * 524, 601, 602 and 750). Only a production build registers it (`main.tsx`); `vite dev`, the
 * screens harness and the tests never do. A new version found while the app is starting, before
 * the owner has touched it, takes over at once (decision 601): a browser reload alone never hands
 * over, as the old page and the new one overlap. Once the owner is using a screen, a new version
 * never swaps it and nothing is shown: it waits, and the owner's next move to another screen loads
 * that screen as a new start, which hands over (decision 602), as does the next start.
 *
 * A hand-over is only ever asked for while nothing is being loaded (decision 750). Chrome stops
 * the old version to let the new one in; a request that reaches the old version while it stops
 * (the app's reads, a route preloaded on hover, even the page's icon) starts it again, and the
 * hand-over then waits until the old version has been idle for half a minute (in a test, with
 * DevTools attached, for minutes). So a start that finds a version waiting holds the app back
 * (`startGate`) and asks once the page has loaded, and a link to another screen loads that screen
 * as a page of its own instead of asking from the screen in use.
 */

/** How often an open app asks whether a new version is out, besides when it comes to the front. */
export const UPDATE_CHECK_MS = 30 * 60_000;

/** The first check, a moment after the app starts (Chrome skips one made while it loads). */
export const START_CHECK_MS = 2_000;

/**
 * How long a start that asked for the new version waits for it before the app renders anyway (the
 * old version may still be answering a slow picture; the new one then takes over as soon as it
 * can, as the app has not been touched).
 */
export const HAND_OVER_MS = 3_000;

/** Loads `href` as a new start when a version waits; set once the app has registered. */
let handOverTo: ((href: string) => boolean) | null = null;

/**
 * Called by the app's link handling (`links.ts`) as the owner moves to another screen: when a new
 * version waits, or took over in another window, the screen is loaded as a page of its own, whose start hands over, and this
 * returns true.
 */
export function takeUpdate(href: string): boolean {
  return handOverTo?.(href) ?? false;
}

let letStart: () => void = () => {};
/** Whether the app has been let render. */
let started = false;
/**
 * Resolves when the app may render: at once, unless this start asked a waiting version to take
 * over; then when it has (the page loads again) or after `HAND_OVER_MS`. Nothing the app asks for
 * reaches the old version while it steps aside.
 */
export const startGate = new Promise<void>((resolve) => {
  letStart = () => {
    started = true;
    resolve();
  };
});

export async function registerServiceWorker(): Promise<void> {
  if (!("serviceWorker" in navigator)) return letStart();
  const container = navigator.serviceWorker;
  // A start that is controlled already: a version that takes over now replaces the one this page
  // was loaded from.
  const controlled = container.controller !== null;
  // Another window let a newer version in while this one was in use (#949): it goes on with its
  // own code, whose files are kept only until the version after that, so its next move to another
  // screen loads the app anew, as for a version that waits.
  let behind = false;
  let had = controlled;
  // Where to load once this window has asked for the new version; null until then.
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
  // A version that waits takes over by itself only while nothing on the page is the owner's yet.
  const offer = (worker: ServiceWorker) => {
    if (used || target !== null) return;
    target = location.href;
    // Already in charge (another window of the app let it take over): this window's
    // controllerchange may have gone by, so the screen is loaded now (#272).
    if (worker.state === "activated" || container.controller === worker) return go(target);
    worker.postMessage({ type: "skip-waiting" });
  };
  // Load only when this window asked for the new version, never by itself.
  let gone = false;
  const go = (href: string) => {
    if (gone) return;
    gone = true;
    if (new URL(href, location.href).href === location.href) location.reload();
    else location.assign(href);
  };
  // A new version that took over by itself (the browser may let it in while the old one had no
  // window, as this page loaded) is loaded too while the start is untouched.
  container.addEventListener("controllerchange", () => {
    if (target !== null) go(target);
    else if (controlled && !used) go(location.href);
    // The first version to take charge of a page that had none is the page's own.
    else if (had) behind = true;
    had = true;
  });

  // Only a start that an older version controls, with a version already waiting, is held back,
  // and for a moment at most; any other renders at once. The registration on the device says so
  // without the network, which registering below may wait on.
  if (!controlled || !(await container.getRegistration().catch(() => undefined))?.waiting)
    letStart();
  else setTimeout(letStart, HAND_OVER_MS);

  let registration: ServiceWorkerRegistration;
  try {
    registration = await container.register("/sw.js", { updateViaCache: "none" });
  } catch (error) {
    letStart();
    throw error;
  }
  // Asked as the owner moves to another screen: the waiting version, if any, is read then. The
  // screen is loaded as a new start, which hands over before the app renders (decision 750).
  handOverTo = (href) => {
    if (!(registration.waiting || behind) || !container.controller || gone) return false;
    gone = true;
    location.assign(href);
    return true;
  };
  // A version that waits is new only when an older one controls this window.
  const watch = (worker: ServiceWorker) =>
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" && container.controller) offer(worker);
    });
  // A start that finds a version waiting holds the app back, and asks for it once the page has
  // loaded (its icon included), so that nothing reaches the old version as it steps aside; it
  // renders a moment later if the new version has not taken over by then. A page that took
  // longer than that to load is not asked from here, as the app is running: the start's update
  // check offers the version again a moment later, when the start's reads are done.
  if (registration.waiting && container.controller && !used) {
    await loaded();
    if (!started && registration.waiting && container.controller) offer(registration.waiting);
  } else letStart();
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

/** Resolves once the page has loaded, and the browser has had a moment to ask for its icon. */
function loaded(): Promise<void> {
  return new Promise((resolve) => {
    const settle = () => setTimeout(resolve, 50);
    if (document.readyState === "complete") settle();
    else window.addEventListener("load", settle, { once: true });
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
