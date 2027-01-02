import type { Item, Shelf } from "@library/schema";
import { Menu } from "./Layout";
import { notify } from "./notify";
import { READING_PAGES, READING_SIZES, READING_WIDTHS, useReadingText } from "./Reading";
import { shareOut } from "./share";

/** A choice in the menu, which stays open to see what it does. */
function MenuChoice<T extends string>({
  name,
  shown = name,
  className,
  choices,
  chosen,
  onChoose,
}: {
  name: string;
  shown?: string;
  className?: string;
  choices: [T, string][];
  chosen: T;
  onChoose: (value: T) => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of buttons, not a form's fieldset.
    <div
      className={className ? `menu-choice ${className}` : "menu-choice"}
      role="group"
      aria-label={name}
    >
      <span aria-hidden="true">{shown}</span>
      <span className="segmented">
        {choices.map(([value, label]) => (
          <button
            key={value}
            type="button"
            className="small"
            aria-pressed={chosen === value}
            onClick={(event) => {
              event.stopPropagation();
              onChoose(value);
            }}
          >
            {label}
          </button>
        ))}
      </span>
    </div>
  );
}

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
          {item.type === "pdf" ? (
            <MenuChoice
              name="Pages"
              className="lines"
              choices={READING_PAGES}
              chosen={readingText.pages}
              onChoose={(pages) => setReadingText({ pages })}
            />
          ) : (
            <>
              <MenuChoice
                name="Text size"
                shown="Text"
                choices={READING_SIZES}
                chosen={readingText.size}
                onChoose={(size) => setReadingText({ size })}
              />
              <MenuChoice
                name="Lines"
                className="lines"
                choices={READING_WIDTHS}
                chosen={readingText.width}
                onChoose={(width) => setReadingText({ width })}
              />
            </>
          )}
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
