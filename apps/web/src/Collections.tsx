import type { Collection, CollectionDetail } from "@library/schema";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import type { Api } from "./api";
import { DropZone } from "./DropZone";
import { Icon } from "./Icon";
import { ItemRow } from "./ItemRow";
import { Empty, Failure, Loading, Menu, PageHeader } from "./Layout";
import { usePageTitle } from "./title";

/** Every Collection, most recently used first, and a form to create one. */
export function CollectionsPage({ api }: { api: Api }) {
  const [collections, setCollections] = useState<Collection[] | null>(null);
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
              {c.notForPublication && (
                <small data-testid="not-for-publication" className="chip">
                  Not for publication
                </small>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One Collection: its items, renaming, the "not for publication" switch and removal. */
export function CollectionPage({ api, collectionId }: { api: Api; collectionId: string }) {
  const [detail, setDetail] = useState<CollectionDetail | null>(null);
  usePageTitle(detail?.collection.name);
  const [name, setName] = useState("");
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(
    () =>
      api.getCollection(collectionId).then(
        (loaded) => {
          setDetail(loaded);
          setName(loaded.collection.name);
        },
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
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() && name.trim() !== detail.collection.name)
                void act(() => api.updateCollection(collectionId, { name: name.trim() }));
            }}
            className="title-form"
          >
            <input
              aria-label="Collection name"
              className="title-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            {name.trim() && name.trim() !== detail.collection.name ? (
              <button type="submit" className="small">
                Rename
              </button>
            ) : null}
          </form>
          <div className="page-actions collection-settings">
            <label className="toggle">
              <input
                type="checkbox"
                checked={detail.collection.notForPublication}
                onChange={(e) =>
                  void act(() =>
                    api.updateCollection(collectionId, { notForPublication: e.target.checked }),
                  )
                }
              />{" "}
              Not for publication (the Publicist never uses these items)
            </label>
          </div>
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
                    <Menu label={`More for ${item.title ?? item.url}`}>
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
