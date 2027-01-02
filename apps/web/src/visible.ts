/**
 * What the app does while its window is looked at, and when it is looked at again (decision 1641).
 * A tab left open asks the API nothing while it is hidden: every read checks the session, which
 * is what says that a member is here (decision 990), and the Librarian works for those.
 */
import { type Dispatch, type SetStateAction, useEffect, useSyncExternalStore } from "react";
import { SEEN_AGAIN } from "./events";

/** Coming back raises two events (the tab is shown, its window has focus): one return. */
const SAME_RETURN_MS = 1_000;

const visible = () => document.visibilityState !== "hidden";

/**
 * Runs `run` every `ms` while the window is visible, and once as its member comes back to it. It
 * does not run at the start: the caller reads then anyway.
 */
export function whileVisible(run: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  let last = Date.now();
  const tick = () => {
    last = Date.now();
    run();
  };
  const start = () => {
    clearInterval(timer);
    timer = setInterval(tick, ms);
  };
  const seen = () => {
    if (!visible()) {
      clearInterval(timer);
      return;
    }
    if (Date.now() - last < SAME_RETURN_MS) return start();
    tick();
    start();
  };
  if (visible()) start();
  document.addEventListener("visibilitychange", seen);
  window.addEventListener("focus", seen);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", seen);
    window.removeEventListener("focus", seen);
  };
}

/** How long the window must have been away for its pages to read again. */
export const AWAY_MS = 5_000;

/**
 * Raises `SEEN_AGAIN` when the window is looked at again after `AWAY_MS` or more: the tab was
 * hidden, or another window had the focus. A page with a list reads it again on it, without a
 * skeleton, in place, and not while a field of its holds words that were not sent.
 */
export function watchSeenAgain(): () => void {
  let left: number | null = visible() ? null : Date.now();
  const away = () => {
    left ??= Date.now();
  };
  const back = () => {
    if (!visible() || left === null) return;
    const gone = Date.now() - left;
    left = null;
    if (gone >= AWAY_MS) window.dispatchEvent(new Event(SEEN_AGAIN));
  };
  const turned = () => (visible() ? back() : away());
  document.addEventListener("visibilitychange", turned);
  window.addEventListener("blur", away);
  window.addEventListener("focus", back);
  return () => {
    document.removeEventListener("visibilitychange", turned);
    window.removeEventListener("blur", away);
    window.removeEventListener("focus", back);
  };
}

// One clock for every age on the page, which runs only while an age is drawn.
const MINUTE = 60_000;
const hands = new Set<() => void>();
let minute = 0;
let stop: (() => void) | null = null;

function follow(hand: () => void): () => void {
  hands.add(hand);
  stop ??= whileVisible(() => {
    minute++;
    for (const each of [...hands]) each();
  }, MINUTE);
  return () => {
    hands.delete(hand);
    if (hands.size > 0) return;
    stop?.();
    stop = null;
  };
}
const still = () => () => {};

/** Draws the caller again each minute while `moving`. */
export function useMinute(moving: boolean): void {
  useSyncExternalStore(moving ? follow : still, () => (moving ? minute : 0));
}

/** While `when`, counts one up each time the window is looked at again, which reads a page anew. */
export function useSeenAgain(when: boolean, count: Dispatch<SetStateAction<number>>) {
  useEffect(() => {
    if (!when) return;
    const again = () => count((n) => n + 1);
    window.addEventListener(SEEN_AGAIN, again);
    return () => window.removeEventListener(SEEN_AGAIN, again);
  }, [when, count]);
}
