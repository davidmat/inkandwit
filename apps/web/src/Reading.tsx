/**
 * Reading preferences kept on this browser, like Appearance (decision 195). One so far: whether
 * selecting text in the reader highlights it at once (decision 362).
 */
import { useState } from "react";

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

export function ReadingSetting() {
  const [auto, setAuto] = useState(readAutoHighlight);
  return (
    <fieldset aria-label="Reading">
      <legend>Reading</legend>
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
