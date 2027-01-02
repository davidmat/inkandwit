/**
 * What a call that did not work says (decision 906): the API's own words where it gave any, and
 * plain ones where it did not. A member never reads a status number, the client's "Request
 * failed" or the browser's "Failed to fetch".
 *
 * The words are also how a page's failure box tells the kinds apart (`failureKind`), since a
 * page keeps a failure as the sentence it shows.
 */
import { heard } from "@library/i18n";
import { OFFLINE_MESSAGE } from "./offline-rules";

/** No answer came at all, though the device says it has a network. */
export const UNREACHABLE = "Ink & Wit could not be reached. Check your connection.";
/** The API failed, or something in front of it answered in its place. */
export const NO_ANSWER = "Ink & Wit could not answer just now.";
/** It was refused without a reason a member could read. */
export const NOT_DONE = "That could not be done.";
/** The thing asked for is not there: deleted, or never at that address. */
export const NOT_THERE = "This is not here. It may have been deleted, or the address is not right.";

/** The session ended, and the member closed the dialog that asks to sign in again. */
export const SIGNED_OUT = "You were signed out. Sign in to carry on.";
/** An answer this version of the app cannot read: the API is newer than the open page. */
export const TOO_OLD = "This page needs the newest Ink & Wit. Reload to get it.";
/** A kept answer this version cannot read, and no network to ask for a new one. */
export const KEPT_TOO_OLD =
  "An older version of the app kept this, and it cannot be shown. It opens again once you are online.";

/** The passkey prompt was closed, or ran out: nothing went wrong. */
export const PASSKEY_NOT_USED = "The passkey was not used. Try again when you are ready.";
/** A browser without passkeys, such as the one inside a mail or chat app. */
export const NO_PASSKEYS =
  "This browser cannot use passkeys. Open this page in Safari, Chrome, Edge or Firefox.";
/** The same, where Google is offered as the other way in. */
export const NO_PASSKEYS_BUT_GOOGLE =
  "This browser cannot use passkeys. Continue with Google, or open this page in Safari, Chrome, Edge or Firefox.";
/** A second passkey was asked of a passkey manager that already holds one for the account. */
export const PASSKEY_HERE_ALREADY =
  "This device, or its passkey manager, already has a passkey for your account. Make the second one on another device.";
/** Anything else a passkey step failed with. */
export const PASSKEY_FAILED = "The passkey could not be used.";

/**
 * How a failure is shown. `away` is nobody's fault and passes (offline, out of reach, a prompt
 * that was closed), `gone` will not come back by trying again, `signed-out` wants a sign-in and
 * `old` a reload, and `fault` is the rest.
 */
export type FailureKind = "away" | "gone" | "signed-out" | "old" | "fault";

const KINDS: Record<string, FailureKind> = {
  [OFFLINE_MESSAGE]: "away",
  [UNREACHABLE]: "away",
  [KEPT_TOO_OLD]: "away",
  [PASSKEY_NOT_USED]: "away",
  [NOT_THERE]: "gone",
  [SIGNED_OUT]: "signed-out",
  [TOO_OLD]: "old",
};

export const failureKind = (message: string): FailureKind => KINDS[message] ?? "fault";

/**
 * What a passkey step failed with, as a sentence of the app's (decision 1642), by the error's name
 * and the passkey library's code and never by its words, which are the browser's. Null for one
 * that nobody expected, which the caller reports.
 */
export function passkeySaid(error: unknown): string | null {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  if (name === "InvalidStateError" || code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED")
    return PASSKEY_HERE_ALREADY;
  if (name === "NotAllowedError" || name === "AbortError") return PASSKEY_NOT_USED;
  return null;
}

export const saying = (response: Response, error: string) =>
  new Response(JSON.stringify({ error }), {
    status: response.status,
    statusText: response.statusText,
    headers: { "Content-Type": "application/json" },
  });

/**
 * An answer as the app's client reads it: one that failed carries words for a member in `error`.
 * The API's own sentence is kept; its bare "not found" and "invalid request", and an answer with no sentence at all
 * (a crash's plain text, a page from the network in front of the API), get the words above.
 */
export async function plainAnswer(response: Response): Promise<Response> {
  if (response.ok) return response;
  const said: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  const error =
    said && typeof said === "object" && "error" in said && typeof said.error === "string"
      ? said.error
      : null;
  if (response.status === 404 && (error === null || /^not found$/i.test(error)))
    return saying(response, NOT_THERE);
  // What the API says of a body it could not read is for a program, with the schema's own words.
  if (error !== null && /^invalid request$/i.test(error)) return saying(response, NOT_DONE);
  // What the API says of a call without a session is a note to a program.
  if (response.status === 401 && error === "sign in first") return saying(response, SIGNED_OUT);
  if (error !== null) {
    const inTheirs = heard(error);
    return inTheirs === error ? response : saying(response, inTheirs);
  }
  return saying(response, response.status >= 500 ? NO_ANSWER : NOT_DONE);
}
