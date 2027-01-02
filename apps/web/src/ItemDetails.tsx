import type { Item, ItemEnrichment, Link } from "@library/schema";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import type { Api } from "./api";
import { ItemCollections } from "./ItemCollections";

/** How often the page checks for enrichment while it is still running. */
export const ENRICHMENT_POLL_MS = 3000;

/**
 * What the system and the owner add to an item: summary, key points, "why this matters to you",
 * tags and Topics; the publication and processing switches; Collections; typed links. In the
 * reader's rail they come in a quiet order: the text's contents, its summary, then the owner's own `marks` (highlights and
 * notes), Collections, Links, and the settings last (milestone 15).
 */
export function ItemDetails({
  api,
  item,
  onItem,
  contents,
  marks,
}: {
  api: Api;
  item: Item;
  onItem: (item: Item) => void;
  /** What the text holds, in order: its headings, above everything else. */
  contents?: ReactNode;
  /** The owner's highlights and notes, shown after the summary. */
  marks?: ReactNode;
}) {
  const [enrichment, setEnrichment] = useState<ItemEnrichment | null>(null);
  const [links, setLinks] = useState<Link[]>([]);
  const [error, setError] = useState<string | null>(null);
  const fail = useCallback((e: unknown) => setError((e as Error).message), []);

  const pending = item.enrichment === "pending" || item.enrichment === "running";
  useEffect(() => {
    api.getEnrichment(item.id).then(setEnrichment, fail);
    api.itemLinks(item.id).then((list) => setLinks(list.links), fail);
    if (!pending) return;
    const timer = setInterval(() => {
      api.getItem(item.id).then((latest) => {
        if (latest.enrichment !== item.enrichment) onItem(latest);
      }, fail);
    }, ENRICHMENT_POLL_MS);
    return () => clearInterval(timer);
  }, [api, item.id, item.enrichment, pending, onItem, fail]);

  async function setFlag(update: Parameters<Api["updateItem"]>[1]) {
    try {
      onItem(await api.updateItem(item.id, update));
    } catch (e) {
      fail(e);
    }
  }

  /** Tries a summary that could not be made once more. */
  async function summarise() {
    try {
      await api.enrich(item.id);
      onItem(await api.getItem(item.id));
    } catch (e) {
      fail(e);
    }
  }

  async function dismiss(link: Link) {
    try {
      await api.dismissLink(link.id);
      setLinks((list) => list.filter((l) => l.id !== link.id));
    } catch (e) {
      fail(e);
    }
  }

  return (
    <section aria-label="About this item" className="item-details">
      {contents}
      {error && <p role="alert">{error}</p>}
      {pending && <p className="muted">Summarising and organising…</p>}
      {enrichment?.summary && (
        <section aria-label="Summary" className="rail-section rail-summary">
          <h2 className="rail-heading">Summary</h2>
          <p className="summary-gist">{enrichment.summary}</p>
          {enrichment.keyPoints.length > 0 && (
            <ul aria-label="Key points" className="summary-points">
              {enrichment.keyPoints.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          )}
          {enrichment.whyItMatters && (
            <p className="summary-why">
              <span className="summary-why-label">For you</span> {enrichment.whyItMatters}
            </p>
          )}
        </section>
      )}
      {enrichment && !enrichment.summary && !pending && item.status === "ready" && (
        <NoSummary item={item} onSummarise={summarise} />
      )}
      {enrichment && (enrichment.topics.length > 0 || enrichment.tags.length > 0) && (
        <p className="rail-topics">
          {enrichment.topics.map((t) => (
            <a
              key={t.id}
              href={
                t.pageId
                  ? `/encyclopedia/${encodeURIComponent(t.pageId)}`
                  : `/topics/${encodeURIComponent(t.id)}`
              }
            >
              {t.name}
            </a>
          ))}
          <small data-testid="tags">{enrichment.tags.map((t) => `#${t.name}`).join(" ")}</small>
        </p>
      )}

      {marks}

      <ItemCollections api={api} itemId={item.id} />

      {links.length > 0 && (
        <section aria-label="Links" className="rail-section">
          <h2 className="rail-heading">Links</h2>
          <ul className="rail-links">
            {links.map((link) => {
              const other = link.source.itemId === item.id ? link.target : link.source;
              const href =
                other.type === "page"
                  ? `/encyclopedia/${encodeURIComponent(other.id)}`
                  : `/items/${encodeURIComponent(other.itemId ?? other.id)}`;
              return (
                <li key={link.id}>
                  <div>
                    <em>
                      {other === link.source && link.relation.key === "links_to"
                        ? "linked from"
                        : link.relation.name}
                    </em>{" "}
                    <a href={href}>{other.title ?? "Untitled"}</a>
                  </div>
                  <div>{link.explanation}</div>
                  <small className="muted">
                    {[link.evidence.source, link.evidence.target]
                      .filter(Boolean)
                      .map((quote) => `“${quote}”`)
                      .join(" · ")}
                  </small>{" "}
                  <button type="button" className="small" onClick={() => void dismiss(link)}>
                    Dismiss
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <fieldset className="rail-section rail-settings">
        <legend className="rail-heading">Settings</legend>
        <label>
          <input
            type="checkbox"
            checked={item.notForPublication}
            onChange={(e) => void setFlag({ notForPublication: e.target.checked })}
          />{" "}
          Not for publication
        </label>
        <label>
          <input
            type="checkbox"
            checked={item.doNotProcess}
            onChange={(e) => void setFlag({ doNotProcess: e.target.checked })}
          />{" "}
          Do not process
        </label>
      </fieldset>
    </section>
  );
}

/** Why an item has no summary, and the button where another try can help (#1034). */
function NoSummary({ item, onSummarise }: { item: Item; onSummarise: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  if (item.doNotProcess)
    return <p className="muted">No summary: this is marked “Do not process”.</p>;
  if (item.enrichment === "skipped")
    return <p className="muted">There is too little text here to summarise.</p>;
  if (item.enrichment !== "failed") return null;
  return (
    <div className="rail-section">
      <p className="muted">The summary could not be made.</p>
      <button
        type="button"
        className="small"
        disabled={asking}
        onClick={() => {
          setAsking(true);
          void onSummarise().finally(() => setAsking(false));
        }}
      >
        Summarise
      </button>
    </div>
  );
}
