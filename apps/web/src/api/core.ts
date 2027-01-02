/** What every part of the API client shares: how a call goes out, and how what comes back is read. */
import { ApiError, createClient } from "@library/api-client";
import { languageOf } from "@library/i18n";
import { chosenLanguage } from "@library/i18n/start";
import type { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { COLLECTIONS_CHANGED } from "../events";
import {
  NO_PASSKEYS,
  PASSKEY_FAILED,
  passkeySaid,
  plainAnswer,
  SIGNED_OUT,
  saying,
  UNREACHABLE,
} from "../failures";
import { noteAnswer } from "../kept";
import { OFFLINE_MESSAGE } from "../offline-rules";
import { reportError } from "../report";
import { sessionEnded } from "../session-end";

export interface Core {
  client: ReturnType<typeof createClient>;
  /** The path of a call about one thing, by its id. */
  id: (value: string) => { params: { path: { id: string } } };
  /** Sends a read ahead of the screen that will ask for it. */
  ask: (request: Request) => Promise<Response>;
  /**
   * The same for a start of the app, whose shell and first screen ask for some things both: each
   * of them gets the answer.
   */
  askAtStart: (request: Request) => Promise<Response>;
  /** How a file goes out: it is never copied, which would hold all of it in memory once more. */
  sendFile: (file: Blob) => (request: Request) => Promise<Response>;
  baseUrl: string;
  webauthn: WebAuthn;
}

/** The browser's passkeys; a test gives its own. */
export interface WebAuthn {
  startRegistration: typeof startRegistration;
  startAuthentication: typeof startAuthentication;
  /** Whether this browser has passkeys at all; taken as yes where nobody says. */
  supported?: () => boolean;
}

/**
 * A step of a passkey, which fails in the app's own words (decision 1642): the browser's are a
 * sentence with a link to a specification, and differ from one browser to the next.
 */
export async function passkeyStep<T>(webauthn: WebAuthn, step: () => Promise<T>): Promise<T> {
  if (webauthn.supported?.() === false) throw new ApiError(400, NO_PASSKEYS);
  try {
    return await step();
  } catch (error) {
    const said = passkeySaid(error);
    if (!said) reportError(error, true);
    throw new ApiError(400, said ?? PASSKEY_FAILED);
  }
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
/** How long after its first taker an answer of the start is still good for a second one. */
export const START_SHARED_MS = 2_000;

/** An answer asked for ahead of time. */
interface Ahead {
  at: number;
  response: Promise<Response>;
  /** It is for everyone who asks within `START_SHARED_MS` of the first, not for one. */
  shared: boolean;
  takenAt?: number;
}

/** Who is signed in, and the ways in and out: a 401 there is an answer, not a session's end. */
const ABOUT_THE_SESSION = /\/(me|auth\/.+)$/;
/** A stream is one reader's, and a file's copy would be held twice. */
const ONE_READER = /\/(stream|file|archive)$/;
/** What changes a Collection, or which was used last. */
const COLLECTION_CHANGE = /\/collections(\/|$)/;

export function createCore(
  baseUrl: string,
  webauthn: WebAuthn,
  fetchImpl: (input: Request) => Promise<Response>,
): Core {
  // Answers asked for ahead of time, by URL. A screen's own GET takes one once; anything that
  // changes the library drops them all, so nothing taken can predate a change made here.
  // Opening an item is the exception: the reader sends it beside its first reads and merges
  // the shelf it answers with into the item, so it must not spoil the item it is opening.
  const warm = new Map<string, Ahead>();
  // Reads on their way, by URL: an equal one asked meanwhile gets a copy of the same answer, and
  // not a request of its own (#860). A change ends that too.
  const onTheWay = new Map<string, Promise<Response>>();
  const forget = () => {
    warm.clear();
    onTheWay.clear();
  };
  // A call that got no answer at all says so in plain words (decision 906). With a service worker
  // the worker answers a read for a device that is offline; this is for where there is none. Only
  // the device can say that it is offline: a request can also be cut off or blocked (#854).
  const unreachable =
    (offline: string) =>
    (error: unknown): never => {
      if (error instanceof TypeError)
        throw new ApiError(503, navigator.onLine === false ? offline : UNREACHABLE);
      throw error;
    };

  const change = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const spoils = !pathname.endsWith("/opened");
    if (spoils) forget();
    const response = await fetchImpl(request).catch(unreachable(OFFLINE_CHANGE));
    // A read sent while the change was out may have been answered before it.
    if (spoils) {
      forget();
      // What the service worker kept before this is not shown as what is there now (decision 1644).
      if (response.ok) navigator.serviceWorker?.controller?.postMessage({ type: "changed" });
    }
    if (response.ok && COLLECTION_CHANGE.test(pathname))
      window.dispatchEvent(new Event(COLLECTIONS_CHANGED));
    return response;
  };

  const taken = (url: string): Promise<Response> | null => {
    const ahead = warm.get(url);
    if (!ahead) return null;
    const now = Date.now();
    if (now - (ahead.takenAt ?? ahead.at) >= (ahead.takenAt ? START_SHARED_MS : PREFETCH_MS)) {
      warm.delete(url);
      return null;
    }
    if (!ahead.shared) {
      warm.delete(url);
      return ahead.response;
    }
    ahead.takenAt ??= now;
    return ahead.response.then((response) => response.clone());
  };

  const read = (request: Request): Promise<Response> => {
    const { url } = request;
    const fetched = () => fetchImpl(request).catch(unreachable(OFFLINE_MESSAGE));
    const ahead = taken(url);
    if (ahead) return ahead.catch(fetched);
    if (ONE_READER.test(new URL(url).pathname)) return fetched();
    const going = onTheWay.get(url);
    if (going) return going.then((response) => response.clone());
    const sent = fetched().then((response) => {
      noteAnswer(response);
      return response;
    });
    onTheWay.set(url, sent);
    const arrived = () => {
      if (onTheWay.get(url) === sent) onTheWay.delete(url);
    };
    sent.then(arrived, arrived);
    return sent.then((response) => response.clone());
  };

  const kept = (request: Request) => () => request;

  const send = async (request: Request, anew?: () => Request): Promise<Response> => {
    const isRead = request.method === "GET";
    const once = isRead ? read : change;
    // What is sent a second time once the member signed in again. A read has no body to keep.
    const again = ABOUT_THE_SESSION.test(new URL(request.url).pathname)
      ? null
      : isRead
        ? () => request
        : (anew ?? kept(request.clone()));
    const response = await once(request);
    if (response.status !== 401 || !again) return plainAnswer(response);
    // The session ended: nothing was done (decision 1640). The shell asks the member to sign in
    // again over the page, and the call goes out once more when they have.
    if (!(await sessionEnded(isRead ? "read" : "change"))) return saying(response, SIGNED_OUT);
    // What the start was answered before that is a refusal too, and not for the second time.
    forget();
    const answer = await once(again());
    return answer.status === 401 ? saying(answer, SIGNED_OUT) : plainAnswer(answer);
  };

  const askAhead = (shared: boolean) => (request: Request) => {
    const ahead = warm.get(request.url);
    if (ahead && Date.now() - ahead.at < PREFETCH_MS) return ahead.response.then((r) => r.clone());
    const response = fetchImpl(request);
    // Its taker asks itself when this one failed; nobody may ever take it.
    response.catch(() => {});
    warm.set(request.url, { at: Date.now(), response, shared });
    return response.then((r) => r.clone());
  };
  const sendFile = (file: Blob) => (request: Request) => {
    const { url, method, headers, credentials } = request;
    return send(request, () => new Request(url, { method, headers, credentials, body: file }));
  };
  // The language chosen here, for an e-mail that a call has sent (decision 1921). A browser says its
  // own by itself.
  const chosen = chosenLanguage();
  const client = createClient(baseUrl, {
    ...(chosen === "en" || (chosen && languageOf(chosen))
      ? { headers: { "Accept-Language": chosen } }
      : {}),
    fetch: (request: Request) => send(request),
  });
  const id = (value: string) => ({ params: { path: { id: value } } });
  return {
    client,
    id,
    ask: askAhead(false),
    askAtStart: askAhead(true),
    sendFile,
    baseUrl,
    webauthn,
  };
}
