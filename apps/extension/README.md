# @library/extension

Chrome extension: one-click save with page capture, the post-save confirmation, and highlighting on the live page.

## Install

Production's extension is on the Chrome Web Store as an unlisted item, named Ink & Wit. Install it from [its store page](https://chromewebstore.google.com/detail/lpjionhfoicobghbabhlecpkcnmhidpb) and it updates by itself ([docs/chrome-web-store.md](../../docs/chrome-web-store.md)). The extension opens its Connect page when it is installed: click **Connect** once, and sign in to the web app in the tab that opens if it asks. It then holds a session of its own (decision 507).

Each deploy also attaches a build to its GitHub Actions run: `inkandwit-extension-production` (or `-staging`). Download it, unzip it, open `chrome://extensions`, turn on Developer mode and choose **Load unpacked**. The unpacked build has its own ID, so staging's can sit next to the store's.

## Use

- Click the toolbar button (or press Alt+Shift+S) to save the page. A card is there at once, says which shelf the page went to, and offers the other shelf, a note and Collections; then it goes away. Pressed again while the card shows, the button puts the keyboard into it; Escape closes it. A failure stays until it is closed. With more than eight Collections the card shows the page's own, the suggested ones and the three used most recently, and its field finds the rest by name (decision 905).
- On a saved page, select text and click **Highlight**, which appears where the pointer let go, under the selection's last line or over its first. On any page, right-click a selection and choose **Highlight in Ink & Wit**, or press Alt+Shift+H: no click on the button is needed first, and a page that is not saved yet is saved. Highlights made in the reader show on the page; those that can no longer be found are listed in a panel.

## Layout

- `src/background.ts`: the service worker. Saves, talks to the API (`src/api.ts`, with the extension's own session from `src/session.ts`), keeps the index of saved pages (`src/page-index.ts`).
- `src/messages.ts`: what the three send each other. `CONNECT_ONLY` names the messages the service worker takes from the Connect page alone.
- `src/failures.ts`: every failure as a sentence; nothing else of the extension words one.
- `src/connect.html`, `src/connect.ts`: the extension's own page, where the owner connects it to their library.
- `src/content.ts`: the content script. Captures the page (`src/capture.ts`), draws highlights (`src/live-text.ts`) and shows the interface (`src/ui.ts`).
- `build.ts`: bundles into `dist/`; `API_URL` and `WEB_URL` choose the environment (production by default), and `STORE_BUILD=<n>` makes the Chrome Web Store build.
- `store/`: the store listing's images and `assets.ts`, which draws them (`pnpm store-assets`).
- `test/`: browser tests in headless Chromium against a stand-in API (`test/fake-api.ts`) and fixture pages.

The manifest names no site: pages are reached through `activeTab`, and the API by cross-origin requests with the extension's session. `build.ts` refuses to build a manifest that names one, unless it is a test build.

Decisions 113 to 123, 500 to 507 and 1470 to 1476 in `docs/decisions.md` explain the choices.
