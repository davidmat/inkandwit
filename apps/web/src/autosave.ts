/**
 * Fields that save themselves (decision 825): a choice when it is made, words when their field is
 * left or typing has stopped for a moment. There is no Save button, so the page says what happened
 * beside the field that changed: "Saving…", then "Saved", or that it was not saved, with the
 * reason and a way to try again. A field keeps what was typed when its save fails (#274), and
 * keeps saying that it was not saved until it is sent again, whatever is saved after it.
 *
 * What waits is also sent as the page is hidden or closed, and what failed once the network is
 * back (#937).
 */
import { useCallback, useEffect, useRef, useState } from "react";

/** How long typing rests before its words are sent. */
export const TYPING_PAUSE_MS = 1200;

/** The fields last sent: on their way, or saved. */
export interface SaveMark<Field extends string> {
  fields: Field[];
  state: "saving" | "saved";
}

/** Fields that were sent together and not saved, and why. */
export interface SaveFailure<Field extends string> {
  fields: Field[];
  message: string;
}

export interface Autosave<Field extends string> {
  mark: SaveMark<Field> | null;
  /**
   * The saves that failed, the oldest first. A field stays here until it is sent again: a later
   * save of another field does not hide that this one was not saved.
   */
  failures: SaveFailure<Field>[];
  /** A field changed: `now` for a choice, `typing` for words, which wait for a pause or `leave`. */
  changed(field: Field, pace: "now" | "typing"): void;
  /** Focus left a field: what waits is sent. */
  leave(): void;
  /** Sends the fields that were not saved once more, as they stand now. */
  retry(): void;
  /** Sends what waits and what was not saved, and throws with the reason when that fails. */
  finish(): Promise<void>;
}

/** Every field can be sent, unless the page says otherwise. */
const sendable = () => null;

/** Every field of a save was refused, so there is nothing to wait for and nothing saved. */
class NothingSent extends Error {}

/**
 * `send` saves the named fields as they stand when it is called, and throws with the reason when
 * it cannot. Saves go one after another, so an earlier one never lands on top of a later one.
 *
 * `refused` says why a field cannot be sent as it stands (an amount that is no amount), or null.
 * Such a field fails by itself: the fields that wait beside it are still sent, so a choice made
 * next to a field that is wrong is never lost with it.
 */
export function useAutosave<Field extends string>(
  send: (fields: Field[]) => Promise<void>,
  refused: (field: Field) => string | null = sendable,
): Autosave<Field> {
  const [mark, setMark] = useState<SaveMark<Field> | null>(null);
  const [failures, setFailures] = useState<SaveFailure<Field>[]>([]);
  const waiting = useRef(new Set<Field>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const failed = useRef<SaveFailure<Field>[]>([]);
  // The newest `send` sees the fields as they stand; a save runs after the render of its change.
  const latest = useRef({ send, refused });
  latest.current = { send, refused };
  const mounted = useRef(true);

  /** The failures without the named fields, then with the new one. */
  const keep = useCallback((without: Field[], failure?: SaveFailure<Field>) => {
    failed.current = failed.current
      .map((f) => ({ ...f, fields: f.fields.filter((field) => !without.includes(field)) }))
      .filter((f) => f.fields.length > 0);
    if (failure) failed.current = [...failed.current, failure];
    if (mounted.current) setFailures(failed.current);
  }, []);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (waiting.current.size === 0) return;
    const fields = [...waiting.current];
    waiting.current.clear();
    // A field sent again is no longer one that failed.
    keep(fields);
    if (mounted.current) setMark({ fields, state: "saving" });
    queue.current = queue.current.then(async () => {
      // A field that cannot go as it stands fails alone, with its own reason; the rest go.
      const sent: Field[] = [];
      for (const field of fields) {
        const reason = latest.current.refused(field);
        if (reason === null) sent.push(field);
        else keep([field], { fields: [field], message: reason });
      }
      try {
        if (sent.length === 0) throw new NothingSent();
        await latest.current.send(sent);
        // Saved now, whatever an earlier save of the same field came to.
        keep(sent);
        if (mounted.current)
          setMark((shown) =>
            shown?.state === "saving" && shown.fields === fields
              ? { fields: sent, state: "saved" }
              : shown,
          );
      } catch (e) {
        if (!(e instanceof NothingSent))
          keep(sent, { fields: sent, message: (e as Error).message });
        if (mounted.current) setMark((shown) => (shown?.fields === fields ? null : shown));
      }
    });
  }, [keep]);

  const changed = useCallback(
    (field: Field, pace: "now" | "typing") => {
      waiting.current.add(field);
      if (timer.current) clearTimeout(timer.current);
      // A choice goes after this event's render, so `send` reads the new value.
      timer.current = setTimeout(flush, pace === "now" ? 0 : TYPING_PAUSE_MS);
    },
    [flush],
  );

  const retry = useCallback(() => {
    for (const failure of failed.current)
      for (const field of failure.fields) waiting.current.add(field);
    flush();
  }, [flush]);

  const finish = useCallback(async () => {
    retry();
    await queue.current;
    const failure = failed.current[0];
    if (failure) throw new Error(failure.message);
  }, [retry]);

  // The last moment to send: a page that is hidden may never be shown again.
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", retry);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", retry);
    };
  }, [flush, retry]);

  // Leaving the page sends what still waits; nothing is shown for it any more.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      flush();
    };
  }, [flush]);

  return { mark, failures, changed, leave: flush, retry, finish };
}
