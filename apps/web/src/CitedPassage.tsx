/**
 * What a number in an Encyclopedia page stands for, beside the number (#1025): the passage its
 * sentence rests on, whose words they are, and the way to it in the reader.
 */
import type { PageCitation, CitedPassage as Passage } from "@library/schema";
import { Popover } from "./Popover";

/** A citation that was pressed. */
export interface Pressed {
  n: number;
  source: PageCitation;
  /** For an item, the passage this place of the page rests on, where one was found. */
  passage: Passage | null;
  href: string;
  /** Its number in the text, which the panel stands beside. */
  at: HTMLElement;
}

/** The cited words, and whose they are. */
function saidBy({ source, passage }: Pressed): { words: string; whose: string } | null {
  if (source.type === "item")
    return passage
      ? {
          words: passage.quote,
          whose: passage.verbatim ? "In its own words" : "A key point, in the Librarian's words",
        }
      : null;
  const words = source.quote || source.capture?.description;
  return words ? { words, whose: source.type === "note" ? "Your note" : "Your highlight" } : null;
}

export function CitedPassage({
  pressed,
  dated,
  onClose,
}: {
  pressed: Pressed;
  /** When what the source says was true, in words. */
  dated: string | null;
  onClose: () => void;
}) {
  const said = saidBy(pressed);
  const { n, source, href, at } = pressed;
  return (
    <Popover
      anchor={() => (at.isConnected ? at.getBoundingClientRect() : null)}
      role="dialog"
      label={`Source ${n}`}
      onDismiss={onClose}
      takeFocus
    >
      <div className="cited-passage">
        <p className="cited-title">{source.title ?? "Untitled"}</p>
        {said ? <blockquote>{said.words}</blockquote> : null}
        <small className="meta">
          {[said ? said.whose : "The whole item: no one passage of it stands out", dated]
            .filter(Boolean)
            .join(" · ")}
        </small>
        <div className="cited-actions">
          <a className="button small" href={href}>
            Open in the reader
          </a>
          <button type="button" className="small" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Popover>
  );
}
