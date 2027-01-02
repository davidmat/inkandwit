# Chrome Web Store

The Chrome extension is on the Chrome Web Store as an **unlisted** item: only someone with its link finds it, and every Chrome that installed it updates by itself (decisions 500 to 504). It has been [in the store](https://chromewebstore.google.com/detail/lpjionhfoicobghbabhlecpkcnmhidpb) since 15 December 2026, when Google approved version 0.4.0.157, the package the owner uploaded by hand. Later versions are uploaded by the workflow below, once the repository has the three values under [Setting it up](#setting-it-up-the-owner-once); each run's summary says which version the store serves. Staging's extension is not in the store: each Deploy run still attaches a build per environment to load unpacked (decision 123).

This page holds everything the store asks for, so the listing can be pasted in and kept in step with the code. The images are in `apps/extension/store/`.

## How a version reaches the store

1. A merge to `main` deploys staging, then production.
2. After production, the "Chrome Web Store" workflow (`.github/workflows/chrome-web-store.yml`) builds the extension for production as the store build: the manifest has no `key`, because the store gives the item its own ID, and its version is the package version with the number of commits on `main` as a fourth part (`0.4.0.181`), so every later commit has a higher version.
3. It compares a fingerprint of the build (every file, without the version) with the builds it submitted before. When nothing changed, it stops.
4. Otherwise `scripts/chrome-web-store.ts` uploads the package through the Chrome Web Store API (version 2) as the service account and submits it for review. It waits instead when a version is still in review (a new submission would cancel that review) and tries again after the next production deploy, or in the workflow's daily run. Once approved, the version is published with the item's visibility, unlisted.

The workflow also runs once a day, and can be run by hand from `main` (Actions, "Chrome Web Store", Run workflow). Every run keeps the package it built as an artifact, `inkandwit-extension-store-<version>.zip`, the zip itself.

What a run says (decision 1470):

- **The versions.** Its summary names the version the store serves, the version `main` builds, and one that waits for review or was refused. It warns when the store's version is more than five days old while `main` has a newer extension. The store's API gives no date, so the day is that of the commit the version's fourth part counts (where old history has a merge, one beside it). A version whose day cannot be told is warned about too.
- **Something missing.** With the service account's key or the publisher ID there and another of the three values missing, the run fails and names it. A repository where neither is set, such as a fork, builds the package, says that the store is not set up, and uploads nothing.

The store item has an ID of its own, different from the unpacked build's (`oggkbdkhnammeockkocgfbfnegonbold`). The production API accepts both: the store item's origin is listed in production's `EXTENSION_ORIGINS` (decision 509). Production's `EXTENSION_STORE_ID` in `apps/api/wrangler.jsonc` names the item too: it is where the app sends a new member to install the extension (`https://chromewebstore.google.com/detail/<id>`, decision 848). The deploy passes the repository variable `CHROME_WEB_STORE_ITEM_ID` in its place only when that variable is set (decision 501); the upload below still needs the variable.

## Setting it up (the owner, once)

The store's API cannot create an item, so the first version goes in by hand.

1. **Developer account.** Turn on 2-step verification for the Google account, then register at the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole). Registration costs $5, once. Verify the contact e-mail address it asks for.
2. **The first package.** In GitHub, run the "Chrome Web Store" workflow by hand and download the artifact `inkandwit-extension-store-<version>.zip` from the run. That file is the package to upload, as it is: it is not wrapped in a second zip (`upload-artifact` with `archive: false`). If the browser unzips it by itself (Safari's "Open safe files after downloading"), turn that off or download it again with another browser, because the dashboard takes a zip.
3. **The item.** In the dashboard, choose **New item** and upload that zip. Then fill in the tabs from the sections below: **Store listing**, **Privacy** and **Distribution** (visibility **Unlisted**). Choose **Submit for review**.
4. **The IDs.** Note the item's ID (on the item's page and in its address) and the publisher ID (the dashboard's **Account** page).
5. **The service account.** In the [Google Cloud console](https://console.cloud.google.com/), create a project (or use one), search for "Chrome Web Store API" and enable it. Under IAM & Admin, Service Accounts, create a service account; it needs no role. Open it, Keys, Add key, JSON: a key file downloads. Copy the service account's e-mail address into the dashboard's **Account** page, under service accounts.
6. **GitHub.** In the repository's [Settings, Environments, production](https://github.com/davidmat/inkandwit/settings/environments), add the secret `CHROME_WEB_STORE_SERVICE_ACCOUNT`, the whole JSON key file ([why there](security.md#where-each-secret-lives)). In Settings, Secrets and variables, Actions, under **Variables**, add:
   - the variable `CHROME_WEB_STORE_PUBLISHER_ID`: the publisher ID;
   - the variable `CHROME_WEB_STORE_ITEM_ID`: the item's ID.

   Then delete the downloaded key file.
7. **Install.** Once the store has approved the first version, install the extension from its link, click **Connect** on the page it opens (and sign in to the web app there if it asks), and remove the unpacked production build from `chrome://extensions`.

From then on, a version that changes the extension goes to the store after each production deploy, and the run's summary says what happened.

## Store listing

**Name:** Ink & Wit (from the manifest)

**Summary** (from the manifest, 132 characters at most, decision 1961): Save any page to your Ink & Wit library, highlight it where you read it, and capture its images. It reads only the tab you act on.

**Category:** Productivity, Tools

**Language:** English. The extension itself is also in the 25 other languages (decision 1922), and the store takes its name and summary in each from the package; the description below is in English alone.

**Description:**

> Ink & Wit is a library with a Librarian. You save what you read, and the Librarian compiles it into an encyclopedia with a source for every sentence, shows where your sources disagree and suggests what to read next. This extension is how pages get into it from Chrome.
>
> Save: click the toolbar button or press Alt+Shift+S. The page is saved as you see it, including pages you are signed in to. A card confirms the save and lets you choose its shelf, file it in Collections and add a note.
>
> Highlight where you read: select a passage, right-click it and choose "Highlight in Ink & Wit", or press Alt+Shift+H. On a page you have just saved, the Highlight button appears beside what you select. Highlights you made in Ink & Wit's reader show on the page too, and the extension lists any it can no longer find after the page changed.
>
> Capture images: right-click an image and choose "Capture image to Ink & Wit".
>
> What it can see: the extension reads a page only when you act on it, by its button, a shortcut or its menu. It asks for access to no site, runs on no page by itself, and sends what you save to your own library and nowhere else.
>
> The extension needs an Ink & Wit membership: connect it once to your library from the page it opens after installing. An account is free while Ink & Wit is small, at inkandwit.app. Ink & Wit is run by one person. Read widely. Think for yourself.

The sentence on the account is true once anybody can make an account on production (decision 1254). Until the owner has opened sign-up, it reads: "Membership is by invitation for now; you can ask for one at inkandwit.app." The summary reaches the store with the next version by itself, because it is the manifest's; the description is pasted into the dashboard's **Store listing** tab by the owner (decision 1961).

**Images:**

| Store field | File in `apps/extension/store/` |
|---|---|
| Store icon, 128 by 128 | `icon-128.png` |
| Screenshot 1, 1280 by 800 | `screenshot-1-save.png`: "Save the page you are on, in one click" |
| Screenshot 2 | `screenshot-2-highlight.png`: "Highlight a passage where you read it" |
| Screenshot 3 | `screenshot-3-capture.png`: "Capture an image with a right-click" |
| Screenshot 4 | `screenshot-4-connect.png`: "Connect it once to your own library" |
| Small promo tile, 440 by 280 | `promo-small-440x280.png` |

Each screenshot shows the built extension at work under one line that says what it shows, on a demo page and against the tests' stand-in API. `pnpm --filter @library/extension store-assets` draws all of them again (decision 503); run it after changing the extension's interface and commit the files.

**Official URL:** none. **Homepage URL:** `https://inkandwit.app`. **Support URL:** `https://inkandwit.app/support` (decision 1250).

## Privacy tab

**Single purpose:**

> Save web pages to the user's own Ink & Wit library and show and make highlights on the pages they saved.

**Permission justifications:**

| Permission | Why the extension needs it |
|---|---|
| `activeTab` | When the user clicks the toolbar button, presses a shortcut of the extension, or chooses "Capture image to Ink & Wit" or "Highlight in Ink & Wit", the extension reads that one tab: the page they are saving, as it is shown to them (signed-in and paywalled pages included), or the image or passage they chose. Nothing is read from a tab the user has not acted on. |
| `scripting` | Adds the extension's script to the tab the user acted on, through `activeTab`. It never runs on a page by itself. |
| `contextMenus` | Adds "Capture image to Ink & Wit" to the menu of an image, "Highlight in Ink & Wit" to the menu of a selected passage, and "Connect or disconnect" to the menu of the toolbar button. |
| `storage` | Keeps the extension's session and the list of the user's saved pages, each as a short code made from its address, on the user's computer. |

The manifest names no site, so the dashboard shows no **Host permission justification** field and no host permission notice (decision 507). If the field is still there with old text, the dashboard is showing an older package: upload the new one, and the field goes.

**Remote code:** No, I am not using remote code. All code is in the package.

**Data usage**, what the extension collects:

| Category | Collected | What and why |
|---|---|---|
| Website content | Yes | The text, images and address of the pages the user saves, and the passages they highlight, sent to their own Ink & Wit library. A page is sent without the site's own scripts and without what stands in its form fields. |
| Web history | No | The addresses of visited pages are compared on the user's computer and never sent. |
| Authentication information | Yes | A session token for the user's own Ink & Wit library, made when they connect the extension. It is kept in the extension's storage on their computer and sent only to the Ink & Wit API. The extension never sees a password or a passkey. |
| Personally identifiable information, health, financial, personal communications, location, user activity | No | |

**Certifications:** tick all three: the data is not sold to third parties, not used or transferred for purposes unrelated to the single purpose, and not used or transferred to determine creditworthiness or for lending.

**Privacy policy URL:** `https://inkandwit.app/privacy` (the landing page's privacy policy, decision 593).

## Distribution tab

- **Payments:** free.
- **Visibility:** Unlisted. That was chosen while membership was by invitation (decision 500): the app itself sends a member to the item. Whether it becomes public once sign-up is open is the owner's choice, made here and nowhere in the code.
- **Regions:** all regions.

## Review

Google reviews every version, which can take several days. The store treats every match pattern in a manifest as a host permission, even a single one for the extension's own API, and then warns that "Due to the Host Permission, your extension may require an in-depth review". The manifest therefore names no site at all (decisions 505 to 507): pages are reached through `activeTab`, and the API by ordinary cross-origin requests with the extension's own session. `apps/extension/build.ts` refuses to build a manifest that names a site, and `apps/extension/test/store.test.ts` checks the built store manifest. A rejection arrives by e-mail and in the dashboard. The workflow remembers each build it submitted (in the Actions cache, which drops what was not read for seven days; its daily run reads the record), so it does not send a rejected build again by itself: fix what the review names, and the next production deploy submits the changed build. When the fix is in the listing rather than the code, submit again from the dashboard.
