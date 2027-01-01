/**
 * Notices (decision 827): what the app says after something was done, all in one place at the
 * foot of the page (`Notices.tsx`, drawn by the shell). A page calls `notify` and draws nothing
 * itself, so a notice never moves the page it is about, is in sight wherever the page is
 * scrolled to, and outlives the page for its few seconds: Undo still works from the next page.
 */
import { useSyncExternalStore } from "react";

/** How long a notice stays when nothing holds it: time enough to read it and to press Undo. */
export const NOTICE_MS = 8000;

/** No more than this many at once: the oldest that would leave by itself gives way. */
const MOST = 3;

export interface Notice {
  id: number;
  text: string;
  /** The one thing to do about it, such as Undo. It throws with the reason when it cannot. */
  action?: { label: string; run: () => Promise<void> };
  /** The one place it leads to. */
  link?: { label: string; href: string };
  /** It stays until it is closed: something went wrong, or the work is still going on. */
  stays?: boolean;
  /** A later notice of the same name takes this one's place ("Saving…", then what was saved). */
  name?: string;
  /** Its action is on its way. */
  busy?: boolean;
  /** Why its action did not work; it stays from then on. */
  failed?: string;
}

let notices: Notice[] = [];
let last = 0;
const listeners = new Set<() => void>();

function show(next: Notice[]) {
  notices = next;
  for (const listener of listeners) listener();
}

function change(id: number, to: Partial<Notice>) {
  show(notices.map((notice) => (notice.id === id ? { ...notice, ...to } : notice)));
}

/** Shows a notice, under the ones already there, and answers its id. */
export function notify(notice: Omit<Notice, "id" | "busy" | "failed">): number {
  const id = ++last;
  const named = notice.name === undefined ? -1 : notices.findIndex((n) => n.name === notice.name);
  const next =
    named < 0
      ? [...notices, { ...notice, id }]
      : notices.map((shown, at) => (at === named ? { ...notice, id } : shown));
  // One that must stay is read before it goes, and one at work still has something to say (#863).
  while (next.length > MOST) {
    const at = next.slice(0, -1).findIndex((shown) => !shown.stays && !shown.busy);
    if (at < 0) break;
    next.splice(at, 1);
  }
  show(next);
  return id;
}

export function closeNotice(id: number) {
  if (notices.some((notice) => notice.id === id)) show(notices.filter((n) => n.id !== id));
}

/** Does what a notice offers. The notice goes when it worked, and says why when it did not. */
export async function runNotice(id: number): Promise<void> {
  const notice = notices.find((n) => n.id === id);
  if (!notice?.action || notice.busy) return;
  change(id, { busy: true });
  try {
    await notice.action.run();
    closeNotice(id);
  } catch (e) {
    change(id, { busy: false, failed: (e as Error).message, stays: true });
  }
}

/** The newest notice that offers something: the one the shortcut `z` acts on. */
export function newestAction(): Notice | null {
  return notices.findLast((notice) => notice.action && !notice.busy) ?? null;
}

/** The notices on show, the oldest first. */
export function useNotices(): Notice[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => notices,
  );
}

/** For tests: no notice is left from the test before. */
export function clearNotices() {
  show([]);
}
