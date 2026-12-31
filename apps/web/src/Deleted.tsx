import type { Item } from "@library/schema";
import { useCallback, useEffect, useState } from "react";
import type { Api } from "./api";
import { libraryChanged } from "./events";
import { ItemRow } from "./ItemRow";
import { Empty, Failure, Loading, PageHeader } from "./Layout";
import { notify } from "./notify";

/** Where a restored item is again. */
const BACK_TO: Record<Item["shelf"], string> = {
  reading: "to Reading",
  reference: "to Reference",
  done: "as read",
  stacks: "to the Archive",
};

/**
 * Deleted items (decision 197): restore one, or delete it permanently, which also removes its
 * stored copy. Permanent deletion asks once more before it happens.
 */
export function DeletedPage({ api }: { api: Api }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  // What Restore did, so the row leaving the list is not the only sign (acceptance round 1).

  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      setError(null);
      await action();
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: load reads the latest api.
  useEffect(() => {
    void load();
  }, [api, run]);

  const drop = (ids: string[]) =>
    setItems((shown) => shown?.filter((i) => !ids.includes(i.id)) ?? null);

  const restore = (item: Item) =>
    run(async () => {
      const back = await api.restoreItem(item.id);
      drop([item.id]);
      notify({
        text: `Restored “${back.title ?? back.url}” ${BACK_TO[back.shelf]}.`,
        link: { label: "Open it", href: `/items/${encodeURIComponent(back.id)}` },
      });
      // Shelf counts and the sidebar read the library again (#275).
      libraryChanged();
    });

  const purge = (ids: string[]) =>
    run(async () => {
      try {
        for (const id of ids) {
          await api.deleteItemPermanently(id);
          drop([id]);
        }
        setConfirming(null);
      } finally {
        // Also when one delete fails: those before it are gone (#275).
        libraryChanged();
      }
    });

  const load = () =>
    run(async () => setItems((await api.listItems({ view: "deleted", limit: 200 })).items));

  return (
    <div>
      <PageHeader title="Deleted">
        {items && items.length > 1 ? (
          confirming === "all" ? (
            <>
              <span>Delete all {items.length} permanently?</span>
              <button
                type="button"
                className="danger"
                onClick={() => void purge(items.map((i) => i.id))}
              >
                Yes, delete all
              </button>
              <button type="button" onClick={() => setConfirming(null)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirming("all")}>
              Empty Deleted
            </button>
          )
        ) : null}
      </PageHeader>
      {error && items === null ? (
        <Failure message={error} onRetry={() => void load()} />
      ) : error ? (
        <p role="alert">{error}</p>
      ) : null}
      {items === null && !error ? <Loading rows={3} /> : null}
      {items?.length === 0 ? (
        <Empty>
          Nothing deleted. Deleted items are out of the library, out of search and out of the
          Librarian's reach until you restore them or delete them permanently.
        </Empty>
      ) : null}
      {items?.length ? (
        <ul aria-label="Deleted items" className="cards">
          {items.map((item) => (
            <li key={item.id} className="card-row wide-actions">
              <div className="grow">
                <ItemRow item={item} link={false} progress={false} />
              </div>
              <div className="row-actions">
                <button type="button" className="small" onClick={() => void restore(item)}>
                  Restore
                </button>
                {confirming === item.id ? (
                  <>
                    <button
                      type="button"
                      className="small danger"
                      onClick={() => void purge([item.id])}
                    >
                      Yes, delete permanently
                    </button>
                    <button type="button" className="small" onClick={() => setConfirming(null)}>
                      Cancel
                    </button>
                  </>
                ) : (
                  <button type="button" className="small" onClick={() => setConfirming(item.id)}>
                    Delete permanently
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
