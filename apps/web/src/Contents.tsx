import type { Heading } from "@library/reader";
import { type RefObject, useEffect, useState } from "react";
import type { View } from "./reading-place";

/** From how many headings on a text has contents worth listing. */
export const CONTENTS_FROM = 3;
/** A heading this far down the window is the one being read, in pixels: under the page's bar. */
const READING_LINE = 140;

/** Where a heading that was pressed comes to stand, in pixels from the top of the window. */
const UNDER_THE_BAR = 84;

/**
 * The headings of a long text, or the pages of a PDF, at the top of its details (#891). Pressing
 * one goes there, and the one being read is marked as the text scrolls.
 */
export function Contents({
  viewRef,
  drawn,
  shown,
  onGo,
}: {
  viewRef: RefObject<View | null>;
  /** Changes when the text is drawn. */
  drawn: unknown;
  /** The details are open: closed, nothing is measured. */
  shown: boolean;
  /** Before the page goes to a heading: where the details lie over the text they step aside. */
  onGo: () => void;
}) {
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [at, setAt] = useState(-1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn is when the text has headings
  useEffect(() => setHeadings(viewRef.current?.headings() ?? []), [viewRef, drawn]);
  useEffect(() => {
    if (!shown || headings.length < CONTENTS_FROM) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      // In order down the page, so the last one above the line is found by halves.
      let low = 0;
      let high = headings.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        const top = headings[middle]?.element.getBoundingClientRect().top ?? 0;
        if (top <= READING_LINE) low = middle + 1;
        else high = middle;
      }
      setAt(low - 1);
    };
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(look);
    };
    look();
    window.addEventListener("scroll", soon, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", soon);
    };
  }, [headings, shown]);
  if (headings.length < CONTENTS_FROM) return null;
  const top = Math.min(...headings.map(({ level }) => level));
  return (
    <section aria-label="Contents" className="rail-section">
      <h2 className="rail-heading">Contents</h2>
      <ol className="rail-contents">
        {headings.map(({ level, text, element }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two headings of a text can say the same.
          <li key={index} data-depth={Math.min(level - top, 3)}>
            <button
              type="button"
              aria-current={index === at ? "location" : undefined}
              onClick={() => {
                onGo();
                // Under the page's bar, which stays over the top of the window.
                window.scrollBy(0, element.getBoundingClientRect().top - UNDER_THE_BAR);
              }}
            >
              {text}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
