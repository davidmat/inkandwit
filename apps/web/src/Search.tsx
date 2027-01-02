import type {
  CollectionList,
  ItemType,
  SearchKind,
  SearchResponse,
  TopicList,
} from "@library/schema";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { asTyped, typedFrom } from "./address";
import { Status } from "./announce";
import type { Api } from "./api";
import { Empty, Failure, PageHeader } from "./Layout";
import { TYPE_LABEL } from "./Library";
import { usePageTitle } from "./title";
import { typedAhead } from "./type-ahead";

/** Quiet time after typing before searching. */
export const SEARCH_DEBOUNCE_MS = 250;

const KIND_LABEL: Record<SearchKind, string> = {
  item: "Item",
  highlight: "Highlight",
  note: "Note",
  page: "Encyclopedia page",
};

/** How many results are shown at first and added at a time, and the most the API answers with. */
export const RESULTS_SHOWN = 30;
const MOST_RESULTS = 100;

/**
 * Where a result leads: to the passage a highlight marks, to a note beside what it is about, and
 * for a note on a page to that page (#883).
 */
export function hrefFor(result: {
  kind: SearchKind;
  id: string;
  itemId: string | null;
  pageId?: string | undefined;
}): string {
  const id = encodeURIComponent(result.id);
  if (result.kind === "page") return `/encyclopedia/${id}`;
  if (result.kind === "note" && !result.itemId)
    return result.pageId
      ? `/encyclopedia/${encodeURIComponent(result.pageId)}#note-${id}`
      : "/encyclopedia";
  const item = `/items/${encodeURIComponent(result.itemId ?? result.id)}`;
  if (result.kind === "highlight") return `${item}#highlight-${id}`;
  return result.kind === "note" ? `${item}#note-${id}` : item;
}

/** Wraps the query's words (three letters or more) in <mark> where they appear in text. */
export function marked(text: string, q: string): ReactNode {
  const words = q
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 3)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (words.length === 0) return text;
  const parts = text.split(new RegExp(`(${words.join("|")})`, "gi"));
  // Odd parts are the captured matches; each is keyed by where it starts in the text.
  let at = 0;
  return parts.map((part, i) => {
    const start = at;
    at += part.length;
    return i % 2 === 1 ? <mark key={start}>{part}</mark> : part;
  });
}

const KIND_CHIPS: [SearchKind | "", string][] = [
  ["", "Everything"],
  ["item", "Items"],
  ["highlight", "Highlights"],
  ["note", "Notes"],
  ["page", "Encyclopedia pages"],
];

/**
 * Why a result was found: it holds the words that were typed, it means what was asked, or both.
 * It is said only where the results differ in it (#384): the same line under every result says
 * nothing.
 */
export function foundBy(matchedBy: readonly ("keyword" | "meaning")[]): string {
  const words = matchedBy.includes("keyword");
  const meaning = matchedBy.includes("meaning");
  return words && meaning
    ? "Matches your words and the meaning"
    : words
      ? "Matches your words"
      : "Matches the meaning";
}

/**
 * Chat with the words that were searched for in its field, for the owner to finish and send. They
 * arrive as they were typed: a phrase in quotes keeps its quotes, and `1e3` is not read as 1000.
 */
export const askHref = (q: string) => `/chat?ask=${encodeURIComponent(asTyped(q.trim()))}`;

/** A filter as the address has it, or "" when it has none or one that is not known. */
function asked(name: string, known: (value: string) => boolean = () => true): string {
  if (typeof window === "undefined") return "";
  const value = new URLSearchParams(window.location.search).get(name) ?? "";
  return known(value) ? value : "";
}

/** One search box over items, highlights, notes and Encyclopedia pages, with filters. */
export function Search({ api }: { api: Api }) {
  // The query is kept in the address, so Back and a shared link come back to the same results. It
  // is written there the way the router writes words (`asTyped`): a link into Search goes through
  // the router, which would hand a phrase in quotes on without its quotes, and 1e3 as 1000.
  const [q, setQ] = useState(() =>
    typeof window === "undefined"
      ? ""
      : typedFrom(new URLSearchParams(window.location.search).get("q") ?? ""),
  );
  // What to search for is kept there too: the Encyclopedia's search box asks for pages (#273), and
  // Back from a result finds every filter as it was (#884).
  const [kind, setKind] = useState(() => asked("kind", (v) => KIND_CHIPS.some(([k]) => k === v)));
  const [type, setType] = useState(() => asked("type", (v) => Object.hasOwn(TYPE_LABEL, v)));
  const [topic, setTopic] = useState(() => asked("topic"));
  const [collection, setCollection] = useState(() => asked("collection"));
  usePageTitle(q);
  useEffect(() => {
    const url = new URL(window.location.href);
    const kept = { q: q.trim() ? asTyped(q) : "", kind, type, topic, collection };
    for (const [name, value] of Object.entries(kept)) {
      if (value) url.searchParams.set(name, value);
      else url.searchParams.delete(name);
    }
    window.history.replaceState(window.history.state, "", url);
  }, [q, kind, type, topic, collection]);

  // The field takes the keyboard when there is nothing searched for yet, with what was typed on
  // the way here. Back to a page of results leaves it alone: on a phone its keyboard would cover
  // them (#880).
  const field = useRef<HTMLInputElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the page is opened.
  useLayoutEffect(() => {
    const ahead = typedAhead();
    if (q) return;
    if (ahead) setQ(ahead);
    field.current?.focus();
  }, []);

  // null until they are here; a filter on one that is gone is dropped, so that it never hides.
  const [topics, setTopics] = useState<TopicList["topics"] | null>(null);
  const [collections, setCollections] = useState<CollectionList["collections"] | null>(null);
  useEffect(() => {
    if (topics && topic && !topics.some((t) => t.id === topic)) setTopic("");
    if (collections && collection && !collections.some((c) => c.id === collection))
      setCollection("");
  }, [topics, topic, collections, collection]);

  /** What is asked for, in one: an answer is shown as this search's only when it is of the same. */
  const key = JSON.stringify([q.trim(), kind, type, topic, collection]);
  const [answer, setAnswer] = useState<{ key: string; q: string; found: SearchResponse } | null>(
    null,
  );
  const [wanted, setWanted] = useState({ key, results: RESULTS_SHOWN });
  const limit = wanted.key === key ? wanted.results : RESULTS_SHOWN;
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Enter was pressed before the results were here: the first one gets the focus when it is. */
  const jump = useRef(false);
  const results = useRef<HTMLOListElement>(null);
  const toFirst = () => results.current?.querySelector<HTMLElement>("a.item-title")?.focus();

  useEffect(() => {
    api.topics().then(
      (list) => setTopics(list.topics),
      () => {},
    );
    api.listCollections().then(
      (list) => setCollections(list.collections),
      () => {},
    );
  }, [api]);

  useEffect(() => {
    // Read so a Try again re-runs this search.
    void attempt;
    if (!q.trim()) {
      setAnswer(null);
      setError(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(
      () => {
        api
          .search({
            q,
            ...(type ? { type: type as ItemType } : {}),
            ...(topic ? { topic } : {}),
            ...(collection ? { collection } : {}),
            ...(kind ? { kind: kind as SearchKind } : {}),
            // One more than is shown says whether there are more.
            limit: Math.min(limit + 1, MOST_RESULTS),
          })
          .then((found) => {
            if (cancelled) return;
            setAnswer({ key, q, found });
            setError(null);
          })
          .catch((e: Error) => {
            if (cancelled) return;
            // Results of an earlier query would read as this one's, so they go with the failure.
            setAnswer(null);
            setError(e.message);
          });
      },
      limit > RESULTS_SHOWN ? 0 : SEARCH_DEBOUNCE_MS,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, key, q, type, topic, collection, kind, limit, attempt]);

  const current = answer?.key === key;
  useEffect(() => {
    if (!current || !jump.current) return;
    jump.current = false;
    results.current?.querySelector<HTMLElement>("a.item-title")?.focus();
  }, [current]);

  const response = answer?.found ?? null;
  const shown = response?.results.slice(0, limit) ?? [];
  const more = current && limit < MOST_RESULTS && (response?.results.length ?? 0) > limit;
  const [adding, setAdding] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: over with each answer or failure.
  useEffect(() => setAdding(false), [answer, error]);
  const looking = q.trim() !== "" && !current && !error;
  const told = new Set(shown.map((r) => foundBy(r.matchedBy))).size > 1;
  return (
    <section className="search-page">
      <PageHeader title="Search" />
      <input
        ref={field}
        type="search"
        enterKeyHint="search"
        aria-label="Search the library"
        placeholder="Search your library"
        value={q}
        onChange={(e) => {
          jump.current = false;
          setQ(e.target.value);
        }}
        // Enter goes to what was found, which also puts a phone's keyboard away.
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || !q.trim()) return;
          e.preventDefault();
          if (current) toFirst();
          else jump.current = true;
        }}
        className="search-box"
      />
      <div className="search-filters">
        <fieldset className="chip-row">
          <legend className="visually-hidden">Kind</legend>
          {KIND_CHIPS.map(([value, label]) => (
            <button
              key={label}
              type="button"
              className="chip"
              aria-pressed={kind === value}
              onClick={() => setKind(value)}
            >
              {label}
            </button>
          ))}
        </fieldset>
        <div className="filters">
          <select aria-label="Type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Any type</option>
            {Object.entries(TYPE_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select aria-label="Topic" value={topic} onChange={(e) => setTopic(e.target.value)}>
            <option value="">Any Topic</option>
            {topic && !topics?.some((t) => t.id === topic) ? (
              <option value={topic}>One Topic</option>
            ) : null}
            {topics?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <select
            aria-label="Collection"
            value={collection}
            onChange={(e) => setCollection(e.target.value)}
          >
            <option value="">Any Collection</option>
            {collection && !collections?.some((c) => c.id === collection) ? (
              <option value={collection}>One Collection</option>
            ) : null}
            {collections?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {error && <Failure message={error} onRetry={() => setAttempt((n) => n + 1)} />}
      {response && !response.meaning && (
        <p className="muted">
          <small>Meaning-based search is resting for now; these are keyword matches only.</small>
        </p>
      )}
      {!q.trim() && (
        <Empty>
          Search everything you saved, highlighted and noted, and the Librarian's Encyclopedia
          pages. Press / anywhere to come back here.
        </Empty>
      )}
      {/* Its line is always there while something is searched for, so the results keep their place. */}
      {q.trim() && !error ? (
        <Status className="search-state">
          {looking
            ? "Searching…"
            : shown.length === 0
              ? "No results."
              : more || shown.length === MOST_RESULTS
                ? `The first ${shown.length} results.`
                : shown.length === 1
                  ? "1 result."
                  : `${shown.length} results.`}
        </Status>
      ) : null}
      {response &&
        (shown.length === 0 ? (
          looking ? null : (
            <Empty>
              No matches. Try fewer words, or <a href={askHref(q)}>ask the Librarian in Chat</a>.
            </Empty>
          )
        ) : (
          <>
            <ol
              ref={results}
              aria-label="Search results"
              className={looking ? "result-rows stale" : "result-rows"}
            >
              {shown.map((result) => (
                <li key={`${result.kind}:${result.id}`} className="result-row">
                  <span className="card-kind">{KIND_LABEL[result.kind]}</span>
                  <a className="item-title" href={hrefFor(result)}>
                    {result.title ?? "(untitled)"}
                  </a>
                  {result.snippet && (
                    <p className="result-snippet">
                      {/* The words of the search it answered, and none while another is on its way. */}
                      {looking ? result.snippet : marked(result.snippet, answer?.q ?? "")}
                    </p>
                  )}
                  {told ? (
                    <small className="muted" data-testid="matched-by">
                      {foundBy(result.matchedBy)}
                    </small>
                  ) : null}
                </li>
              ))}
            </ol>
            {more ? (
              <button
                type="button"
                disabled={adding}
                onClick={() => {
                  setAdding(true);
                  setWanted({ key, results: Math.min(limit + RESULTS_SHOWN, MOST_RESULTS) });
                }}
              >
                {adding ? "Loading…" : "Show more results"}
              </button>
            ) : null}
            <p className="search-ask muted">
              Not what you were looking for? <a href={askHref(q)}>Ask the Librarian in Chat</a>.
            </p>
          </>
        ))}
    </section>
  );
}
