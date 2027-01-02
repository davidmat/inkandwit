# Accounts, invites and passkeys

A guide for the admin, with what a member can do about their own account. An account is made from an invitation, or, while the admin has it open, by [sign-up](#sign-up) with an e-mail address (decision 1254, which replaces the rule of decision 241 that accounts are invite-only). A person can also [ask for an invitation](#requests-for-an-invitation) on the landing page. Each environment, staging and production, has its own accounts.

## Sign-up

While it is open, the sign-in card has **Create an account**, in the web app and so in the iPhone app, whose sign-in is the same card; the app has the button on its own first page too (decision 1365). It is gone while there is no room for another account or message. A person types an e-mail address and is sent a link that works once, for an hour. It opens the page an invitation opens: a name, and a passkey or Google. The address is confirmed by then, because only its mailbox held the link. While it is closed the card says instead that Ink & Wit is by invitation, with the way to the landing page, where one is asked for. The terms and the privacy policy are linked from the card either way (decision 1651).

It is closed until the admin opens it, in the [admin portal](admin-portal.md) under **Sign-up**. The owner pays for what these accounts use, so four settings hold them:

| Setting | Unless changed | What it does |
|---|---|---|
| Anybody can make an account | Off | Off, the card does not offer it, and the page the landing page leads to says so before anything is typed and points to the request slip. Accounts that were made stay |
| Accounts made this way, at most | 50 | Counts accounts, those being removed included, so that nobody gets a fresh allowance by deleting an account, and links that can still be used. It is apart from the [ceiling on members](#limits), so strangers never take the place of somebody who is invited |
| Messages with a link in 24 hours, at most | 20 | Every message counts, whatever became of it. One address gets one an hour and three in 24 hours, whoever asks; a newer link never ends an older one. One connection can ask for five in 24 hours, so that a script with made-up addresses cannot use up the day for everybody |
| Monthly allowance | 1 euro | What the account starts with under [Fair use](#fair-use), where the admin can change it for one account. The ceiling for everyone holds these accounts too |

Such an account starts with no invitations to give; the admin can give it some under Members. Otherwise it is an account like any other.

The page says the same for every address. One that has an account is sent a message that says so, without a link. When the accounts or the day's messages are used up, everybody is told to try again tomorrow or to ask for an invitation. A link nobody used is deleted after a day, with its address.

## Invite someone

In the [admin portal](admin-portal.md), under Invites, type the person's e-mail address and choose **Send invite**. The invitation is e-mailed to that address and stays open for 14 days. Its link is in that message and nowhere else: the portal never shows it, and only its fingerprint is stored. The note beside the address is for you; it is not sent. The admin can invite as many people as the ceiling allows (see [Limits](#limits)).

The list under the form shows every invite: who it is for, who sent it, and whether it is open, used (and by whom), expired or withdrawn. **Withdraw** closes one that is still open, the admin's own or a member's.

If the mail service does not take the message, the invite is still made and the portal shows its link once, with the words "The message could not be sent". Copy it and pass it on yourself. The new member's address then counts as not confirmed, since the link did not travel through it, and Membership asks them to confirm it.

The person opens the link, types their name and creates a passkey, or continues with Google where that is on ([Getting started](getting-started.md), [Sign in with Google](#sign-in-with-google)). Their account has the invite's address, already confirmed, because only that mailbox held the link.

## A member's invitations

Every member has a few invitations to give, as early Gmail did (decision 808). In the web app and the iPhone app, under Membership, **Invitations** says how many are left and takes an e-mail address. The invitation is e-mailed and works like the admin's: once, for 14 days. It says which member it is from, by the name they go by, in quotation marks after the app's own words; a name that does not look like one (it is long, or has a link or punctuation in it) is left out, and the message then says it is from a member. A member never sees the link.

The list there shows what the member sent and what became of it. **Withdraw** closes an open invitation. One that is withdrawn or expires comes back to the member's supply; one that was used is spent.

A new member starts with 3. The admin sets how many each member has left in the portal, under Members, in the column "Invitations": choose the number there ("3 left"), type another and choose **Set**. Setting it to 0 stops a member inviting.

An invitation is refused, and uses nothing up, when the member already has an open invitation to that address, when the ceiling is reached, or when the mail service does not take the message. A member's invitations are at most 10 messages in any 24 hours, counting those withdrawn since: the supply says how many people a member brings in, and this says how often the app writes to an address on a member's word. It is sent only from the web app's own session: the extension's session and a connected assistant cannot invite.

Inviting tells a member nothing about who else is a member. An address that already has an account is answered exactly like any other: the invitation is listed as open and counts against the supply until it is withdrawn or expires. What that address receives is not a link but a notice that the member invited it and that its account already exists. Two members can invite the same person; each gets a link, and once one of them has made the account the other opens nothing. (The admin, who sees every member's address in the portal anyway, is told when an address is already known.)

An invitation opens nothing while the account that sent it is paused or being removed. It works again when that account is open again. When the account is deleted, every invitation it sent that was never used is deleted with it, with the address it was for; an invitation that was used stays with the account it made, without its sender.

## Requests for an invitation

The landing page has a request slip, under "No room just now? Ask for an invitation." (decision 810). A person leaves an e-mail address and, if they like, a line about themselves of at most 200 characters. The page runs no script: the slip is a plain form that the browser posts to the API, which sends the browser on to a page of the landing site that says what happened.

Nothing is sent to the address at that point. The request waits in the [admin portal](admin-portal.md), under **Requests**, oldest first, with the address, the line, when it was asked and the day it will be deleted. The Overview says how many wait.

- **Approve** makes an invite for the address and e-mails it, exactly as **Send invite** does: 14 days, once, from no member's supply. The request is then gone and the invite is under Invites. If the mail service does not take the message, the portal shows the link once to pass on by hand.
- **Decline** deletes the request. Nothing is sent, and the person may ask again later.
- A request nobody answers is deleted after 90 days, by the background job **Account removals**.

A request for an address that already has an account or an open invite is marked "Already a member" or "Has an open invite" and can only be declined. The ceiling on members applies to an approval as to any invite.

What the person is told does not depend on their address. An address that is a member's, was invited or already waits gets the same "Your request is in" as any other, so the slip tells nobody who is a member or who asked. One address waits once.

The slip is open to anyone, so it is held in four ways:

- Only the landing page of the same environment may post it: the API refuses another origin.
- One connection may send 3 requests a minute ([Limits on calls](#limits-on-calls)); a fourth is sent back to try again.
- The form has a field no person sees. A program that fills every field fills it too, and is told its request was taken while nothing is kept.
- At most 100 requests wait at once. Past that the slip says requests are closed, to everyone alike, until the admin answers some.

**Close the form**, under Requests, stops the slip taking requests and says so on the page it leads to; the requests that wait stay. **Open the form** takes requests again.

Only the address, the line and the time are kept: not where a request came from. The audit log records an approval, a decline and each opening or closing by id, without the address or the line.

## A new member's first screen

The page an invitation opens names the [terms of use](https://inkandwit.app/terms) and the [privacy policy](https://inkandwit.app/privacy) under its buttons: making the account means agreeing to the terms, and being 18 or older (decision 968). Both stay linked under **Account** in Membership.

The new library is empty, and Reading, the section the app opens on, says so with a welcome in place of the empty shelf's line (decision 848): what comes of filling it, which is the Encyclopedia (decision 1960), then three ways to fill it, each with the one thing to press, and a line for who comes from another app.

| Way | What it offers |
|---|---|
| Add a link or a file | **Add**, which opens the Add dialog |
| Save from Chrome | **Get the extension**, the extension's page in the Chrome Web Store, where the environment has one (production, once the item's id is set). Elsewhere **How to install the extension**, the guide |
| Connect an assistant | The connector's address with **Copy**, and **How to connect an assistant**, the guide |

On a phone, or a tablet without a mouse, nothing is offered that the device cannot do (decision 911): the first way says to choose a file, since none is dropped there, and the second is **Share from another app**, with **How to share to Ink & Wit**, the guide to the share sheet, in place of the Chrome extension. The cards stand in one row from 1280 pixels of window, and one under another below that.

The welcome is gone once anything is saved, and it does not come back for a member who moves everything to Deleted: it returns only once the library holds nothing at all again. The last two ways stay in Membership, under **Extension and assistants**. Where each is found comes from the API (`GET /setup`, the same answer for every member), which reads the store item's id and the connector's host from its own configuration.

A second member's extension and connector reach only their own library: the isolation tests walk every route through a second member's extension session and every connector method as a second member, each holding the first one's ids (decision 760).

## Limits

Two numbers, set in the portal under Invites (decision 808):

- **Ceiling on members**, 25 unless changed. No invite is made, by the admin or by a member, once members and open invites together reach it. Accounts that are being removed do not count, nor do accounts made by [sign-up](#sign-up). An invite that was made is always honoured, so the ceiling is checked when an invite is made, not when it is used.
- **Invitations a new member starts with**, 3 unless changed. It applies to accounts made afterwards.

An invite nobody used is deleted 30 days after it expired or was withdrawn, with the address it was for, by the background job **Account removals** (decision 812). Until then it shows in the lists as expired or withdrawn. An invite that was used stays: it is how its member joined. A link back into an account ([Lost your passkey](#lost-your-passkey)) is deleted a day after it was made, used or not.

## Limits on calls

The API refuses a caller who asks too often, with status 429 and `Retry-After: 60` (decision 811):

| What | Limit | Counted by |
|---|---|---|
| Signing in, with a passkey or with Google, and confirming an e-mail address | 20 calls a minute | the caller's connection |
| Making an account from an invite | 10 calls a minute | the caller's connection |
| The request slip on the landing page | 3 a minute | the caller's connection |
| Going on to an assistant, the extension, the test bench or the portal with the app's session, and signing out | 60 calls a minute | the caller's connection |
| What costs money or work elsewhere: Search, Chat, a comment, a highlight, a note, a capture, a subscription, a transcript, a mail, a device for notifications (decision 1086) | 240 calls a minute, all together | the member |
| Opening the connector's sign-in address, to connect an assistant (decision 1495) | 30 a minute | the caller's connection |
| A connected assistant's calls | 240 a minute, all of a member's assistants together | the member |
| Asking for a link back into an account, or for one to sign up with, together | 5 calls a minute | the caller's connection |
| Saving: a link, a page from the extension, an upload, an entry, an accepted suggestion, by a member or by their connected assistant | 60 a minute | the member |
| Links Add checks before saving (whether each is a feed), and looks for a site's feeds in Subscribe, each of which counts as twelve (a look reads 24 addresses at most, most under ten) | 120 links a minute | the member |

The sign-in card first asks whether Google is offered, which is one call. A sign-in is then two more, with a passkey or with Google (the way there and the way back). Making an account is three calls (the page first asks what its link is for); made with Google it is two of those and a sign-in. So the first two limits allow fewer attempts than calls. The web app keeps a save that was refused and sends it again by itself, as it does for a save made offline; the extension shows the message. The counts are Cloudflare's (the Workers Rate Limiting binding): they are kept for a minute at the place the call arrived, they are approximate, and the address they are counted by is not stored by the app. They stop a caller who hammers a door. How much a member may use over a day and a month is a separate matter: [Fair use](#fair-use).

A link back into an account has a second limit, which no change of connection gets around: one account is sent one link in the hour a link works for, whoever asks (see [Lost your passkey](#lost-your-passkey)).

## Fair use

The owner pays for every model call, every post read from X and every file the library keeps. So what each member may use is set by the admin, in the portal under **Fair use**, and a member never sees an amount, a share or a setting (decisions 767, 840 to 842 and 870).

What the admin sets:

| Setting | Unless changed | What it does |
|---|---|---|
| A member's monthly allowance | 10 euros. Every member's account that existed when fair use arrived was set to it too, whatever its member had set before; an admin's own account kept its amount | What the member's model calls and X reads may cost in a calendar month (UTC). Set per member on the Fair use page, from 0 to 1000 euros |
| The ceiling for everyone | 150 euros a month | Once all members together have spent it, every account behaves as at 100% of its allowance until the month turns |
| Saves a day | 300 | The new items a member's saves make in a day (UTC), through every door: the app, the extension, an upload, an entry, an accepted suggestion, a connected assistant, and the articles a saved thread links to. A save counts when it is made: deleting the item afterwards gives none back. A save of something the member already keeps makes no item, so it is answered with that item on any day and never refused |
| X posts a day | 200 | Posts read from X for a member in a day (UTC). Each post counts once in a day, however often X returns it. Past the number, a save of an X link says that it is tried again within a day, and is (decision 1907). A read holds its posts before X is asked, so saves made at once cannot pass the number between them; one long thread can, by what it returns above its hold |
| What a member may keep in files | 10 GB | The files the library keeps for one member: saved copies of pages, uploads, recordings, captures, a book's pictures and those written into a page. One number for every member, from 0 to 10,000 GB. At it a new file finds no room ([below](#room-for-files)) |

What happens as a member's spend in the month grows:

| Spent | What waits | What goes on |
|---|---|---|
| Under 80% of the allowance | Nothing | Everything |
| From 80% | The Librarian's own initiatives: discovery, insights, upkeep of pages, links between highlights, pitches, and the transcripts of videos and recordings inside an article that nobody asked for | Summaries, page writing, Chat, answers to comments, drafts the member asks for |
| From 100% | Work on request too: Chat, page writing, answers to comments, drafts, search by meaning, the transcript of a video or a recording inside an article | The summary and the transcript of a new save. Search goes by keyword |
| From 200% | The summary and the transcript of a new save too, and X posts are read as pages | Saving, reading, highlights, notes, search by keyword, Feeds |

Saving, reading and search always go on. A summary or a transcript that waited is made once the month has turned, or as soon as the admin raises the allowance: the background job **Stalled pipeline stages** queues it. Nothing is lost and nothing counts as failed.

What a member sees: nothing, until work on request waits (from 100%, or at the ceiling). Then one line in Membership, under The Librarian, and as the answer to a question in Chat: "The Librarian is resting until 1 January. Saving, reading and search go on as always." A save past the day's number is refused with "The library has taken in as much as it does in one day. Save this again tomorrow." No screen and no answer of the API to a member shows what anything cost: the Budget section of Membership, the costs of the Librarian's runs and `GET /usage` are gone.

What the admin sees, on the Fair use page: what everyone spent this month against the ceiling, and for each account what it spent, its allowance, what waits for it now and how much it keeps in files. Every change is in the audit log, with the figure before and after.

A post read from X is booked to the member whose save caused the read, at what X bills for a post. A save of a post that is already kept reads nothing and books nothing ([Link or extension](link-or-extension.md)). A post X reports as edited is read again once by the app itself, booked to no member (decision 845). The admin can stop reading from X altogether, and web search, page rendering and transcripts too, on the portal's [Integrations](admin-portal.md#integrations) page. A change of the embedding model, which the admin starts for every library, is booked to each member and never refused.

### Room for files

What an account keeps in files is measured from the files themselves (decision 870). The background job **Stored files** (`storage`) lists each account's files once a day and keeps the sum; **Run now** measures at once. Between two measurements the number follows what is known: a large file is added as it is kept, and the files of an item deleted permanently, or of a deleted capture, are taken off. So the limit holds at once, and deleting makes room at once.

At the limit four things find no room:

- a PDF, an EPUB or a text file the member uploads;
- the file behind a saved link: a PDF, an EPUB, a recording;
- the recording an episode's or a video's transcript is made from (one inside an article is held only while it is listened to, and needs no room: decision 1051);
- the picture of a capture.

Each is answered with the same line, which names no amount: "The library has no room for more files. Deleting some permanently makes room, and links still save as always."

Saving goes on. A page is saved and read as always: its saved copy is small, is never refused, and is counted by the next measurement. A link to a file is saved too, as an item that says why its file is missing; saving the link again fetches the file once there is room. A podcast's page is read and summarised without its transcript, and **Get transcript** on the item asks for it again. An item moved to Deleted still keeps its files, so that it can be restored: room is made when it is deleted permanently from there.

The limit is asked while the account is under it, whatever the size of the file, so the last file to arrive can pass it by its own size. A refusal that depended on a file's size would tell a member how much is left.

The admin sees each account's size on the Fair use page once it was measured, with **No room for more files** beside an account at the limit. The portal's statistics show what everyone keeps together.

## E-mail address

Every account has one e-mail address, used only for the account itself (decision 807): the invitation, the link that confirms an address, a notice to the old address when it changes, a notice when the account is closed, a notice when someone else invites the address or asks to use it for another account, the link back into the account when every passkey is lost, a notice when a way to sign in is added or removed, the link that makes an account for an address somebody signed up with, or the notice that it has one already, and a notice that a data request was answered. A message that says something changed names the support page, which is where help is, whether or not anybody invited you (decision 1482). Nothing from a library is ever e-mailed, and there are no newsletters or reminders. Signing in does not use the address: an account is opened by a passkey, or by the Google account its member added, which is matched by Google's id for it and never by an address.

An address counts as confirmed only when its mailbox has shown that it receives mail: by holding the invitation, or by a confirmation link. A confirmed address belongs to one account. An address that nobody confirmed, which an account carries only when the admin passed its invite on by hand, reserves nothing: when another account confirms that address, or an e-mailed invitation for it is used, that account takes it and the one that only carried it is left without an address, for its member to add their own.

In the web app, under Membership, in **Account**, **E-mail address** shows the address and whether it is confirmed. To change it, or to confirm one that is not confirmed yet:

1. Type the address and choose **Send confirmation link**. Unless a passkey checked who you are on that device in the last 10 minutes (with a fingerprint, a face or a PIN), the passkey is asked for first, so a session left open cannot move the account to someone else's address. A passkey that only shows that someone is there, such as a security key without a PIN, signs in but does not open this change: put a PIN on the key, or use a passkey that asks for one. An account that signs in with Google alone is asked to continue with Google instead ([Ways to sign in](#ways-to-sign-in)).
2. Open the link in the message, within 24 hours, on any device, and choose **Confirm this address**. Opening the link alone confirms nothing, so a mail program that follows links for a preview does no harm.
3. The account's address changes at that moment, and the old address receives a notice that it changed.

Asking again makes the earlier link useless once the new one is on its way, and an account can ask for 5 links in any 24 hours. A link that is refused is not used up: one opened while the account is paused works when the account is open again. Asking for an address that another account already has is answered exactly like any other, so the form cannot be used to find out who is a member: it shows as waiting, and what the address receives is a notice to the account that has it, with no link.

Accounts made before e-mail existed have no address until their member adds one there. The admin sees each member's address in the portal, under Members, with "Not confirmed" beside one that is not.

## Ways to sign in

An account is signed in to with a passkey, with a Google account, or with either (decisions 764, 814 and 816). The one exception is the demo account for the App Store's reviewer, which has a password while an admin keeps it open ([App Store](app-store.md#the-way-in-for-the-reviewer)). In the web app, under Membership, in **Account**, **Ways to sign in** lists the account's passkeys: the day each was made, when it last signed in, and whether its maker says it is kept in a passkey manager, which carries it to your other devices, or on one device only. The one this session began with says "You signed in with this one", and so does the question before it is removed (decision 1651). Under them is the Google account that opens the account, where it has one, by the address Google shows for it.

- **Add a passkey** makes one more, on the device in front of you or in its passkey manager. Do this on a second device before you need it: it is what saves you when the first one is lost. An account holds 20 at most. A link (one back into the account, or one the admin made by hand) can add 5 more, so that an account whose passkeys are all lost still has a way back in.
- **Add a Google account** leaves for Google, where you choose the account, and comes back to **Account** in Membership, which says what came of it. From then on **Continue with Google** on the sign-in card opens your library. It is offered where the admin turned Google on ([below](#turn-signing-in-with-google-on)), and never on an admin's account. An account has one Google account at most, and a Google account opens one account.
- **Remove** takes a passkey or the Google account away, after asking once. It opens nothing from then on, and every other session of the account ends, in a browser or in the extension, because a way in is most often removed when a device is gone or an account elsewhere was taken. The session you are in stays. Every connected assistant is disconnected too (decision 1493), and is connected again in the assistant when you still want it. For an admin, the portal closes at once and the [test bench](test-bench.md) within a minute, in every browser; both are opened again with the passkey (decision 1494). Delete a removed passkey in your passkey manager too, so it is not offered again.
- The last way in cannot be removed. Add another first. The Google account goes only while a passkey remains.

A change needs a check of who you are in the last 10 minutes, as changing the e-mail address does (decision 817):

- While the account has a passkey, the check is the passkey's, on that device: without one the passkey is asked for first. A session that was begun with Google does not count, however new it is. So somebody who got into your Google account can read your library until you remove that Google account, and cannot take your account over by removing your passkeys or moving its address.
- An account that signs in with Google alone confirms with Google. The page says so, leaves for Google and comes back, and the change can then be made for 10 minutes. Add a passkey to such an account: the passkey is then what changes ask for. A passkey made with a link by e-mail counts as one only after its seven days ([Lost your passkey](#lost-your-passkey), decision 1490): until then the account goes on confirming with Google, and can remove that passkey.

Closing the passkey prompt changes nothing, and the page says so. A browser that has no passkeys, such as the one inside a mail or chat app, says so in place of the button: open the page in Safari, Chrome, Edge or Firefox (decision 1642).

The extension's session cannot make a change. After each change a notice goes to the account's confirmed address, and a way in that you did not add is a reason to remove it and tell the admin.

## Sign in with Google

Where the admin turned it on, the sign-in card has **Continue with Google** under the passkey's button, and the page an invitation opens offers it under **Create passkey** (decision 816).

- **A new account.** Open your invitation, type your name and choose **Continue with Google**. You choose the Google account at Google and come back signed in. The account's e-mail address is the one the invitation was sent to, never the one Google shows.
- **An account you have.** Add the Google account under [Ways to sign in](#ways-to-sign-in) first. Signing in with a Google account that opens nothing says so and makes no account.

What to know:

- Ink & Wit asks Google two things: which Google account this is (Google's own id for it) and its address. It keeps the id, which is what a sign-in is matched by, and the address, which Membership shows so that you can tell which Google account it is. It asks for no name, picture, contacts, mail or files, and keeps no token of Google's, so it can do nothing in your Google account.
- The match is by Google's id and never by an address. A Google account that shows the address your account has opens nothing, unless it is the one you added.
- Whoever can sign in to that Google account opens your library. Look after it as you would a passkey.
- Google decides whether it asks for your Google password. In a browser that is signed in to Google, choosing the account is enough. That is why a change to an account with a passkey asks for the passkey.
- A paused or closed account is opened by nothing. A member who deleted their own account keeps it by choosing **Keep my account** on the card they come back to, before the day it is deleted.
- An admin's account signs in with a passkey only: it opens the admin portal, which neither a mailbox nor a Google account may. The first account of an environment, its admin, cannot be made with Google either.
- If the admin turns Google off, signing in with Google stops at once and sessions that are open stay open. A member who signs in with Google alone then gets back in with a link by e-mail ([Lost your passkey](#lost-your-passkey)), which adds a passkey.
- A round trip that is given up at Google, takes longer than 10 minutes, or comes back in another browser than it left from changes nothing. Neither does one that adds a Google account and comes back after the check of who you are has passed its 10 minutes: the check must hold when the round trip ends, not only when it begins. The card says that it did not finish.

### Turn signing in with Google on

For the admin. Google is off until all three steps are done, in each environment.

1. Make a Google OAuth client, one for both environments. In the Google Cloud console, under [Google Auth Platform, Clients](https://console.developers.google.com/auth/clients), create a client of the type **Web application**, in a project whose audience is **External**, with two authorised redirect URIs: `https://api.inkandwit.app/auth/google/callback` and `https://api.stage.inkandwit.app/auth/google/callback`. The app asks for `openid` and `email` only. Google's [page on audiences](https://support.google.com/cloud/answer/15549945) says that an app which asks for nothing more is open to every Google account while it is in Testing, without a list of test users and without sign-ins that expire; once the app is In production, Google may ask to verify it before its page shows the app's name and logo.
2. In the repository's [Settings, Environments](https://github.com/davidmat/inkandwit/settings/environments), add the client's id and secret to `staging` and to `production` as the secrets `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` ([why there](security.md#where-each-secret-lives)). The next deploy gives each API Worker its own. The secret is in no file and no log.
3. In the admin portal, under Members, **Ways to sign in** says "Google: off". Choose **Turn Google on**. While the Worker has no client it says "not set up" and offers nothing. Each change is in the audit log.

To take it away again, choose **Turn Google off**. To change the client, change the two secrets in each environment and deploy.

## Lost your passkey

A member who has no passkey left gets back in through the account's confirmed e-mail address, without the admin (decision 813):

1. On the sign-in card, choose **Lost your passkey?**, type the account's e-mail address and choose **Send me a link**.
2. The message that arrives has a link that works once, for an hour. Open it on the device you want to use.
3. The page names the account and asks for nothing else: choose **Create passkey**. You are signed in, with the library as it was.

The link adds a passkey and removes none. It signs out every other device and browser, the lost one too, and disconnects every assistant. For seven days the new passkey cannot remove another way to sign in, add a Google account or change the account's address (decision 1084); after that, remove the lost passkey under [Ways to sign in](#ways-to-sign-in). A link adds a passkey to an account that already holds 20, up to 25; past that it is refused and stays good, and a passkey has to be removed first.

What to know:

- The page answers the same for every address, at once, so it cannot be used to find out who is a member. A message leaves only for an open account that confirmed that address.
- An account is sent one link in an hour, which is how long a link works. Asking again within that hour sends nothing: the link already in the mailbox is the one to open. Anybody who knows a member's address can ask in the member's place, so the rule is made to give them nothing: they can neither use up the member's links nor end the one the member is about to open, and the most they cause is one message an hour.
- No message after a few minutes? Look in the spam folder first. A message the mail service refused leaves no link, so asking again works at once; one that was taken and went astray can be asked for again after the hour.
- A paused or closed account is sent nothing, and a link asked for earlier opens nothing while the account is paused.
- A link goes to the address the account has confirmed, and stops working the moment the account confirms another: a mailbox the member moved away from opens nothing. The new address can ask for a link at once.
- An account without a confirmed address cannot be reached this way. Membership says so under Ways to sign in, so confirm an address while you can sign in. Otherwise the admin can make a link by hand (below).
- The admin's account is never sent a link: it opens the admin portal, and a mailbox alone must not. The admin keeps a second passkey, and falls back on the workflow below.
- Whoever reads the mailbox of a member's confirmed address can get into that account this way, as with any service that sends a link by e-mail. They cannot take it over at once: for seven days the passkey they made, and any they add with it, removes no other, adds no Google account and leaves the address as it is, while a passkey the member still has can remove theirs. An account that signs in with Google alone does the same after confirming with Google. A notice goes to the address each time a passkey is added, and the admin can pause an account at once.

## The first account of an environment

The first account of an environment becomes its admin. While an environment has no account there is no admin to make an invite, so the first one is made like this:

1. On your computer, in a clone of the repository, run `node scripts/create-invite.ts token staging` (or `production`). It prints a link, which you keep to yourself, and a hash.
2. On GitHub, open Actions, choose **Create first invite**, then **Run workflow**. Pick the environment and paste the hash. The run stores only the hash, valid for one day, and refuses once the environment has an account.
3. Open the link in the browser you want to use, type your name and create a passkey. The first account is always made with a passkey: Google is off until an admin turns it on, and an admin's account takes no Google account.

## Add a passkey to an existing account

A member adds a passkey under [Ways to sign in](#ways-to-sign-in), and one who lost every passkey asks for a link [by e-mail](#lost-your-passkey). For what those two do not reach, the same workflow adds a passkey to an account that already exists (decision 578): the admin's own account, a member's account that has no confirmed address, and every account after a move to a new address (a passkey belongs to the web app's address, decision 576).

1. Run `node scripts/create-invite.ts token production` (or `staging`) as above.
2. Run **Create first invite** with the hash and the purpose **passkey** for the admin's account. For another account, first put its id (in the portal, under **Members**) in the secret `INVITE_ACCOUNT` of the [environment](https://github.com/davidmat/inkandwit/settings/environments), then choose **passkey-member** and type the last four characters of the id. Everybody can read what a run was given, so no name is typed (decision 1535). Delete the secret afterwards.
3. Open the link. The page names the account and asks for nothing else: the passkey is added to that account, and its library, Encyclopedia and settings are kept.

Delete the old passkey in Passwords (macOS) or your password manager afterwards, so it is not offered again.

The same workflow has a third purpose, **member**, for staging only: an invite for a new ordinary member, which is how the staging test account is made without anyone's passkey ([Testing on staging](staging-testing.md), decision 940).

## Pause or remove a member

In the [admin portal](admin-portal.md), under Members, every account that is not an admin's has two actions.

**Pause** closes the account at once and keeps everything in it. The member cannot sign in and is told that the account is paused. The web app, the extension and a connected assistant are refused within 30 seconds at most, the time an API instance trusts a session (decision 412). Nothing works for the account while it is paused: no Librarian or Publicist run, no feed check, no step of the pipeline and no notification. **Resume** opens it as it was. Sessions and tokens were refused, not deleted, so the member's browser, extension and assistant work again without signing in, and what waited in the pipeline is picked up by the next sweep for stalled work.

Three things go on for a paused account, because they are promises that do not pause (decision 802): what is kept for a limited time still expires (feed entries, faded cards, old Chat), a post that X reports deleted is still removed, and a change of the embedding model still re-embeds the library, so its search works when it is resumed.

**Remove** asks once more on a page of its own. It then closes the account the same way and sets the day, 30 days later, on which everything in it is deleted. The member is told by e-mail, at their confirmed address, that the account is closed and on which day it is deleted. Until that day **Reopen the account** takes the removal back and opens the account. After that day nothing brings it back. Pausing sends no message.

An admin's account can be neither paused nor removed, in the portal or by its own member, so an environment is never left without one (decision 803).

## Delete your own account

A member deletes their own account in the web app, at the end of **Account** in Membership, by typing the account's name. Only the web app's own session can do it: the extension's session and a connected assistant cannot. The account closes at once, and that device is signed out with its offline copies and waiting changes removed. Everything is deleted 30 days later. A message to the account's confirmed address says so, with the day, in case it was not the member who did it.

Within the 30 days, signing in with the passkey says on which day the account will be gone and offers **Keep my account**. The passkey is asked for once more, and the account is open again with everything in it. An account that the admin removed cannot be kept this way: its member is told to ask the admin. A member who signs in with Google alone keeps it with Google. The Library then says "Your account is open again." Only the API's own answer counts as a deletion: when the session had ended first, or the answer was lost, nothing on the device is discarded and the page says so (decision 1651).

## Download everything

**Your data** in Membership lists the archives your library makes, and each is downloaded with its own link (decision 965). They are ZIP files, and they open everywhere:

- **Data**: a README that says what is where, your Encyclopedia pages and your drafts as Markdown, and every other thing that is kept about you as JSON, a file for each kind.
- **Items**, 500 to an archive: each thing you saved as Markdown to read, with its summary, your highlights and notes, and its text; and as JSON with everything read from it.
- **Files**, up to 500 files or 500 MB to an archive: the saved copies of pages, your uploads, recordings and captures.

Nothing is prepared or kept for it: an archive is written while it is downloaded. Only the web app's own session can do it, not the extension or a connected assistant.

The README names what is left out and why: secrets such as the keys of a session, copies of what is in the archives already, and what your use cost, which no member is shown (decision 840). For the admin and whoever changes the app: `EXPORT` in `apps/api/src/export.ts` has a rule for every table with a member's rows, and a test fails when one is missing.

## Ask about your data

What a member cannot do by themselves they ask for under **Your data** in Membership, below the archives (decision 966): what is kept about them, a correction, a deletion, that something is no longer used, or an objection to a use of it. They choose which and say in words what it is about; only a question about what is kept needs no words. Five requests can wait for an answer at once.

The admin finds the request in the portal under [Data requests](admin-portal.md#data-requests), with the day it is due: a month after it was asked, which is what the regulation gives. The answer is words too, and it is read where the request was made. A message to the account's confirmed address says only that there is an answer. Answering changes nothing by itself: what was asked for is done by hand, before it is answered.

An answered request is deleted a year after its answer, and every request goes with the account.

## What deletion removes

The background job **Account removals** (`removals`, every 15 minutes) first deletes the requests for an invitation that waited 90 days, the links back into an account that were made more than a day ago, the unused invites that closed 30 days ago, what was kept for a round trip to Google that did not come back in its 10 minutes, and what was kept of a page shared with Report a problem once its share was stopped or is 30 days old, or its answer is ([Admin portal](admin-portal.md#reports)). It then looks for accounts whose day has passed and deletes, in this order (decision 804):

1. what the Librarian keeps for the account in its Durable Object: its conversations and its schedule;
2. the account's files: snapshots, renditions, the pictures of an EPUB and those written into a page, media, captures, and uploads still waiting;
3. its vectors in the search index and its rows in every table that belongs to a member, 62 of them, the Google account that opened it among them;
4. the account itself with its e-mail address, its admin portal sessions if it ever had any, and the invite that created it. Invitations it sent that were never used are deleted too, open or not, with the addresses they were for.

A large library takes more than one run. The job keeps no place: each run deletes from the start until nothing is left, so a run that failed is simply followed by the next, and **Run now** does no harm. An account that cannot be deleted does not hold back the ones behind it: the run goes on with the next account, then is recorded as failed with what it deleted, and the account is tried again on the next run.

What is left afterwards (decision 805):

- The audit log keeps its records of what an admin did to the account (paused, removed). They hold the account's id and no name. A member who deleted their own account leaves no record there. A record that an admin opened a page the member had shared holds the share's id, which names nothing once the share is deleted.
- An invitation the member sent that someone used stays, without its sender. The portal shows "A removed account" as its sender.
- The portal's statistics keep their totals: the counts of every day that was over when the account was deleted stay as they were (decision 843). They are sums over every account and hold no id and no name. What everyone spent in a month stays in the same way.
- A connected assistant's grant is kept by the connector's own Worker; the account's list of them goes with the account. It is revoked the next time the assistant uses it, and it expires by itself after 30 days without use. It opens nothing in the meantime, because every call checks the account.
- Cloudflare keeps 30 days of history of the database so that a mistake can be undone (D1 Time Travel). Deleted rows are in that history until it ages out. Nothing reads them unless the whole database is restored to an earlier moment.
- The nightly backups made before the deletion hold the account until each of them runs out, within 30 days ([Backups and restores](backups.md)). They are read only to put back what was lost, and a restore leaves a deleted account out unless its member asks for it.

What goes while an account is open, and after how long, is on a page of its own: [What is kept, and for how long](retention.md).

## Signing out

Sessions are kept in the database and checked on every request (an API instance trusts a session for at most 30 seconds, decision 412), so signing out in the app ends that session at once. Signing out also removes the offline copies kept on that device.

When the session ends while the web app is open (it ran out, or was ended elsewhere), the next thing that needs it opens **Sign in again** over the page (decision 1640). The page stays as it is, with what was typed, and what was asked for goes on once you are signed in. Closed without signing in, the page says "You were signed out" and offers the way back. Signing in as somebody else loads the page again as theirs, and what the first member had not sent yet is removed from the device.

Each Chrome extension connected to the account is listed in Membership, under **Extension and assistants**, with the day it connected and the day its session ends (half a year later). **Disconnect** deletes that session, and the extension is refused within 30 seconds and asks to be connected again (decision 916). Only the web app's own session can see or end them. The extension can also end its own session: "Connect or disconnect" in its toolbar button's menu opens its connect page, which says it is connected and offers **Disconnect** (decision 918).

The iPhone app is listed there too, as "iPhone app", with the same **Disconnect**. Its session also lasts half a year, and **Sign out** in the app's account sheet ends it (decision 1102, [The iPhone app](apple-app.md#signing-in)).

### Connected assistants

Each assistant connected through the [connector](assistants.md) is listed on the same page, with the day it connected and the day it last called (decision 1493). Its name is the one it registered itself under, which nobody checked, cut to 80 characters. **Disconnect** refuses its next call, and the connector then revokes its access. It can come back only by being connected again, by someone signed in to the account.

- When an assistant is connected, the account's confirmed address is told. The message does not repeat the assistant's name, since a stranger could write anything there.
- Removing a way to sign in, and a link back into the account used from an e-mail, disconnect every assistant.
- An assistant that was not used for 30 days is no longer listed: its access ended by itself.
- An assistant connected before 1 January 2027 appears once it calls, with that day as the day it connected. One that has not called by 10 February 2027 is connected again.
- Only the web app's own session can see or disconnect them, as for the extension.
