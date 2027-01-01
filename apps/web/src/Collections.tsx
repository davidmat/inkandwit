import type { CollectionDetail, Item, ListedCollection } from "@library/schema";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAction } from "./action";
import type { Api } from "./api";
import { DropZone } from "./DropZone";
import {
  CHANGED,
  COLLECTIONS_CHANGED,
  changedBy,
  collectionsChanged,
  libraryChanged,
  SEEN_AGAIN,
} from "./events";
import { Icon } from "./Icon";
import { ActionRow, useItemActions, useSettled } from "./ItemActions";
import { rowTitle } from "./ItemRow";
import { Dialog, Empty, Failure, Loading, Menu, PageHeader } from "./Layout";
import { notify } from "./notify";
import { useRowFocus } from "./row-focus";
import { usePageTitle } from "./title";

/** How many items a Collection holds, in words. */
export const itemsIn = (count: number) =>
  count === 0 ? "No items" : count === 1 ? "1 item" : `${count} items`;

/** Every Collection, most recently used first, and a form to create one. */
export function CollectionsPage({ api }: { api: Api }) {
  const [collections, setCollections] = useState<ListedCollection[] | null>(null);
  const [name, setName] = useState("");
  /** Why the Collections could not be read; what a form asked for says its own beside it. */
  const [unread, setUnread] = useState<string | null>(null);
  const { run, failed } = useAction({ say: "here" });

  const refresh = useCallback(
    () =>
      api.listCollections().then(
        (list) => {
          setCollections(list.collections);
          setUnread(null);
        },
        (e: Error) => setUnread(e.message),
      ),
    [api],
  );
  useEffect(() => {
    void refresh();
    // A Collection that Undo brought back, and what was made elsewhere meanwhile.
    const again = () => void refresh();
    window.addEventListener(COLLECTIONS_CHANGED, again);
    window.addEventListener(SEEN_AGAIN, again);
    return () => {
      window.removeEventListener(COLLECTIONS_CHANGED, again);
      window.removeEventListener(SEEN_AGAIN, again);
    };
  }, [refresh]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    await run(async () => {
      await api.createCollection(name.trim());
      setName("");
      collectionsChanged();
    });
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
      {failed ? <p role="alert">{failed}</p> : null}
      {collections === null ? (
        unread ? (
          <Failure message={unread} onRetry={() => void refresh()} />
        ) : (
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
export function CollectionPage({
  api,
  collectionId,
  navigate = (href) => window.location.assign(href),
}: {
  api: Api;
  collectionId: string;
  navigate?: (href: string) => void;
}) {
  const [detail, setDetail] = useState<CollectionDetail | null>(null);
  usePageTitle(detail?.collection.name);
  const [renaming, setRenaming] = useState(false);
  const [unread, setUnread] = useState<string | null>(null);
  // What was asked for and did not work is said in the notices' place (#874).
  const { run } = useAction({ name: "list-failed" });
  const actions = useItemActions(api);
  const none = useMemo<Item[]>(() => [], []);
  const items = useSettled(detail?.items ?? none);
  const list = useRef<HTMLUListElement>(null);
  useRowFocus(list);

  const refresh = useCallback(
    () =>
      api.getCollection(collectionId).then(
        (loaded) => {
          setDetail(loaded);
          setUnread(null);
        },
        (e: Error) => setUnread(e.message),
      ),
    [api, collectionId],
  );
  const known = useRef(detail);
  known.current = detail;
  useEffect(() => {
    void refresh();
    const again = () => void refresh();
    const onChanged = (event: Event) => {
      // A row that is here follows by itself (`useSettled`); only the API knows of the rest.
      const back = changedBy(event)?.items;
      const here = (item: Item) => known.current?.items.some((i) => i.id === item.id);
      if (!changedBy(event) || back?.some((item) => !here(item))) again();
    };
    window.addEventListener(CHANGED, onChanged);
    window.addEventListener(SEEN_AGAIN, again);
    return () => {
      window.removeEventListener(CHANGED, onChanged);
      window.removeEventListener(SEEN_AGAIN, again);
    };
  }, [refresh]);

  /** Takes an item out of this Collection, and back in where it stood when Undo is pressed. */
  const takeOut = (item: Item) =>
    run(async () => {
      await api.removeFromCollection(collectionId, item.id);
      notify({
        text: `Removed “${rowTitle(item)}” from ${detail?.collection.name ?? "the Collection"}.`,
        action: {
          label: "Undo",
          run: async () => {
            await api.addToCollection(collectionId, item.id);
            libraryChanged();
          },
        },
      });
      await refresh();
    });

  /** Removes the Collection, whose items stay, and leaves for the others, where Undo waits. */
  const removeIt = () =>
    run(async () => {
      await api.deleteCollection(collectionId);
      notify({
        text: `Removed the Collection “${detail?.collection.name ?? ""}”. Its items are still in the library.`,
        action: {
          label: "Undo",
          run: async () => {
            await api.restoreCollection(collectionId);
            collectionsChanged();
          },
        },
      });
      collectionsChanged();
      navigate("/collections");
    });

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
                void run(async () => {
                  await api.updateCollection(collectionId, { notForPublication: !kept });
                  notify({
                    name: "collection",
                    text: kept
                      ? "For publication again. The Publicist may use these items."
                      : "Not for publication. The Publicist never uses these items.",
                  });
                  await refresh();
                })
              }
            >
              Not for publication
              {kept ? <Icon name="check" size={16} /> : null}
            </button>
            <hr />
            <button type="button" className="danger" onClick={() => void removeIt()}>
              Remove Collection
            </button>
          </Menu>
        ) : null}
      </nav>
      {!detail ? (
        unread ? (
          <Failure message={unread} onRetry={() => void refresh()} />
        ) : (
          <Loading rows={4} />
        )
      ) : (
        <>
          <PageHeader
            title={detail.collection.name}
            lede={
              <>
                {itemsIn(items.length)}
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
                collectionsChanged();
                await refresh();
              }}
            />
          ) : null}
          {items.length === 0 ? (
            <Empty>
              No items in this Collection yet. Drop links or files on this page, or add items from
              the reader.
            </Empty>
          ) : (
            <ul aria-label="Items in Collection" className="cards" ref={list}>
              {items.map((item) => (
                <ActionRow
                  key={item.id}
                  item={item}
                  actions={actions}
                  extra={
                    <button type="button" onClick={() => void takeOut(item)}>
                      Remove from Collection
                    </button>
                  }
                />
              ))}
            </ul>
          )}
        </>
      )}
      {actions.dialog}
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
