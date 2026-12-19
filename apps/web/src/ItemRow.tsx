import type { Item } from "@library/schema";
import { ProgressBar, SHELF_LABEL, TYPE_LABEL } from "./Library";

/**
 * An item in a list: its title, linking to the reader, with its site and type. `link` false shows
 * the title without a link (an item in Deleted has no reader).
 */
export function ItemRow({ item, link = true }: { item: Item; link?: boolean }) {
  return (
    <div className="item-row">
      {link ? (
        <a className="item-title" href={`/items/${encodeURIComponent(item.id)}`}>
          {item.title ?? item.url}
        </a>
      ) : (
        <span className="item-title">{item.title ?? item.url}</span>
      )}{" "}
      <small className="meta">
        {item.site}
        {item.type !== "article" ? ` · ${TYPE_LABEL[item.type]}` : ""}
        {` · ${SHELF_LABEL[item.shelf]}`} <ProgressBar item={item} />
      </small>
    </div>
  );
}
