/**
 * Reading preferences kept on this browser, like Appearance (decision 195): whether selecting text
 * in the reader highlights it at once (decision 362), and the size of the text and the length of
 * its lines (decision 834).
 */
import { useId, useState } from "react";

export const AUTO_HIGHLIGHT_KEY = "library-auto-highlight";

/** Selecting text with a mouse or pen highlights it at once, unless the owner turned that off. */
export function readAutoHighlight(): boolean {
  try {
    return localStorage.getItem(AUTO_HIGHLIGHT_KEY) !== "off";
  } catch {
    return true;
  }
}

export function storeAutoHighlight(on: boolean) {
  try {
    if (on) localStorage.removeItem(AUTO_HIGHLIGHT_KEY);
    else localStorage.setItem(AUTO_HIGHLIGHT_KEY, "off");
  } catch {
    // Storage can be off (private windows); the choice then lasts for this page only.
  }
}

export type ReadingSize = "small" | "medium" | "large";
export type ReadingWidth = "narrow" | "wide";
/** How wide the pages of a PDF are: as a sheet of paper, or as wide as the window has room. */
export type ReadingPages = "sheet" | "full";
export type ReadingText = { size: ReadingSize; width: ReadingWidth; pages: ReadingPages };

export const READING_SIZE_KEY = "library-reading-size";
export const READING_WIDTH_KEY = "library-reading-width";
export const READING_PAGES_KEY = "library-reading-pages";

export const READING_SIZES: [ReadingSize, string][] = [
  ["small", "Small"],
  ["medium", "Medium"],
  ["large", "Large"],
];
export const READING_WIDTHS: [ReadingWidth, string][] = [
  ["narrow", "Narrow"],
  ["wide", "Wide"],
];
export const READING_PAGES: [ReadingPages, string][] = [
  ["sheet", "Sheet"],
  ["full", "Full width"],
];

/** The text of an article as the owner set it: medium, in narrow lines, unless they chose. */
export function readReadingText(): ReadingText {
  try {
    const size = localStorage.getItem(READING_SIZE_KEY);
    const width = localStorage.getItem(READING_WIDTH_KEY);
    return {
      size: size === "small" || size === "large" ? size : "medium",
      width: width === "wide" ? "wide" : "narrow",
      pages: localStorage.getItem(READING_PAGES_KEY) === "full" ? "full" : "sheet",
    };
  } catch {
    return { size: "medium", width: "narrow", pages: "sheet" };
  }
}

/**
 * Puts the choice on the page (`riso.css` reads it from the root element, so every text for
 * reading follows at once) and keeps it on this browser. What is the default is not stored.
 */
export function applyReadingText(text: ReadingText, { store = true } = {}) {
  const root = document.documentElement;
  if (text.size === "medium") delete root.dataset.readingSize;
  else root.dataset.readingSize = text.size;
  if (text.width === "narrow") delete root.dataset.readingWidth;
  else root.dataset.readingWidth = text.width;
  if (text.pages === "sheet") delete root.dataset.readingPages;
  else root.dataset.readingPages = text.pages;
  if (!store) return;
  try {
    if (text.size === "medium") localStorage.removeItem(READING_SIZE_KEY);
    else localStorage.setItem(READING_SIZE_KEY, text.size);
    if (text.width === "narrow") localStorage.removeItem(READING_WIDTH_KEY);
    else localStorage.setItem(READING_WIDTH_KEY, text.width);
    if (text.pages === "sheet") localStorage.removeItem(READING_PAGES_KEY);
    else localStorage.setItem(READING_PAGES_KEY, text.pages);
  } catch {
    // Storage can be off (private windows); the choice then lasts for this page only.
  }
}

/** The choice and a way to change it, for a control that shows which one is chosen. */
export function useReadingText(): [ReadingText, (change: Partial<ReadingText>) => void] {
  const [text, setText] = useState(readReadingText);
  return [
    text,
    (change) => {
      const next = { ...readReadingText(), ...change };
      setText(next);
      applyReadingText(next);
    },
  ];
}

export function ReadingSetting() {
  const [auto, setAuto] = useState(readAutoHighlight);
  const [text, setText] = useReadingText();
  const sizeLabel = useId();
  const linesLabel = useId();
  return (
    <fieldset aria-label="Reading">
      <legend>Reading</legend>
      <div className="choice-row" role="radiogroup" aria-labelledby={sizeLabel}>
        <span className="choice-label" id={sizeLabel}>
          Text size
        </span>
        <span className="segments">
          {READING_SIZES.map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name="reading-size"
                value={value}
                checked={text.size === value}
                onChange={() => setText({ size: value })}
              />
              {label}
            </label>
          ))}
        </span>
      </div>
      <div className="choice-row" role="radiogroup" aria-labelledby={linesLabel}>
        <span className="choice-label" id={linesLabel}>
          Lines
        </span>
        <span className="segments">
          {READING_WIDTHS.map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name="reading-width"
                value={value}
                checked={text.width === value}
                onChange={() => setText({ width: value })}
              />
              {label}
            </label>
          ))}
        </span>
      </div>
      <p>
        <small>
          For articles in the reader and in Feeds. Narrow lines hold about 66 characters, wide ones
          about 80, where the window has room for them. Also under More in the reader.
        </small>
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={auto}
          onChange={(e) => {
            setAuto(e.target.checked);
            storeAutoHighlight(e.target.checked);
          }}
        />{" "}
        Highlight text as soon as I select it
      </label>
      <p>
        <small>
          With a mouse or trackpad. Off, a Highlight button appears next to the selection instead;
          on a touch screen it appears at the bottom once the selection keeps still. Saved on this
          browser.
        </small>
      </p>
    </fieldset>
  );
}

export const DETAILS_KEY = "library-reader-details";

/**
 * Whether the reader opens with its Details (summary, Topics, highlights, links) beside the text.
 * Closed unless the owner left it open last time: the text comes first (iPad round, #352).
 */
export function readDetailsOpen(): boolean {
  try {
    return localStorage.getItem(DETAILS_KEY) === "open" && !detailsAsSheet();
  } catch {
    return false;
  }
}

/**
 * Below 1280 px the details are a sheet over the text, not a column beside it: there they are
 * never reopened by themselves, and a tap outside the sheet puts them away.
 */
export function detailsAsSheet(): boolean {
  return typeof matchMedia === "function" && matchMedia("(max-width: 1279px)").matches;
}

export function storeDetailsOpen(open: boolean) {
  try {
    if (open) localStorage.setItem(DETAILS_KEY, "open");
    else localStorage.removeItem(DETAILS_KEY);
  } catch {
    // Storage can be off (private windows); the choice then lasts for this page only.
  }
}
