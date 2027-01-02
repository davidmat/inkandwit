/**
 * The web app's service worker (epic #131, part 2; decisions 482 and 524), bundled by
 * `sw-plugin.ts` with the build's file list and version written in.
 *
 * - The app's own files are kept on the device at install, so the app opens at once and without
 *   a network. A navigation is answered with the kept `index.html`; files over 500 KB are kept
 *   the first time they are used.
 * - A new version waits: it takes over when no window of the old one is left, or when the app
 *   asks (at its start, or as the owner moves to another screen; decisions 601 and 602). The
 *   previous version's files are kept too, so a window still on it can open a screen it had not
 *   loaded yet.
 * - Reads from the API go to the network first and are kept under the signed-in user's id;
 *   without a network, or with one that does not answer for a few seconds (decision 1644), the
 *   kept answer is used (part 3, decision 525). What is kept has ceilings (decision 1645). Only routes on the kept
 *   list are kept; the rest, streams and changes pass through. The user is learnt from `GET /me`: another user's
 *   copies are removed when someone else signs in, and every copy when the owner signs out.
 * - Pictures in an article are kept when their site allows a cross-origin read.
 * - Built with `VITE_SERVICE_WORKER=off`, it removes its caches and itself instead.
 */
/// <reference lib="webworker" />

import {
  ANSWER_WAIT_MS,
  ANSWERS_LIMIT,
  BYTES,
  FILE_LIMIT,
  FIRST_PAGE,
  IMAGE_LIMIT,
  IMAGES_BYTES_LIMIT,
  IMAGES_LIMIT,
  isAbout,
  isFileRoute,
  isUserCache,
  KEPT_AT,
  KEPT_MARK,
  keptRoute,
  makeRoom,
  NOT_KEPT_MARK,
  notAnAsset,
  OFFLINE_MESSAGE,
  STALLED_WAIT_MS,
  userCaches,
  WANTED_BYTES,
} from "./offline-rules";
import { flush, SYNC_TAG } from "./outbox";
import { applyBadge, openFrom, readNotice } from "./push-notice";

declare const self: ServiceWorkerGlobalScope;
declare const __SW_OFF__: boolean;
declare const __SW_VERSION__: string;
declare const __SW_PRECACHE__: string[];
declare const __SW_API__: string;

const PREFIX = "library-shell-";
const SHELL = `${PREFIX}${__SW_VERSION__}`;
const API = new URL(__SW_API__).origin;
const META = "library-meta";

if (__SW_OFF__) {
  self.addEventListener("install", () => {
    void self.skipWaiting();
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        for (const key of await caches.keys()) {
          if (key.startsWith("library-")) await caches.delete(key);
        }
        await self.registration.unregister();
      })(),
    );
  });
} else {
  self.addEventListener("install", (event) => {
    event.waitUntil(install());
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        // Keep this version's files and the one before (caches.keys() lists oldest first).
        const shells = (await caches.keys()).filter((key) => key.startsWith(PREFIX));
        const keep = new Set([SHELL, ...shells.filter((key) => key !== SHELL).slice(-1)]);
        for (const key of shells) if (!keep.has(key)) await caches.delete(key);
        await self.clients.claim();
      })(),
    );
  });

  self.addEventListener("message", (event) => {
    const data = event.data as {
      type?: string;
      id?: unknown;
      ids?: unknown;
      urls?: unknown;
    } | null;
    if (data?.type === "skip-waiting") void self.skipWaiting();
    // The app says who is signed in, and waits for the answer before reading ahead.
    if (data?.type === "signed-in" && typeof data.id === "string") {
      const id = data.id;
      event.waitUntil(
        signedIn(id).then(() => {
          event.ports[0]?.postMessage("ok");
          return keepTheStart(id);
        }),
      );
    }
    // The newest items of the Reading shelf: what is kept of them goes last.
    if (data?.type === "reading" && Array.isArray(data.ids)) event.waitUntil(setReading(data.ids));
    // The pictures of a text read ahead (#956).
    if (data?.type === "pictures" && Array.isArray(data.urls))
      event.waitUntil(picturesAhead(data.urls));
    // The app changed something: a copy from before that is not shown while the network is slow.
    if (data?.type === "changed") event.waitUntil(setChanged(Date.now()));
  });

  // Background Sync (decision 486): the outbox is sent with no page open, by the same code as in
  // the app. A failed send makes the browser try again later.
  self.addEventListener("sync", (event) => {
    const sync = event as ExtendableEvent & { tag?: string };
    if (sync.tag !== SYNC_TAG) return;
    sync.waitUntil(
      (async () => {
        const id = await currentUser();
        if (!id) return;
        const sent = await flush({ api: __SW_API__, user: id, send: (r) => fetch(r) });
        if (sent.stopped !== "done") throw new Error(`the outbox stopped: ${sent.stopped}`);
      })(),
    );
  });

  // Pushes for the Bulletin (decision 528). The API sends the Declarative Web Push form, which
  // Safari shows by itself; elsewhere this shows it, and sets the app badge it carries.
  self.addEventListener("push", (event) => {
    let data: unknown = null;
    try {
      data = event.data?.json() ?? null;
    } catch {
      data = null;
    }
    const notice = readNotice(data, self.location.origin);
    if (!notice) return;
    event.waitUntil(
      Promise.all([
        self.registration.showNotification(notice.title, {
          body: notice.body,
          icon: "/icon-192.png",
          tag: "bulletin",
          data: { navigate: notice.navigate },
        }),
        applyBadge(
          self.navigator as WorkerNavigator & Parameters<typeof applyBadge>[0],
          notice.badge,
        ),
      ]),
    );
  });

  // A notification opens its page in a window of the app that is open, else in a new one.
  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const data = event.notification.data as { navigate?: unknown } | null;
    event.waitUntil(openFrom(self.clients, data?.navigate, self.location.origin));
  });

  self.addEventListener("fetch", (event) => {
    const request = event.request;
    const url = new URL(request.url);
    if (url.origin === API) {
      if (request.method === "POST" && url.pathname === "/auth/sign-out") {
        event.respondWith(signOut(request));
      } else if (
        request.method === "GET" &&
        keptRoute(url.pathname, url.searchParams) &&
        !request.headers.get("accept")?.includes("text/event-stream")
      ) {
        event.respondWith(apiRead(event, request, url));
      }
      return;
    }
    if (request.method !== "GET") return;
    if (url.origin !== self.location.origin) {
      if (request.destination === "image") event.respondWith(picture(event, request));
      return;
    }
    if (url.pathname === "/sw.js") return;
    if (request.mode === "navigate" && !/\.[a-z0-9]+$/i.test(url.pathname)) {
      event.respondWith(navigation(request));
    } else {
      event.respondWith(file(request, url));
    }
  });
}

/**
 * Keeps this version's files. One with a hash in its name that an older version kept is copied
 * from there, since the name says the content is the same (#952); only the rest is asked for.
 */
async function install(): Promise<void> {
  const older: Cache[] = [];
  for (const key of await caches.keys())
    if (key.startsWith(PREFIX) && key !== SHELL) older.unshift(await caches.open(key));
  const cache = await caches.open(SHELL);
  const held = async (url: string) => {
    if (!url.startsWith("/assets/")) return undefined;
    for (const shell of older) {
      const kept = await shell.match(url);
      if (kept && !notAnAsset(url, kept)) return kept;
    }
    return undefined;
  };
  const missing: string[] = [];
  for (const url of __SW_PRECACHE__) {
    const kept = await held(url);
    if (kept) await cache.put(url, kept);
    else missing.push(url);
  }
  await cache.addAll(missing.map((url) => new Request(url, { cache: "reload" })));
}

/** Any screen of the app: the kept index.html, else the network. */
async function navigation(request: Request): Promise<Response> {
  const shell = await (await caches.open(SHELL)).match("/");
  return shell ?? fetch(request);
}

/**
 * A file of the app: kept (this version first, then the one before), else fetched and kept. Only
 * the app's own caches are looked in, this version's first: `caches.match` would look in the
 * oldest first, serving the last version's manifest and icons, and in the user's caches (#272).
 */
async function file(request: Request, url: URL): Promise<Response> {
  const older = (await caches.keys())
    .filter((key) => key.startsWith(PREFIX) && key !== SHELL)
    .reverse();
  for (const name of [SHELL, ...older, "library-pdf-reader"]) {
    if (!(await caches.has(name))) continue;
    const kept = await (await caches.open(name)).match(request);
    if (kept && !notAnAsset(url.pathname, kept)) return kept;
  }
  const response = await fetch(request);
  // A file of a version that is gone: the app's page stands in its place, and is never kept
  // under its name (#949).
  if (notAnAsset(url.pathname, response)) return new Response(null, { status: 404 });
  if (response.ok && url.pathname.startsWith("/assets/")) {
    const cache = await caches.open(SHELL);
    await cache.put(request, response.clone());
  }
  return response;
}

// The signed-in user, as the last `GET /me` said; kept in a cache so it outlives the worker.
let user: string | null | undefined;

async function currentUser(): Promise<string | null> {
  if (user === undefined) {
    const kept = await (await caches.open(META)).match("/user");
    user = kept ? await kept.text() : null;
  }
  return user;
}

/** Someone signed in: another user's copies go (decision 483). */
async function signedIn(id: string) {
  if ((await currentUser()) === id) return;
  // First of all: an answer on its way for the other user is then not kept again after them.
  user = id;
  reading = new Set();
  const mine = new Set<string>(userCaches(id));
  for (const key of await caches.keys()) {
    if (isUserCache(key) && !mine.has(key)) await caches.delete(key);
  }
  const meta = await caches.open(META);
  await meta.delete("/reading");
  await meta.put("/user", new Response(id));
}

/** What a first start asks for. Without the account nothing opens offline. */
const AT_START = [
  "/me",
  "/shelves",
  "/collections",
  "/sources",
  "/bulletin",
  "/up-next",
  `/items?limit=${FIRST_PAGE}&shelf=reading`,
];

/**
 * At a first visit the app had its first answers before this worker was there to keep them
 * (#955), so what is missing of them is asked for once more.
 */
async function keepTheStart(id: string) {
  const [answers] = userCaches(id);
  for (const path of AT_START) {
    const request = new Request(`${API}${path}`, { credentials: "include" });
    if (await (await caches.open(answers)).match(request, { ignoreVary: true })) continue;
    const response = await fetch(request).catch(() => null);
    if (response?.ok) await keepAnswer(id, answers, request, response).catch(() => {});
  }
}

// The newest items of the Reading shelf, as the app last read them ahead.
let reading: Set<string> | undefined;

async function readingNow(): Promise<Set<string>> {
  if (!reading) {
    const kept = await (await caches.open(META)).match("/reading");
    reading = new Set(kept ? ((await kept.json()) as string[]) : []);
  }
  return reading;
}

async function setReading(ids: unknown[]) {
  reading = new Set(ids.filter((id) => typeof id === "string"));
  await (await caches.open(META)).put("/reading", Response.json([...reading]));
}

/** No one is signed in here any more: every kept answer, file and picture goes. */
async function forgetUser() {
  user = null;
  reading = new Set();
  changedAt = 0;
  const meta = await caches.open(META);
  await meta.delete("/user");
  await meta.delete("/reading");
  await meta.delete("/changed");
  for (const key of await caches.keys()) if (isUserCache(key)) await caches.delete(key);
}

/**
 * Signing out removes every kept answer, file and picture. A 401 means the session had already
 * ended, which the app also counts as signed out (decision 705), so the worker forgets the user too.
 */
async function signOut(request: Request): Promise<Response> {
  const response = await fetch(request);
  if (response.ok || response.status === 401) await forgetUser();
  return response;
}

function offline(): Response {
  return new Response(JSON.stringify({ error: OFFLINE_MESSAGE }), {
    status: 503,
    headers: { "content-type": "application/json", "x-library-offline": "1" },
  });
}

const pause = (ms: number) => new Promise<"slow">((resolve) => setTimeout(resolve, ms, "slow"));

/** The network let a read wait and has answered nothing since: the next ones wait less. */
let stalled = false;

// When the app last changed something: a copy from before that is not shown as what is there.
// Kept in a cache too, since the browser stops a worker that has nothing to do.
let changedAt: number | undefined;

async function lastChange(): Promise<number> {
  if (changedAt === undefined) {
    const kept = await (await caches.open(META)).match("/changed");
    const at = kept ? Number(await kept.text()) : 0;
    // A change may have been told while this was read.
    changedAt ??= at;
  }
  return changedAt;
}

async function setChanged(at: number) {
  changedAt = at;
  await (await caches.open(META)).put("/changed", new Response(String(at)));
}

/** What is kept for a request, marked as such. */
async function keptCopy(request: Request, after = 0): Promise<Response | null> {
  const id = await currentUser();
  if (!id) return null;
  const [answers, files] = userCaches(id);
  for (const name of [answers, files]) {
    const kept = await (await caches.open(name)).match(request, { ignoreVary: true });
    if (!kept || kept.headers.has(NOT_KEPT_MARK)) continue;
    const at = Number(kept.headers.get(KEPT_AT) ?? 0);
    if (after && at < after) return null;
    const headers = new Headers(kept.headers);
    headers.set(KEPT_MARK, String(at));
    return new Response(kept.body, { status: 200, headers });
  }
  return null;
}

/**
 * An API read: the network, kept; else the kept answer; else "offline". Where the network does
 * not answer for a few seconds the kept answer is given, and the network's replaces the copy when
 * it comes (decision 1644). With nothing kept the read waits, as does a file's.
 */
async function apiRead(event: FetchEvent, request: Request, url: URL): Promise<Response> {
  const askedAs = await currentUser();
  const answer: Promise<Response | null> = readFromApi(request).then(
    (response) => {
      stalled = false;
      return arrived(event, request, url, askedAs, response);
    },
    () => null,
  );
  if (!isFileRoute(url.pathname)) {
    const first = await Promise.race([answer, pause(stalled ? STALLED_WAIT_MS : ANSWER_WAIT_MS)]);
    if (first === "slow") {
      stalled = true;
      const kept = await keptCopy(request, await lastChange());
      if (kept) {
        event.waitUntil(answer);
        return kept;
      }
    }
  }
  return (await answer) ?? (await keptCopy(request)) ?? offline();
}

/** What is done with an answer of the API before the app gets it. */
async function arrived(
  event: FetchEvent,
  request: Request,
  url: URL,
  askedAs: string | null,
  response: Response,
): Promise<Response> {
  // The session ended (expired, or signed out elsewhere): what was kept for it must not be
  // served offline as if it were still signed in (#249). A late answer to a request made for an
  // earlier user leaves the user signed in since alone.
  if (response.status === 401) {
    if (askedAs && askedAs === (await currentUser())) await forgetUser().catch(() => {});
    return response;
  }
  // What is gone leaves the device too (#951).
  if (response.status === 404 && askedAs && askedAs === (await currentUser()))
    event.waitUntil(forgetThing(askedAs, url).catch(() => {}));
  if (!response.ok) return response;
  if (url.pathname === "/me") {
    const me = (await response
      .clone()
      .json()
      .catch(() => null)) as { id?: unknown } | null;
    if (typeof me?.id === "string") await signedIn(me.id).catch(() => {});
  }
  const id = await currentUser();
  if (!id) return response;
  const [answers, files] = userCaches(id);
  if (isFileRoute(url.pathname)) {
    if (response.status === 200)
      event.waitUntil(keepFile(id, files, request, response.clone()).catch(() => {}));
  } else if (response.headers.get("content-type")?.includes("json")) {
    // Keeping a copy never fails the read: a full device or an evicted cache only loses it.
    event.waitUntil(keepAnswer(id, answers, request, response.clone()).catch(() => {}));
  }
  return response;
}

async function keepAnswer(id: string, name: string, request: Request, response: Response) {
  const body = await response.blob();
  const cache = await caches.open(name);
  // Signed out while the answer came in: it is not kept (#249).
  if ((await currentUser()) !== id) return;
  const headers = new Headers(response.headers);
  headers.set(KEPT_AT, String(Date.now()));
  await cache.put(request, new Response(body, { status: response.status, headers }));
  // The count is looked at now and then, not at every answer.
  if (++answersSinceTrim < TRIM_EVERY) return;
  answersSinceTrim = 0;
  const keys = await cache.keys();
  let over = keys.length - ANSWERS_LIMIT;
  if (over <= 0) return;
  const newest = await readingNow();
  // A copy kept again goes to the end, so the first ones are those not asked for the longest.
  for (const key of keys) {
    if (over <= 0) return;
    if (isAbout(new URL(key.url).pathname, newest)) continue;
    await cache.delete(key);
    over--;
  }
}

/** Removes what is kept of a thing that is not there any more, and for an item all that is its. */
async function forgetThing(id: string, url: URL) {
  const [answers, files] = userCaches(id);
  const gone = new Set([url.pathname]);
  if (/^\/items\/[^/]+$/.test(url.pathname)) {
    // Its captures are files under their highlights' own addresses.
    const kept = await (await caches.open(answers)).match(`${url.href}/highlights`, {
      ignoreVary: true,
    });
    const held = (await kept?.json().catch(() => null)) as { highlights?: { id: string }[] } | null;
    for (const highlight of held?.highlights ?? []) gone.add(`/highlights/${highlight.id}`);
  }
  for (const name of [answers, files]) {
    const cache = await caches.open(name);
    for (const key of await cache.keys()) {
      const path = new URL(key.url).pathname;
      if ([...gone].some((at) => path === at || path.startsWith(`${at}/`))) await cache.delete(key);
    }
  }
}

/**
 * The API's answer to a read. A picture on the page (`<img>`, a `no-cors` request) is asked for
 * with CORS and the session instead, which the API allows the app: its answer can then be read and
 * kept, where a `no-cors` answer is opaque and never kept (#272). If that is refused, the page's
 * own request goes as it was.
 */
async function readFromApi(request: Request): Promise<Response> {
  if (request.mode !== "no-cors") return fetch(request);
  try {
    return await fetch(new Request(request.url, { mode: "cors", credentials: "include" }));
  } catch {
    return fetch(request);
  }
}

/**
 * A file up to 25 MB, while the files take less than 500 MB in all. At that ceiling the files of
 * what is not on Reading any more make room (#951).
 */
async function keepFile(id: string, name: string, request: Request, response: Response) {
  const cache = await caches.open(name);
  // A file that is not kept leaves a mark, so reading ahead does not download it at every start;
  // the mark is never served (see keptCopy) and goes with the rest at sign-out or "Remove". One
  // there was no room for says its size, and is tried again once it fits.
  const notKept = async (why: Record<string, string>) => {
    if ((await currentUser()) === id)
      await cache.put(request, new Response(null, { status: 204, headers: why }));
  };
  // A file that says it is too large is not read into memory first (#249).
  if (Number(response.headers.get("content-length") ?? 0) > FILE_LIMIT) {
    await response.body?.cancel().catch(() => {});
    return notKept({ [NOT_KEPT_MARK]: "large" });
  }
  const body = await response.blob();
  if (body.size > FILE_LIMIT) return notKept({ [NOT_KEPT_MARK]: "large" });
  const held: { url: string; bytes: number }[] = [];
  // The file's own earlier copy is replaced, so it does not count against the room left.
  for (const key of await cache.keys())
    if (key.url !== request.url)
      held.push({
        url: key.url,
        bytes: Number((await cache.match(key))?.headers.get(BYTES) ?? 0),
      });
  const going = makeRoom(held, body.size, await readingNow());
  if (!going) return notKept({ [NOT_KEPT_MARK]: "room", [WANTED_BYTES]: String(body.size) });
  const headers = new Headers(response.headers);
  headers.set(BYTES, String(body.size));
  headers.set(KEPT_AT, String(Date.now()));
  // Signed out while the file came in: it is not kept (#249).
  if ((await currentUser()) !== id) return;
  for (const url of going) await cache.delete(url);
  await cache.put(request, new Response(body, { status: 200, headers }));
}

/**
 * A picture from another site: the network as the page asked; on a reader's page it is also
 * fetched once with CORS and kept, where the site allows it. Offline, the kept copy.
 */
async function picture(event: FetchEvent, request: Request): Promise<Response> {
  const id = await currentUser();
  const cache = id ? await caches.open(userCaches(id)[2]) : null;
  try {
    const response = await fetch(request);
    if (cache && !refused.has(request.url) && !(await cache.match(request.url))) {
      event.waitUntil(keepPicture(event.clientId, cache, request.url).catch(() => {}));
    }
    return response;
  } catch {
    const kept = await cache?.match(request.url);
    return kept ?? Response.error();
  }
}

/** A picture that was shown is kept when a text shows it, not a list. */
async function keepPicture(clientId: string, cache: Cache, url: string) {
  const client = clientId ? await self.clients.get(clientId) : undefined;
  if (!client || !/^\/(items|periodicals\/entries)\//.test(new URL(client.url).pathname)) return;
  await keepPictureAt(cache, url);
}

/** The pictures of a text that was read ahead, a few at a time. */
async function picturesAhead(urls: unknown[]) {
  const id = await currentUser();
  if (!id) return;
  const cache = await caches.open(userCaches(id)[2]);
  const left = urls.filter((url): url is string => typeof url === "string" && !refused.has(url));
  const next = async (): Promise<void> => {
    const url = left.shift();
    if (url === undefined || (await currentUser()) !== id) return;
    if (!(await cache.match(url))) await keepPictureAt(cache, url).catch(() => {});
    return next();
  };
  await Promise.all([next(), next(), next(), next()]);
}

async function keepPictureAt(cache: Cache, url: string) {
  try {
    const response = await fetch(url, { mode: "cors", credentials: "omit" });
    if (!response.ok || Number(response.headers.get("content-length") ?? 0) > IMAGE_LIMIT) {
      await response.body?.cancel().catch(() => {});
      return remember(url);
    }
    const body = await response.blob();
    if (body.size > IMAGE_LIMIT) return remember(url);
    const headers = new Headers({
      "content-type": response.headers.get("content-type") ?? body.type,
      [BYTES]: String(body.size),
    });
    await cache.put(url, new Response(body, { headers }));
    // What they take is looked at now and then, not on every picture.
    if (++keptSinceTrim < TRIM_EVERY) return;
    keptSinceTrim = 0;
    const kept: { key: Request; bytes: number }[] = [];
    // One kept before sizes were written down counts as an ordinary picture.
    for (const key of await cache.keys())
      kept.push({
        key,
        bytes: Number((await cache.match(key))?.headers.get(BYTES) ?? 200_000),
      });
    let bytes = kept.reduce((sum, picture) => sum + picture.bytes, 0);
    for (let at = 0; kept.length - at > IMAGES_LIMIT || bytes > IMAGES_BYTES_LIMIT; at++) {
      const oldest = kept[at];
      if (!oldest) break;
      await cache.delete(oldest.key);
      bytes -= oldest.bytes;
    }
  } catch {
    // The site does not allow a cross-origin read: the picture's caption or text stands in, and
    // the worker does not ask again while it runs.
    remember(url);
  }
}

/** Pictures whose site refused a cross-origin read, while this worker runs. */
const refused = new Set<string>();
const REFUSED_LIMIT = 2000;
const TRIM_EVERY = 25;
let keptSinceTrim = TRIM_EVERY;
let answersSinceTrim = TRIM_EVERY;

function remember(url: string) {
  if (refused.size >= REFUSED_LIMIT) refused.clear();
  refused.add(url);
}
