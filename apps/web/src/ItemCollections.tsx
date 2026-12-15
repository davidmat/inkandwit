import type { Collection } from "@library/schema";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "./api";

/**
 * An item's Collections as chips to press, suggested ones first (decision 200), and a field to
 * add it to a new one. In the reader's side panel, and in the dialog a Library row's More menu
 * opens (issue #105).
 */
export function ItemCollections({
  api,
  itemId,
  className = "plain rail-section",
  legendClass = "rail-heading",
}: {
  api: Api;
  itemId: string;
  className?: string;
  legendClass?: string;
}) {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [suggested, setSuggested] = useState<string[]>([]);
  const [memberOf, setMemberOf] = useState<string[]>([]);
  // Changes go one after another, each from what the one before left (#275): quick clicks on two
  // chips keep both.
  const latest = useRef<string[]>([]);
  latest.current = memberOf;
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const change = (next: (now: string[]) => string[]) => {
    const step = queue.current.then(async () => {
      const kept = await api.setItemCollections(itemId, next(latest.current));
      latest.current = kept;
      setMemberOf(kept);
    });
    queue.current = step.catch(() => {});
    return step;
  };
  const [newCollection, setNewCollection] = useState("");
  const [error, setError] = useState<string | null>(null);
  const fail = useCallback((e: unknown) => setError((e as Error).message), []);

  useEffect(() => {
    api.listCollections(itemId).then((list) => {
      const suggested = list.suggested ?? [];
      setSuggested(suggested);
      setCollections(
        [...list.collections].sort(
          (a, b) =>
            (suggested.includes(b.id) ? 1 : 0) - (suggested.includes(a.id) ? 1 : 0) ||
            suggested.indexOf(a.id) - suggested.indexOf(b.id),
        ),
      );
    }, fail);
    api.itemCollections(itemId).then(setMemberOf, fail);
  }, [api, itemId, fail]);

  async function toggle(id: string) {
    try {
      setError(null);
      await change((now) => (now.includes(id) ? now.filter((c) => c !== id) : [...now, id]));
    } catch (e) {
      fail(e);
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!newCollection.trim()) return;
    try {
      setError(null);
      const created = await api.createCollection(newCollection.trim());
      setCollections((list) => [created, ...list.filter((c) => c.id !== created.id)]);
      await change((now) => [...new Set([...now, created.id])]);
      setNewCollection("");
    } catch (e) {
      fail(e);
    }
  }

  return (
    <fieldset className={className}>
      <legend className={legendClass}>Collections</legend>
      {error && <p role="alert">{error}</p>}
      {collections.map((c) => (
        <button
          key={c.id}
          type="button"
          aria-pressed={memberOf.includes(c.id)}
          className="chip"
          onClick={() => void toggle(c.id)}
        >
          {c.name}
          {suggested.includes(c.id) && !memberOf.includes(c.id) ? (
            <small className="suggested"> · suggested</small>
          ) : null}
        </button>
      ))}
      <form onSubmit={add} className="chip-form">
        <input
          aria-label="Add to a new Collection"
          placeholder="New Collection"
          value={newCollection}
          onChange={(e) => setNewCollection(e.target.value)}
        />
      </form>
    </fieldset>
  );
}
