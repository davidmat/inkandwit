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
 *   without a network the kept answer is used (part 3, decision 525). Only routes on the kept
 *   list are kept; the rest, streams and changes pass through. The user is learnt from `GET /me`: another user's
 *   copies are removed when someone else signs in, and every copy when the owner signs out.
 * - Pictures in an article are kept when their site allows a cross-origin read.
 * - Built with `VITE_SERVICE_WORKER=off`, it removes its caches and itself instead.
 */
/// <reference lib="webworker" />

import {
  FILE_LIMIT,
  FILES_LIMIT,
  IMAGES_LIMIT,
  isFileRoute,
  isUserCache,
  keptRoute,
  OFFLINE_MESSAGE,
  userCaches,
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
    event.waitUntil(
      caches
        .open(SHELL)
        .then((cache) =>
          cache.addAll(__SW_PRECACHE__.map((url) => new Request(url, { cache: "reload" }))),
        ),
    );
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
    const data = event.data as { type?: string; id?: unknown } | null;
    if (data?.type === "skip-waiting") void self.skipWaiting();
    // The app says who is signed in, and waits for the answer before reading ahead.
    if (data?.type === "signed-in" && typeof data.id === "string") {
      event.waitUntil(signedIn(data.id).then(() => event.ports[0]?.postMessage("ok")));
    }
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
    if (kept) return kept;
  }
  const response = await fetch(request);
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
  const mine = new Set<string>(userCaches(id));
  for (const key of await caches.keys()) {
    if (isUserCache(key) && !mine.has(key)) await caches.delete(key);
  }
  user = id;
  await (await caches.open(META)).put("/user", new Response(id));
}

/** No one is signed in here any more: every kept answer, file and picture goes. */
async function forgetUser() {
  user = null;
  await (await caches.open(META)).delete("/user");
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

/** Header of the mark left for a file too large to keep. */
const NOT_KEPT_MARK = "x-library-not-kept";

function offline(): Response {
  return new Response(JSON.stringify({ error: OFFLINE_MESSAGE }), {
    status: 503,
    headers: { "content-type": "application/json", "x-library-offline": "1" },
  });
}

/** An API read: the network, kept; else the kept answer; else "offline". */
async function apiRead(event: FetchEvent, request: Request, url: URL): Promise<Response> {
  const askedAs = await currentUser();
  let response: Response;
  try {
    response = await readFromApi(request);
  } catch {
    const id = await currentUser();
    if (!id) return offline();
    const [answers, files] = userCaches(id);
    for (const name of [answers, files]) {
      const kept = await (await caches.open(name)).match(request, { ignoreVary: true });
      if (kept && !kept.headers.has(NOT_KEPT_MARK)) return kept;
    }
    return offline();
  }
  // The session ended (expired, or signed out elsewhere): what was kept for it must not be
  // served offline as if it were still signed in (#249). A late answer to a request made for an
  // earlier user leaves the user signed in since alone.
  if (response.status === 401) {
    if (askedAs && askedAs === (await currentUser())) await forgetUser().catch(() => {});
    return response;
  }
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
    const copy = response.clone();
    event.waitUntil(
      (async () => {
        const cache = await caches.open(answers);
        // Signed out while the answer came in: it is not kept (#249).
        if ((await currentUser()) === id) await cache.put(request, copy);
      })().catch(() => {}),
    );
  }
  return response;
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

/** A file up to 25 MB, while the files take less than 500 MB in all. */
async function keepFile(id: string, name: string, request: Request, response: Response) {
  const cache = await caches.open(name);
  // A file that is not kept leaves a mark, so reading ahead does not download it at every start;
  // the mark is never served (see apiRead) and goes with the rest at sign-out or "Remove".
  const notKept = async () => {
    if ((await currentUser()) === id)
      await cache.put(
        request,
        new Response(null, { status: 204, headers: { [NOT_KEPT_MARK]: "1" } }),
      );
  };
  // A file that says it is too large is not read into memory first (#249).
  if (Number(response.headers.get("content-length") ?? 0) > FILE_LIMIT) {
    await response.body?.cancel().catch(() => {});
    return notKept();
  }
  const body = await response.blob();
  if (body.size > FILE_LIMIT) return notKept();
  let total = 0;
  for (const key of await cache.keys()) {
    // The file's own earlier copy is replaced, so it does not count against the room left.
    if (key.url === request.url) continue;
    total += Number((await cache.match(key))?.headers.get("x-library-bytes") ?? 0);
  }
  if (total + body.size > FILES_LIMIT) return notKept();
  const headers = new Headers(response.headers);
  headers.set("x-library-bytes", String(body.size));
  // Signed out while the file came in: it is not kept (#249).
  if ((await currentUser()) !== id) return;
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

async function keepPicture(clientId: string, cache: Cache, url: string) {
  const client = clientId ? await self.clients.get(clientId) : undefined;
  if (!client || !/^\/(items|periodicals\/entries)\//.test(new URL(client.url).pathname)) return;
  try {
    const response = await fetch(url, { mode: "cors", credentials: "omit" });
    if (!response.ok) return remember(url);
    await cache.put(url, response);
    // The count is looked at now and then, not on every picture.
    if (++keptSinceTrim < TRIM_EVERY) return;
    keptSinceTrim = 0;
    const keys = await cache.keys();
    for (const key of keys.slice(0, Math.max(0, keys.length - IMAGES_LIMIT)))
      await cache.delete(key);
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

function remember(url: string) {
  if (refused.size >= REFUSED_LIMIT) refused.clear();
  refused.add(url);
}
