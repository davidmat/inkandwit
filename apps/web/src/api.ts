/**
 * The web app's calls to the Library API, all through the generated client in
 * `@library/api-client` (decision 204): no other module calls the API. Answers are checked
 * against the contract's schemas, which also fill in their defaults. Each area of the app has its
 * calls in a file of its own in `api/`; what they share is `api/core.ts`.
 */
import { ApiError } from "@library/api-client";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { type AddApi, addApi } from "./api/add";
import { createCore, type WebAuthn } from "./api/core";
import { type DeskApi, deskApi } from "./api/desk";
import { type DeviceApi, deviceApi } from "./api/device";
import { type EncyclopediaApi, encyclopediaApi } from "./api/encyclopedia";
import { type FeedsApi, feedsApi } from "./api/feeds";
import { type LibrarianApi, librarianApi } from "./api/librarian";
import { type LibraryApi, libraryApi } from "./api/library";
import { type MembershipApi, membershipApi } from "./api/membership";
import { type ReaderApi, readerApi } from "./api/reader";
import { type SessionApi, sessionApi } from "./api/session";
import type { OutboxControl } from "./outbox-api";

export { OFFLINE_CHANGE } from "./api/core";
export { serverSentEvents } from "./api/server-sent-events";
export { ApiError };

/** The one way out to the network for the outbox (`outbox.ts`), which sends what it kept. */
export const network = (request: Request) => fetch(request);

export interface Api
  extends SessionApi,
    LibraryApi,
    AddApi,
    ReaderApi,
    EncyclopediaApi,
    DeskApi,
    LibrarianApi,
    FeedsApi,
    MembershipApi,
    DeviceApi {
  /** The outbox the changes go through (decision 484); stand-in APIs have none. */
  outbox?: OutboxControl;
}

export function createApi(
  baseUrl: string,
  webauthn: WebAuthn = { startRegistration, startAuthentication },
  fetchImpl: (input: Request) => Promise<Response> = (input) => fetch(input),
): Api {
  const core = createCore(baseUrl, webauthn, fetchImpl);
  return {
    ...sessionApi(core),
    ...libraryApi(core),
    ...addApi(core),
    ...readerApi(core),
    ...encyclopediaApi(core),
    ...deskApi(core),
    ...librarianApi(core),
    ...feedsApi(core),
    ...membershipApi(core),
    ...deviceApi(core),
  };
}
