import { heard } from "@library/i18n";
import type { Item } from "@library/schema";
// Library.tsx draws its rows with this component and this file takes the Library's words for a
// type, a shelf and a state: each uses the other only while it draws, so the circle is harmless.
import {
  addressTitle,
  hostOf,
  ProgressBar,
  SHELF_LABEL,
  STATUS_LABEL,
  TYPE_LABEL,
} from "./Library";
import { Time } from "./when";

/**
 * What a row calls its item: its title; before the page gave one, its address, and for a save
 * that failed the address as a title (the host and the path).
 */
export function rowTitle(item: Pick<Item, "title" | "url" | "status">): string {
  const upload = item.url.startsWith("upload:");
  return item.title ?? (item.status === "failed" && !upload ? addressTitle(item.url) : item.url);
}

/**
 * An item in a list, the same wherever items are listed (#389): the Library, a Collection, a Topic
 * and Deleted. Its title links to the reader, and one line under it says where it is from, what it
 * is, its shelf, how long ago it was saved and how far along it is. A save that failed says why on
 * that line (#378), and one still being read says so in place of its age.
 *
 * `link` false shows the title without a link (an item in Deleted has no reader). `showShelf`
 * false leaves the shelf out, where the list is one shelf. `progress` false leaves out how far
 * along it is, where nothing can be read on (Deleted, #390). `onFinish` makes "Finished?" the
 * button that marks the item as read (#879). An item in Deleted says when it was deleted (#875).
 */
export function ItemRow({
  item,
  link = true,
  showShelf = true,
  progress = true,
  onFinish,
}: {
  item: Item;
  link?: boolean;
  showShelf?: boolean;
  progress?: boolean;
  onFinish?: () => void;
}) {
  const failed = item.status === "failed";
  const upload = item.url.startsWith("upload:");
  const title = rowTitle(item);
  return (
    <div className="item-row">
      {link ? (
        <a className="item-title" href={`/items/${encodeURIComponent(item.id)}`}>
          {title}
        </a>
      ) : (
        <span className="item-title">{title}</span>
      )}
      <small className="meta">
        {failed ? (
          // The title already names the address; the line says what went wrong.
          <>
            <span data-testid="status" className="failed">
              {upload ? "Couldn't read this file." : "Couldn't read this page."}
            </span>
            {item.error ? ` ${heard(item.error).replace(/\.$/, "")}` : ""}
          </>
        ) : upload ? (
          "Uploaded file"
        ) : (
          // Text, not a second link under the title's: the reader and the row's menu open the
          // original (decision 820).
          (item.site ?? hostOf(item.url))
        )}
        {item.type !== "article" && (
          <>
            {" "}
            · <span data-testid="type">{TYPE_LABEL[item.type]}</span>
          </>
        )}
        {showShelf && (
          <>
            {" "}
            · <span data-testid="shelf">{SHELF_LABEL[item.shelf]}</span>
          </>
        )}
        {item.status === "queued" || item.status === "extracting" ? (
          <>
            {" "}
            · <span data-testid="status">{STATUS_LABEL[item.status]}</span>
          </>
        ) : (
          <>
            {" "}
            ·{" "}
            {item.deletedAt ? (
              <>
                deleted <Time at={item.deletedAt} />
              </>
            ) : (
              <Time at={item.createdAt} />
            )}
          </>
        )}
        {progress ? (
          <>
            {" "}
            <ProgressBar item={item} {...(onFinish ? { onFinish } : {})} />
          </>
        ) : null}
      </small>
    </div>
  );
}
