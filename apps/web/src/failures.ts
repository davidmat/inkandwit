/**
 * What a call that did not work says (decision 906): the API's own words where it gave any, and
 * plain ones where it did not. A member never reads a status number, the client's "Request
 * failed" or the browser's "Failed to fetch".
 *
 * The words are also how a page's failure box tells the kinds apart (`failureKind`), since a
 * page keeps a failure as the sentence it shows.
 */
import { OFFLINE_MESSAGE } from "./offline-rules";

/** No answer came at all, though the device says it has a network. */
export const UNREACHABLE = "Ink & Wit could not be reached. Check your connection.";
/** The API failed, or something in front of it answered in its place. */
export const NO_ANSWER = "Ink & Wit could not answer just now.";
/** It was refused without a reason a member could read. */
export const NOT_DONE = "That could not be done.";
/** The thing asked for is not there: deleted, or never at that address. */
export const NOT_THERE = "This is not here. It may have been deleted, or the address is not right.";

/**
 * How a failure is shown. `away` is nobody's fault and passes (offline, or out of reach), `gone`
 * will not come back by trying again, and `fault` is the rest.
 */
export type FailureKind = "away" | "gone" | "fault";

export function failureKind(message: string): FailureKind {
  if (message === OFFLINE_MESSAGE || message === UNREACHABLE) return "away";
  return message === NOT_THERE ? "gone" : "fault";
}

const saying = (response: Response, error: string) =>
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
  if (error !== null) return response;
  return saying(response, response.status >= 500 ? NO_ANSWER : NOT_DONE);
}
