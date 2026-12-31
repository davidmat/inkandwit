import { logEvent } from "@library/schema/logs";

/**
 * Why a stage failed, as the member is told it (decision 906: a failure is a sentence of the
 * app's). A stage that fails for a reason of the page's own says so in words written for it. A
 * statement the database or a member's store refused used to be kept in the error's own words,
 * which name tables and mean nothing to a reader: that is kept and answered as one sentence, and
 * the error's words go to the log.
 */
export const OUR_FAULT = "Something went wrong on our side. It is tried again by itself.";

/**
 * The mark the database's errors begin with. It is a name of the program's own, not a reading of
 * an error's words: D1 writes it, and a member's store writes the same in front of every failure
 * of its own (`store/database.ts`, `store/remote.ts`). Nothing else is taken for a fault of
 * ours: a network that failed or a site's own error keeps its words.
 */
const SYSTEMS_WORDS = /^D1_(EXEC_)?ERROR\b/;

/** What JavaScript itself says when the program has a mistake in it. */
const MISTAKE = /^Cannot (read|set) propert|is not (a function|a constructor|iterable|defined)\b/;

/** Whether an error a stage threw is a mistake of the program's, and not something about a page. */
export const isMistake = (error: unknown): boolean =>
  error instanceof ReferenceError || (error instanceof TypeError && MISTAKE.test(error.message));

/**
 * Says in the log that a stage of a save failed for good through a fault of ours, so that the
 * keeper counts it and an alert opens (decision 1272). A page's own failure is never one: a bot
 * check, a missing file or a site that is down.
 */
export function stageFault(stage: string): void {
  logEvent({
    message: `A save failed through a fault of ours (${stage})`,
    "event.name": "stage.failed",
    stage,
  });
}

/** A reason as it may be shown: the app's sentence where the words are a system's. */
export function plainReason(reason: string): string {
  return SYSTEMS_WORDS.test(reason) ? OUR_FAULT : reason;
}

/** The same for a reason that may be none. */
export function plainOrNone(reason: string | null): string | null {
  return reason === null ? null : plainReason(reason);
}

/** A thing with a failure's reason, as a member is answered it. */
export function shown<T extends { error: string | null }>(item: T): T {
  return { ...item, error: plainOrNone(item.error) };
}
