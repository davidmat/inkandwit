import { logEvent } from "@library/schema/logs";

/**
 * Why a stage failed, as the member is told it (decision 906: a failure is a sentence of the
 * app's). A stage that fails for a reason of the page's own says so in words written for it. A
 * statement the database or a member's store refused used to be kept in the error's own words,
 * which name tables and mean nothing to a reader: that is kept and answered as one sentence, and
 * the error's words go to the log.
 */
export const OUR_FAULT = "Something went wrong on our side. It is tried again by itself.";

/** What a stage that asks a model says when the model did not answer as it should. */
export const MODEL_FAULT =
  "The model that does this did not answer as it should. It is tried again by itself.";

/**
 * A reason written for the member (decision 1872): a whole sentence of the app's, with what to do
 * where there is something to do. Nothing else an error says is ever kept as a reason.
 */
export class Told extends Error {}

/** A stage that cannot succeed by trying again: recorded as failed at once, without retries. */
export class StageSkipped extends Told {}

/** A page a site refused our server, which it may well give the member's own browser. */
export class Refused extends StageSkipped {}

/** A failure that passes, with how long the site asked to be left alone. */
export class TryLater extends Told {
  constructor(
    message: string,
    readonly seconds = 0,
  ) {
    super(message);
  }
}

/** The ways a member hands over a page our server is not given. */
export const SAVE_IT_YOURSELF =
  "Save it with the Chrome extension, or share it from Safari on your iPhone: both send the page as you see it, signed in.";

/**
 * Whether an item failed for a reason its member's own browser may undo (decision 1971): its words
 * then offer that way first. A page that is gone only mentions it, in the middle of a sentence, and
 * is no such item. Read from the words, so one that failed before this was asked is known as well.
 */
export const isForMember = (error: string | null): boolean =>
  error?.includes(SAVE_IT_YOURSELF) ?? false;

/** Something of the library's own that should be there and is not, as a stored page. */
export class Missing extends Error {}

/**
 * The mark the database's errors begin with. It is a name of the program's own, not a reading of
 * an error's words: D1 writes it, and a member's store writes the same in front of every failure
 * of its own (`store/database.ts`, `store/remote.ts`). Nothing else is taken for a fault of
 * ours here: what a stage threw is judged by `reasonOf`, by its class.
 */
const SYSTEMS_WORDS = /^D1_(EXEC_)?ERROR\b/;

/** What JavaScript itself says when the program has a mistake in it ("Cannot read properties"). */
const MISTAKE =
  /^Cannot \w|\bis not (?:a function|a constructor|iterable|an object)\b|^Reduce of empty|^Maximum call stack/;

/**
 * Whether an error a stage threw is a fault of ours, and not something about a page. What a page
 * or a service sent throws the same kinds of error (an address or a date that is none, a
 * connection that was cut, text that is no JSON), so one is ours only when it says so.
 */
export const isMistake = (error: unknown): boolean =>
  error instanceof ReferenceError ||
  error instanceof Missing ||
  ((error instanceof TypeError || error instanceof RangeError) && MISTAKE.test(error.message));

/** The stages whose work a model does: any other failure of theirs is most likely its. */
const BY_MODEL: ReadonlySet<string> = new Set(["enrich", "transcribe", "visual", "connect"]);

/**
 * What an error a stage threw is kept as. Words written for the member stay, and so does what the
 * database says, which `recordFailure` turns into the sentence itself once it has logged it. Any
 * other error was written for whoever reads the log.
 */
export function reasonOf(error: unknown, stage: string): string {
  const words = error instanceof Error ? error.message : String(error);
  if (error instanceof Told || SYSTEMS_WORDS.test(words)) return words;
  return BY_MODEL.has(stage) && !isMistake(error) ? MODEL_FAULT : OUR_FAULT;
}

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
