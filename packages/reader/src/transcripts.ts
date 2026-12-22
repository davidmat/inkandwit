/**
 * How the transcript of a video or a recording in the text stands, said under its player
 * (docs/mixed-media.md, step 2). The transcript itself is drawn by render.ts.
 */
import type { BlockTranscript } from "@library/schema";

const STATE = "reader-transcript-state";
export const TRANSCRIPT_STATE = `.${STATE}`;

/** Draws one player's state, or takes it away when there is none to say. */
export function drawTranscriptState(
  figure: HTMLElement,
  state: BlockTranscript | undefined,
  ask?: (src: string) => void,
): void {
  const drawn = figure.querySelector<HTMLElement>(TRANSCRIPT_STATE);
  // A transcript that is in the text speaks for itself.
  const shown =
    state && state.status !== "done" && !figure.querySelector(".reader-transcript") ? state : null;
  if (!shown) {
    drawn?.remove();
    return;
  }
  const now = `${shown.status} ${shown.error ?? ""}`;
  if (drawn?.dataset.state === now) return;
  const doc = figure.ownerDocument;
  const line = drawn ?? doc.createElement("p");
  const focused = line.contains(doc.activeElement);
  line.className = STATE;
  line.dataset.state = now;
  line.setAttribute("role", "status");
  line.replaceChildren();
  if (shown.status === "pending") line.append("Making the transcript…");
  // A reason that is a sentence already ends itself.
  if (shown.status === "failed")
    line.append(`No transcript: ${(shown.error ?? "it could not be made").replace(/\.$/, "")}. `);
  if (shown.status !== "pending" && ask) {
    const button = doc.createElement("button");
    button.type = "button";
    button.textContent = shown.status === "failed" ? "Try again" : "Get the transcript";
    const name = figure.querySelector(".reader-media-title, figcaption")?.textContent?.trim();
    if (name) button.setAttribute("aria-label", `${button.textContent}: ${name}`);
    button.addEventListener("click", () => ask(shown.src));
    line.append(button);
  }
  if (!drawn) figure.append(line);
  // The button that was pressed is gone: the keyboard stays where it was.
  if (focused) {
    line.tabIndex = -1;
    line.focus();
  }
}
