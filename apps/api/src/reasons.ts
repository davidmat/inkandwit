/**
 * Why a stage failed, as the member is told it (decision 906: a failure is a sentence of the
 * app's). A stage that fails for a reason of the page's own says so in words written for it. A
 * fault of ours (a statement refused, a bug) used to be kept in the error's own words, which name
 * tables and mean nothing to a reader: those are kept and answered as one sentence, and the
 * error's words go to the log, where the keeper counts them.
 */
export const OUR_FAULT = "Something went wrong on our side. It is tried again by itself.";

/**
 * Words only a program writes: the database's own marks, a store's refusal, the runtime's names
 * for a bug. Each is a mark no sentence written for a member carries, matched as it is written:
 * a reason that only speaks of a network or of nothing found keeps its words.
 */
const SYSTEMS_WORDS =
  /D1_ERROR|D1_EXEC_ERROR|SQLITE_|is not in a member's store|Durable Object|\bTypeError\b|\bReferenceError\b|\bRangeError\b| is not a function|Cannot read properties of |^Network connection lost\.$/;

/** A reason as it may be shown: the app's sentence where the words are a system's. */
export function plainReason(reason: string): string {
  return SYSTEMS_WORDS.test(reason) ? OUR_FAULT : reason;
}

/** The same for a reason that may be none. */
export function plainOrNone(reason: string | null): string | null {
  return reason === null ? null : plainReason(reason);
}

/**
 * An item as a member is answered it. A row from before a fault of ours was kept as a sentence
 * still holds the error's words: the answer says the sentence, and the row, which the activity
 * log's undo reads through `toItem`, is left as it is.
 */
export function shown<T extends { error: string | null }>(item: T): T {
  return { ...item, error: plainOrNone(item.error) };
}
