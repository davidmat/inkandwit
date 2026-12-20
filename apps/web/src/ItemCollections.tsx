import type { Collection } from "@library/schema";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "./api";

/**
 * With this many Collections or fewer, each is a chip. With more, only the item's own and the
 * suggested ones are, and the field finds the rest (decision 835).
 */
export const COLLECTIONS_SHOWN = 8;
/** How many of the Collections that match what was typed are shown. */
const MATCHES_SHOWN = 8;

/**
 * An item's Collections as chips to press, suggested ones first (decision 200), and one field
 * that finds a Collection by its name or makes a new one. In the reader's side panel, and in the
 * dialog a Library row's More menu opens (issue #105).
 */
export function ItemCollections({
  api,
  itemId,
  className = "rail-section",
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
  const [query, setQuery] = useState("");
  // What was pressed here keeps its chip, so a Collection the item was just taken out of can be
  // pressed again where it stood.
  const [touched, setTouched] = useState<string[]>([]);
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
      setTouched((list) => (list.includes(id) ? list : [...list, id]));
      await change((now) => (now.includes(id) ? now.filter((c) => c !== id) : [...now, id]));
    } catch (e) {
      fail(e);
    }
  }

  const typed = query.trim();
  const wanted = typed.toLowerCase();
  const named = wanted ? collections.find((c) => c.name.toLowerCase() === wanted) : undefined;

  /** Enter in the field: the Collection of that name takes the item, or a new one is made. */
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!typed) return;
    try {
      setError(null);
      // The API answers with the Collection of that name when there is one (any letter case).
      const collection = named ?? (await api.createCollection(typed));
      setCollections((list) =>
        list.some((c) => c.id === collection.id) ? list : [collection, ...list],
      );
      setTouched((list) => (list.includes(collection.id) ? list : [...list, collection.id]));
      await change((now) => [...new Set([...now, collection.id])]);
      setQuery("");
    } catch (e) {
      fail(e);
    }
  }

  const few = collections.length <= COLLECTIONS_SHOWN;
  const matching = wanted
    ? collections.filter((c) => c.name.toLowerCase().includes(wanted))
    : few
      ? collections
      : collections.filter(
          (c) => memberOf.includes(c.id) || suggested.includes(c.id) || touched.includes(c.id),
        );
  const shown = wanted ? matching.slice(0, MATCHES_SHOWN) : matching;
  const more = (wanted ? matching.length : collections.length) - shown.length;

  return (
    <fieldset className={className}>
      <legend className={legendClass}>Collections</legend>
      {error && <p role="alert">{error}</p>}
      {shown.map((c) => (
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
          aria-label="Find or name a Collection"
          placeholder={few ? "New Collection" : "Find or name a Collection"}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          // Esc empties the field before it closes what the field is in.
          onKeyDown={(e) => {
            if (e.key !== "Escape" || !query) return;
            e.stopPropagation();
            setQuery("");
          }}
        />
        {typed && !named ? (
          <button type="button" className="small" onClick={add}>
            New Collection “{typed}”
          </button>
        ) : null}
      </form>
      {/* Said as it changes, without the role of a status: a page has other statuses of its own. */}
      <p className="chip-count" aria-live="polite">
        {wanted
          ? more > 0
            ? `${more} more match. Keep typing to find one.`
            : matching.length === 0
              ? "No Collection has that name yet."
              : ""
          : more > 0
            ? `${more} more. Type a name to find one.`
            : ""}
      </p>
    </fieldset>
  );
}
