/**
 * The web app's calls to the Library API, all through the generated client in
 * `@library/api-client` (decision 204): no other module calls the API. Answers are checked
 * against the contract's schemas, which also fill in their defaults. Each area of the app has its
 * calls in a file of its own in `api/`; what they share is `api/core.ts`.
 */
import { ApiError } from "@library/api-client";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { type AddApi, addApi } from "./api/add";
import { createCore, type WebAuthn } from "./api/core";
import { type DeskApi, deskApi } from "./api/desk";
import { type DeviceApi, deviceApi } from "./api/device";
import { type EncyclopediaApi, encyclopediaApi } from "./api/encyclopedia";
import { type FeedsApi, feedsApi } from "./api/feeds";
import { type LibrarianApi, librarianApi } from "./api/librarian";
import { type LibraryApi, libraryApi } from "./api/library";
import { type MembershipApi, membershipApi } from "./api/membership";
import { readable } from "./api/readable";
import { type ReaderApi, readerApi } from "./api/reader";
import { type SessionApi, sessionApi } from "./api/session";
import { openingPage, shelfAt } from "./first-reads";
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
  /** Asks ahead for what the app's first screen needs. Stand-in APIs leave it out. */
  start?(path: string, search: string): void;
  /** The outbox the changes go through (decision 484); stand-in APIs have none. */
  outbox?: OutboxControl;
}

export function createApi(
  baseUrl: string,
  webauthn: WebAuthn = {
    startRegistration,
    startAuthentication,
    supported: browserSupportsWebAuthn,
  },
  fetchImpl: (input: Request) => Promise<Response> = (input) => fetch(input),
): Api {
  const core = createCore(baseUrl, webauthn, fetchImpl);
  return readable({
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
    /**
     * Asks for the account and the first screen's own reads as the app starts, together and
     * before the screen's code has come (#857). The shell and the screen then take the answers.
     * Nobody signed in: the answers are refusals that nobody takes.
     */
    start(path: string, search: string) {
      const ahead = { fetch: core.askAtStart };
      const calls: Promise<unknown>[] = [core.client.GET("/me", ahead)];
      const shelf = shelfAt(path, search);
      if (shelf) {
        calls.push(
          core.client.GET("/items", { params: { query: openingPage(shelf) }, ...ahead }),
          core.client.GET("/shelves", ahead),
        );
        if (shelf === "reading") calls.push(core.client.GET("/up-next", ahead));
      }
      const item = path.match(/^\/items\/([^/]+)$/)?.[1];
      if (item) {
        const one = { ...core.id(decodeURIComponent(item)), ...ahead };
        calls.push(
          core.client.GET("/items/{id}", one),
          core.client.GET("/items/{id}/content", one),
          core.client.GET("/items/{id}/highlights", one),
        );
      }
      for (const call of calls) call.catch(() => {});
    },
  });
}
