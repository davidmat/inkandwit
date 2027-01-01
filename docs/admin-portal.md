# Admin portal

The admin portal is where an admin runs Ink & Wit for everyone who uses it: the accounts, the invites, the model behind each thing the app does with AI, the background jobs, and a log of what admins did. It is its own site, `admin.inkandwit.app` (staging: `admin.stage.inkandwit.app`), served by its own Worker, `apps/admin` (decision 762). It shows nothing from anyone's library (decision 763), but a page its member shared to have a problem looked at ([Reports](#reports)).

It was built in milestone 19 ([#55](https://github.com/davidmat/inkandwit/issues/55)). It is the one door to an admin's work: the web app has no admin page and the API serves no admin route (decision 871). Both existed beside the portal until the owner had signed in to it on production (decision 778).

## Opening the portal

1. Go to `https://admin.inkandwit.app`, or open the menu under your name in the app and choose **Admin portal**. Only an admin's menu has that line.
2. If the app does not know you in this browser, it asks you to sign in with your passkey, as always.
3. If your passkey has not checked that it is you in the last five minutes, the app shows a page with one button, **Confirm with your passkey**. Press it and answer your device's prompt with your fingerprint, your face or its PIN. A security key with no PIN set cannot open the portal: it shows that someone touched it, not who.
4. The portal opens on the page you were going to: its Overview, or the page whose address you opened, such as a bookmark of **Requests**.

Only an account with the admin role gets in. The first account of an environment has it ([Accounts, invites and passkeys](accounts.md)). A session in the portal lasts 12 hours. **Sign out** in the portal ends it and leaves your session in the app alone.

## What it holds

| Page | What you see and do there |
|---|---|
| Overview | **Needs you**: what is wrong now and what waits for you, each with a link to its page, or **All is well** ([The menu and the Overview](#the-menu-and-the-overview)). Then how many members and admins there are and how much room is left under the ceiling on members, how many accounts are paused or being removed, how many invites are open, how many requests for an invitation wait (when any do), how many pages members shared to have a problem looked at (when any are), how many data requests wait and how many of them are past their day (when any do), how many background jobs failed on their last run, and the latest records of the audit log |
| Members | Every account, oldest first, 500 to a page, with the count of all of them and links to the next and the first page; a change made on a later page comes back to it. For each: its name, with a mark on an admin's and its e-mail address under it (with "Not confirmed" beside one that is not); the day it joined; **Signs in with**, which says how many passkeys it has and "Google" when a Google account signs in to it (never which one); when it last signed in; and whether it is open, paused or being removed (with the day, and whether the admin or the member closed it). **Invitations**: the number of invitations the member can still send; choosing it opens the field that sets another (**Set**). **Pause** and **Resume**; **Remove**, which asks once more on its own page, and **Reopen the account** until the day of deletion. An admin's account can be neither paused nor removed ([Accounts](accounts.md)). **Ways to sign in**, under the list: passkeys are always on, and signing in with Google is turned on or off here for everybody. It is off until turned on, and can be turned on only once the environment has a Google client ([Accounts](accounts.md#turn-signing-in-with-google-on)) |
| Invites | Invite someone by e-mail address: the invitation is e-mailed, and the portal never shows its link unless the mail service did not take the message, in which case the link is shown once to pass on. **Limits**: the ceiling on members and the number of invitations a new member starts with. The list shows every invite, the admin's and each member's: who it is for, who sent it, and whether it is open, used, expired or withdrawn, with **Withdraw** for an open one. A link back into an account, which a member asks for with **Lost your passkey?**, is not an invite and is not on the list: the admin does not see who asked for one and cannot withdraw one. To shut that door for an account, pause it |
| Fair use | What everyone spent this month against the ceiling, and every account with what it spent, its monthly allowance (with **Set**), what waits for it now (nothing, the Librarian's own initiatives, work on request, or everything that costs) and how much it keeps in files, as last measured, with **No room for more files** beside an account at the limit. The accounts are listed oldest first, 500 to a page, with the count of all of them and links to the next and the first page; the month's total is everyone's on every page. **Settings**: the allowance a new member starts with, the ceiling for everyone, a member's saves and X posts a day, and how much a member may keep in files ([Accounts](accounts.md#fair-use)). Figures of accounts only: nothing here says what a member saved or asked |
| Statistics | How the app is used and what it costs, for everyone together and a day at a time, over the last 7, 30 or 90 days: six headline figures, each with a line of one value a day, and tables for members, libraries, the pipeline, the Librarian, spend, the other services, the background jobs and how far the app is from the limits of what it runs on, with the days themselves at the end ([Statistics](#statistics)). Sums over every account: no figure is of one member |
| Health | What is wrong now, if anything is; the errors nobody caught in the last seven days, by where they happened; the last seven backups; and the last seven restores, the test of every Sunday among them ([Health](#health)) |
| Integrations | The five outside services the app calls: X, web search, page rendering, transcripts and the podcast directory (decision 852). For each: whether it is on, with a button that turns it off or on; how it answers (when a call last succeeded, or since when every call has failed and the kind of the last failure); the calls made today and in the last seven days, how many failed and their average time; and for X the posts read today against the number the app allows itself in a day ([Integrations](#integrations)). X says **Not set up** in an environment that has no X API token |
| Feeds | The feeds made from pages that have none, failing ones first, each with its page's host, whether it works, when its page was last read and how many entries were found. A feed opens on its state, its recipe with **Preview** and **Save**, what it holds, **Read the page now**, **Pause**, **Repair with a model** and **Delete** ([Generated feeds](generated-feeds.md#in-the-admin-portal)). It names pages, and never who asked for a feed or reads it |
| Shared work | How much work on public pages is kept once for everybody (decision 999), by kind, as pieces and size. One form removes all work made from an address and keeps none for it from then on, or lets the address in again; the address is turned into its code and not kept, and the audit record holds the code alone. Nothing here names a member, a library or an address. |
| Requests | The requests for an invitation made on the landing page, oldest first: the address, the line its sender wrote, when it was asked and the day it is deleted unanswered. **Approve** e-mails an invite to the address (the link is shown once if the message was not taken); **Decline** deletes the request and sends nothing. An address that already has an account or an open invite can only be declined. **Close the form** stops the landing page taking requests, and **Open the form** starts it again ([Accounts](accounts.md#requests-for-an-invitation)) |
| Reports | The pages members shared with **Report a problem**, newest first: the day each was shared, its member, the page, what the member said is wrong, whether the page was read, the day the share ends and the day you first opened it. A page opens on what the member said, its address, each stage of the pipeline with its tries and its error, the saved copy as a file to download, and the text as the reader shows it ([Reports](#reports)) |
| Data requests | What members asked about the data kept about them, the first one due on top, and under them the ones that were answered: the member, what they ask, their words, when they asked and the day the answer is due, with **Overdue** beside one that is late. **Answer** sends your words to the member ([Data requests](#data-requests)) |
| Models | For each workload, the model in use, its fallback and its price; choose another from the catalogue or type one that is not listed, reset to the default, try the web search provider, and restart re-embedding |
| Stores | How many libraries live in the shared database, are on their way, and live in a store of their member's own ([A library in its member's own store](member-stores.md)), how many moves are under way, and how many failed and why, as numbers. One button asks for moves (decision 1164): **Move my own library** first, and once it has arrived **Move the next 10 libraries**, the oldest accounts first. The admin's own library may also have been asked for by the workflow "Move libraries" (decision 1166), which the page then shows as on its way or arrived. The page looks again by itself while a move is under way |
| Sign-up | Whether anybody can make an account without an invitation (decision 1254), how many such accounts there are and how many messages went out in the last 24 hours, with the switch, the most accounts, the most messages a day and the allowance such an account starts with ([Accounts](accounts.md#sign-up)) |
| App review | The way in for whoever reviews the iPhone app at Apple (decision 1252): **Open it** makes a demo account of its own and shows its user name and password once, **Make a new password** replaces them, and **Close it and remove the demo account** ends it ([App Store](app-store.md#the-way-in-for-the-reviewer)) |
| Background jobs | Every step of the 15-minute schedule with its last run, and **Run now** |
| Audit log | What admins did, newest first, with the value before and after. Under the newest records, **A reading outside the portal**: a form of two choices to write down that the database or the saved files were read with Cloudflare's own tools, and why ([The audit log](#the-audit-log)) |

A link in the menu leads to the [model test bench](test-bench.md), which stays its own site.

## The menu and the Overview

The menu has four groups: **People**, **Use**, **The app** and **Record**. A pink number beside **Requests**, **Reports**, **Data requests** and **Health** says how many things wait there. It stays in place while a long page scrolls. On a phone it is one line at the top, with the page's name and the sum of those numbers; press it to open the list. The first press of the Tab key offers **Skip to the page**.

**Needs you**, at the top of the Overview, has a line for each thing that is the case now, what is wrong first (decision 1550):

| What is wrong or waits | When it is named | Its page |
|---|---|---|
| What the keeper finds wrong | As on Health, in the same words | Health, or Background jobs for a step that fails |
| Work that failed | It was tried for a day and waits for you | Health |
| An outside service | It is on and has failed at every call for an hour or more | Integrations |
| The month's spending | From 70% of the ceiling for everyone | Fair use |
| Moves of libraries | One or more failed | Stores |
| A limit of the platform | From 70% of it, and for the database from 50%, as Statistics has it | Statistics |
| Data requests, shared pages, requests for an invitation | One or more waits; a data request past its day counts as wrong | Their own pages |

Each part is read by itself. One that fails or takes longer than three seconds has a line that says it could not be read, and the page still opens. With nothing to say the block reads **All is well**, and when the keeper looked.

A time of the last seven days reads as its age ("3 hours ago"). Point at it for the exact time; on a phone or a tablet that stands beside it. Older times and times to come are written out, in UTC. Health and Background jobs say when they were drawn.

## What it never shows

The admin sees accounts, settings and counts. No answer the portal gets from the API carries a title, an address of a saved page, a site name, a passage of text or a search word from a library (decision 763). The one exception is a member's to make: a page they shared with **Report a problem**, for as long as they share it ([Reports](#reports)). What a member writes to the admin in a data request is shown too, because it was written to them. These places need care for the rule:

- **Members** are listed by what an account is, not by what it holds: there is no count of items and no "last saved". An account's e-mail address is part of the account, and the admin sees it, as they see the address an invite is for: they are who a person is to the admin, not what the person reads.
- **A background job's error** can quote a page's address or a feed's title. The portal gets the text with every address replaced by `[address]`, every quoted passage by `[text]` and every host name by `[site]` (`withoutLibraryWords` in `apps/api/src/admin-jobs.ts`). The whole text stays in the Worker's log.
- **A failed web search trial** shows the provider's own words, which say why a key was refused, with every address replaced by `[address]` and anything as long as a key by `[key]` (`withoutSecrets` in `apps/api/src/admin.ts`). No library's words can be in it: the query is the admin's own. The whole text is in the Worker's log.

- **A failed call to an outside service** is shown as its kind: the service said too much was asked of it, refused the app's key, answered with an error of its own, gave no answer, or failed in another way. The error's words are kept nowhere but the Worker's log, because they can hold a saved page's address or what was searched for (decision 844).

A test seeds a library whose every field carries one made-up word, calls every method of the service, and fails if the word comes back (`apps/api/test/admin-service.test.ts`). The statistics are counted over that library first, with a failed stage and a failed call to a service whose errors hold the word. The test then shares one page of that library and calls every method again: the word may come back from the three methods of Reports and from no other, and the audit log holds the share's id and nothing of the page. Once the share is stopped it calls them a third time, and the word is gone from all of them.

## What the Workers' logs keep

The portal is not the only place an operator can look. Cloudflare keeps the Workers' logs for up to seven days, and the admin reads them in the Cloudflare dashboard to find faults. What they hold is set in each Worker's `wrangler.jsonc` and said on the privacy page (decision 849):

- **A line for each request**: when, the address asked for, the request's headers with the internet address and the browser, and how it ended. `redact_query_string` takes the values out of what follows the `?` of the address before the line is kept (Wrangler's schema says the query string is removed, Cloudflare's Workers Logs page that its values are redacted: in both readings no value is kept, and a parameter's name is the app's own word), because that is where search words (`GET /search?q=`), an uploaded file's name and a title for suggested Collections travel. A path can hold an id, never a title. Bodies are not logged.
- **The lines the app writes when something fails**: ids, counts and the error's own words. Each Worker calls `cleanLogs()` first (`packages/schema/src/logs.ts`, decision 1271), which replaces the addresses, site names and quoted words in what is written, and leaves out an error's cause. An error nobody caught is written by Cloudflare's runtime with its own words, and does not pass there.
- **Issues.** Cloudflare groups errors that are alike into one entry, with a title made of the error's words (`observability.issues`, decision 1270). What led to each is kept seven days, and the entry itself stays longer: that is why the words are cleaned before they are written.
- **No traces.** A trace's span of a `fetch` holds the whole address fetched, and the API Worker fetches the pages its members save, so tracing is off for every Worker. A trace that started in the MCP Worker would go on into the API Worker, so it is off there too.

A test reads every `wrangler.jsonc` and fails when a Worker logs without `redact_query_string`, turns traces on, or leaves Issues off, at the top or in an environment (`scripts/logs.test.ts`). A new route must not carry a library's words in its path.

## Statistics

The Statistics page shows how the app is used and what it costs, for everyone together: counts, sums and durations, one value a day (decision 843).

- **Where the figures come from.** The background job **Statistics** (`statistics`, a step of the 15-minute schedule; `apps/api/src/statistics.ts`) counts a day from the tables as they stand and keeps one number for each figure and day. Today is counted again about once an hour, or at once with **Run now** under Background jobs. Half an hour after a day has ended it is counted one last time and closed, and a closed day is never counted again.
- **A removed account stays in the totals.** A closed day's figures stay as they were when an account is deleted later with every row they were counted from. An account is deleted thirty days after it was closed and does nothing in between, so every day it used is closed by then, and the day of the deletion, which is still being counted, holds nothing of it. The job that deletes accounts first closes a day that has just ended, and counts each deletion itself. A way to delete an account within a day of closing it would take that day out of the totals, so it has to carry the day's figures first; a test fails when the wait is cut under two days.
- **What no table can be counted from is counted as it happens.** Two things leave no row behind: an account that was deleted, and a read of X the app made by itself to bring an old Article up to date, which is booked to no member ([Fair use](accounts.md#fair-use)). Each is added to its day when it happens, the read in the same batch that books its cost to the month, and no later count of the day touches it.
- **Days are UTC.** When the job first runs it counts the ninety days behind it from what the tables still hold, about a month of days a run, so the page fills within the hour. A day not counted yet says so.
- **What is counted.** Members: how many there are, how many joined and were deleted, and how many used their library on a day, which means they saved, opened, read on, highlighted, finished or archived something. Libraries: items kept and saved, highlights, notes, Encyclopedia pages and their revisions, what everyone keeps in files, cards posted to the Bulletin and questions asked in Chat. The files are the sum of what the background job **Stored files** last measured for each account ([Accounts](accounts.md#room-for-files)); a measurement knows only now, so a day counted late takes what is kept when it is counted. The pipeline: for each stage how often it was done, how often it failed and the mean time from queued to done, and the failures by kind. The Librarian and the Publicist: runs by kind, how many failed, the mean time of a run and its model calls. Spend: calls and cost by workload, with the posts read from X for a member's save and, in a row of their own, the Articles from X the app brought up to date by itself. The other services: for X, web search, page rendering and transcripts the calls made, how many failed and their average time, with what came back (posts, results, transcripts) and what was spent where the ledger has it. The background jobs: runs, failures and mean time.
- **What is never there.** Every figure is a sum over all accounts: the page has none for one member, and [Fair use](accounts.md#fair-use) is the only place the portal shows what one account spent. A figure's name is made from the app's own lists (a stage, a kind of run, a workload, a job), never from a library. Why a stage failed is shown as one of nine kinds (no room for the file in the member's library, a bot check, an address that is no public page, over a limit, a missing file, nothing to work on, a failed fetch, a model call, something else), which the database works out from the error's words, because those words can hold the address of a saved page.
- **A service's calls are counted as they are made.** A call to an outside service leaves no row either, so the integrations gateway adds it to its day when it is made: one more call, one more failure when it failed, and the time it took. Pages rendered in a browser are counted that way since the gateway was built (20/12/2026); days before it have no figure for them.
- **Capacity is measured, not counted** (decision 991, `apps/api/src/capacity.ts`). At every run the Statistics job also measures the size of the database's file, the vectors in the search index and the messages waiting in the queue, and once a day it weighs the tables that grow: a table's rows, and the bytes its rows hold. Once the database's file is over a gigabyte it weighs them once a week, since a weighing reads every row. The page shows each table as it was on the last day it was weighed: a table that was emptied shows nothing in it, one whose weighing failed today keeps the day before's until the hourly retry, and one never weighed in the period shows a dash. The page's **Capacity** section sets four of them against their limits: the database against the 10 GB one D1 database can hold, the vectors against the 20 million of one index, the members against its 50,000 namespaces, and the month's spend against the ceiling set under Fair use. The first three are the platform's and no setting moves them. Once one is past 70%, a line at the top of the page says so, with what has to be done about it; the database is said from 50%, because where a library lives has to be decided by then ([Scaling](scaling.md)). The queue has no limit: the page shows what waits now and the most any count of the period found. A table's bytes are without its indexes, which only the file's size holds, so the tables add up to less than the file. All of it is numbers over everyone together; a measurement that fails is left out and made again at the next run. Libraries in stores of their own ([Member stores](member-stores.md), decision 1155) are in none of these measurements: each store tells the size of its own SQLite when it looks at its work, and the page shows how many there are, what they hold together and on average, and how many are past 70% of the 10 GB one store holds, with a line at the top once one is. The sums are all the app keeps, so the page cannot say which store. [Scaling](scaling.md) says what the limits mean.

- **Who comes back** (decision 1280, `apps/api/src/groups.ts`) follows the members who joined in the same month, over the last six months, through the first twelve weeks since each one's own first day. For each week it says how many of them used their library (as above, or opened an Encyclopedia page, or asked a question in Chat), how many asked the Librarian and how many opened the Encyclopedia; and how many ever saved something, highlighted something, have an Encyclopedia page and asked a question. A week that is not over for the whole group says "so far".
  - **Who left still counts.** Somebody who stopped coming is counted from the accounts, and a deleted account stays in its month as a number. Without that a group would look better with each person who left it.
  - **Who is not in it.** The admin's own account, any account opened for the App Store's reviewer (the audit log's `review.open` says which), and a library that is not in a store of its own yet: every new account's library starts in one (decision 1165), and the page says how many members it leaves out for that. A month with fewer than five members is not shown, because its figures would be about one or two people. Such months count in Everyone only when they hold five members together, or subtracting the months shown would give their figures away.
  - **What a member costs** is this month's spend of everybody but those two, divided by how many of them used the app this month.

  How to read it for a test with invited people: look at the row of the month they joined in. The line should stop falling after a few weeks, and the rows for the Librarian and the Encyclopedia say whether they come for more than reading. With twenty people one person is five points, so read the numbers under each share too.

The page runs no script. A headline figure's line is drawn on the server, and each day on it tells its value when pointed at; the table of days at the foot holds the same numbers.

## Health

What the keeper knows ([Backups and restores](backups.md), decision 1079). It says first what is wrong now, in the same words as the [alerts](operations.md#alerts).

**Errors** are those no code expected: a run that ended in an error, ran out of time or memory, or a request that was answered with a 500. Every Worker sends the keeper what its runs came to (`tail_consumers` in its `wrangler.jsonc`), and the keeper adds one to a count for those ten minutes. A count says the Worker, what ran (`GET /items/:value`, `queue`, `cron`, `rpc` and a method), the error's class, the function and line it came from, and when it was first and last seen. It is kept 30 days. The error's own words are never kept there, nor an id, an address or a header, because they can hold a word of a library: they are in the Worker's log for seven days.

Three more things are in the same list, told by the API in a line of its log with a fixed form (`logEvent`):

- **`stage snapshot`** and the other stages: a save that failed for good at that stage through a fault of ours, such as a statement the database refused, a mistake in the program or a run that died (decision 1272). One of them opens an [alert](operations.md#alerts). A page's own failure, such as a bot check or a missing file, is never counted here.
- **`web`**: an error the web app did not expect (decision 1273). The browser sends the error's class, the route as the router names it (`/items/$itemId`) and the built file with its line and column, for a signed-in member, at most five a visit. The keeper keeps about twenty different ones for each ten minutes and counts the rest as `other`, since a browser can send anything of the right form. The error's words stay in the browser, and the count does not say whose it was. To read such a line, build the web app at the commit that was live with `vite build --sourcemap`: the file has the same name.
- **`iphone`**: what went wrong in the iPhone app (decision 1390, [iPhone app](apple-app.md#faults-and-a-version-that-is-too-old)): an answer it could not read, a text that stayed blank, a library on the phone it could not open, a change that was refused, a share that failed, a crash or a hang. The line says where by the app's own names and by the version and its build, `1.0 (12)`, so a fault that an update ended stops with the older build. It is held as the web app's is, opens no alert, and does not say whose phone it was.

**More in Cloudflare** links to what the portal does not repeat, because Cloudflare shows it well: the API's Issues, its metrics (requests, failures, how long they took) and the logs of every Worker, where a question such as "the slowest routes" is a chart. All of it goes back seven days.

An error a step of the schedule had is not in this list: **Background jobs** has it.

**Work that failed** counts, by kind, the messages the queue gave up on (decision 1082). Each is sent again by itself one, six and twenty-four hours after it failed; one that failed every time waits here, and an [alert](operations.md#alerts) opens. **Send again** sends those of a kind again, at most a hundred at once, with a day of tries before them; do that once what was wrong is over. **Delete** drops them, and their work is not done. Both are in the audit log. All are deleted after 30 days. The page says neither whose they are nor what they are about.

## iPhone app

Which versions of the iPhone app members used in the last thirty days, with the last day of each and the most members on one day, and the oldest version the API still serves (decisions 1391 and 1392).

Set the oldest version to end an app the API can no longer answer well. Type `1.2` for every build of it and later, or `1.2 (34)` for one build and later, which is what sets two TestFlight builds apart. An older app shows a page that asks for an update. What is on the phone can still be read there, and nothing its member changed is lost: it is sent after the update. Before you set it, make sure the newer version is in the App Store, and look at how many members are on older ones. Empty the field to serve every version again; the app goes on by itself, with no new sign-in. A change works everywhere within half a minute and is in the audit log. An app from before versions were told, shown as **Before versions were told**, is always served, because it has no such page.

## Integrations

The Integrations page is where an admin sees whether the outside services answer, and stops one without a deploy (decision 844). There are five: **X** (a saved link to a post, a thread or an Article, read through the X API), **Web search** (the Librarian's search of the web), **Page rendering** (a saved page opened in a browser when a plain fetch got little of it), **Transcripts** (a model that listens to a recording or watches a video) and **Podcast directory** (Apple's public directory, where an episode linked from Apple Podcasts is looked up for its audio file, title, show and notes).

To stop a service, press the button at the foot of its card (**Turn X off**, for X). It is not called again until the same button, now **Turn X on**, is pressed, and every change is in the audit log. What a service that is off means for what members save:

| Service | While it is off |
|---|---|
| X | No post is read from X. A saved link to a post that is not kept yet is read as a web page, which usually shows little; a post that is kept is still served to every save. The Articles and edited posts the app reads again by itself wait. The check for deleted posts goes on, because X's terms ask for it for as long as copies are kept, and it reads no post |
| Web search | The Librarian does not search the web, and says that it waits, as it does when fair use holds a call |
| Page rendering | A page is kept as the plain fetch got it. One the fetch got nothing of fails: after a bot check on the first try, with the note to save it with the extension, and otherwise after the usual tries, saying that page rendering is off. Its reader offers **Retry**, and the extension saves the page as its member sees it. Once this is on again, the step **Stalled saves** tries those pages by itself, a few every 15 minutes and each of them once: a failed one is saved again, and one that was kept with little text is replaced only when a browser shows more (decision 1031). Items in the Archive or in Deleted are left out, and those of a paused account wait |
| Transcripts | A video or an episode keeps the captions its platform publishes. One without waits for its transcript, and its summary with it, and is transcribed once this is on again: nothing has to be saved a second time. A video's visual pass and the description of a moment captured from a video go without |
| Podcast directory | A link to an episode on Apple Podcasts is read as a web page, which plays nothing: it is saved as a page, without its audio or a transcript. Links from other podcast apps, and episodes from Feeds, are not affected |

Each card says how the service is doing: when the last call succeeded and, if one failed, when and of what kind. A service whose every call has failed since its last success is marked **Failing**, with the time of the first of those failures and the kind of the latest; one success ends it. A failure is the service's own: it was asked too much, it refused the app, it was down or it did not answer. For page rendering, a page the browser could not open (a dead link, a page that timed out) is the page's doing and counts as a call the service answered. So does a post X says is gone. The calls are those of today and of the last seven days (UTC), with how many failed and the average time of a call. The same figures are on the Statistics page, a day at a time.

For X the card also shows the posts read today against the number the app allows itself in a day (the Worker's `X_DAILY_POST_LIMIT`). That number is for everyone together; a member's own number of posts a day is under [Fair use](accounts.md#fair-use).

The model test bench does not go through these switches. It is the admin's own instrument, with its own binding: a provider that fails can be switched off here and still be compared with another there.

## Reports

A member who has a problem with a page (it could not be read, its text is wrong, a picture is missing) can press **Report a problem** on it. That shares the one page with the admin, so that the problem can be looked at without the admin seeing anything else of the library (decisions 763 and 847).

1. **Reports** lists the pages that are shared now, newest first. The Overview counts them when there are any. No e-mail is sent.
2. Open a page. You see what the member said, the page's address, its kind and its error, each stage of the pipeline with its tries and the error it ended on, when and how the copy was saved (by the member's browser, or by the app from the address), and the text as the reader shows it, the first 20,000 characters.
3. **Download the saved copy** hands the copy out as a file. Open it in an editor, or in a browser profile with nothing signed in: it is a web page somebody else wrote. Delete the file when the problem is found.

What to know about a share:

- **It lasts 30 days**, and ends sooner when its member presses **Stop sharing** on the page, undoes it in their activity log, or deletes the page for good. A page in Deleted is not shown while it is there, and neither is a page of an account that is being removed. A share that ended answers "This page is not shared, or no longer."
- **The member sees that you looked.** The first time you open a shared page is kept, and the member's page says "The admin first opened it on" with the day.
- **Opening and downloading are in the audit log**, as `report.read` and `report.copy`, with the share's id and nothing of the page. The list writes no record.
- **Everything on the page is drawn as text.** The member's words, the address and the text were written by somebody else, so nothing of them runs: only a web address (`http` or `https`) is a link, and the saved copy is never shown in the portal. It is sent as a download in answer to the page's own form, under a name made of the share's id, and a link to it from anywhere else answers "Not found".
- **A copy over 25 MiB** is not handed out: one call between the two Workers carries 32 MiB at most.
- **What is kept.** A share's row holds the item, the member's words, the day it ends and when it was first opened. Stopping a share empties its words at once, and the background job **Account removals** deletes the rows of shares that ended or ran out. The line in the member's activity log stays theirs.

The code is `apps/api/src/reports.ts`: every statement that reads a library for the portal is there, and reads through a share that is open at that moment.

## Data requests

A member has the right to know what is kept about them, to have it corrected or deleted, to have its use restricted, and to object to a use. Most of that they do in the app: they change and delete what is in their library, download everything, and delete their account. The rest they ask for in Membership ([Accounts](accounts.md#ask-about-your-data)), and it arrives here (decision 966).

- **When.** The answer is due a month after the question, on the same day of the month. The overview counts what waits and what is late. No e-mail tells the admin of a new request, so look at the overview at least every two weeks.
- **How.** Do what is asked first, then write the answer: what was done, or why it cannot be. An answer is sent once and cannot be changed. If it needs more than a month, answer within the month with the reason and the new date (the regulation allows two months more), and ask the member to send the request again.
- **What the answer does.** The member reads it in Membership, and a message to their confirmed address says that it is there and nothing of what it says. The audit log gets `data.answer` with the ids of the request and the member.
- **Somebody without an account** (a person who asked for an invitation, or whose address was invited) has no Membership. They write to the contact address in the [privacy policy](https://inkandwit.app/privacy), and are answered from there within the same month.

## How signing in works

The app has one sign-in system: an account and its passkeys. The portal adds no second one. It asks the API who is signed in, through the same hand-off the test bench uses (decision 332), and asks for more than the app does.

1. `GET /sign-in` on the portal keeps a random `state` in a cookie for ten minutes (`__Host-admin_state`, `SameSite=Lax`) and sends the browser to the API's `GET /admin-sign-in?state=…`.
2. The API looks at the web app's session cookie. With no session, it sends the browser to the web app's sign-in, which comes back. For an account that is not an admin, it answers 403. For an admin whose session has no passkey check of the person from the last five minutes, it sends the browser to the web app's `/confirm`, which asks for the passkey and comes back.
3. Otherwise the API makes a ticket and sends the browser to the portal's `/auth?ticket=…&state=…`. A ticket works once, for two minutes, and only with the state it was made for. The API stores its hash (`admin_sign_ins`), never the ticket.
4. The portal checks that the state is the one in this browser's cookie, then spends the ticket through `AdminService.signIn`. The service starts a session, stores its hash (`admin_sessions`), writes `portal.sign-in` to the audit log and returns the token. The portal sets it as `__Host-admin_session` (`HttpOnly`, `Secure`, `SameSite=Strict`, twelve hours) and answers a page that moves on to the Overview, or to the page the admin was going to. It is a page and not a redirect because a `Strict` cookie is only sent on a request that starts from the portal's own pages.

**The way back** (decision 1552). A page opened without a session goes to `/sign-in?to=<path>`. The path is kept after the state in the same cookie, so the API is not told, and is followed in step 4. It is checked when it is kept and again when it is followed (`way-back.ts`): only the path of one of the portal's own pages passes, so a sign-in cannot send a browser to another site. A form that was being sent is never sent again by itself.

**The passkey check.** `sessions.passkey_at` is the time a session began with a passkey that verified its user (WebAuthn's user verification: a fingerprint, a face or a PIN). A passkey that only showed someone was present signs in to the library and leaves it empty. The web app's `/confirm` page asks for the passkey again with user verification required (`?verify=user` on both sign-in calls), and the API refuses an answer without it, before any session changes. A confirmation starts a new session and ends the one the browser held. A session that began any other way has no such time, so a way of signing in without a passkey, such as the Google sign-in planned for this milestone, never opens the portal by itself. A member's change of their e-mail address reads the same time, with ten minutes in place of five ([Accounts](accounts.md)).

## What guards it

- **Its own address.** The web app shows pages from the open web and runs an agent that reads them. The portal is another origin with a session of its own, so a stolen app session, a script that slips through the reader or an instruction hidden in a saved page reaches nothing here. The portal has no `workers.dev` address and no preview URL: its custom domain is the only way in.
- **Nothing of its own to steal.** The portal Worker has no database, no bucket and no secret. Its bindings are `LIBRARY`, the API Worker's `AdminService` entrypoint (`apps/api/src/admin-service.ts`), and its static files.
- **The service checks every call.** Every method of `AdminService` but `signIn` takes the session's token. The service looks the session up and reads the account's role each time, so a session ends the moment the account stops being an admin, is removed, or signs out, and after twelve hours whatever happens. A refused call answers `{ refused: true }` and changes nothing; the portal then sends the browser to sign in.
- **Where a request comes from.** The portal shares its site, `inkandwit.app`, with the web app, so a `SameSite` cookie says nothing about a request from there. What does is the browser's own account of a request (`apps/admin/src/security.ts`):
  - only `GET`, `HEAD` and `POST` are taken;
  - a `POST` is taken only with the portal's own `Origin`, and with `Sec-Fetch-Site: same-origin` where the browser sends it;
  - a `GET` from another origin is taken only as a person's navigation to a page, never as a fetch, a frame, a picture or a script.
- **A form sent after the session ended** is answered with a page that says so, links to signing in in a new tab and shows what was typed, to be copied. It is in that one answer: nothing is kept on the server and nothing is sent again by itself.
- **Only a person going to a page is sent to sign in.** A request with no session that is not a navigation, such as the browser's own request for an icon, is answered 401. Otherwise it would walk the whole hand-off unseen and start a session nobody asked for, right after a sign-out too. The API's `/admin-sign-in` gives a ticket only to a navigation, for the same reason.
- **No script.** Every page is HTML rendered by the Worker, with plain forms. A page that waits for something (a running job, re-embedding) reloads itself with a `refresh` meta tag. The policy sent with every answer says so: `default-src 'none'`, the portal's own stylesheet, font and icon, forms that post only to the portal, and `frame-ancestors 'none'`.
- **The other headers on every answer**, errors and refusals included: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin`, `Strict-Transport-Security`, `Cache-Control: no-store`, `X-Robots-Tag: noindex` and `Referrer-Policy: same-origin`. The last one is not `no-referrer` on purpose: under that policy a browser posts a form with `Origin: null`, and the portal would refuse its own forms.

How often anyone may try the sign-in is limited where the sign-in happens: the portal has no sign-in of its own, and the app's passkey sign-in takes 20 calls a minute from one connection (decision 811, [Accounts](accounts.md)).

## The audit log

Every change an admin makes is written to `admin_audit`, whichever door it came through: the portal (`portal`) or "make default" on the test bench (`bench`). Records marked `app` came from the web app's admin page, which is gone (decision 871); nothing writes that mark any more, and the portal shows those records as "App's old admin page", since a record is never changed. A record holds the admin's id and name as it was then, the door, the action, what it was done to, the value before and after, and the time.

| Action | Written when |
|---|---|
| `portal.sign-in`, `portal.sign-out` | A portal session starts or is ended by its admin |
| `model.set`, `model.reset` | A workload's model is chosen or returned to its default |
| `reembed.restart` | Re-embedding is started again |
| `websearch.try` | The web search provider is tried with one query |
| `invite.create`, `invite.revoke` | An admin makes an invite, or withdraws one (their own or a member's). The record of a new invite says whether it was made for an address, not whether its message left: a record is written with the invite and never changes. A member's own invitations are not an admin's doing and are not in this log |
| `invite.unsent` | The mail service did not take an invite's message, so the admin was shown its link to pass on |
| `request.approve`, `request.decline` | A request for an invitation is answered. An approval is recorded on the invite it made, with the request's id; a decline on the request's id. Neither holds the address or the line the person wrote |
| `requests.set` | The request form on the landing page is closed or opened |
| `ways.google` | Signing in with Google is turned on or off, with what it was before |
| `sign-up.set` | Open sign-up is opened, closed or limited, with every figure before and after |
| `review.open`, `review.password`, `review.close` | The way in for the App Store's reviewer is opened, gets a new password, or is closed. The record holds the demo account's id and never the password |
| `app.oldest` | The oldest version of the iPhone app that is served is set, with what it was before |
| `member.invites` | The number of invitations a member has left is set |
| `limits.set` | The ceiling on members or a new member's number of invitations is changed |
| `member.allowance` | A member's monthly allowance is set, with the amount before and after |
| `fair-use.set` | The allowance of a new member, the ceiling for everyone or a day's limits are changed, with all four before and after |
| `integration.set` | An outside service is turned off or on, with the service's name and the switch before and after |
| `feed.change`, `feed.repair`, `feed.pause`, `feed.run`, `feed.remove` | A generated feed's recipe is changed, written again by a model, or its feed paused or resumed, read now or deleted. The record holds the feed's id, its recipe, its switch and whether it was renamed, never its page's address or name |
| `shared.remove`, `shared.allow`, `shared.unanswered` | All shared work made from one address is removed and none kept from then on, or the address is let in again. The record holds the hash of the address and whether it was removed before and after, never the address. It is written before the shared work Worker is asked, so when that Worker then does not answer, `shared.unanswered` follows it and says the change may not have been made |
| `member.pause`, `member.resume` | A member's account is paused or opened again |
| `member.remove`, `member.restore` | A member's account is closed with its day of deletion, or that is taken back |
| `job.run` | A background job is started with Run now |
| `letters.resend`, `letters.drop` | Work that failed for good is sent again, or what waits for the admin is deleted. The record holds the kind of work and how many messages, never whose |
| `store.move` | A library's move into its member's own store is asked for. The record holds the account's id and how its last move ended, and is written only when the asking takes |
| `report.read`, `report.copy` | An admin opened a page its member shared, or downloaded its saved copy. The record holds the share's id and nothing of the page or of what the member wrote |
| `data.answer` | A data request is answered. The record holds the ids of the request and its member, neither the question nor the answer |
| `outside.read` | An admin wrote down that a library's data was read outside the portal: the store (`database` or `files`) and one of two reasons (`legal`, `security`). The admin writes it; nothing else can |

A change and its record go to the database in one batch, so neither exists without the other. The two records of Reports are of something read, the one thing of a library an admin can read: opening a shared page writes its record in the batch that notes the first opening, and a download writes its record before the copy is fetched, so a copy is never handed out without one. A change that is made only when a condition holds (an invite not yet used, no run of the job under way) writes its record under the same condition in that batch, so a second press that changes nothing leaves no record. The value before a change is read by the record's own statement, which goes ahead of the change in the batch: of two changes of one setting made at the same moment, the second record names what the first one set (decision 1030). For a model, that is the row as it was stored, also when the app could not read it and used the default. Two actions are more than one write to the database: a web search trial is a paid call to the provider, and a restart of re-embedding writes a row and queues a message for every library. Their record is written first, as what was asked for, so neither happens without one; such a record can stand for a search or a restart that then failed. The changes to generated feeds are the same: they are made in the feeds Worker's own database, so their record goes first (decision 1012). A `job.run` record names the run, and how the run went is on the run itself. A test gives each change a record the table refuses and checks that nothing was changed.

A record holds ids, settings and times. It holds no name but the admin's own and no text a person typed: the address and the note of an invite are kept with the invite and not copied into its record, which says when the invite ends and whether it was e-mailed (decision 800). The log outlives every account, so what it says about a deleted member is the account's id and what the admin did.

The log only grows. Three triggers on the table refuse an `UPDATE`, a `DELETE` and an `INSERT` that would replace a record (SQLite's `INSERT OR REPLACE` removes the old row without firing a delete trigger). Records are read newest first by `seq`, the order they were written in, 50 to a page.

**A reading outside the portal.** Whoever runs the service can read its database and its saved files with Cloudflare's own tools, and no code of the app sees that happen. When that may be done is a rule kept by hand, in one place: [Reading stored data](privacy-records.md#reading-stored-data). Each time is written into this log (decisions 763 and 849), with the form on the audit page, under the newest records: what was read and which of the two reasons, as two choices. It takes no words, because the log holds nothing a person typed, and `recordOutsideRead` refuses anything but the form's own values.

`ai_settings_changes`, the older record of model changes, is still written beside it: for a change made from the bench it holds the run, its score and its dataset (decision 338).

## Adding to the portal

The contract between the two Workers is `AdminApi` in `packages/schema/src/portal.ts`. A new function needs:

- a method there and its name in `ADMIN_API_METHODS`;
- the method on `AdminService`, starting with the session check, and writing an audit record in the batch of any change (or before it, when the change is not one batch);
- a line in `CALLS` in `apps/api/test/admin-service.test.ts`, which fails for a method that is not listed and tries each one with no session, an expired one and a member's;
- the same method on the stand-in the portal's tests use (`apps/admin/test/library.ts`);
- a route in its area's file in `apps/admin/src/routes/` and its page in the area's file in `apps/admin/src/`, with no script and no inline style. `index.tsx` holds the checks before every route, the sign-in and one line for each area; `layout.tsx` the frame and the pieces pages share; `route.tsx` what routes share.

What every form does is settled in one place each:

- **After a change** the route redirects with `doneAt` (`done.ts`): the address names what was done by a name of the list `DONE` and the fragment names the row or card it was done to. `Layout` says it once, with `role="status"`, and the stylesheet keeps it in sight and marks the place (`:target`). A link from elsewhere or a typed address with such a name says nothing (`Sec-Fetch-Site`). No words of a person go into an address. `test/forms.test.ts` fails when a name of the list is never used.
- **A refusal** has a kind (`RefusalKind`: `missing`, `refused`, `taken` or `away`), which `statusOf` (`route.tsx`) alone turns into 404, 400, 409 or 503. The page is drawn again with what was typed (`typedIn`), so a new field takes its value from there first, and needs its words in `FIELD_WORDS` (`written.tsx`) for the page after an ended session.
- **A number** is read with `amount`, for which an empty field is no number.
- **An error, or an address with no page**, is a page of the portal. The error's words never say that nothing was changed: a change can have gone through before it.

A new page needs its line in the menu (`GROUPS` in `menu.tsx`) and in the walk (`PAGES` in `test/node/walk.test.ts`), which fails until it is there. Show a time with `When`, and word the sentence so that both "3 hours ago" and a date fit it. A wide table gets the class `stacked`, which draws a row as a block on a phone: the first cell is its heading, every other cell is named by its `data-label`, and a cell of the class `actions-cell` holds the row's buttons at its foot.

Something new that can be wrong goes into `PortalNow` (`portal.ts`), `portalNow` (`apps/api/src/admin-now.ts`) and `lines` (`needs.tsx`).

An answer must never carry anything from a library; the canary test checks every method.

## Running and testing it

- `pnpm dev` runs the portal on port 8792 beside the API (8787) and the web app (5173). Locally the cookies are named without the `__Host-` prefix, which a browser refuses over plain HTTP.
- `apps/admin/test/admin.test.ts` runs the Worker in the Workers runtime against the stand-in service: the door, who is refused before and after it, the headers, and every page.
- `apps/admin/test/forms.test.ts` sends every form: what each change says, what a refused one keeps, and the pages for an ended session and for an error. A new area's tests go in a file of their own, with `signedIn()` from `test/portal.ts`, or `usePortal()` from `test/node/portal.ts` in Chromium.
- `apps/admin/test/node/browser.test.ts` opens the portal in Chromium, laid out as deployed: the portal at one name, the app and the API at another name on the same site, and an unrelated site. It shows what only a browser decides: that the portal takes its own forms and its own sign-in, and refuses a form from the app's origin even though the browser sends the portal's cookie with it. It needs the same Chromium as the web app's browser tests (`PLAYWRIGHT_CHROMIUM_PATH` for another one).
- `apps/admin/test/node/walk.test.ts` opens every page as a desktop, a tablet and a phone, in both themes, and fails on a finding of axe (WCAG 2.2 AA), a page wider than its window, a control under 44 by 44 pixels or a field under 16 pixels where the pointer is a finger, and a phone's heading below the first 150 pixels. `test/shell.test.ts` tests the menu, the Overview's lines, the way back and the ages.
- `apps/api/test/admin-now.test.ts` tests what the Overview and the menu are told.
- `apps/api/test/admin-service.test.ts` tests the real service: the hand-off, sessions, every refusal, the audit log and what the portal can see.

The portal ships in the same Deploy run as everything else, after the API ([Deploys and workflows](operations.md)). The post-deploy check asks its `/health` for the commit, and checks that a request with no session is shown no page, that a form posted from elsewhere is refused, and that both answers forbid scripts and framing.
