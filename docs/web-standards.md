# Modern web standards

The analysis and the specification for the epic "Modern web standards (PWA and more)" ([#131](https://github.com/davidmat/inkandwit/issues/131), decision 380). The build is six pull requests, each with its own issue (see "How to build it"); all six are on `main`, and "Built so far" lists them. The rest of the page is the specification, written before the build.

The owner asked on 09/12/2026 for the web app to adopt modern web standards, "PWA etc.", after an analysis. This page is that analysis: what each standard would give the Library, where it works today, what it costs on Cloudflare Workers, and a recommendation. The scope and the acceptance criteria were written under the owner's standing instruction to decide on his own, and he confirmed them on 10/12/2026 (decisions 480 to 493).

## Built so far

- Part 1, installable app ([#168](https://github.com/davidmat/inkandwit/issues/168), decisions 520 to 522): the manifest written at build time (`apps/web/manifest.ts`, "Ink & Wit staging" on staging), its shortcuts with `/share` opening the Add dialog, screenshots from the screens harness, `launch_handler`, a `theme-color` per colour scheme, Membership's "This device", the safe areas, and the cross-fade between screens.
- Part 2, service worker and app shell ([#169](https://github.com/davidmat/inkandwit/issues/169), decision 524): `apps/web/src/sw.ts`, built by the project's own Vite plugin (`apps/web/sw-plugin.ts`) instead of `vite-plugin-pwa`; the app opens without a network, a new version waits and comes in quietly (decisions 601 and 602), and the repository variable `SERVICE_WORKER=off` is the way back.
- Part 3, offline reading ([#170](https://github.com/davidmat/inkandwit/issues/170), decision 525): API reads, PDF and EPUB files and pictures on reader screens kept per user (`apps/web/src/offline-rules.ts`: an allow-list of the routes kept, where the analysis below had a list of those never kept), the Reading shelf kept ahead, "Offline" in the shell, the offline state in the screens harness, and "Offline copies" with "Remove offline copies" in "This device". An item's side panels are not kept ahead.
- Part 4, changes made offline ([#171](https://github.com/davidmat/inkandwit/issues/171), decision 526): the API's `Idempotency-Key` on the outbox's routes (`apps/api/src/idempotency.ts`, table `idempotency_keys`), the outbox in IndexedDB sent by the app and, with Background Sync, by the service worker, waiting highlights and notes marked in the reader, "1 change could not be applied", and the question at sign-out.
- Part 5, sharing and files ([#172](https://github.com/davidmat/inkandwit/issues/172), decision 527): the manifest's `share_target` and `file_handlers`, `/share` filled from what was shared, a PDF or EPUB opened with the installed app uploaded, "Share" on an item and on a draft, and the iPhone Shortcut below.
- Part 6, push and badge ([#173](https://github.com/davidmat/inkandwit/issues/173), decision 528): the API sends pushes itself (`apps/api/src/web-push.ts`, `apps/api/src/push.ts`, the cron step `push`, the secret `VAPID_KEY` made by provisioning), "Notifications" in "This device" with the devices that receive them, the service worker showing a push and opening the Bulletin, and the app badge. The account's "At most one push notification a day" stays the switch for all devices; each browser is turned on in "This device".

## The iPhone Shortcut: "Save to Library"

Safari has no share target, so on the iPhone a Shortcut puts the app in the share sheet and opens the Add dialog with the link filled in. The steps to make it are in [Getting started](getting-started.md#from-the-iphone-the-save-to-library-shortcut). Which of Safari or the installed app the link opens in on the owner's phone is part of the acceptance round's checks.

## The short version

| Standard | Recommendation | Part |
|---|---|---|
| Web app manifest, installing | Adopt: complete the manifest that exists | 1 |
| Service worker, app shell | Adopt | 2 |
| Offline reading of saved items | Adopt | 3 |
| Changes made offline, Background Sync | Adopt an outbox that works everywhere; Background Sync on top where the browser has it | 4 |
| Web Share Target | Adopt, with links only | 5 |
| Web Share (sharing out) | Adopt | 5 |
| File handling | Adopt for PDF and EPUB | 5 |
| App shortcuts, launch handler | Adopt | 1 and 5 |
| Push notifications for the Bulletin | Adopt, within the one-push-a-day rule | 6 |
| Badging | Adopt: the count of new Bulletin cards | 6 |
| View Transitions | Adopt a cross-fade between screens | 1 |
| Speculation Rules | Skip | |
| Protocol handlers | Skip | |
| Periodic Background Sync, Background Fetch | Skip | |
| Window Controls Overlay, `navigator.install()` | Skip for now | |

What the owner gets at the end: the Library installed on the Mac's Dock and the iPhone's Home Screen, opening at once and without a network; the Reading shelf readable on a plane, with highlights and notes that sync on landing; one push a day at most when the Bulletin has something; and, on Android and desktop Chrome, the Library in the share sheet and as an app that opens PDFs.

What the web cannot give on Apple devices: a place in the iOS share sheet. Safari has no Web Share Target. An Apple Shortcut that opens the app's share address is the closest a web app gets (see "Sharing in"), and it is the strongest remaining reason for a native app ([#58](https://github.com/davidmat/inkandwit/issues/58)).

## What the web app had before the build

Checked on `main` on 09/12/2026, before the build started. What each part has changed since is under "Built so far".

- The web app is a static single-page app, served as Workers static assets by a Worker with no script (`apps/web/wrangler.jsonc`). The API is another origin on the same site (`api.inkandwit.app`), called with the session cookie.
- A manifest existed (`apps/web/public/manifest.webmanifest`): name, start address, `display: standalone`, colours and the three icons that `scripts/icons.ts` draws (decision 350). It had no `id`, `scope`, description, shortcuts or screenshots. Part 1 replaced it with one written at build time (`apps/web/manifest.ts`).
- There is no service worker. With no network the app does not open, and nothing is kept on the device.
- After a deploy, a tab that was open before it can fail to open a screen it has not loaded yet: the screens are split into files named by their content, and the old files are gone from the server.
- Links navigate inside the app and load a screen's code when pointed at (decision 411).
- Saving: the Add dialog, drag and drop, the Chrome extension, the MCP server and WebMCP. Nothing reaches the app from a phone's share sheet.
- Membership has the setting "At most one push notification a day" (decisions 39 and 157). Nothing sends a push.
- The sidebar shows counts (Reading, unread entries, new cards) while the app is open. Nothing shows outside it.
- The API has no way to recognise a repeated request, so a change sent twice is applied twice.

## Where each standard works

Checked on 09/12/2026 against caniuse.com, the WebKit and Chrome release notes, MDN and Cloudflare's documentation. The build threads check again before using a standard, because this moves.

| Standard | Chrome and Edge | Safari (macOS, iOS) | Firefox |
|---|---|---|---|
| Installing | Any page, from the menu; the manifest improves it | macOS 14: Add to Dock. iOS 26: every site added to the Home Screen opens as a web app. By hand only | Windows only (143), as a taskbar pin |
| Service worker, Cache Storage | Yes | Yes | Yes |
| Web Share Target | Android and ChromeOS only | No (WebKit bug 194593) | No |
| Web Share | Android, Windows, ChromeOS | Yes | Android only |
| Background Sync | Yes | No | No, and Mozilla is against it |
| Web Push | Yes | macOS: yes. iOS 16.4: only in the app on the Home Screen | Yes |
| Declarative Web Push | The payload reaches the service worker | iOS 18.4, macOS 15.5: shown without a service worker | Not yet |
| Badging | Desktop; a dot on Android | iOS 16.4 and macOS, in the installed app | No |
| File handling | Desktop, installed app | No | No |
| Protocol handlers in the manifest | Yes | No | No |
| App shortcuts | Yes | macOS Dock apps (17.4); not iOS | No |
| Launch handler | Yes | No | No |
| View Transitions, same document | 111 | 18.0 | 144 |
| Speculation Rules | 109 | No | No |

Three facts about Safari shape the design:

- An app on the iOS Home Screen has its own storage and its own cookies, apart from Safari's. The owner signs in once more inside it, with the same passkey.
- In a Safari tab, what a script stored is deleted after seven days without a visit. In the installed app it is kept. So offline reading can be counted on only in the installed app, and the app says so.
- Push, the badge and offline storage that lasts all need the installed app on iOS. Installing is therefore the first part, not an extra.

## Recommendation per standard

### Manifest and installing: adopt

The manifest is completed: a stable `id`, `scope`, a description, `shortcuts` (Add, Search, Chat, Feeds), `screenshots` for Chrome's install dialog (drawn by the screens harness), and `launch_handler` so that a shortcut, a share or a file opens in the window that is already there. Staging's manifest is named "Ink & Wit staging", so two installed apps can be told apart: the web app is already built once per environment (the deploy passes `VITE_API_URL`), so the build writes the manifest from a new build variable for the name, and the web Worker stays without a script. `id`, `scope` and every address in the manifest are paths, so they hold on either origin. The browser bar's colour follows the theme (a `theme-color` per colour scheme).

Membership gets a section "This device". It offers "Install" where the browser lets a page ask (Chrome and Edge, `beforeinstallprompt`), and says in one line how to do it where it does not (Safari: Share, then Add to Dock or Add to Home Screen). The app never shows an install banner on its own.

In the installed app there is no browser bar: every screen must be reachable and leavable with the app's own controls, and the layout respects the phone's safe areas.

Cost: none on Cloudflare; the files are static assets.

### Service worker and app shell: adopt

A service worker keeps the app's own files (the shell: HTML, scripts, styles, fonts, icons) on the device, so the app opens at once and opens without a network. It is the base for parts 3 to 6.

- The service worker is the web app's own source file (`apps/web/src/sw.ts`), built by Vite, with the list of build files and their hashes written into it at build time.
- Every build file is kept ahead of use, except files over 500 KB (PDF.js), those only a diagram needs (Mermaid, decision 1063) and the files PDF.js asks for by name (decision 1673), which are kept at first use. The running version's files are served before the previous version's, which is kept for tabs still on it (decision 730). This also ends the failure after a deploy: an open tab has every file of its own version. A window that fell further behind, because another window let newer versions in, loads the next screen anew, and so does a screen whose file is gone (decision 1646). A new version takes the files whose names it already has from the one before: a file's name holds the hash of its content, and the libraries of others (React, Zod, KaTeX, highlight.js) are in files of their own, so a deploy that changed one screen asks a device for about an eighth of the app (decision 1647).
- A navigation is answered with the kept `index.html`. Requests for the API and for other sites pass through untouched in this part.
- A new version is fetched in the background and waits. Found as the app starts, before the owner has touched the page, it takes over at once (decision 601). Found later, nothing is shown and it never swaps under a screen being used: the next link the owner follows in the app to another screen hands over and loads that screen from the new version (decision 602; a tab or filter on the same screen does not; Back and Forward stay within the old version). The screen is loaded as a new start, and a start that hands over shows the app once the new version has taken over, or after three seconds at most if the old version is still answering something: a hand-over is asked for only once that page has loaded and before the app runs, as a request reaching the old version as it steps aside makes Chrome hold the new one back for half a minute (decision 750).
- There is a way back: built with `VITE_SERVICE_WORKER=off`, the service worker's file removes itself and its caches, so one deploy turns the feature off for every device.
- It is not registered in `vite dev`, in the screens harness or in the existing tests.

Cost: none. The service worker's file is a static asset, which Cloudflare serves with `max-age=0, must-revalidate` by default, as a service worker needs. Kept files mean fewer requests.

The tool is the build's choice, recorded in `docs/decisions.md` by the pull request that adds it. The recommendation is `vite-plugin-pwa` in its `injectManifest` mode with `workbox-precaching` only (it supports Vite 8 since its version 1.3), provided it works beside `@cloudflare/vite-plugin`; otherwise a Vite plugin of about forty lines that writes the list.

### Offline reading: adopt

The reason to have a service worker at all. On a device where it runs:

- An API read the app makes (a `GET` that answers JSON) goes to the network first and is kept; without a network the kept answer is used. So every list and every item the owner has looked at opens offline as last seen.
- A network that is there and does not answer is treated alike after four seconds (decision 1644): the kept answer is shown, the shell says "Kept copy", and the network's answer replaces the copy when it comes. Until something is answered again the next reads wait half a second. With nothing kept, and for a file, the read waits as long as it takes. A copy from before a change made here is not shown that way.
- Never kept: anything under `/auth`, `/chat`, `/search`, `/webmcp`, the sign-in tickets (`/assistant-sign-in`, `/bench-sign-in`, `/admin-sign-in`) and any answer that streams. The list of what is kept is one constant (`KEPT` in `apps/web/src/offline-rules.ts`), and a new route is kept only once it is on it.
- What is kept is kept under the signed-in user's id. The app tells the service worker who is signed in; an answer is never served to another user, and a different user signing in removes the first one's copies.
- The Reading shelf is kept ahead of reading: after the app starts, it fetches the item, its content and its highlights for the newest 100 items on the Reading shelf (those not marked as read). PDF and EPUB files up to 25 MB each are kept too, up to 500 MB in all. With the first PDF come PDF.js's worker and its decoders for scans, so a scan read ahead is drawn without a connection (decision 1673). An item that is still being fetched, or could not be, is left until it can be read.
- Once in a visit the first page of every list is read too: Reading, Reference, the Archive, All, Read, Up next, unread Feeds, the Encyclopedia and the Writing desk (decision 1645). So one start is enough for every list to open offline.
- The pictures of an item that is read ahead are kept with it, up to 40 for each and where their site allows it, except when the browser says that its user saves data.
- What is kept has ceilings (decision 1645), held when something new is kept. What is on the Reading shelf's newest 100 goes last:

| What | Ceiling | What goes first |
|---|---|---|
| Answers of the API | 2,000 | Those kept the longest ago |
| A PDF, an EPUB or a capture's picture | 25 MB each, 500 MB in all | Files of what left the Reading shelf; with none of those, the new file is not kept |
| Pictures from other sites | 10 MB each, 1,500 and 300 MB in all | The oldest |

- A thing the API says is gone (404) leaves the device with its text, files and captures.
- Pictures the API serves (an EPUB's images, a capture's media) are read by the service worker with CORS and the session, so they are kept like files, even though the page shows them with a plain `<img>` (decision 730).
- Images in an article stay on their own sites. They are kept when the site allows a cross-origin read, and show their caption or alternative text when missing. An image proxy would close this gap and is not in this epic.
- Not offline: Search, Chat, the Librarian's work, video and audio. A feed entry's text is available when it was opened, and is not fetched ahead; the list of unread entries is.
- A screen with nothing kept shows the shared failure state with "You are offline, and this is not kept on this device", drawn as a quiet notice and not in the red of a fault (decision 832). The shell shows "Offline" while the network is away.
- Kept data belongs to the signed-in user: signing out removes every kept answer and file from the device, and so does a session that ends elsewhere (the API answers 401 to a kept read made for the user still signed in on the device; decision 705). Signing out needs the network: the API is asked first, and offline the app says "Could not sign out: signing out needs the network" and changes nothing. Queued changes (part 4) are never thrown away silently: the outbox is kept under the user's id, signing out with changes still waiting asks first ("3 changes have not been sent": send them now, or discard them and sign out, or stay signed in), a session that expired leaves them to be sent after the same user signs in again, and they are discarded only when a different user signs in.
- "This device" on Membership shows how much is kept, has "Remove offline copies", and has "Keep offline copies on this device", which asks the browser for persistent storage (`navigator.storage.persist()`). The app asks for it by itself only in a browser that answers without asking its user, which Firefox does not, and after an install (decision 1648). In a Safari tab it says that Safari deletes the copies after seven days without a visit, and that the installed app keeps them. The section itself opens without a connection, with Appearance and the reading settings beside it; only Notifications needs one and says so (decision 1651).

Cost: none on Cloudflare beyond the reads the app makes ahead (at most 300 small API calls at a first start, only for items not yet kept, and about a dozen in each visit for the lists).

### Changes made offline: adopt an outbox; Background Sync on top

Decision 13 has said since the start that saves made offline queue and sync. The web app does not do that today.

- These changes are queued when the network is away: saving a link, creating, changing and deleting a highlight or a note, reading progress, the place in a long recording or video of the text, moving an item between shelves (Mark as read included), and marking a feed entry read or unread (opening one does). Everything else fails as it does today, and says the app is offline.
- A queued change shows at once in the app, marked as waiting. A change to something still in the queue changes the queued entry. Lists and counts are drawn with what waits applied (decision 1649): a row marked as read stays gone after a reload and is under Read, its shelf's count follows, and a note on a page of the Encyclopedia is on the page.
- The shell says how many changes wait: "2 changes wait to be sent" over the account, and in the phone's bar beside "Offline". Without a network it says so at once, with one after three seconds. The sign-in card says it too, without saying whose they are.
- The queue (the outbox) is in IndexedDB. It is sent in order when the app starts, when the network returns and when the app comes back to the front. One sender at a time, held by a Web Lock. A change is queued at once, without waiting for the lock, so a hanging send never holds it up. The older change it replaces is dropped only when no sender holds the lock, so nothing halfway out is dropped; while a sender is at work, both are sent in order instead. A change already tried is never dropped (decision 721).
- A change made while the browser reports no network is not tried at once, so a highlight or note made and removed offline is dropped without being sent. Online, the call that queued a change gets the API's answer (the new id, or the refusal) even when another sender in the page or the service worker sent it first (decision 721).
- Each queued change carries an `Idempotency-Key`. The API keeps the key and its answer for seven days and gives the same answer to a repeat, so a change sent twice is applied once. The rules:
  - A key belongs to one user, method and path, and is stored with a hash of the request's body. The same key with another method, path or body is refused with 422 and changes nothing.
  - The key's row is written before the change is applied, marked as running. A repeat that arrives while the first is running is answered 409 with a `Retry-After` header, which no route's own 409 carries: the outbox sends a change again later only on a network failure, a 5xx, a 429 or a 409 with `Retry-After`, and treats every other refusal as final. A row still running after one minute is treated as failed.
  - Only an answer that settles the change is kept: a success, or a refusal that will not change (400, 404, 409 from the route itself, 422). A 5xx, a 401 and a 429 are not kept: the row is removed, and the repeat runs the change again.
  - A request without the header behaves as today.
- This is the one change to existing API routes in the epic; part 6 adds new routes for push subscriptions.
- A change the API refuses (the item was deleted meanwhile) is dropped and listed in a notice, "2 changes could not be applied", with what they were. Conflicts resolve as the architecture says: the last write per field wins, by when it was made. A queued move, place in a text or edited note says how long it waited (`Change-Age`, decision 1106).
- Background Sync is used where it exists (Chrome and Edge): the service worker sends the outbox after the app is closed. Elsewhere the outbox waits for the next opening. The same code sends in both cases.
- WebMCP tools do not queue: an agent's action fails with a plain "offline" message, so the agent can say so.

Cost: one D1 table for the keys, one more row per queued change.

### Sharing in: adopt Web Share Target, with links only

The manifest gets a `share_target` that sends the title, text and address to `/share` with `GET`. `/share` finds the links (in the address, else in the text, since Android apps often put the link there) and shows them in the Add dialog, filled in, with "Save" focused. Nothing is saved until the owner presses Save: `/share` is an address any page or message can link to, and a signed-in owner who follows such a link must not have saved, and had the server fetch, a link someone else chose. Save then goes through the Add dialog's code, shows its confirmation with the Collection chips, and ends on the Library. With no link the dialog opens with the text filled in. So a share costs two taps: the app in the share sheet, then Save. `/share` with nothing is also the "Add" app shortcut.

Files are not taken through the share target: they need `POST` and the service worker in the request's path, for a gain on Android only. File handling covers the desktop.

This works on Android and ChromeOS only. For the iPhone, part 5 adds to this page the steps for an Apple Shortcut, "Save to Ink & Wit", that takes a link from the share sheet and opens `/share?url=...`. It costs nothing beyond `/share`. Whether it opens the installed app or Safari is checked on the owner's phone during the build; both end in the same dialog.

A shared link is saved by the server's own fetch, so it has the limits of decision 466 on sites with bot walls. The Chrome extension stays the way to save what the owner sees.

### Sharing out: adopt

"Share" in an item's More menu and on a draft in the Writing desk calls the Web Share API with the title and the original address (for a draft, its text), and falls back to copying where the browser has none. The product spec already says drafts leave "through copy or the share sheet".

### File handling: adopt for PDF and EPUB

The manifest's `file_handlers` names PDF and EPUB, and not the text files Add takes, which belong to an editor (decision 1888). "Open with Library" on a file hands it to the app, which uploads it like a dropped file. Desktop Chrome and Edge, installed app only. It reuses `saveAll`.

### Push notifications for the Bulletin: adopt

The rule exists (decisions 39 and 212): at most one push a day, off by default. This gives it something behind it.

- Turning on the Membership setting on a device asks for the browser's permission and stores that device's push subscription. "This device" lists the devices that receive pushes, with "Send a test" and "Remove". An account keeps 20 at most, browsers and phones together (decision 1492): one more is refused with that sentence, and a device already kept is still brought up to date.
- A push is sent when a user has the setting on, a card newer than the last push, 24 hours since that push, and it is not between 22:00 and 08:00 in the device's time zone. It is a new step of the cron trigger (`push` in `JOB_NAMES`), so it appears under Background jobs with "Run now".
- The notification is the newest card's title, "and 2 more" when there are more, and opens the Bulletin.
- The payload is in the Declarative Web Push form, so Safari shows it with no code running, and the service worker shows the same in Chrome and Firefox.
- The API Worker sends it with Web Crypto: the VAPID signature (RFC 8292) and the payload encryption (RFC 8291), tested against the RFC's own example. A subscription the push service reports gone (404 or 410) is deleted.
- The VAPID key pair is made once per environment by the deploy's provisioning when it is missing; the private key is a Worker secret. Its contact is the web app's address, not an e-mail address.
- On the iPhone this works only in the app on the Home Screen, and the setting says so in Safari.
- No e-mail, ever (the owner, 08/12/2026).

Cost: one D1 table, and one outgoing request per device per push. No queue and no new service.

### Badging: adopt

The installed app's icon carries the number of new Bulletin cards. The app sets it to the sidebar's number whenever it reads the counts, and clears it at zero; a push carries it too (`app_badge`). While the app is closed the badge can lag: it changes only with the day's one push, so cards posted after it, or seen on another device, show when the app is next opened. No push is sent only to move the badge: iOS does not allow a push that shows nothing, and a second visible one would break the one-a-day rule. Unread feed entries are not in it: that number is always large and would make the badge permanent.

### View Transitions: adopt a cross-fade

A change of screen cross-fades the main pane in 150 ms through the router's view-transition option. No movement with "reduce motion", none in the screens harness (its pictures must not change), and nothing changes in a browser without the API. A shared-element move from a row to the reader is left for a design round.

### Speculation Rules: skip

They prefetch or prerender the next document. The app is a single page whose navigations load no document, and decision 411 already loads a screen's code and an item's data when a link is pointed at. They would cover only the first load, which the service worker makes instant. Chrome and Edge only.

### Protocol handlers: skip

A `web+library:` address scheme would let other pages open the Library. Nothing needs it: an `https` link to the app does the same, in every browser.

### Also looked at

- Periodic Background Sync (refreshing the kept shelf while the app is closed) and Background Fetch: Chrome and Edge only, on installed apps only, and at the browser's discretion. Skip.
- Window Controls Overlay (the app's own title bar on desktop): Chrome and Edge only, and a design job. Later, if the installed desktop app is used.
- `navigator.install()`: still experimental. Skip.
- Media Session and Screen Wake Lock: these belong to video and audio playback, not to this epic.
- Platform controls in CSS and HTML (popover, dialog, anchor positioning): a design-system matter, followed there.

## How it fits the other clients

- **WebMCP (milestone 17).** The tools stay in the page (`apps/web/src/webmcp.ts`). The service worker does not touch `/webmcp/*`. Offline, a tool fails with a plain message and queues nothing.
- **The Chrome extension.** Unchanged. It captures the page the owner sees; the share target passes only a link. Both end in the same save. The extension does not use the web app's service worker or outbox.
- **The MCP server.** Unchanged.
- **The iOS and macOS apps (#58).** The installed web app covers opening from the Home Screen or Dock, offline reading, offline highlights, push and the badge. It does not cover the share sheet on iOS, widgets or sending while closed. When #58 is looked at, the first question is whether a share extension alone is enough. The `Idempotency-Key` and the change log serve the iPhone app too, through `GET /sync` (decision 1105).

## Acceptance criteria

Each part's issue repeats its own. A criterion is met by an automated test, or by a recorded check where it names one. Browser tests drive the built app in the Playwright Chromium that the drop and WebMCP tests use, with the network switched off where the criterion says offline.

Part 1, installable app:

- The manifest has `id`, `scope`, a description, four shortcuts that each open their screen, screenshots drawn by the screens harness, and `launch_handler`; a test checks every address and file it names.
- A build for staging writes a manifest named "Ink & Wit staging", and one for production "Ink & Wit" (test of the build).
- Membership has "This device", with "Install" where the browser offers it and the one-line instruction elsewhere; no screen shows an install prompt by itself.
- Opened as a standalone window, every screen can be left with the app's own controls (the harness's screens are walked in standalone mode), and the phone layout keeps clear of the safe areas.
- A change of screen cross-fades, and does not under "reduce motion" or in the harness.
- Recorded check: the owner installs the app on the Mac and the iPhone.

Part 2, service worker:

- After one visit, the built app reloads with the network off and shows the shell.
- With a new build served, the open app shows nothing and keeps its screen; the next link followed in the app brings the new commit. A reload of the page while a new version waits brings it, without the notice (decision 601).
- An app opened before a new build still opens a screen it had not loaded.
- A build with `VITE_SERVICE_WORKER=off` unregisters the service worker and deletes its caches on the next visit.
- The service worker is absent from `vite dev`, the harness and the existing tests, and the accessibility test still passes.

Part 3, offline reading:

- With the network off, the Library opens as last seen, and an item from the Reading shelf that was never opened shows its text and its highlights.
- A PDF under 25 MB on the Reading shelf opens offline.
- A screen with nothing kept shows the offline state, and the shell shows "Offline"; both are in the screens harness.
- Signing out leaves no kept answer or file on the device, and a second user signing in on the same device is never shown the first one's.
- A session that ends elsewhere (a 401) removes the kept copies, so offline the app shows the offline state and none of the old session's reading.
- Offline, signing out is refused with a notice and changes nothing on the device: waiting changes, kept copies and the push subscription stay.
- After a visit to Search and Chat, nothing from the routes on the never-kept list is in Cache Storage.
- "This device" shows the storage used, and "Remove offline copies" empties it.

Part 4, changes made offline:

- A highlight and a note made offline show at once as waiting, and are in the API after the network returns, once each.
- A link saved offline becomes an item after the network returns.
- The same request sent twice with one `Idempotency-Key` changes the library once and gets the same answer twice. Two sent at the same moment change it once. The same key with another body, method or path gets 422. A 5xx is not kept, and the repeat runs the change (API tests, one for each).
- A queued change the API refuses is dropped and named in a notice; the changes after it are still sent. A 409 with `Retry-After` is sent again, a route's own 409 is not.
- Signing out with changes waiting asks first; after a session expires, the same user's waiting changes are sent once they sign in again; a different user signing in discards them.
- Where Background Sync exists, the outbox is sent with no page open (test in Chromium).

Part 5, sharing and files:

- `/share?url=...`, and `/share?text=...` with a link in the text, open the Add dialog with the link filled in and make no API call that changes anything; pressing Save saves it and shows the confirmation. `/share` with no link opens the Add dialog.
- The manifest's `share_target` and `file_handlers` are valid, and a PDF handed to the launch queue is uploaded (test in Chromium).
- "Share" on an item and on a draft calls the Web Share API where it exists and copies elsewhere.
- This page has the steps for the iPhone Shortcut. Recorded check: the owner saves a link from the iPhone's share sheet with it.

Part 6, push and badge:

- Turning the setting on stores the device's subscription; "Send a test" delivers; "Remove" deletes it.
- The `push` step sends at most one push per user in 24 hours, none in the quiet hours, none with the setting off, and is safe to run twice (API tests with a stand-in push service).
- The encrypted payload matches RFC 8291's example, and a subscription answered with 410 is deleted.
- The service worker shows a notification for a push and opens the Bulletin on a click (test in Chromium).
- With the app open, the badge equals the count of new cards and is cleared at zero; a push sets it to the count it carries.
- Recorded check: the owner receives a push in the installed app on the iPhone.

Every part: `docs/product-spec.md`, `docs/architecture.md`, `docs/data-model.md` and this page describe what was built, and new dependencies have their decision.

## How to build it

Six pull requests in this order, each green and useful on its own. Part 2 needs part 1 only for "This device"; parts 3 to 6 need part 2; part 4 needs part 3.

| Part | What | Size | Issue |
|---|---|---|---|
| 1 | Installable app: manifest, "This device", standalone layout, cross-fade | Small | [#168](https://github.com/davidmat/inkandwit/issues/168) |
| 2 | Service worker and app shell | Medium | [#169](https://github.com/davidmat/inkandwit/issues/169) |
| 3 | Offline reading | Medium | [#170](https://github.com/davidmat/inkandwit/issues/170) |
| 4 | Changes made offline: outbox, `Idempotency-Key`, Background Sync | Large | [#171](https://github.com/davidmat/inkandwit/issues/171) |
| 5 | Sharing in and out, file handling | Small | [#172](https://github.com/davidmat/inkandwit/issues/172) |
| 6 | Push for the Bulletin, badge | Medium | [#173](https://github.com/davidmat/inkandwit/issues/173) |

The last pull request says `Closes #131`.

## Not in this epic

An image proxy for offline pictures; the text of feed entries fetched ahead; offline Search or Chat; video and audio offline; files through the share target; uploads made offline; an install banner; e-mail; a native share extension (#58); the Chrome extension's own offline queue.
