import { heard } from "@library/i18n";
import type { Item } from "@library/schema";
import { Status } from "./announce";
import { EXTENSION_GUIDE } from "./Setup";
import { NO_HOVER, useMedia } from "./use-media";

/** An item whose page or file could not be read: why, and what can be done about it (#375). */
export function ItemFailed({
  item,
  retrying,
  keptAs,
  shared,
  onRetry,
  onReport,
  onDelete,
}: {
  item: Item;
  retrying: boolean;
  /** The other item its address turned out to be kept as, when Retry was answered with that one. */
  keptAs: string | null;
  /** It is shared with the admin already (Report a problem). */
  shared: boolean;
  onRetry: () => void;
  onReport: () => void;
  onDelete: () => void;
}) {
  const canOpenOriginal = !item.url.startsWith("upload:");
  // The site turned the server away, and not the member: their own browser is the way, and comes
  // first (decision 1971).
  const refused = canOpenOriginal && item.refused === true;
  const touch = useMedia(NO_HOVER);
  const original = (
    <a className="button" href={item.url} rel="noopener noreferrer" target="_blank">
      {refused ? "Open the page" : "Open original"}
    </a>
  );
  return (
    <div className="failure item-failed">
      <p role="alert">
        <strong>{canOpenOriginal ? "Couldn't read this page." : "Couldn't read this file."}</strong>{" "}
        {heard(item.error ?? "")}
      </p>
      {refused && !touch ? (
        <p>
          Open the page and press the{" "}
          <a href={EXTENSION_GUIDE} rel="noopener noreferrer" target="_blank">
            extension
          </a>{" "}
          there. When you come back, the article is here.
        </p>
      ) : null}
      <p className="failure-actions">
        {refused ? original : null}
        {/* Retry reads the address again, and an uploaded file has none. */}
        {canOpenOriginal ? (
          <button type="button" disabled={retrying} onClick={() => onRetry()}>
            Retry
          </button>
        ) : null}
        {canOpenOriginal && !refused ? original : null}
        {/* A page that cannot be read is what the admin can help with, once it is shared. */}
        {shared ? null : (
          <button type="button" onClick={() => onReport()}>
            Report a problem…
          </button>
        )}
        <button type="button" className="danger" onClick={() => onDelete()}>
          Delete
        </button>
      </p>
      {keptAs ? (
        <Status>
          This address is kept as another item, so nothing was read again here.{" "}
          <a href={`/items/${encodeURIComponent(keptAs)}`}>Open that item</a>, and delete this one
          if it is no longer needed.
        </Status>
      ) : null}
    </div>
  );
}
