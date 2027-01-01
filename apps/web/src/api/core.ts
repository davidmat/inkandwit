/** What every part of the API client shares: how a call goes out, and how what comes back is read. */
import { ApiError, createClient } from "@library/api-client";
import type { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { plainAnswer, UNREACHABLE } from "../failures";
import { OFFLINE_MESSAGE } from "../offline-rules";

export interface Core {
  client: ReturnType<typeof createClient>;
  /** The path of a call about one thing, by its id. */
  id: (value: string) => { params: { path: { id: string } } };
  /** Sends a read ahead of the screen that will ask for it. */
  ask: (request: Request) => Promise<Response>;
  baseUrl: string;
  webauthn: WebAuthn;
}

/** The browser's passkeys; a test gives its own. */
export interface WebAuthn {
  startRegistration: typeof startRegistration;
  startAuthentication: typeof startAuthentication;
}

/** What a change says when it cannot reach the API and is not one the outbox keeps. */
export const OFFLINE_CHANGE = "You are offline. This needs the network.";

/**
 * A body typed from the contract's zod schemas, where an optional field may hold `undefined`, as
 * the generated client expects it: without. JSON leaves undefined fields out either way.
 */
export type Defined<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]: Defined<Exclude<T[K], undefined>> }
    : T;
export const json = <T>(value: T) => value as Defined<T>;

/**
 * Whether a save may go out as one that outlives its page, for fields that save themselves as the
 * page is closed (#937). A browser refuses such a request over 64 KB, so a longer one goes as any
 * other.
 */
export const outlivesPage = (body: unknown) => new Blob([JSON.stringify(body)]).size < 60_000;

/** How long an answer asked for ahead of time is good for. */
export const PREFETCH_MS = 10_000;

export function createCore(
  baseUrl: string,
  webauthn: WebAuthn,
  fetchImpl: (input: Request) => Promise<Response>,
): Core {
  // Answers asked for ahead of time, by URL. A screen's own GET takes one once; anything that
  // changes the library drops them all, so nothing taken can predate a change made here.
  // Opening an item is the exception: the reader sends it beside its first reads and merges
  // the shelf it answers with into the item, so it must not spoil the item it is opening.
  const warm = new Map<string, { at: number; response: Promise<Response> }>();
  // A read that got no answer at all says so in plain words (decision 906). With a service
  // worker the worker answers for a device that is offline; this is for where there is none.
  const unreachable = (error: unknown): never => {
    if (error instanceof TypeError)
      throw new ApiError(503, navigator.onLine === false ? OFFLINE_MESSAGE : UNREACHABLE);
    throw error;
  };
  const send = (request: Request) => {
    if (request.method !== "GET") {
      if (!new URL(request.url).pathname.endsWith("/opened")) warm.clear();
      // A change that cannot go out says that the app is offline (decision 484).
      return fetchImpl(request).then(plainAnswer, (error: unknown) => {
        if (error instanceof TypeError) throw new ApiError(503, OFFLINE_CHANGE);
        throw error;
      });
    }
    const ahead = warm.get(request.url);
    warm.delete(request.url);
    if (ahead && Date.now() - ahead.at < PREFETCH_MS)
      return ahead.response.catch(() => fetchImpl(request)).then(plainAnswer, unreachable);
    return fetchImpl(request).then(plainAnswer, unreachable);
  };
  const ask = (request: Request) => {
    const ahead = warm.get(request.url);
    if (ahead && Date.now() - ahead.at < PREFETCH_MS) return ahead.response.then((r) => r.clone());
    const response = fetchImpl(request);
    warm.set(request.url, { at: Date.now(), response });
    return response.then((r) => r.clone());
  };
  const client = createClient(baseUrl, { fetch: send });
  const id = (value: string) => ({ params: { path: { id: value } } });
  return { client, id, ask, baseUrl, webauthn };
}
