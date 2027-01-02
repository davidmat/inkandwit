/**
 * Installing the app (epic #131, part 1; decision 521). Chrome and Edge let a page offer the
 * install (`beforeinstallprompt`); the event is kept so Membership's "This device" can show
 * Install, and its default is prevented so the browser shows no install banner by itself. Other
 * browsers install by hand: "This device" says how in one line.
 */
import { useEffect, useState } from "react";
import { askToKeep } from "./offline";

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

/** Listens from the start, before any screen is drawn (called from `main.tsx`). */
export function watchInstall() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    installed = true;
    notify();
  });
}

/** True in the installed app's own window. */
export function isStandalone() {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** How to install by hand in this browser, in one line. */
export function installHint(userAgent: string = navigator.userAgent): string {
  const ios = /iPhone|iPad|iPod/.test(userAgent);
  if (ios) return "In Safari, tap Share, then Add to Home Screen.";
  const safari = /Safari\//.test(userAgent) && !/Chrome\/|Chromium\/|Edg\//.test(userAgent);
  if (safari) return "In Safari, choose File, then Add to Dock.";
  if (/Edg\//.test(userAgent))
    return "In Edge's menu, choose Apps, then Install this site as an app.";
  if (/Chrome\//.test(userAgent))
    return "In Chrome's menu, choose Cast, save and share, then Install page as app.";
  return "This browser does not install web apps; Chrome, Edge and Safari do.";
}

export type InstallState =
  | { kind: "installed" }
  | { kind: "offered"; install: () => Promise<void> }
  | { kind: "manual"; hint: string };

function current(): InstallState {
  if (installed || isStandalone()) return { kind: "installed" };
  if (deferred) {
    const event = deferred;
    return {
      kind: "offered",
      install: async () => {
        await event.prompt();
        const { outcome } = await event.userChoice;
        // The event can be used once; Chrome fires a new one if the owner declined.
        deferred = null;
        if (outcome === "accepted") {
          installed = true;
          // Installing says that the app is here to stay, and so may what it keeps (#957).
          void askToKeep();
        }
        notify();
      },
    };
  }
  return { kind: "manual", hint: installHint() };
}

export function useInstall(): InstallState {
  const [state, setState] = useState(current);
  useEffect(() => {
    const update = () => setState(current());
    listeners.add(update);
    update();
    return () => {
      listeners.delete(update);
    };
  }, []);
  return state;
}
