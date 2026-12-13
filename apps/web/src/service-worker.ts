/**
 * Registers the service worker and tells the app when a new version waits (epic #131, part 2;
 * decision 524). Only a production build registers it (`main.tsx`); `vite dev`, the screens
 * harness and the tests never do. A new version found while the app is starting, before the
 * owner has touched it, takes over at once (decision 601): a browser reload alone never hands
 * over, as the old page and the new one overlap. Once the owner is using a screen, a new version
 * never swaps it: the app shows "A new version is ready", and Reload hands over and reloads.
 */
import { useEffect, useState } from "react";

type Update = { reload: () => void } | null;

let update: Update = null;
const listeners = new Set<() => void>();
const set = (next: Update) => {
  update = next;
  for (const listener of listeners) listener();
};

/** How often an open app asks whether a new version is out, besides when it comes to the front. */
export const UPDATE_CHECK_MS = 30 * 60_000;

/** The first check, a moment after the app starts (Chrome skips one made while it loads). */
export const START_CHECK_MS = 2_000;

/** "A new version is ready", with the Reload that brings it, while one waits. */
export function useUpdate(): Update {
  const [state, setState] = useState<Update>(update);
  useEffect(() => {
    const listener = () => setState(update);
    listeners.add(listener);
    listener();
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return state;
}

// The screens harness draws the notice with this event; it has no service worker.
if (typeof window !== "undefined") {
  window.addEventListener("library:update-ready", () => set({ reload: () => location.reload() }));
}

export async function registerServiceWorker(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const container = navigator.serviceWorker;
  let reloading = false;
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
  const offer = (worker: ServiceWorker) => {
    const reload = () => {
      reloading = true;
      worker.postMessage({ type: "skip-waiting" });
    };
    if (!used) reload();
    else set({ reload });
  };
  // Reload only when this window asked for the new version, never by itself.
  container.addEventListener("controllerchange", () => {
    if (reloading) location.reload();
  });

  const registration = await container.register("/sw.js", { updateViaCache: "none" });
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
