import type {
  CollectionList,
  ItemType,
  SearchKind,
  SearchResponse,
  TopicList,
} from "@library/schema";
import { type ReactNode, useEffect, useState } from "react";
import { asTyped, typedFrom } from "./address";
import type { Api } from "./api";
import { Empty, Failure, PageHeader } from "./Layout";
import { TYPE_LABEL } from "./Library";
import { usePageTitle } from "./title";

/** Quiet time after typing before searching. */
export const SEARCH_DEBOUNCE_MS = 250;

const KIND_LABEL: Record<SearchKind, string> = {
  item: "Item",
  highlight: "Highlight",
  note: "Note",
  page: "Encyclopedia page",
};

export function hrefFor(result: { kind: SearchKind; id: string; itemId: string | null }): string {
  if (result.kind === "page") return `/encyclopedia/${encodeURIComponent(result.id)}`;
  // A note on a page (the owner's own) has no item: it opens the Encyclopedia.
  if (result.kind === "note" && !result.itemId) return "/encyclopedia";
  return `/items/${encodeURIComponent(result.itemId ?? result.id)}`;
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
  // What to search for is kept there too: the Encyclopedia's search box asks for pages (#273).
  const [kind, setKind] = useState<SearchKind | "">(() => {
    if (typeof window === "undefined") return "";
    const asked = new URLSearchParams(window.location.search).get("kind") ?? "";
    return KIND_CHIPS.some(([value]) => value === asked) ? (asked as SearchKind | "") : "";
  });
  usePageTitle(q);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (q.trim()) url.searchParams.set("q", asTyped(q));
    else url.searchParams.delete("q");
    if (kind) url.searchParams.set("kind", kind);
    else url.searchParams.delete("kind");
    window.history.replaceState(window.history.state, "", url);
  }, [q, kind]);
  const [type, setType] = useState<ItemType | "">("");
  const [topic, setTopic] = useState("");
  const [collection, setCollection] = useState("");
  const [topics, setTopics] = useState<TopicList["topics"]>([]);
  const [collections, setCollections] = useState<CollectionList["collections"]>([]);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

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
      setResponse(null);
      setError(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .search({
          q,
          ...(type ? { type } : {}),
          ...(topic ? { topic } : {}),
          ...(collection ? { collection } : {}),
          ...(kind ? { kind } : {}),
        })
        .then((found) => {
          if (!cancelled) {
            setResponse(found);
            setError(null);
          }
        })
        .catch((e: Error) => {
          if (cancelled) return;
          // Results of an earlier query would read as this one's, so they go with the failure.
          setResponse(null);
          setError(e.message);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, q, type, topic, collection, kind, attempt]);

  const told = new Set(response?.results.map((r) => foundBy(r.matchedBy))).size > 1;
  return (
    <section className="search-page">
      <PageHeader title="Search" />
      <input
        type="search"
        aria-label="Search the library"
        placeholder="Search items, highlights, notes and Encyclopedia pages"
        value={q}
        onChange={(e) => setQ(e.target.value)}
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
          <select
            aria-label="Type"
            value={type}
            onChange={(e) => setType(e.target.value as ItemType | "")}
          >
            <option value="">Any type</option>
            {Object.entries(TYPE_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <select aria-label="Topic" value={topic} onChange={(e) => setTopic(e.target.value)}>
            <option value="">Any Topic</option>
            {topics.map((t) => (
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
            {collections.map((c) => (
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
      {response &&
        (response.results.length === 0 ? (
          <Empty>
            No matches. Try fewer words, or <a href={askHref(q)}>ask the Librarian in Chat</a>.
          </Empty>
        ) : (
          <>
            <ol aria-label="Search results" className="result-rows">
              {response.results.map((result) => (
                <li key={`${result.kind}:${result.id}`} className="result-row">
                  <span className="card-kind">{KIND_LABEL[result.kind]}</span>
                  <a className="item-title" href={hrefFor(result)}>
                    {result.title ?? "(untitled)"}
                  </a>
                  {result.snippet && <p className="result-snippet">{marked(result.snippet, q)}</p>}
                  {told ? (
                    <small className="muted" data-testid="matched-by">
                      {foundBy(result.matchedBy)}
                    </small>
                  ) : null}
                </li>
              ))}
            </ol>
            <p className="search-ask muted">
              Not what you were looking for? <a href={askHref(q)}>Ask the Librarian in Chat</a>.
            </p>
          </>
        ))}
    </section>
  );
}
