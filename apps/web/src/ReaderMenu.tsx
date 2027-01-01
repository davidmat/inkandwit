import type { Item, Shelf } from "@library/schema";
import { Menu } from "./Layout";
import { notify } from "./notify";
import { READING_SIZES, READING_WIDTHS, useReadingText } from "./Reading";
import { shareOut } from "./share";

/** What the reader's bar has no room for, and what is asked for seldom: the item's More menu. */
export function ReaderMenu({
  item,
  moves,
  region,
  shared,
  onMove,
  onReport,
  onStopSharing,
  onDelete,
  onFail,
}: {
  item: Item;
  /** The moves the bar has no room for. */
  moves: { to: Shelf; label: string }[];
  /** Capturing a region of a PDF, where its button is not in the bar. */
  region: { on: boolean; toggle: () => void } | null;
  /** The item is shared with the admin (Report a problem). */
  shared: boolean;
  onMove: (to: Shelf) => void;
  onReport: () => void;
  onStopSharing: () => void;
  onDelete: () => void;
  onFail: (e: unknown) => void;
}) {
  const [readingText, setReadingText] = useReadingText();
  const canOpenOriginal = !item.url.startsWith("upload:");
  return (
    <Menu label="More for this item">
      {moves.map((m) => (
        <button key={m.to} type="button" onClick={() => onMove(m.to)}>
          {m.label}
        </button>
      ))}
      {region ? (
        <button type="button" onClick={region.toggle}>
          {region.on ? "Cancel region capture" : "Capture a region"}
        </button>
      ) : null}
      {(item.shelf === "reading" || item.shelf === "reference") && item.status !== "failed" ? (
        <button
          type="button"
          onClick={() => onMove(item.shelf === "reading" ? "reference" : "reading")}
        >
          {item.shelf === "reading" ? "Keep as reference" : "Move to Reading"}
        </button>
      ) : null}
      {canOpenOriginal ? (
        <a href={item.url} rel="noopener noreferrer" target="_blank">
          Open original
        </a>
      ) : null}
      {canOpenOriginal ? (
        <button
          type="button"
          onClick={() => {
            // Where there is no share sheet the link is copied, and a notice says so
            // (decision 827): until then only a screen reader was told.
            void shareOut({ title: item.title ?? item.url, url: item.url }).then((done) => {
              if (done === "copied") notify({ name: "copied", text: "Link copied." });
            }, onFail);
          }}
        >
          Share
        </button>
      ) : null}
      {/* The text's size and its lines (decision 834): set once, so under More, where the
          bar stays as it is. A choice keeps the menu open, to see the text change. */}
      {item.status === "ready" ? (
        <>
          <hr />
          {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not a form's fieldset. */}
          <div className="menu-choice" role="group" aria-label="Text size">
            <span aria-hidden="true">Text</span>
            <span className="segmented">
              {READING_SIZES.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="small"
                  aria-pressed={readingText.size === value}
                  onClick={(event) => {
                    event.stopPropagation();
                    setReadingText({ size: value });
                  }}
                >
                  {label}
                </button>
              ))}
            </span>
          </div>
          {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not a form's fieldset. */}
          <div className="menu-choice lines" role="group" aria-label="Lines">
            <span aria-hidden="true">Lines</span>
            <span className="segmented">
              {READING_WIDTHS.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="small"
                  aria-pressed={readingText.width === value}
                  onClick={(event) => {
                    event.stopPropagation();
                    setReadingText({ width: value });
                  }}
                >
                  {label}
                </button>
              ))}
            </span>
          </div>
          <hr />
        </>
      ) : null}
      {shared ? (
        <button type="button" onClick={() => onStopSharing()}>
          Stop sharing with the admin
        </button>
      ) : (
        <button type="button" onClick={() => onReport()}>
          Report a problem…
        </button>
      )}
      <button type="button" className="danger" onClick={() => onDelete()}>
        Delete
      </button>
    </Menu>
  );
}
