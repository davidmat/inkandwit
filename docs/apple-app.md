# The iPhone app

A native app for the iPhone, in SwiftUI, on the same API as the web app (epic [#58](https://github.com/davidmat/inkandwit/issues/58), decisions 1100 to 1119). The Mac app follows from the same code. It is in no store yet: it runs in the simulator, on the owner's phone once it is signed on the owner's Mac, and through TestFlight for the owner's own testers. What is left before it is published is on [App Store](app-store.md).

## What it does

| Part | What it holds | State |
|---|---|---|
| 1 ([#564](https://github.com/davidmat/inkandwit/issues/564)) | Signing in, the Library, Search, Add with a link, the reader with highlights and notes | Built |
| 2, first half ([#580](https://github.com/davidmat/inkandwit/issues/580)) | Saving from the share sheet, with the page as Safari shows it, and files | Built |
| 2, second half ([#584](https://github.com/davidmat/inkandwit/issues/584)) | The library kept on the phone, and changes made offline sent later | Built |
| 3, first half ([#586](https://github.com/davidmat/inkandwit/issues/586)) | Feeds: entries, sources and folders, Save, Subscribe | Built |
| 3, second half ([#588](https://github.com/davidmat/inkandwit/issues/588)) | The Librarian: the Bulletin, Chat and the Encyclopedia with its comments | Built |
| 4, first half ([#590](https://github.com/davidmat/inkandwit/issues/590)) | Videos, recordings and PDFs in the app, and captures of a picture, a part of a page and a moment | Built |
| 4, second half ([#591](https://github.com/davidmat/inkandwit/issues/591)) | Collections, the Writing desk, Membership and Deleted | Built |
| 5, first piece ([#593](https://github.com/davidmat/inkandwit/issues/593)) | Notifications and the number on the app's icon | Built, waits for Apple's key |
| 5, second piece ([#594](https://github.com/davidmat/inkandwit/issues/594)) | A browser in the app for pages that could not be read | Built |
| 5, third piece ([#595](https://github.com/davidmat/inkandwit/issues/595)) | TestFlight from GitHub Actions | Built; the first version went up on 30 December 2026, and the walk below is still to do |
| 5, the rest | The owner's walk through the app, then the Mac | Planned |

What is planned is in the epic, which each part's own issue details.

The tab bar has Reading, Reference, Feeds, the Librarian and Search. Reading has a switch on top for its four views: Unread, with Up next above its list, Read, Archive and All (decision 1125). As in Mail, a swipe to the right marks an item as read, or as unread where it is read; in the Archive and in Reference it moves it to Reading. A swipe to the left archives it. **Select** picks several, to mark, archive, move or delete them together, with one Undo; and a long press, also on a card of Up next, shows what the item says (its summary, once the phone has it, decision 1139) over every move, sharing and Delete. What was done is said at the bottom with Undo for six seconds ([below](#undo)). The sign at the top right opens **List options**: Select, newest or oldest first, and one kind of thing alone, which each view keeps for itself until the app is closed (decision 1442). An empty view says what lands there and leads to Add, and pulling a list down without a connection says so. While the library holds nothing at all, Reading says how to fill it (decision 1362). Search finds items, highlights, notes and pages of the Encyclopedia, with the words that were looked for in bold, and opens a highlight where it is in its text. An item that is found has the same menu as in a list (decision 1320). Scopes under the field hold a search to items, highlights or pages, and **Filter** to notes, a type, a Topic or a Collection, which then stands in the field as a token (decision 1441). **Add** takes one link or many, pasted or typed: it says of each what it is and where it goes, with a choice of shelf, offers to subscribe to one that is a feed, and takes several files at once (decision 1440).

Feeds lists the entries newest first: Unread, All or Saved, each with its source's icon (`SourceIcon.swift`) and, while it is unread, a pink dot in the margin, as a list of mail has it. The name above the list opens the sources: all of them, a folder or one source, each with what is unread in it. The list of one source says each entry's author in place of the source, and pulling it down has the source read at once. A swipe to the right marks an entry read or unread, a swipe to the left saves it, a long press also leads to the list of its source alone, and the check mark marks all that is listed as read, which it asks first. A field above the list looks through titles and sources on the phone, and a long press marks everything older or newer than an entry as read, with Undo (decision 1443). An entry that was read keeps its place in Unread until the list is pulled down, so nothing moves under a finger. An entry opens in the reader with the version its source says (decision 432), and More switches between what the feed sent and the full page; what a feed attaches plays above the text. An entry cannot be highlighted before it is saved (decision 441).

The sign beside a source opens its settings (decision 1340): its name, its folder, what of it opens first, when it was last checked, **Check now** and **Unsubscribe**. **Subscribe** takes an address and shows what it leads to; it stays open while there is more to choose, makes a feed of a page that has none (decision 1012), and follows a site that is away all the same. **Add a list from another reader** takes an OPML file and says what came of each source in it. Taking your own list out as a file stays in the web app.

The Librarian's tab has a switch on top for its three places, and shows the number of new cards (decision 1110):

- **Bulletin** is the board of cards. Each says what it is about, and has its own actions, Dismiss and Discuss. One that is done folds to two lines and how it ended (decision 1351). A recall card hides its answer until it is asked for. A card is new until it was on the screen for a moment (decision 823). Under the board are the cards that left it, and **What the Librarian changed**: the activity log by day, with the reason of each change, a filter by place and by who made it, and Undo as a swipe or in the menu of a long press. Three or more alike on a day fold into one line, as on the web (decision 824). A card that speaks of a change opens the log at that change, and a Topic that has no page yet opens Search with its name (decision 1450).
- **Chat** is the one conversation. A message stands in it at once, paler until the API has it, and its words return to the field when it could not be sent; an answer that failed has **Ask again** (decision 1350). An answer appears as it is written, and its sources are listed under it, one line for each item or page, with a sign for its kind: the first three of more than four, and an item opens at the passage when the answer rests on one. An empty conversation offers three questions to begin with. **Save as a page** makes a page of an answer that has sources: it stands under the newest, and in the menu on the first line of each, beside Copy (decision 1134). A message half typed is there when the app is opened again.
- **Encyclopedia** finds a page by its name and by its kind, offers to ask the Librarian when no page has the name, and lists what changed last and the Topics. A page is read in the same view as an article, with a number after each sentence for its source: pressing the number says what the sentence rests on and opens the item at that place. Selecting words offers **Comment**. A page that was merged into another leads to it. Details holds the page's item, the related pages, the member's notes and the sources by their item. A page with three headings or more has **Contents** in the bar at the bottom, which scrolls to the heading chosen, and **Revisions** in Details lists what was done to the page, when and why (decision 1451). A page that is on the screen is reported with `POST /pages/{id}/opened`, one read ahead is not, and one read without a connection is not counted.

The reader draws the text with `packages/reader`, as the web app does, and opens where the member stopped on any device. Selecting words offers **Highlight** and **Add note** in the system's own menu; pressing a highlight opens its note, the way to share it and the way to remove it. Words alone are removed at once, with Undo; a note or a capture is asked about first (decision 1333). **Find in the text**, in More, opens the system's own bar for finding words (decision 1136). Details shows the summary, the key points, why it matters, the Topics and tags, every highlight (a swipe to the left removes one, a long press has the rest), what the Librarian connected the item to, where it is from, and the two switches **Not for publication** and **Do not process**, each with what it does (decision 1430). A Topic opens its page of the Encyclopedia, and Search for that Topic while it has none. A link opens the other item, at the passage where it is about one, or the other page; a swipe to the left dismisses it, with Undo (decision 1431).

**Report a problem…**, in More and on an item that could not be read, shares that one page with the admin for thirty days, after saying what is shared, with a note if the member writes one (decision 1432). While it is shared, Details says until when and whether the admin opened it, and **Stop sharing** is there and in More.

While the member reads on, the bar at the bottom steps aside; scrolling up brings it back. The end of a text names the next one of the list, which a press opens. Pressing and holding a link offers to open, save, copy or share it (decision 1330). A post on X has its author over it instead of a title (decision 1332).

What is no article is played and drawn in the app too (decisions 1112 and 1113):

- **A video or a recording** has its player above its transcript and opens where it was left on any device. A line of the transcript plays from there. A recording has back 15 seconds, on 30 and its speed, and goes on with the phone locked, with the system's own controls. It also goes on when its page is left, in a bar over the tab bar that pauses it, leads back to it and ends it (decision 1331, from iOS 26.1), and the transcript marks the line that is said. A video of YouTube within a text, or in an entry, plays in the same place above the text, with a way to close it; other videos and recordings of a text play where they stand. What starts pauses what was playing. A video file goes on in Picture in Picture when the app is left while it plays, the panel of a recording has the system's AirPlay button, and the Lock Screen shows the first picture of the text (decision 1434).
- **Listen**, in More, reads any other text aloud with the phone's own voice for its language, from the paragraph at the top of the screen (decision 1433). It has a paragraph back and on, and its speed; it goes on with the phone locked and after its page is left, as a recording does, and marks the paragraph it reads (not on the pages of a PDF). Its place is the place of reading, so the text opens where the voice stopped. Code, a table and a formula are passed with one word, and a figure is read by its caption and description. When the phone has no voice for the language, the app says so.
- **Keep on this iPhone**, in a recording's row menu and in More, downloads it to be heard without a connection, and **Remove from this iPhone** lets it go (decision 1435). Its row shows how far it is. The download goes on when the app is left, can be stopped, and waits while Low Data Mode is on. Recordings take 2 GB at most, and none is deleted to make room.
- **A PDF** shows its original pages, with the words over them to select and the highlights where the web app has them. It opens on the page it was left at, and the bar says which page is on the screen. More switches between the pages and the text alone; a PDF whose pages cannot be drawn shows its text and says so.
- **A picture** of an article, an entry or a page of the Encyclopedia opens over the whole screen when it is pressed: pinch or press twice to enlarge it, swipe down to close it, and share it. The app asks the picture's site for it once more, without cookies and without saying where it stands (decision 1136).
- **A capture** is a picture of an item's text (press it, then **Capture**), a part of a PDF's page (the crop button, then a drag over the page) or the moment on screen of a video. Each takes a note, stands in Details with its picture and what a model says it shows, and leads back to where it is from. A moment of a YouTube video has no picture, as on the web (decision 421).

A page that could not be read says why, with **Try again** and **Open the page** (decision 1117). That opens it in a browser inside the app, where the member can sign in or pass a check, and **Keep this page** sends it as it then stands there; the item is read from it. On another site than the item's it asks first. The page is the member's own copy and is never shared work. What the sites keep about their visitor stays on the phone until the member signs out or their session ends.

An item that has no player here, and a PDF whose pages cannot be drawn, still offer the place they came from.

The account sheet, behind the button at the top left of every tab, opens with the membership card (decision 1127). It is the web app's holographic card drawn natively (`InkAndWit/More/HoloCard.swift`): it tilts and its foil moves as the phone is turned, it drifts slowly when the phone lies still, and a press turns it over. The way the phone is held counts as face on, and is learned again within seconds. With Reduce Motion it is flat and still. Under it the sheet holds what the tab bar has no place for (decision 1114) and the member's settings (decision 1361), and signs out, which it asks first:

- **Collections** lists them, makes one, and opens one. A long press in the list, or More on its page, renames it, keeps it from publication or removes it. An item in it has its usual menu, and a swipe to the left takes it out. An item is put in its Collections from the reader's More or a long press in a list, with those the Librarian suggests first.
- **Writing desk** has the Publicist's pitches, each with its claims and what they rest on, **Write a starter draft** and **Not interested**, and the member's drafts. A draft saves itself while it is written; a source's mark shows as its number, as on the web (decision 838), and Copy and Share leave the marks out. A swipe to the left on a draft deletes it for good, after a question (decision 1321). **Mark published** records a link and posts nothing.
- **Deleted** has what can still come back, with Restore on each row (an arrow back, or a swipe to the right) and, after a question, Delete permanently: a swipe to the left, a long press, or Empty for all of it.
- **Settings** has a row for the Librarian, the Publicist, what the Librarian knows about the member, notifications and AI. A settings screen sends only what was changed, when Save is pressed. The interest profile opens in the web app.
- **On this iPhone**, among the settings, says how much is kept to read without a connection (texts, entries of Feeds, pages of the Encyclopedia, PDFs), and what is read ahead. **Remove kept files** lets go of all that the API can give again: the library, highlights, notes and changes that wait to be sent stay (decision 1453, `Kept/Room.swift`). The recordings the member kept stay too: they are listed there by name with their size, and a swipe removes one (decision 1435).
- **Membership** leads to **Invitations** (how many are left, one to send, and a swipe to withdraw one nobody used, decision 1452) and **The Librarian’s runs**, both with the web app's words; to everything about the account itself, in the web app (its address, ways to sign in, export, connections, deleting it); and to the privacy policy, the terms and support. They open in the browser. A row that leads out of the app ends in an arrow.

### Where it opens

After iOS ended the app, which it does when it needs the room, the app opens where it was left (decision 1400): on the same tab, with the text, page or Collection that was open, at its place. A text that was stepped to from another is the one that comes back. What left the library meanwhile gives way to its list, also when the phone hears of it only after it opened. Sheets, the words of a search and what was playing do not come back, and a notification, a link, a shortcut or Spotlight leads where it says instead. An app that ended by a fault opens at its start. It is `InkAndWit/Standing.swift`, which also holds what is open on each tab: a link inside a tab carries a `LibraryPlace`, since a plain id would lead nowhere.

### Undo

The notice with Undo goes after six seconds. With VoiceOver or Switch Control on it stays until it is used, dismissed or replaced by another (decision 1402). The last change that can be undone is also given to the system, so shaking the phone and the swipe with three fingers offer "Undo Delete", also once the notice is gone. The system tells no app that Voice Control is on, so there the notice goes as usual, and the shake is the way.

The notice stands right above whatever bar is there. Each screen says how much its bars take (`reportsBars` in `Parts.swift`): a new screen with a bar of its own at the bottom needs that modifier on the part the bar covers.

### Links to the library

On a phone with the app, a link to the web app opens in the app when it has a screen for it (decision 1403):

| Address | Opens |
|---|---|
| `/items/<id>`, also with `#highlight-<id>` | The item, at the highlight |
| `/encyclopedia/<id>` | The page |
| `/collections/<id>` | The Collection |
| `/bulletin`, `/chat` | That place of the Librarian's |

Every other address opens in the browser, and so does a link the app itself opens on purpose, as **Open on the web**. What is not in the member's library says so, and nothing of it. Pressed while signed out, a link asks for the sign-in first and opens after it.

An item or a page that is open is offered to the member's other devices (Handoff): on a Mac without the app it opens in the browser, and what is open in Safari there is offered to the phone. Only its title and address go from one device to the other, between devices of the same Apple account.

iOS learns the addresses from a file of the web app, `/.well-known/apple-app-site-association`, which the deploy writes with the owner's team (`apps/web/app-links.ts`). The list there and the one in `InkAndWit/Links.swift` are held to each other by a test. The App ID needs the capability Associated Domains ([Operations](operations.md#testflight)).

## Notifications

In the account sheet, **Notifications** turns them on for this iPhone (decision 1116). They follow the rules of the web app's: one a day at most, between 8:00 and 22:00 where the phone is, when the Librarian has put something new on the Bulletin. A notification says how many new cards there are and nothing of what they say, because Apple's service can read it. Pressing it opens the Bulletin. The app's icon carries the number of new cards while notifications are on: it is right whenever the app was open, and each notification brings it.

The phone asks for permission only when the member turns them on. It is then one of the devices under **This device** in the web app, where it can be removed too, and signing out removes it. The app's part is `InkAndWit/Notifications.swift`, the API's `apps/api/src/apple-push.ts`; how to set up Apple's key is in [Operations](operations.md#notifications-to-the-iphone-app).

## Signing in

The first page shows the membership card with room for a name, what the app is, and one button (decision 1360). After a sign-in that ended by itself it says so.

The app holds no way to sign in of its own (decision 1102). **Sign in** opens the web app's sign-in in the system's sign-in sheet, so a passkey, Google and an invitation work as they do on the web, and any later way will too.

1. The app makes a secret (`verifier`) and opens the API's `GET /app-sign-in` with its SHA-256 (`challenge`) and a random `state`.
2. The page asks for the web app's sign-in when nobody is signed in there. Then it shows who is signed in and one link, which the member presses.
3. The link is the app's own scheme (`inkandwit://signed-in`, or `inkandwit-staging://`) with a code that works once, within two minutes, and the `state`.
4. The app sends the code with its secret to `POST /app/sessions` and gets a session of its own.

A custom scheme can be claimed by any app on a phone, which is why the code alone opens nothing: only the app that made the secret can use it (PKCE, RFC 7636). The session is a bearer token that starts with `app.` and lasts 180 days. It is kept in the Keychain of that phone alone and reaches no backup. Membership lists it under **Extension and assistants** as "iPhone app", with **Disconnect**; the app signs itself out with `DELETE /app/sessions`, after it took the phone off the member's devices for notifications. Signed out without a connection, it keeps that session apart in the Keychain, opens nothing with it, and does both once there is a connection. Like the extension's session it can change nothing about the account. Unlike that one it can send the member's invitations (decision 1452).

The code is `apps/api/src/app-sign-in.ts` and `apps/apple/InkAndWit/AppModel.swift`.

### Permission for AI

After signing in the app asks one thing before it shows the library (decision 1126): whether parts of it may go to the companies whose models read it. It names each company and what it gets, the same ones as [the privacy records](privacy-records.md). Until the member presses **Allow** the app reads nothing, sends nothing and saves nothing from the share sheet. **Don't allow** signs the phone out. The account sheet shows the list again under **AI and your library**, where the permission is taken back, which signs the phone out too. The permission belongs to the phone and ends with the session. It is `Shared/Permission.swift`: a company added there, or one that gets more than before, raises `Permission.version`, and everybody is asked again.

Notifications are offered in the account sheet only while the API can send them.

## Saving from other apps

**Ink & Wit** is in the share sheet of any app that shares a link or a file (decision 1104). It saves at once, says where it went and closes itself. Its page is the system's: a sign, the words and a cross (decision 1138). For four seconds it also offers to move what was saved to the other shelf, to put it in a Collection and to add a note (decision 1444). It stays while one of these is being chosen; who presses nothing has nothing to do. With VoiceOver or Switch Control it waits five times as long.

- **From Safari** it saves the page as Safari shows it, so a page behind a sign-in is saved as the member sees it. `share/page.ts` runs in the page and hands it over; it uses what the Chrome extension uses (`@library/extractor/serialise`). A very large page is saved by its address.
- **From another app** it saves the link, and every link when several are shared or a text is nothing but links (20 at most). Of a text that says something it saves the first link alone. It says how many were saved.
- **PDFs and EPUBs** are uploaded, up to 95 MB each. Another file is refused in a sentence. Add in the app takes the same two from Files.
- **Without a connection** a link waits on the phone, with its page (by its address alone once 100 MB wait), and is saved when the app next opens or is next brought in step by itself (`Shared/Waiting.swift`). It is saved only for the member who shared it, and signing out deletes it, which the app asks about first. When a sign-in ends by itself, the link waits for the same member to sign in again and goes when another does. A file waits as a copy in the same place, up to 400 MB of files in all (decision 1444); one there is no room for is said not to be saved.
- **Signed out**, it says so and keeps nothing.

The app's main actions are offered outside it too (`InkAndWit/Ways.swift`, decision 1137): **Add a link**, **Search** and **Ask the Librarian** are in the menu of its icon, in Spotlight, Siri and the Shortcuts app, and can be put on the Action button; **Up next** and **The Bulletin** are in all but the icon's menu. From Siri or a shortcut, **Ask the Librarian** takes the question and opens Chat with it asked; without a connection it stands in the field with the reason, before what was half typed there (decision 1404). Shortcuts also has **Save a link**, which saves as the share sheet does, without opening the app. What each opens goes through `Doorbell`, as a pressed notification does; the icon's menu is named in `Config/Info.plist`.

The iPhone's own search finds an item by its title, author and site, its summary, its Topics and tags and the member's highlights, and a page of the Encyclopedia by its name and what it is about (`InkAndWit/PhoneSearch.swift`, decisions 1138 and 1413). A summary is there once the phone has it, as for reading without a connection. The names of the pages are read once a day. The index is the phone's, is brought in step when the app is left, and is emptied when the member signs out or their session ends. A found item opens in Reading, and a page in the Librarian's tab. The library itself notes what the search was not told of yet (the table `untold`, filled by triggers, and the facts `told`): only that is told, a hundred items at a time, and what there is no time for waits for the next time. A change to what is told of an item raises `telling`, which has all of it told again.

The share sheet is an app of its own to the system (`InkAndWitShare/`), so the two meet in a Keychain group, for the session, and in an App Group, for the links and files that wait (`Config/Share.entitlements`, and the app's own in `Config/InkAndWit.entitlements`).

## Without a connection

The app shows the library it keeps on the phone, always: it opens to it at once, with or without a connection, and brings it in step with the API when it opens, when a connection is back and after each change (decisions 1105 to 1107).

- **What is kept:** every item, highlight and note; every source and every entry still in Feeds, with what the feeds sent of the newest 100 unread ones and both versions of what was opened, 300 texts at most (an entry's page is never read ahead, decision 433); Up next as it was last read; the texts and details of the newest 100 items on Reading, read ahead, and of what was opened, 500 texts at most. Where the member asked the phone to spare data (Low Data Mode), nothing is read ahead. A PDF that was opened is kept with where its text is on its pages, 500 MB of them at most, and those opened longest ago make room. A recording is kept when the member asks for it (decision 1435). Pictures in a text are not kept, and a video or any other recording is played over a connection.
- **What can be done:** moving, Delete and its Undo, "Not for publication" and "Do not process", highlights, captures and notes, reading and playing on, marking entries as read or unread, and saving one. Each shows at once, waits in a queue on the phone and is sent in the order it was made. Dismissing a link and reporting a problem need a connection; what an item is connected to is shown as it was last read. A link or a file added in the app waits as a shared one does. A connection is needed for Subscribe, Unsubscribe and a source's settings.
- **The Librarian** answers only through the API. What was last read of it is kept, to read without a connection: the board and the cards that left it, the conversation, the log of changes, the Encyclopedia's index with the names of its pages, and the last 100 pages opened. An action on a card, taking a change back, a message, a comment and a note on a page need a connection; what was typed stays in its field when there is none.
- **The account sheet's places** are kept as they were last read too. A draft is written without a connection and waits as a note does; a new draft, a pitch, a Collection, a setting and deleting permanently need one. Restore waits.
- **Search** lists the last eight searches made on this phone while nothing is typed (decision 1135). It asks the API, and without a connection looks through titles, authors, sites, addresses, highlights and notes on the phone, and through the texts that are kept there with their summaries, which it says (decision 1411). A text is found by whole words or the beginning of one, and shows the passage it was found by.
- **When the same thing was changed elsewhere**, the last change made wins, not the last to arrive. A note written on a highlight that got one elsewhere meanwhile is added to it, so neither is lost. A draft that was changed elsewhere is left as it is: what was written on the phone becomes a draft of its own, and the app says so (decision 1115).
- **A change the API will not take** is said, with the member's own words when it was a note or a highlight, and holds up nothing behind it. One that only fails for now is tried again for a day.
- **Signing out** deletes all of it, and asks first when changes were not sent. When a session ends by itself, the library leaves the phone and only the unsent changes wait, for the same member; another member who signs in deletes them unseen.

The library is a file of the system's SQLite in the app's own folder, in no backup. `InkAndWit/Kept/` holds it: `Database.swift` is SQLite, `Edit.swift` a change and how it is sent, `Kept.swift` what is in the file, `Files.swift` the PDFs beside it, and `Library.swift` what every screen asks. A screen reads from `Library` and changes through `make`, never through the API itself. What waits is made once more on top of each page the API gives, so an answer never undoes on the screen what was not sent yet. A new version of the app reads the library again from the start, over the one that is there, because it may read more of an item than the version before; a change to the tables raises `schema`, with a step in `steps` that brings the earlier tables along; without one the library is dropped and read again, and only the queue stays.

**When its file is damaged or cannot be opened** (decision 1410, `Kept/Rescue.swift`). A damaged file is copied to another name and removed (Apple's SQLite reads nothing more of one that was moved while it was open), a new one is made, and what was nowhere else is read out of the damaged one into it, as far as it can be read: the changes that wait, the drafts, a message half typed and the last searches. Then the damaged one is deleted and the library is read again. The same happens when the damage shows while the app is open. The member is told only when a change may be lost. A file that cannot be opened (a full phone) is left alone: the app works on a library in memory, says so once, and tries the file again each time it is opened or a connection is back. What was done meanwhile and not sent then goes into it. Both are faults the app reports.

**The index of the texts** is `Kept/Texts.swift`, SQLite's own full text search (FTS5) in a file beside the library, `texts.sqlite`. It is an actor, so filling it costs the screen nothing. `Library.followTexts` compares it with the texts that are kept and puts right what differs, after each text that was read and at each opening, so nothing in it has to be right before, and one that is damaged is deleted and made again.

**In step by itself** (decisions 1371 to 1373). The app reads what changed when it comes back from the background and when a connection is back. What did not go well is tried again after 5, 15 and 60 seconds, and then every 5 minutes while the app is open (`Library.waits`). When the app is left, `AppModel.finish` sends what waits in the seconds iOS gives it.

**While the app is not open** (decision 1401) iOS gives it a moment now and then, as often as it sees the app used, and never more than about twice an hour. The app then sends what waits, saves the links that were shared offline, reads what changed and reads the newest texts ahead. In Low Data Mode or Low Power Mode it only sends what waits, and asks for nothing when nothing does. When iOS ends that moment early, the queue is as it was. What it has to say waits until the app is open. With Background App Refresh off in the phone's settings none of this happens, and the app is brought in step when it opens. The code is `InkAndWit/Errand.swift` and `AppModel.refreshUnseen`. To try it, pause the app in Xcode after it was left once, and give the debugger `e -l objc -- (void)[[BGTaskScheduler sharedScheduler] _simulateLaunchForTaskWithIdentifier:@"app.inkandwit.staging.refresh"]`; a simulator refuses it, so it takes a phone.

**What may cost time** is kept off the thread that draws: `API.answer` and `WrittenPage.of` run beside it. `Kept` itself is on it, so that a change shows at once. A statement there on a table with texts in it must not read past the text to find a column behind it: give it an index, as `texts_used`. What is asked each time a list is drawn has an index that holds all it asks for, as `entries_count` for the unread counts (decision 1412), and a test holds Feeds and leaving the app to a time on 20,000 items and 20,000 entries. A list reads its rows through `seen`, which decodes only what changed.

## Faults, and a version that is too old

**What went wrong is told** (decision 1390, `Shared/Faults.swift`), as the web app tells its errors. A fault is a kind, a place and the version, all names of the program's own: an answer the app could not read, by its route in the contract; a text that was not painted after ten seconds on the screen; a library opened in memory or begun anew; a change the API refused for good; a share that failed; and crashes and hangs, which iOS hands over the next time the app is opened (`InkAndWit/SystemFaults.swift`), with the offset in the app's own file. A fault is made only from the cases of `Fault.What`, which take no words, so a title or an address cannot be in one. Each is told once while the app runs. Up to twenty wait on the phone, for the share sheet too, and one phone sends at most twenty a day, once its member has signed in and given their permission.

To add a kind or a place, add its name to `APP_FAULTS` in `packages/schema/src/health.ts`, generate, and call `Faults.shared.note`. To find the line of a crash, take the symbols of that build from App Store Connect and ask `atos -o InkAndWit.app.dSYM/Contents/Resources/DWARF/InkAndWit -offset 0x…`.

**Each request says the version** in a header, `Ink-App: ios 1.0 (12)` (`Shared/AppVersion.swift`, decision 1391). An API that serves this version no longer answers 426 to everything but signing out. The app then shows **Update Ink & Wit** over everything, each time it is opened, with the way to the App Store, or to TestFlight for who has the app from there (`InkAndWit/UpdateScreen.swift`). **Read what is on this iPhone** closes it: the library on the phone can be read and changed as without a connection. Nothing that waits is dropped, a shared link waits too, nobody is signed out, and the first answer that is served again takes the page away and sends what waited.

### When a field may go

The API counts once a day how many members used each version (`apps/api/src/app-versions.ts`, decision 1392); the portal shows them under **iPhone app** and on **Statistics**. A field that `Models.swift` names may be taken out of an answer, or become empty, when no version counted in the last thirty days reads it:

1. Release a version of the app that does not read it. Note its version and build.
2. Wait until the portal counts no older one. If a few stay behind, an admin sets that version as the oldest served: the older apps then ask for an update and read nothing more.
3. Take the field out of the API.

**Before versions were told** in that list is an app from TestFlight that sends no header. It counts as older than every other, and the setting does not reach it, so wait until it is gone.

## How it is made

`apps/apple` is a package of the workspace and an Xcode project.

| Place | What it is |
|---|---|
| `Shared/` | What the app and its share sheet both use, and the Mac app will: the API, the session, the look, the words and `Generated/` |
| `Shared/Generated/` | The Swift models from the API's OpenAPI document and the colours from the design tokens. `pnpm --filter @library/apple generate` rewrites them, and a test fails when they are behind |
| `InkAndWit/` | The iPhone app's screens, in `Kept/` the library on the phone, in `Media/` the players and the pages of PDFs, in `Librarian/` the Librarian's three places, and in `More/` what the account sheet leads to |
| `InkAndWitShare/`, `share/` | The share sheet: its way in, and what Safari runs in a shared page |
| `reader/` | The page the reader's web view draws with, around `packages/reader` |
| `Config/` | Build settings: Debug is staging's app and Release production's, with their own names and ids, so both can be on one phone |
| `InkAndWitTests/`, `InkAndWitUITests/` | Tests of the code, and walks through the screens |

- **A new field or value in an API answer breaks no installed app** (decision 1103). A value of an enumeration the app does not know is kept as it came, and a field it does not know is ignored. A field that goes away, or that may now be empty, does break one: an app on a phone is updated days or weeks after a deploy, so the API keeps what `Shared/Generated/Models.swift` names until no counted version reads it ([When a field may go](#when-a-field-may-go)).
- **To read one more kind of answer**, add its schema's name to the list in `scripts/swift.ts` and generate.
- **The web view never holds the session.** Swift reads the text and hands it over, and gives it a book's pictures through a scheme of its own, for that one kind of path. The page's content policy allows no request to an API and no script but its own, and asks for a text's pictures over HTTPS only.
- **A PDF's pages** are drawn by the system (`Media/PDFPages.swift`), one picture each at the width of the screen, and handed to the reader's page as it asks for them. The words, the highlights and the drag of a region over them are the web app's own code (`packages/reader/src/pdf-view.ts`), so a rectangle is the same on both.
- **A file the library keeps** is played piece by piece through `Media/OwnFile.swift`, which adds the session to the request. The session goes to the item's own file at the API and to no other address.
- **YouTube's player** is made when the video is first played; until then its still picture stands there, so Google hears of nothing but that (decision 1043). It is in a page of its own (`Media/Tube.swift`) whose address is the app's identifier, because YouTube refuses to play for a page that does not say who it is, and the reader's page has no web address to say. It is at least 200 points high and nothing covers it, which YouTube's terms ask.
- **One web view is ready** before a text is opened (`ReaderPage.prepare`, decision 1370). A reader's `view` is made when it is first shown, so a screen touches `page.view` only once it is on the screen, never in its `init`: SwiftUI makes that value again each time the list behind it is drawn. A text is handed to the page once its view is in a window and has a size (`SelectableWebView.onShown`), because WebKit paints nothing before that; until it is painted, `ReaderText` says that it is loading.
- **What is done is felt** through the notice (decision 1374): `Notice.kind` is `.done` or `.failed`, and `NoticeBar` gives the haptic. A screen adds one of its own only where no notice is shown.
- **What a model wrote is shown as words** (decision 1111). A link in an answer, a comment or a page leads nowhere; what can be pressed is what the API names: an item, a page, a source.
- **Failures are the app's sentences** (decision 906), as on the web. A list says of a failed item only that it could not be read; the item says why (`whyFailed`), in the API's sentence (decision 1167). The number a site answered with becomes words on the phone (`pageWords`).
- **From one text to the next** (decision 1124, `Steps.swift`): pulled past its end a text gives way to the next one of the list it was opened from, and pulled down at its top to the one before, in the feed reader and in the Library. A flick back to the top stays in the text: the one before opens only when the finger slowed down before it let go (decision 1375). The name of the text that comes stands in the room the pull makes. The order is the list as it was when the first text was opened, so an item that is read meanwhile keeps its place in it. The way back leads to the list, and a reader's menu has the same two steps.
- **A text opens where it was left and stays there.** Pictures above that place are loaded at once and the page holds on to the line until the member touches it (`openAt` in `reader/reader.ts`), since a picture that comes late would push it down. The page says `drawn` once a text is painted, and until then `ReaderText` shows that it is on its way.
- **What is listened to** after its page was left is `AppModel.listening`; its bar is `Media/Listening.swift`. What plays keeps its place through the library, not through the page, which is gone, and what begins to play anywhere ends it. It is a `Sound`: a `Player`, or a `Spoken`, which says the paragraphs `reader/spoken.ts` makes of the text, always with the next one given to the system already so that it never falls silent between two. Both take the Lock Screen through `Media/LockScreen.swift`, and give back only what is their own. How fast each of the system's rates speaks was measured on a Mac, not on an iPhone.
- **Kept recordings** are `Media/Recordings.swift`, beside the PDFs in `Files`, which clears both when the member signs out. The downloads are the system's (`SystemDownloads.swift`): each carries the folder's own word, so one that arrives after signing out is nobody's and is deleted. The tests and the demo library use downloads that stand still.
- **The switch of a list or a place** (Reading's views, unread or all, the Librarian's places) stands right under the bar and stays there while the list scrolls, with a hard edge, so no row is read through it (`switchBar`, decision 1125). Nothing stands between the bar and the switch, so it is in one place on every tab: the Encyclopedia's field for finding a page is the first row of its list (decision 1128).
- **What the account sheet opens is groups of rows** (decision 1129), as in the system's settings: the names over them and the words under them in one quiet grey (`GroupName`, `Section(named:)`, `groupWords`). What can be done with a row is a press, a swipe and its menu, not buttons under it. Interests and what never to suggest are a row each, with a field under them for one more (`LineRows`).
- **A tab's bar** has its title large at the start (`.inlineLarge`), then what the list offers, the account and Add (decision 1128). While several items are picked the title is their number, in the middle. In Chat the bottom edge is hard too, so the conversation ends at its field.
- **What the app calls read** is an item on the shelf `done`, which is the name in the code and the API.
- **The project file lists no source files:** its folders are read from disk, so a new file needs no change there.
- Navigation, lists, menus, search and the tab bar are the system's, with the Riso inks, Bricolage Grotesque for titles and names and New York for what is read (decision 1131, [Design system](design-system.md)). Text follows the size set on the phone.
- Every part of a screen is Apple's own where Apple has one (decision 1121): `List` and `Form` with their rows, chevrons and section headers, `.searchable`, `Picker`, `GroupBox` for a card, `ProgressView`, `ContentUnavailableView` for what is empty or not loaded, and the system's button styles. A new screen begins from those, in the system's type; `Font.rowTitle` and `heading` (Bricolage) are for names and titles, `prose` and `quote` (Spectral) for the Librarian's words and for quotes. The app draws only what the system has no element for: the reader, the notice with Undo, Chat's bubbles and its field, the panel of a player, a quoted passage and the printed cards.
- **The page for reading** is set as the system sets one (decision 1122): the size of the phone's own text setting (`-apple-system-body` in `reader/reader.css`), which the text follows while it is open, with seven steps beside it and a choice of New York, San Francisco or Spectral, from the button in the bar (`ReadingLook.swift`). Its words and titles are in neutral ink; blue is a link and pink what the member marked. The bar says the title once it has scrolled away, and a link opens in the system's browser inside the app. A size in `reader.css` is counted in `rem` or in the text's `--size`, never in pixels, so that it grows with the rest.
- Pages are on paper, and what floats over them is the system's Liquid Glass (decision 1120). `Shared/Theme.swift` has the few pieces: `raisedRows` and `paperRow` for the paper under rows, `boxed` for a group box on it, `FilledButton` and `QuietButton` for the system's buttons in the inks, `prominentGlass` for the one filled button of a bar, `barSign` for the others, `floating` for a panel over a page, and `partSheet` for a sheet, which is glass under thin paper (`onPaper`) until it is pulled up to a whole page. A bar gets no background of its own.
- With Increase Contrast on, the quiet ink becomes the ink for reading, dividers are solid and fields have a line (`STRONG` in `scripts/swift.ts`).

## The icon

The app's icon is `apps/apple/InkAndWit/AppIcon.icon`, two layers that `scripts/icons.ts` writes (decision 1300): the ampersand in solid glass, and behind it one in pink frosted glass. iOS lights them and makes the dark, clear and tinted looks; the tinted and the clear ones come from the greys given for `tinted`.

To see what a change does, render it on a Mac with Icon Composer's own tool, for `Default`, `Dark`, `TintedLight`, `TintedDark`, `ClearLight` and `ClearDark`:

```sh
"/Applications/Xcode.app/Contents/Applications/Icon Composer.app/Contents/Executables/ictool" \
  apps/apple/InkAndWit/AppIcon.icon --export-image --output-file icon.png \
  --platform iOS --rendition Default --width 1024 --height 1024 --scale 1
```

The tool ignores a key it does not know without an error, so a setting that seems to do nothing may be misspelt. Pink glass over black turns plum, which is why the black is in front and solid.

## Building and testing

The workflow **iPhone app** builds the app and runs its tests in a simulator on GitHub's Mac runner, on every pull request that touches it (decision 1101). It signs nothing and publishes nothing; the workflow **TestFlight** does, by hand ([Operations](operations.md#testflight), decision 1118). A test that failed is run once more in an app started anew, because a hosted Mac now and then stops answering for a minute; what fails twice fails the check. A failure is written as an annotation on the pull request.

The tests and the pictures use the demo library, which is made from the web app's own screen fixtures (`scripts/demo.ts`) and is only in the staging build. To see the screens a change draws, add the label `pictures` to the pull request: the workflow commits them to `apps/apple/screenshots/`. That commit starts no checks by itself; the next push does.

Two of the tests look at the app as not everybody has it (`AccessTests`, decision 1133): one draws the main screens in large accessibility text (`large-…` in the pictures), and one has Apple's accessibility audit go over them, for contrast, pressable sizes, names and text that does not grow. What the audit says of the system's own controls and of what lies under a bar is passed over, each with its reason in the test; cut-off text is looked for in the pictures. A new row that sets things beside each other uses `Beside`, and limits its lines with `.lines`, so that large text keeps its room.

The same label draws the App Store's pictures, in `apps/apple/screenshots/store/`, in the two sizes Apple asks for (`medium`, 1206 by 2622 pixels, and `large`, 1320 by 2868), and the same screens on an iPad. They show a library of made-up works (`scripts/store-demo.ts`, `-demo YES -store YES`), because Apple asks for the rights to everything in a picture: never put a real title, person or publication there.

On a Mac with Xcode 26 or later:

- `pnpm --filter @library/apple build` makes the reader's page, the shared page's script and the demo library. Run it before opening `apps/apple/InkAndWit.xcodeproj`, and after changing `reader/`, `share/` or `packages/reader`.
- `pnpm --filter @library/apple test:ios` builds and tests the app in a simulator.
- The launch argument `-demo YES` opens the staging build on the demo library, without signing in; `-away YES` beside it answers Search as without a connection, `-old YES` shows an app that is too old, `-item p1` opens an item, `-place librarian` opens at a tab and `-librarian chat` at one of the Librarian's places.
- To run it on a phone, put the signing team in `apps/apple/Config/Local.xcconfig` (`DEVELOPMENT_TEAM = ...`), a file the repository ignores, and choose the phone in Xcode. A free Apple account is enough for one's own phone, for seven days at a time. TestFlight and notifications need the paid membership: with it, add `INK_ENTITLEMENTS = Config/Push.entitlements` to the same file to have notifications in a build from Xcode.

## The acceptance walk

What the owner does once on their own iPhone, with the app from TestFlight. Each line is one thing to see.

1. Sign in with a passkey. The Library is there, with Up next above it.
2. Turn on flight mode, close the app and open it again: the library is there, an article opens, and a highlight and a note can be made. Turn flight mode off: both are in the web app.
3. In flight mode, share a page from Safari to Ink & Wit; online again, open the app: the page is saved.
4. Read a long article to the middle, and open it in the web app: it opens there. While scrolling and selecting, look for where the web view starts: it should not be seen.
5. Swipe an item to the right to mark it as read, and undo it. Swipe one to the left to archive it. Press **Select** and archive two at once.
6. Play a recording, lock the phone, and use the controls on the lock screen. Leave its page: it goes on over the tab bar. Listen to an article with the phone locked, and go on with it later at the same paragraph. Keep a recording, and play it in Airplane Mode. Open a PDF and capture a part of a page.
7. In Feeds, read an entry, pull it up for the next one, save one and subscribe to a site.
8. On the Bulletin, act on a card. Ask something in Chat. Open a page of the Encyclopedia, press a source's number and comment on a passage.
9. Under the account button: put an item in a Collection, write in a draft on the Writing desk, restore something from Deleted and change a setting in Membership.
10. In Membership, Notifications: turn them on and send a test. Pressing it opens the Bulletin.
11. Open an item whose page could not be read, open the page, and keep it.
12. Last, with notifications on: turn on flight mode and sign out. Online again, open the app once: no notification comes for the account that left, also after the Librarian puts a new card on its Bulletin.
13. Before that, with the app closed for some hours and Background App Refresh on: share a link in flight mode, turn it off and leave the app closed. By the evening the link is in the web app.
14. Send yourself a link to an item and one to Membership, in Notes: the first opens in the app, the second in Safari. With an article open on the phone, a Mac signed in to the same Apple account offers it in the Dock.
15. Say "Ask Ink & Wit" to Siri, and ask something. Shake the phone after deleting an item.
