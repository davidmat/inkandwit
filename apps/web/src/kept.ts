/**
 * Whether what the page shows comes from what this device keeps (decision 1644). The service
 * worker marks an answer it gave from a kept copy. Without a network the shell says "Offline"
 * anyway; with one that does not answer, this is how it can say why a page may be a little old.
 */
import { useSyncExternalStore } from "react";
import { KEPT_MARK } from "./offline-rules";

let kept = false;
const listeners = new Set<() => void>();

/** Called for every read that was answered (`api/core.ts`): the newest one says how it is. */
export function noteAnswer(response: Response): void {
  const now = response.headers.has(KEPT_MARK);
  if (now === kept) return;
  kept = now;
  for (const listener of listeners) listener();
}

/** Whether the last read was answered with a kept copy. */
export const answeredFromKept = (): boolean => kept;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** True while a kept copy is shown in place of an answer the network has not given yet. */
export const useShowsKept = (): boolean =>
  useSyncExternalStore(subscribe, answeredFromKept, () => false);
