/**
 * Registers the service worker and tells the app when a new version waits (epic #131, part 2;
 * decision 524). Only a production build registers it (`main.tsx`); `vite dev`, the screens
 * harness and the tests never do. A new version never takes over an open screen: the app shows
 * "A new version is ready", and Reload hands over and reloads.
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
  const offer = (worker: ServiceWorker) =>
    set({
      reload: () => {
        reloading = true;
        worker.postMessage({ type: "skip-waiting" });
      },
    });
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
  const check = () => void registration.update().catch(() => {});
  setTimeout(check, START_CHECK_MS);
  setInterval(check, UPDATE_CHECK_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
}

/** A build with the service worker off removes any that an earlier build registered. */
export async function removeServiceWorker(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  for (const registration of await navigator.serviceWorker.getRegistrations()) {
    await registration.unregister();
  }
}
