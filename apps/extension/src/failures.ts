/**
 * What went wrong, as a sentence of Ink & Wit's (decisions 906 and 1471). The service worker
 * turns every error into one before it answers, so what the page or the Connect page shows never
 * holds a status number, the browser's words or a schema's. The first three sentences are the
 * web app's (apps/web/src/failures.ts). The content script reads the sentences here too, so this
 * file imports the client's type and not the client.
 */
import type { ApiError } from "@library/api-client";
import { heard } from "./words";

const isApiError = (error: unknown): error is ApiError =>
  error instanceof Error && error.name === "ApiError";

/** No answer came at all. */
export const UNREACHABLE = "Ink & Wit could not be reached. Check your connection.";
/** The API failed, answered something else than it should, or something in front of it answered. */
export const NO_ANSWER = "Ink & Wit could not answer just now.";
/** It was refused without a reason a member could read. */
export const NOT_DONE = "That could not be done.";
/** The thing asked for was deleted since. */
export const NOT_THERE = "This is not in your library any more.";
/** The extension was updated or removed while its script was in the page. */
export const RELOAD = "The extension was updated. Reload this page, then try again.";

/** What an act needs a connection for: the sentence a page shows when there is none. */
export type Purpose = "save" | "capture" | "highlight";
export const connectFirst = (purpose: Purpose) => CONNECT_TO[purpose];
const CONNECT_TO: Record<Purpose, string> = {
  save: "Connect the extension to Ink & Wit to save.",
  capture: "Connect the extension to Ink & Wit to capture.",
  highlight: "Connect the extension to Ink & Wit to highlight.",
};

/** What begins the sentence when that act failed. */
export const NOT: Record<Purpose, string> = {
  save: "Not saved.",
  capture: "Not captured.",
  highlight: "Not highlighted.",
};

/** A call that got no answer (src/api.ts throws it where `fetch` fails). */
export class Unreachable extends Error {
  override readonly name = "Unreachable";
  constructor() {
    super(UNREACHABLE);
  }
}

/** Whether the API refused because there is no session, or none it still knows. */
export const notConnected = (error: unknown): boolean => isApiError(error) && error.status === 401;

/**
 * The sentence for an error. The API writes what a member should read as a sentence ("Your
 * library is being moved. Try again in a moment.") and the rest as a note for a developer
 * ("invalid request"), so only the first kind is passed on.
 */
export function plain(error: unknown): string {
  if (error instanceof Unreachable) return UNREACHABLE;
  if (!isApiError(error)) return NO_ANSWER;
  if (/^\p{Lu}.*[.!?]$/su.test(error.message) && !/^Request failed/.test(error.message))
    return heard(error.message);
  if (error.status === 401) return "The extension is not connected.";
  if (error.status === 404) return NOT_THERE;
  return error.status >= 500 ? NO_ANSWER : NOT_DONE;
}
