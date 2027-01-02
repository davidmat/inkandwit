import type { Item } from "@library/schema";
import { useEffect, useRef } from "react";
import { Status } from "./announce";
import { rowTitle } from "./ItemRow";

/** How far under the window the end of a text is when the next one is asked for. */
const NEAR = "0px 0px 600px 0px";

/**
 * The end of an item: that it was reached, with Mark as read, and the next text of the list it was
 * opened from (#888). The next one stays when this one is marked, so one press reads on.
 */
export function EndOfItem({
  item,
  next,
  onNear,
  onDone,
}: {
  item: Item;
  next: { next: Item; length: string | null } | null;
  /** The end is near, so the next text can be named. */
  onNear: () => void;
  onDone: () => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  const near = useRef(onNear);
  near.current = onNear;
  const finished = item.progress === "finished";
  useEffect(() => {
    if (finished) near.current();
    if (!place.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        near.current();
      },
      { rootMargin: NEAR },
    );
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [finished]);
  return (
    <div ref={place} className="end-of-item">
      {finished && item.shelf !== "done" ? (
        <Status className="undo-notice">
          <span>You reached the end.</span>
          <button type="button" className="primary" onClick={onDone}>
            Mark as read
          </button>
        </Status>
      ) : null}
      {next ? (
        <a
          className="next-item"
          href={`/items/${encodeURIComponent(next.next.id)}`}
          aria-keyshortcuts="j"
        >
          <span className="next-label">Next</span>
          <strong>{rowTitle(next.next)}</strong>
          <small>{[next.next.site, next.length].filter(Boolean).join(" · ")}</small>
        </a>
      ) : null}
    </div>
  );
}
