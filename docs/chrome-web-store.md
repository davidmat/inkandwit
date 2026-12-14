# Chrome Web Store

The Chrome extension is to be published on the Chrome Web Store as an **unlisted** item: only someone with its link finds it, and every Chrome that installed it updates by itself (decisions 500 to 504). Everything in the repository is ready; the item exists once the owner has done the steps under [Setting it up](#setting-it-up-the-owner-once), and until then the workflow uploads nothing. Staging's extension is not in the store: each Deploy run still attaches a build per environment to load unpacked (decision 123).

This page holds everything the store asks for, so the listing can be pasted in and kept in step with the code. The images are in `apps/extension/store/`.

## How a version reaches the store

1. A merge to `main` deploys staging, then production.
2. After production, the "Chrome Web Store" workflow (`.github/workflows/chrome-web-store.yml`) builds the extension for production as the store build: the manifest has no `key`, because the store gives the item its own ID, and its version is the package version with the number of commits on `main` as a fourth part (`0.4.0.181`), so every later commit has a higher version.
3. It compares a fingerprint of the build (every file, without the version) with the builds it submitted before. When nothing changed, it stops.
4. Otherwise `scripts/chrome-web-store.ts` uploads the package through the Chrome Web Store API (version 2) as the service account and submits it for review. It waits instead when a version is still in review (a new submission would cancel that review) and tries again after the next production deploy, or in the workflow's daily run. Once approved, the version is published with the item's visibility, unlisted.

The workflow also runs once a day, and can be run by hand from `main` (Actions, "Chrome Web Store", Run workflow). Every run keeps the package it built as an artifact, `inkandwit-extension-store-<version>`. Until the secrets below exist, it builds the package, says in the run's summary that the store is not set up, and uploads nothing.

The store item has an ID of its own, different from the unpacked build's (`oggkbdkhnammeockkocgfbfnegonbold`). The production API accepts both: the deploy passes the store item's ID as `EXTENSION_STORE_ID` (decision 501).

## Setting it up (the owner, once)

The store's API cannot create an item, so the first version goes in by hand.

1. **Developer account.** Turn on 2-step verification for the Google account, then register at the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole). Registration costs $5, once. Verify the contact e-mail address it asks for.
2. **The first package.** In GitHub, run the "Chrome Web Store" workflow by hand and download the artifact `inkandwit-extension-store-<version>` from the run. Unzip the download once: inside is `inkandwit-extension-store.zip`, the package to upload.
3. **The item.** In the dashboard, choose **New item** and upload that zip. Then fill in the tabs from the sections below: **Store listing**, **Privacy** and **Distribution** (visibility **Unlisted**). Choose **Submit for review**.
4. **The IDs.** Note the item's ID (on the item's page and in its address) and the publisher ID (the dashboard's **Account** page).
5. **The service account.** In the [Google Cloud console](https://console.cloud.google.com/), create a project (or use one), search for "Chrome Web Store API" and enable it. Under IAM & Admin, Service Accounts, create a service account; it needs no role. Open it, Keys, Add key, JSON: a key file downloads. Copy the service account's e-mail address into the dashboard's **Account** page, under service accounts.
6. **GitHub.** In the repository's Settings, Secrets and variables, Actions, add:
   - the secret `CHROME_WEB_STORE_SERVICE_ACCOUNT`: the whole JSON key file;
   - the variable `CHROME_WEB_STORE_PUBLISHER_ID`: the publisher ID;
   - the variable `CHROME_WEB_STORE_ITEM_ID`: the item's ID.

   Then delete the downloaded key file.
7. **Deploy.** Run the Deploy workflow (or merge the next pull request). Production's API then accepts the store item. Once the store has approved the first version, install the extension from its link, sign in to the web app in the same profile, and remove the unpacked production build from `chrome://extensions`.

From then on, a version that changes the extension goes to the store after each production deploy, and the run's summary says what happened.

## Store listing

**Name:** Ink & Wit (from the manifest)

**Summary** (from the manifest, 132 characters at most): Save the page you are on to Ink & Wit, highlight it where you read it, and capture its images.

**Category:** Productivity, Tools

**Language:** English

**Description:**

> Ink & Wit is a private reading library for the articles, videos, threads, PDFs and tools you want to come back to. Read widely. Think for yourself. This extension is how pages get into it from Chrome.
>
> Save: click the toolbar button or press Alt+Shift+S. The page is saved as you see it, including pages you are signed in to. A card confirms the save and lets you file it in Collections and add a note.
>
> Highlight where you read: select a passage on a saved page and choose Highlight. Highlights you made in Ink & Wit's reader show on the page too, and the extension lists any it can no longer find after the page changed.
>
> Capture images: right-click an image and choose "Capture image to Ink & Wit".
>
> The extension needs an Ink & Wit membership and uses the session of the Ink & Wit web app in the same Chrome profile. Membership is by invitation.

**Images:**

| Store field | File in `apps/extension/store/` |
|---|---|
| Store icon, 128 by 128 | `icon-128.png` |
| Screenshot 1, 1280 by 800 | `screenshot-1-save.png`: a page just saved, with Collections and a note |
| Screenshot 2 | `screenshot-2-highlight.png`: a selected passage with the Highlight button |
| Screenshot 3 | `screenshot-3-highlights-return.png`: the highlight shown when the page is opened again |
| Small promo tile, 440 by 280 | `promo-small-440x280.png` |

The screenshots show the built extension on a demo page, against the tests' stand-in API. `pnpm --filter @library/extension store-assets` draws all of them again (decision 503); run it after changing the extension's interface and commit the files.

**Official URL:** none. **Homepage URL:** `https://inkandwit.app`. **Support URL:** none.

## Privacy tab

**Single purpose:**

> Save web pages to the user's own Ink & Wit library and show and make highlights on the pages they saved.

**Permission justifications:**

| Permission | Why the extension needs it |
|---|---|
| `activeTab` | When the user clicks the toolbar button, presses its shortcut or chooses "Capture image to Ink & Wit", the extension reads that one tab: the page they are saving, as it is shown to them (signed-in and paywalled pages included), or the image they chose. Nothing is read from a tab the user has not acted on. |
| Host permission for `https://api.inkandwit.app/*` | The extension's only fixed host: it sends what the user saves to their own Ink & Wit library, with the session of the Ink & Wit web app. |
| Optional host permission `http://*/*` and `https://*/*` | Not granted at install. Only if the user turns on "Show my highlights on every page I saved" in the extension's options does Chrome ask for it; the extension then shows the user's highlights as soon as they open a page they saved. On a page that is not saved it only compares the page's address with the list of saved pages kept on the user's computer, and sends nothing. Turning the option off removes the permission. |
| `scripting` | Adds the extension's script to the tab the user acted on (through `activeTab`), and, when the user has allowed every site, to the pages they open. |
| `contextMenus` | Adds "Capture image to Ink & Wit" to the menu of an image. |
| `storage` | Keeps the list of the addresses of the user's saved pages and the extension's settings on the user's computer. |

**Remote code:** No, I am not using remote code. All code is in the package.

**Data usage**, what the extension collects:

| Category | Collected | What and why |
|---|---|---|
| Website content | Yes | The text, images and address of the pages the user saves, and the passages they highlight, sent to their own Ink & Wit library. |
| Web history | No | The addresses of visited pages are compared on the user's computer and never sent. |
| Authentication information | No | Chrome sends the web app's session cookie to the Ink & Wit API; the extension does not read or keep it. |
| Personally identifiable information, health, financial, personal communications, location, user activity | No | |

**Certifications:** tick all three: the data is not sold to third parties, not used or transferred for purposes unrelated to the single purpose, and not used or transferred to determine creditworthiness or for lending.

**Privacy policy URL:** `https://inkandwit.app/privacy` (the landing page's privacy policy, decision 593).

## Distribution tab

- **Payments:** free.
- **Visibility:** Unlisted.
- **Regions:** all regions.

## Review

Google reviews every version, which can take several days. The extension asks for no site at install but its API, so the dashboard's "Broad Host Permissions" warning does not apply; every site is an optional permission the owner grants in the options (decision 505). A rejection arrives by e-mail and in the dashboard. The workflow remembers each build it submitted, so it does not send a rejected build again by itself: fix what the review names, and the next production deploy submits the changed build. When the fix is in the listing rather than the code, submit again from the dashboard.
