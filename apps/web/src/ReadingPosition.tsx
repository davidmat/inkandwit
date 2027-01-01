/**
 * Where the reader is in a text, at any depth of the page (#375, decision 828): a thin line along
 * the foot of the reader's bar that fills as the text is read, and beside it how long the rest
 * takes. Before, progress was a small bar in the line under the title, which scrolls away with it.
 */
import { timeLeft } from "@library/reader";
import { type RefObject, useEffect, useRef, useState } from "react";

/** Share of the article the reader has scrolled past, from 0 to 1. */
export function fractionRead(article: HTMLElement): number {
  const rect = article.getBoundingClientRect();
  if (rect.height <= 0) return 0;
  const seen = (window.innerHeight - rect.top) / rect.height;
  return Math.min(1, Math.max(0, seen));
}

/**
 * The line and the time left, for the reader's bar, in the place of the bar's spacer. `article`
 * holds the text as it is drawn; `drawn` changes when it is drawn anew, so the position is read
 * again.
 */
export function ReadingPosition({
  article,
  words,
  drawn,
  also,
}: {
  article: RefObject<HTMLElement | null>;
  words: number;
  drawn: unknown;
  /** A second line that fills alike: the one a phone shows while its bars are away. */
  also?: RefObject<HTMLElement | null>;
}) {
  const fill = useRef<HTMLSpanElement>(null);
  // What is said in words changes a few times over a text, so only that is React's to draw; the
  // line's length follows every frame of a scroll, and is set where it is.
  const [said, setSaid] = useState<{ percent: number; left: string | null }>({
    percent: 0,
    left: null,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn asks for the position again.
  useEffect(() => {
    const text = article.current;
    if (!text) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const fraction = fractionRead(text);
      const width = `${(fraction * 100).toFixed(2)}%`;
      if (fill.current) fill.current.style.width = width;
      if (also?.current) also.current.style.width = width;
      const percent = Math.round(fraction * 100);
      const left = timeLeft(words, fraction);
      setSaid((now) => (now.percent === percent && now.left === left ? now : { percent, left }));
    };
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", soon, { passive: true });
    window.addEventListener("resize", soon);
    // Pictures that load and pages of a PDF that are drawn make the text longer under the reader.
    const resized = typeof ResizeObserver === "function" ? new ResizeObserver(soon) : null;
    resized?.observe(text);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", soon);
      window.removeEventListener("resize", soon);
      resized?.disconnect();
    };
  }, [article, also, words, drawn]);
  return (
    <>
      {/* The bar's spare room, with the time left where it fits: on a phone the moves take the row. */}
      <span className="grow time-room">
        {said.left ? <span className="time-left">{said.left}</span> : null}
      </span>
      <span
        className="reader-progress"
        role="progressbar"
        aria-label="Read so far"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={said.percent}
        aria-valuetext={said.left ? `${said.percent}%, about ${said.left}` : `${said.percent}%`}
      >
        <span ref={fill} />
      </span>
    </>
  );
}
