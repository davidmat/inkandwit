import type { Entry } from "@library/schema";
import { memo } from "react";
import { SourceIcon } from "./PeriodicalsArticle";
import { Time } from "./when";

/**
 * One entry of a list of Feeds. It is drawn again only when something of its own changed, so a
 * step along a list of a thousand rows draws two of them (decision 1684).
 */
export const EntryRow = memo(function EntryRow({
  entry,
  href,
  current,
  source,
  iconUrl,
}: {
  entry: Entry;
  href: string;
  /** It is the open entry. */
  current: boolean;
  /** The source's name. */
  source: string;
  iconUrl: string | null;
}) {
  const unread = entry.readAt === null;
  return (
    <li
      data-entry={entry.id}
      className={["entry-row", unread ? "unread" : "read", current ? "current" : ""].join(" ")}
    >
      <small className="meta">
        <SourceIcon url={iconUrl} name={source} />
        <span className="entry-source">{source}</span>
        <Time className="entry-age" at={entry.publishedAt ?? entry.createdAt} />
      </small>
      <a className="item-title" href={href} aria-current={current ? "true" : undefined}>
        {unread ? (
          <span className="unread-dot">
            <span className="visually-hidden">Unread: </span>
          </span>
        ) : null}
        {entry.title ?? entry.url}
      </a>
      {entry.summary ? <p className="summary">{entry.summary}</p> : null}
      {entry.state === "saved" ? <small className="entry-saved">Saved</small> : null}
    </li>
  );
});
