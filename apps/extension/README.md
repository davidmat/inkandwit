# @library/extension

Chrome extension: one-click save with page capture, the post-save confirmation, and highlighting on the live page.

## Install

Production's extension is being set up on the Chrome Web Store as an unlisted item, named Ink & Wit. Once the owner has created the item (the steps are in the store page), install it from its store link and it updates by itself ([docs/chrome-web-store.md](../../docs/chrome-web-store.md)). Sign in to the web app once in the same Chrome profile; the extension uses that session.

Each deploy also attaches a build to its GitHub Actions run: `inkandwit-extension-production` (or `-staging`). Download it, unzip it, open `chrome://extensions`, turn on Developer mode and choose **Load unpacked**. The unpacked build has its own ID, so staging's can sit next to the store's.

## Use

- Click the toolbar button (or press Alt+Shift+S) to save the page. A card confirms it and offers Collections and a note, then goes away.
- On a saved page, select text and click **Highlight**. Highlights made in the reader show on the page; those that can no longer be found are listed in a panel.

## Layout

- `src/background.ts`: the service worker. Saves, talks to the API, keeps the index of saved pages (`src/page-index.ts`).
- `src/content.ts`: the content script. Captures the page (`src/capture.ts`), draws highlights (`src/live-text.ts`) and shows the interface (`src/ui.ts`).
- `build.ts`: bundles into `dist/`; `API_URL` and `WEB_URL` choose the environment (production by default), and `STORE_BUILD=<n>` makes the Chrome Web Store build.
- `store/`: the store listing's images and `assets.ts`, which draws them (`pnpm store-assets`).
- `test/`: browser tests in headless Chromium against a stand-in API (`test/fake-api.ts`) and fixture pages.

Decisions 113 to 123 and 500 to 505 in `docs/decisions.md` explain the choices.
