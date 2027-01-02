/**
 * The one gate for the app's keys (#864, decision 1650). Every handler on the document or the
 * window asks here whether a key press is the page's: never while typing, in a menu or in a
 * dialog, and a shortcut of one character only while the member has shortcuts on. Speech input
 * types letters when it mishears a word, so they can be turned off (WCAG 2.1.4); Escape, Enter,
 * Tab and the arrows are no such shortcuts and always work.
 */
import { useSyncExternalStore } from "react";

export const SHORTCUTS_KEY = "library-shortcuts";

/** The choice where storage is off (private windows): it lasts for this page. */
let unstored: boolean | null = null;
const listeners = new Set<() => void>();

/** Whether the shortcuts of one character work on this device; on, unless turned off. */
export function shortcutsOn(): boolean {
  if (unstored !== null) return unstored;
  try {
    return localStorage.getItem(SHORTCUTS_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setShortcuts(on: boolean) {
  unstored = null;
  try {
    if (on) localStorage.removeItem(SHORTCUTS_KEY);
    else localStorage.setItem(SHORTCUTS_KEY, "off");
  } catch {
    unstored = on;
  }
  for (const listener of listeners) listener();
}

/** The choice, for what is drawn by it: the switch, and the keys a button says it has. */
export function useShortcuts(): boolean {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    // Turned off in another tab.
    window.addEventListener("storage", listener);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", listener);
    };
  }, shortcutsOn);
}

/** An input method is at work: its keys choose and cancel candidates, and are not the page's. */
export function composing(event: KeyboardEvent): boolean {
  // Safari ends the composition before the key that ended it arrives, which then has code 229.
  return event.isComposing || event.keyCode === 229;
}

/** Escape, meant for what is open. Within a composition it cancels a candidate instead. */
export function isEscape(event: KeyboardEvent): boolean {
  return event.key === "Escape" && !composing(event);
}

/** A box to tick takes no letters: the page's keys go on working from one (#872). */
const FIELDS =
  "input:not([type='checkbox']), textarea, select, [contenteditable]:not([contenteditable='false']), [role='dialog'], .menu-items, .account-menu";

/** A key press that is meant for a field, a menu or a dialog, or that something already took. */
export function typing(event: KeyboardEvent): boolean {
  const target = event.target;
  return (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.defaultPrevented ||
    composing(event) ||
    (event.key === " " && target instanceof HTMLInputElement) ||
    (target instanceof HTMLElement && target.isContentEditable) ||
    (target instanceof Element && !!target.closest(FIELDS))
  );
}

/** Whether a key press is the page's to act on. */
export function forPage(event: KeyboardEvent): boolean {
  if (typing(event)) return false;
  return event.key.length !== 1 || shortcutsOn();
}
