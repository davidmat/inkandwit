import type { CollectionDetail, ListedCollection } from "@library/schema";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { Api } from "./api";
import { DropZone } from "./DropZone";
import { Icon } from "./Icon";
import { ItemRow, rowTitle } from "./ItemRow";
import { Dialog, Empty, Failure, Loading, Menu, PageHeader } from "./Layout";
import { notify } from "./notify";
import { usePageTitle } from "./title";

/** How many items a Collection holds, in words. */
export const itemsIn = (count: number) =>
  count === 0 ? "No items" : count === 1 ? "1 item" : `${count} items`;

/** Every Collection, most recently used first, and a form to create one. */
export function CollectionsPage({ api }: { api: Api }) {
  const [collections, setCollections] = useState<ListedCollection[] | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(
    () =>
      api.listCollections().then(
        (list) => setCollections(list.collections),
        (e: Error) => setError(e.message),
      ),
    [api],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      await api.createCollection(name.trim());
      setName("");
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <section>
      <PageHeader title="Collections">
        <form onSubmit={create} className="inline-form">
          <input
            aria-label="New Collection name"
            placeholder="Name a new Collection"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit">Create</button>
        </form>
      </PageHeader>
      {error && collections === null ? (
        <Failure message={error} onRetry={() => void refresh()} />
      ) : error ? (
        <p role="alert">{error}</p>
      ) : null}
      {collections === null ? (
        error ? null : (
          <Loading rows={3} />
        )
      ) : collections.length === 0 ? (
        <Empty>
          No Collections yet. Collections are groupings you make, like playlists, and an item can be
          in as many as you like. Name one above, or add items to one from the reader.
        </Empty>
      ) : (
        <ul aria-label="Collections" className="cards tiles">
          {collections.map((c) => (
            <li key={c.id}>
              <a className="tile-title" href={`/collections/${encodeURIComponent(c.id)}`}>
                {c.name}
              </a>
              {/* What a tile holds, and the one setting a Collection has, on one quiet line. */}
              <small className="meta">
                {itemsIn(c.itemCount)}
                {c.notForPublication ? (
                  <>
                    {" · "}
                    <span data-testid="not-for-publication">Not for publication</span>
                  </>
                ) : null}
              </small>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * One Collection: its name and what it holds, then its items. Renaming it, keeping it from
 * publication and removing it are in its More menu (#389): its name is a title to read, not a
 * field, and its one setting does not sit beside it.
 */
export function CollectionPage({ api, collectionId }: { api: Api; collectionId: string }) {
  const [detail, setDetail] = useState<CollectionDetail | null>(null);
  usePageTitle(detail?.collection.name);
  const [renaming, setRenaming] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(
    () =>
      api.getCollection(collectionId).then(
        (loaded) => setDetail(loaded),
        (e: Error) => setError(e.message),
      ),
    [api, collectionId],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function act(action: () => Promise<unknown>) {
    try {
      setError(null);
      await action();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (removed)
    return (
      <p>
        Collection removed. Its items are still in the library.{" "}
        <a href="/collections">All Collections</a>
      </p>
    );
  const kept = detail?.collection.notForPublication ?? false;
  const page = (
    <section>
      {/* Back and the Collection's own menu sit in a bar, as on every page opened from a list. */}
      <nav className="reader-bar page-bar" aria-label="Collection">
        <a className="icon-button" href="/collections" aria-label="Back to Collections">
          <Icon name="back" size={18} />
        </a>
        <span className="grow" />
        {detail ? (
          <Menu label="More for this Collection">
            <button type="button" onClick={() => setRenaming(true)}>
              Rename…
            </button>
            <button
              type="button"
              className="menu-check"
              aria-pressed={kept}
              onClick={() =>
                void act(async () => {
                  await api.updateCollection(collectionId, { notForPublication: !kept });
                  notify({
                    name: "collection",
                    text: kept
                      ? "For publication again. The Publicist may use these items."
                      : "Not for publication. The Publicist never uses these items.",
                  });
                })
              }
            >
              Not for publication
              {kept ? <Icon name="check" size={16} /> : null}
            </button>
            <hr />
            <button
              type="button"
              className="danger"
              onClick={async () => {
                try {
                  await api.deleteCollection(collectionId);
                  setRemoved(true);
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              Remove Collection
            </button>
          </Menu>
        ) : null}
      </nav>
      {error && !detail ? <Failure message={error} onRetry={() => void refresh()} /> : null}
      {error && detail ? <p role="alert">{error}</p> : null}
      {!detail ? (
        !error && <Loading rows={4} />
      ) : (
        <>
          <PageHeader
            title={detail.collection.name}
            lede={
              <>
                {itemsIn(detail.items.length)}
                {kept ? (
                  <>
                    {" · "}
                    <span data-testid="not-for-publication">
                      Not for publication: the Publicist never uses these items
                    </span>
                  </>
                ) : null}
              </>
            }
          />
          {renaming ? (
            <Rename
              name={detail.collection.name}
              onClose={() => setRenaming(false)}
              rename={async (name) => {
                await api.updateCollection(collectionId, { name });
                await refresh();
              }}
            />
          ) : null}
          {detail.items.length === 0 ? (
            <Empty>
              No items in this Collection yet. Drop links or files on this page, or add items from
              the reader.
            </Empty>
          ) : (
            <ul aria-label="Items in Collection" className="cards">
              {detail.items.map((item) => (
                <li key={item.id} className="card-row lib-row">
                  <div className="grow">
                    <ItemRow item={item} />
                  </div>
                  <div className="row-actions">
                    <Menu label={`More for ${rowTitle(item)}`}>
                      <button
                        type="button"
                        onClick={() =>
                          void act(() => api.removeFromCollection(collectionId, item.id))
                        }
                      >
                        Remove from Collection
                      </button>
                    </Menu>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
  // Links and files dropped here are saved and added to this Collection (decision 209).
  return (
    <DropZone
      api={api}
      collection={{ id: collectionId, name: detail?.collection.name ?? "this Collection" }}
      onSaved={() => void refresh()}
    >
      {page}
    </DropZone>
  );
}

/**
 * The dialog that renames a Collection: its name, selected so that typing replaces it, and one
 * button. A name another Collection has is said here, beside the field it is about.
 */
function Rename({
  name,
  onClose,
  rename,
}: {
  name: string;
  onClose: () => void;
  rename: (name: string) => Promise<void>;
}) {
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wanted = value.trim();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!wanted || busy) return;
    if (wanted === name) return onClose();
    setBusy(true);
    setError(null);
    try {
      await rename(wanted);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog title="Rename Collection" onClose={onClose}>
      <form onSubmit={submit} className="stack-form">
        <input
          aria-label="Collection name"
          maxLength={100}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
        />
        {error ? <p role="alert">{error}</p> : null}
        <div className="page-actions">
          <button type="submit" className="primary" disabled={!wanted || busy}>
            Rename
          </button>
        </div>
      </form>
    </Dialog>
  );
}
