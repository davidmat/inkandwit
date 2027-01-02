# App Store

The iPhone app is to be published on the App Store ([#656](https://github.com/davidmat/inkandwit/issues/656)). It is not there yet: it is in TestFlight, for the owner's own testers. This page holds what the store asks for, so that the listing is pasted in and stays in step with the app. Apple's rules are its [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/), read on 31/12/2026.

## What is left

| What | Rule | State |
|---|---|---|
| The app names the AI companies that receive what a member reads, and asks for a yes before anything is sent | 5.1.2(i) | Built (decision 1126) |
| The privacy policy, the terms and support are one press away in the app | 5.1.1(i), 1.5 | Built: on the sign-in page and in Membership, with the [support page](https://inkandwit.app/support) |
| Deleting the account is easy to find in the app and leads straight to where it is done | 5.1.1(v) | Built: the account sheet, Membership, Delete your account |
| Notifications work, or are not shown | 2.1 | Built: they are not shown until the environment can send them; the key is the owner's to make ([Operations](operations.md#notifications-to-the-iphone-app)) |
| Version 1.0, looked at on an iPad too | 2.1 | Built |
| A user name and a password with which a reviewer gets in | 2.1(a) | Built ([#659](https://github.com/davidmat/inkandwit/issues/659)). The owner opens it just before sending a version in ([The way in for the reviewer](#the-way-in-for-the-reviewer)) |
| Anybody can make an account, within limits | | Built ([#685](https://github.com/davidmat/inkandwit/issues/685), decision 1254). The owner opens it in the portal, under Sign-up, before the app is sent in: the listing says that one can |
| A public name and an address to write to | 1.5 | The owner's ([Privacy records](privacy-records.md#to-be-confirmed)) |
| The walk through the app on a phone | 2.1(a) | The owner's ([The acceptance walk](apple-app.md#the-acceptance-walk)) |
| The answer on being a trader in the European Union | | The owner's, in App Store Connect under Business. Selling anything makes a yes likely, and Apple then shows an address, a phone number and an e-mail address beside the app |

## Sending a version in

1. Run the workflow [TestFlight](operations.md#testflight) from `main` for production's app, and try that version on a phone.
2. In [App Store Connect](https://appstoreconnect.apple.com/apps/6854380433/distribution), on the version's page, choose that same build (decision 1251), and check the listing against this page.
3. Set **Version Release** to manual, so that an approved version waits for the owner.
4. Open [sign-up](accounts.md#sign-up) in the portal, if it is closed. Open the way in for the reviewer, if it is not open, and put the user name and the password under **App Review Information**.
5. The owner presses **Add for Review** and then **Submit**. No workflow and no Claude session does.

## The way in for the reviewer

Apple asks for a user name and a password that work whenever it looks at the app, and members have neither. So the [admin portal](admin-portal.md) has a page **App review** (decision 1252):

1. Press **Open it**. That makes one demo account, "App Review", with five pages of this docs site in it, and shows its user name and its password, once.
2. Copy both into App Store Connect, under **App Review Information**.
3. Open the app's sign-in card, press **Sign in with a password**, and fill the library a little more: highlight something, follow a feed, ask the Librarian a question. A reviewer should find something in every place.

It stays open while the app is in the store, because Apple looks at every new version. A reviewer who tries deleting the account closes it; open it again before the next version. **Make a new password** ends the old one and its sessions. **Close it and remove the demo account** takes the line off the sign-in card and deletes the account as any removed one.

It is an ordinary member under the ceiling on members, with the same limits, never an admin and never somebody's library.

## Listing

The words follow the positioning of 02/01/2027 ([brand.md](brand.md#positioning), decision 1961): the kind of app first, in the words it is searched by, then what no other has. They are true of the build attached to version 1.0, so they name no iPad and no widget.

**Name** (30 characters at most): the owner's choice, which is open. App Store Connect holds "Ink & Wit - Sapere Aude". The recommendation is:

> Ink & Wit: Read Later Library

A name in a list of results is read before anything else, and its neighbours say there what they are ("GoodLinks: Read Later", "Matter: Reading App", "NetNewsWire: RSS Reader", as read in the store on 02/01/2027). The motto says nothing to who does not know the app yet.

**Subtitle** (30 characters at most):

> An encyclopedia of your own

With a name that says no kind of app, the subtitle has to: "Read later, feeds, highlights".

**Category:** Productivity; second, News.

**Promotional text** (170 at most):

> A library for what you mean to read and an encyclopedia of what you have read: articles, videos, PDFs and feeds, with a source for every sentence.

**Description:**

> Ink & Wit is a library for what you mean to read, and an encyclopedia of what you have read: articles, videos, podcasts, PDFs, books and feeds.
>
> SAVE TO READ LATER
> Share a page from Safari or a link from any app. It is there when you want to read it, also without a connection.
>
> READ IN PEACE
> A quiet page in the type and size you like, without ads. Go from one article to the next with a pull. Highlight a passage, write a note, capture a picture or a part of a PDF.
>
> FOLLOW YOUR SOURCES
> Feeds is an RSS reader for your sites and podcasts, newest first. Keep what is worth keeping.
>
> AN ENCYCLOPEDIA OF WHAT YOU READ
> The Librarian writes up what you read in pages of your own, built first from your highlights and notes. Every sentence names its source. Ask it about anything in your library, and it answers from what you saved.
>
> YOU STAY IN CHARGE
> Everything the Librarian does is listed with its reason and can be undone. Your highlights and notes count for more than anything it writes.
>
> YOURS ALONE
> Your library is private: no other member sees it. There are no ads and no tracking, and you can take everything with you or delete it at any time.
>
> Ink & Wit is run by one person in (the owner's country). You need an account to use the app, and make one with your e-mail address. The Librarian is run by AI models and can be wrong, so read the source before you rely on it. For adults, 18 and older.

The description names no price, not even that there is none: the store shows the price, version 1 names none (decision 1253), and 2.3.7 asks that metadata is not packed with pricing information. The subtitle makes no claim that cannot be checked and names no other app, which 2.3.7 asks of it too. The owner's country stands in App Store Connect as the terms name it, and is not written in this repository (decision 967).

**Keywords** (100 bytes at most), without the words of the name and the subtitle, which the store reads already:

> rss,feeds,reader,highlights,articles,pdf,epub,podcast,offline,bookmarks,notes,wiki,save,sources

With the name "Ink & Wit - Sapere Aude" and the subtitle "Read later, feeds, highlights": `rss,reader,articles,pdf,epub,podcast,offline,bookmarks,notes,wiki,encyclopedia,library,save,sources`.

**Support URL:** `https://inkandwit.app/support`

**Marketing URL:** `https://inkandwit.app/`

**Privacy policy URL:** `https://inkandwit.app/privacy`

**Copyright:** the year and the owner's public name.

**Price:** free, with no in-app purchase (decision 1253). Anything digital sold in the app later goes through Apple's in-app purchase (3.1.1).

**Screenshots:** at least one at 1206 by 2622 pixels, which Apple requires, and the same at 1320 by 2868; and for the iPad, which Apple requires because the app runs on it, at 2064 by 2752. Ten at most of each, without transparency. They show the app in use (2.3.3), on content nobody else owns (2.3.9). In this order: Reading, an article with a highlight, Feeds, the Bulletin, a page of the Encyclopedia, the membership card; on the iPad the first two are one, since the list stands beside the article. They are in `apps/apple/screenshots/store/`, in `medium`, `large` and `ipad`, drawn on made-up works by the workflow "iPhone app" ([The iPhone app](apple-app.md)). The workflow **App Store pictures**, run by hand from `main`, puts the two iPhone sizes on the page of the version being prepared, in place of what was there, and submits nothing (decision 1255): run it again after they were drawn anew. Before a version for the iPad is submitted, it has to learn that size too ([#1236](https://github.com/davidmat/inkandwit/issues/1236)).

## App privacy

Nothing is used for tracking. Everything below is linked to the member. The answers follow the [privacy policy](https://inkandwit.app/privacy); a change to one is a change to the other, and to the app's `PrivacyInfo.xcprivacy`, which names the same.

| Data type | What it is here | Purpose |
|---|---|---|
| Name | The account's name | App Functionality |
| Email Address | The account's address | App Functionality |
| User ID | The account's number | App Functionality |
| Device ID | The address Apple gives a phone for notifications, once they are on | App Functionality |
| Other User Content | What is saved, highlighted and written, and what is asked in Chat | App Functionality, Product Personalization |
| Product Interaction | Where the member stopped, what was opened, read and turned down | App Functionality, Product Personalization, Analytics |
| Crash Data | That the app crashed, in which version and where in its own code | App Functionality |
| Performance Data | The same of a moment the app hung | App Functionality |
| Other Diagnostic Data | The log of requests, for up to seven days; which version of the app was used on a day; and what went wrong in the app, in the program's own names | App Functionality |

Analytics is the owner's totals of how many members come back each week and what they reach ([Admin portal](admin-portal.md)). Other User Content has no such purpose, because those totals count that something was saved, highlighted or asked and never read what: a figure that reads the content itself needs Analytics in that row too.

Not collected, and why: **Browsing History**, because the app sees no page but those the member saves or opens in it, and those are answered under Other User Content and Product Interaction. **Search History**, because no search is kept. **Sensitive Info**, because nobody is asked for it.

## Age rating

The terms ask for 18 or older, so under **Additional Information** choose **Override to Higher Age Rating** and 18+; Apple asks for that when an app's terms are stricter than its own outcome. In the questions: Unrestricted Web Access is yes, because a saved page can be opened in a browser in the app and leads on from there. User-Generated Content, Social Media, and Messaging and Chat are no: no member sees or reaches another, and Chat is with the Librarian. Advertising is no. The rest is none: the app brings no such content of its own.

## Review notes

The user name and the password go in their own fields, never on this page. The text for **Notes**:

> Ink & Wit is a personal reading library. Anybody can make an account with an e-mail address: press "Create an account" on the first page. Members sign in with a passkey. The user name and password above open a demo account with a filled library: press Sign in, then "Sign in with a password".
>
> What to try: open an article in Reading and select words to highlight them; share a page from Safari to Ink & Wit; read an entry in Feeds; open the Librarian for the Bulletin, Chat and the Encyclopedia.
>
> AI: before anything is sent, the app names the companies that process a member's content and asks for permission. It can be taken back in the account sheet, under AI and your library.
>
> Content: a member saves pages for their own reading, as with a read-later app. A library is private, and no member can see or reach another. YouTube videos play in YouTube's own player and are not downloaded. Posts from X are read through its official API.
>
> Account deletion: the person sign at the top, Membership, Delete your account.
>
> The app is free and sells nothing.
