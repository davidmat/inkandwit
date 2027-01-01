/** Lists read a page at a time: the Bulletin, the activity log and the Encyclopedia's kinds. */
import { useMemo } from "react";

/**
 * Loads of a paged list (#275): a fresh load makes every load before it stale, so a Board list
 * that comes after History was chosen is not shown; More does nothing while a More is loading.
 */
export function usePages() {
  return useMemo(() => {
    let generation = 0;
    let more = false;
    return {
      start(before?: string) {
        if (before && more) return null;
        if (before) more = true;
        else {
          generation++;
          more = false;
        }
        const mine = generation;
        return {
          current: () => mine === generation,
          done: () => {
            if (before && mine === generation) more = false;
          },
        };
      },
    };
  }, []);
}

/** A later page added to a list, without what the list already shows. */
export function appendNew<T extends { id: string }>(shown: T[], page: T[]): T[] {
  const ids = new Set(shown.map((x) => x.id));
  return [...shown, ...page.filter((x) => !ids.has(x.id))];
}
