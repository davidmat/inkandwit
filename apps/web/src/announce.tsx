/**
 * What the app says to a screen reader (#861, #863, decision 1650). A live region is read
 * reliably only when it was in the page before its words were, so there is one of each kind,
 * drawn once by the shell and empty until something is said: the place a move led to, and what
 * became of an action. They are at the end of the document, outside anything that a dialog puts
 * out of reach (`layer.ts`).
 *
 * A line that comes into the page with its words is drawn with `Status`, which also says it here.
 */
import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

type Kind = "place" | "status";

let said: Record<Kind, string> = { place: "", status: "" };
const listeners = new Set<() => void>();

function say(kind: Kind, text: string) {
  said = { ...said, [kind]: text };
  for (const listener of listeners) listener();
}

/** Says a line once, politely: after what the screen reader is saying now. */
export function announce(text: string) {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return;
  // The same words again are no change, so nothing would be read: a space of no width makes one.
  say("status", said.status === line ? `${line}\u200b` : line);
}

/** The place a move led to (`title.ts`). */
export function announcePlace(name: string) {
  say("place", name);
}

/** The two regions. The shell draws them, signed in or not. */
export function Announcer() {
  const now = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => said,
  );
  return createPortal(
    <div data-said="" className="visually-hidden">
      <p role="status" aria-label="Where you are">
        {now.place}
      </p>
      <p role="status" aria-label="What was done">
        {now.status}
      </p>
    </div>,
    document.body,
  );
}

/**
 * A line about what was done, which comes and goes with its words. It is a status to who finds it
 * in the page; it is read aloud by the region above, so its own is off and nothing is said twice.
 */
export function Status({
  as: Line = "p",
  className,
  children,
}: {
  /** A `div` where the line holds paragraphs of its own. */
  as?: "p" | "div";
  className?: string;
  children: ReactNode;
}) {
  const line = useRef<HTMLParagraphElement & HTMLDivElement>(null);
  const last = useRef("");
  useEffect(() => {
    const text = line.current?.textContent ?? "";
    if (text !== last.current) announce(text);
    last.current = text;
  });
  return (
    <Line ref={line} role="status" aria-live="off" className={className}>
      {children}
    </Line>
  );
}

/** For tests: nothing is left said from the test before. */
export function clearSaid() {
  said = { place: "", status: "" };
  for (const listener of listeners) listener();
}
