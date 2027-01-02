# Getting started

A guide for a new member. It takes you from making your account to saving from every device you use. What each part of the app does is in the [product spec](product-spec.md); this page is only about getting set up.

If you come from another app, three pages say what is the same here, what is not, and how to bring your things along: [from a read-later app](from-read-later.md), [from Readwise](from-readwise.md) and [from NotebookLM or a wiki a model keeps](from-notebooklm.md).

## 1. Sign in

Choose **Create an account** on the sign-in card and type your e-mail address: a message with a link is sent to it, which works once, for an hour. If you were invited, you have such a message already. Where the sign-in card does not offer it, new accounts are closed for now, and you can ask for an invitation at the end of `https://inkandwit.app`. Open the link in the message you were sent, type your name and create a passkey, or choose **Continue with Google** where the page offers it. Ink & Wit has no password of its own. Your account has the e-mail address the invitation went to; it is used only for messages about the account itself, and you can change it under **E-mail address** in Membership.

After that, open `https://members.inkandwit.app` and choose **Sign in with a passkey**, or **Continue with Google** if that is how you made your account or you added a Google account in Membership. A passkey belongs to that address, so one made on staging (`members.stage.inkandwit.app`) is never offered on production.

Keep two ways in. Under Membership, **Ways to sign in**, choose **Add a passkey** on a second device, or on any device your passkey manager does not reach; if you made your account with Google, add a passkey there too, so that you can sign in without Google. If you lose every passkey, choose **Lost your passkey?** on the sign-in card and type your account's e-mail address: the link you are sent works once, for an hour, and lets you create a new passkey. It only goes to an address you confirmed, so look at **E-mail address** in Membership while you can sign in. More in [Accounts, invites and passkeys](accounts.md#lost-your-passkey).

## 2. Install the app

The web app installs like an app and then opens without a browser bar, and without a network for what you have read.

- **Chrome or Edge (Mac, Windows, ChromeOS, Android):** Membership, then **This device**, then **Install**. The install button in the address bar does the same.
- **Safari on the Mac:** File, then **Add to Dock**.
- **iPhone and iPad:** in Safari, Share, then **Add to Home Screen**.

The app never asks to be installed by itself. Its icon offers Add, Search, Chat and Feeds as shortcuts.

## 3. Save things

In the app, press `n` (or Add) and paste one or more links, or drop a PDF, an EPUB, or a Markdown or text file on it; on a phone or a tablet, Add has a button to choose the files. Dragging links or files over the Library, the Encyclopedia or a Collection saves them too. Press `/` to search.

### From Chrome: the extension

The extension saves the page as you see it, paywalled and script-heavy pages included, and lets you highlight on the live page. Use it for anything on X, anything you pay for and anything behind a sign-in: [Link or extension](link-or-extension.md) says which pages need it.

In the app, the first screen of a new library and **Extension and assistants** in Membership offer **Get the extension**: it installs from the [Chrome Web Store](chrome-web-store.md) and updates by itself. Staging's extension is not in the store, so the app offers **How to install the extension** there instead: load it unpacked.

1. On GitHub, open Actions, then the latest successful **Deploy** run, and download the artifact `inkandwit-extension-staging` (`inkandwit-extension-production` is production's, should you need it unpacked).
2. Unzip it. In Chrome, open `chrome://extensions`, turn on Developer mode and choose **Load unpacked** with the unzipped folder.
3. Connect it. The extension opens its **Connect** page when it is installed: click **Connect**, and sign in with your passkey in the tab that opens if it asks. The extension then stays connected on this computer; if it ever says "Connect the extension to Ink & Wit to save", click **Connect** in that message.

Both unpacked builds have the same extension ID, so only one is installed at a time. However it was installed, it is connected the same way, as in step 3.

### From Android and ChromeOS

Once the app is installed, it is in the share sheet. Sharing a link to it opens Add with the link filled in; nothing is saved until you press Save.

### From the iPhone: the "Save to Library" Shortcut

Safari has no share target, so a Shortcut puts the app in the share sheet. It opens the Add dialog with the link filled in; nothing is saved until Save is pressed.

The owner's own copy is in the repository, at [`shortcuts/save-to-library.unsigned.shortcut`](https://github.com/davidmat/inkandwit/blob/main/shortcuts/save-to-library.unsigned.shortcut) (decision 751). It has two actions: "URL Encode" on the Shortcut Input, then "Open URLs" on `https://members.inkandwit.app/share?text=` followed by the encoded input. It takes URLs, Safari web pages, text and articles, so it also works from apps that share a link as text; `/share` finds the links in `text` (decision 527). iOS opens only signed Shortcuts, so sign it on a Mac first:

1. On a Mac signed in with an Apple Account, run `shortcuts sign --mode anyone --input shortcuts/save-to-library.unsigned.shortcut --output "Save to Library.shortcut"` in the repository.
2. Send `Save to Library.shortcut` to the iPhone (AirDrop, or iCloud Drive) and open it there. Shortcuts asks to add it.
3. Tap its information button (ⓘ) and check that "Show in Share Sheet" is on.

`plutil -p shortcuts/save-to-library.unsigned.shortcut` prints the file, to check what a copy does. For staging, change the address in "Open URLs" to `https://members.stage.inkandwit.app/share?text=` after adding it.

To make it by hand instead, in the Shortcuts app:

1. Open Shortcuts and tap + to make a new shortcut. Name it "Save to Library".
2. Tap the shortcut's information button (ⓘ), turn on "Show in Share Sheet", and under "Share Sheet Types" keep only URLs and Safari web pages.
3. Add the action "URL Encode" and set its input to "Shortcut Input".
4. Add the action "Text" and type `https://members.inkandwit.app/share?url=`, then insert the variable "URL Encoded Text" right after the `=`.
5. Add the action "Open URLs" with "Text" as its input.
6. In Safari (or any app with a link), tap Share, then "Save to Library", then Save in the app.

For staging, use `https://members.stage.inkandwit.app/share?url=` in step 4. A Shortcut made before the move to `inkandwit.app` must be edited once to the new address, because the old one no longer answers. The link opens in Safari, or in the installed app where iOS hands it over; both end in the same dialog.

### When a page did not come out right

A page that could not be read says why, and one saved from a link offers **Retry**. If it was read but came out thin, see [Link or extension](link-or-extension.md). If it still is not right, open the page's menu (or the panel of a page that failed) and choose **Report a problem**. Say what is wrong if you like. That shares this one page with the admin for 30 days, so that the problem can be looked at: its address, the copy that was saved, the text read from it and where reading it went wrong. Nothing else in your library is shared. The page says "Shared with the admin until" with the day and whether the admin has opened it, and **Stop sharing** beside it ends the share at once.

## 4. Turn on what you want

- **Notifications:** at most one a day, about the Bulletin. Turn on "At most one push notification a day" in Membership, then **Notifications** in **This device** on each device that should receive them.
- **Notes to the Librarian:** in Membership, tell the Librarian what you care about and what to leave alone.
- **Feeds:** subscribe to feeds, or import an OPML file from another reader.

## 5. Connect an assistant

Claude, ChatGPT and other assistants can search and add to your library through the Ink & Wit connector. Its address is in the app, with a Copy button: on the first screen of a new library, and under **Extension and assistants** in Membership. [Connect an assistant](assistants.md) says where to put it.

## Invite someone

If you were invited yourself, you have a few invitations to give. Under **Invitations** in Membership, type a person's e-mail address: they get a message with a link that works once, for 14 days. An invitation you withdraw, or that expires, comes back to you. [Accounts, invites and passkeys](accounts.md) has the details.

## Leaving

You can download everything your library keeps, under **Your data** in Membership. You can delete your account yourself, at the end of Membership. It closes at once, and everything in it is deleted 30 days later; signing in within those days offers to keep it. [Accounts, invites and passkeys](accounts.md) says what is deleted.

## The terms

Membership comes with short [terms of use](https://inkandwit.app/terms), which you agree to when you make your account, and a [privacy policy](https://inkandwit.app/privacy) that says what is kept, who can see it and what the logs hold. Both are linked where an account is made and under **Account** in Membership.
