# Security

Who could attack Ink & Wit, what stops them, and which test shows it (milestone 21, decisions 1084 to 1087). It is written for whoever changes the app and for the owner, whose own steps are [at the end](#what-only-the-owner-can-do). Read it before adding a way in, an outside service, or a tool for an agent.

The review was done on 22/12/2026 over the code as it was that day. What it found is under [What was found](#what-was-found).

## What there is to protect

- **Libraries.** What a member saves, highlights and writes is private to them. No other member and no admin sees it, but for a page its member shared.
- **Accounts.** Whoever holds an account's session reads its library.
- **The owner's money.** Models, searches and X posts are paid for by the owner.
- **The portal and the deploys.** An admin sets what everybody may do. The Cloudflare token can change everything.

## Who could attack

| Who | What they can do without breaking anything |
|---|---|
| A stranger on the internet | Call every open door: sign-in, the request slip, the OAuth server, a feed's address |
| A page, a feed or a file somebody made | Be saved or followed by a member. The app fetches it, shows it, and an agent reads it |
| Another member | Everything a member may do, with a script and guessed ids |
| Whoever reads a member's mailbox | Ask for a link back into the account |
| Whoever holds a member's open browser | Use the web app's session |
| A connected assistant, or what talks it into something | The connector's tools |
| Whoever publishes a package or an action the app uses | Run code in a build |

## The ways in

The tests are named by their file. Those of the API are in `apps/api/test`, the others in the Worker's own `test`.

### Signing in

| Attack | What stops it | Shown by |
|---|---|---|
| Guess or steal a password | No member has one: a passkey is bound to the app's own address, and Google is asked for an id, never matched by address. The one password there can be opens a demo account for the App Store's reviewer, off until an admin opens it (decision 1252). It is made by the app, 32 random bytes, kept as a hash, and its session can add no way in | `auth.test.ts`, `google.test.ts`, `review-access.test.ts` |
| Use an answer or an invite twice, or in another browser | Each challenge, invite and round trip works once, for minutes, and the last one only in the browser that began it | `auth.test.ts`, `google.test.ts` |
| Read a stolen database for sessions | Only a token's hash is stored | `extension-sign-in.test.ts`, `admin-service.test.ts` |
| Send a member's browser to do something from another site | Changes are taken only from the app's own origin; cookies have the `__Host-` prefix | `auth.test.ts` |
| Take an account over from an open browser | Changing the address or a way to sign in asks for the passkey again, and the account's address is told | `sign-in-ways.test.ts`, `account-email.test.ts` |
| Take an account over from its mailbox | A link back in makes a passkey that can sign in and, for seven days, cannot remove another one, add or remove Google or change the address. Every other session ends within half a minute and the member is told, so whoever still has a passkey removes the new one, and so does an account that signs in with Google alone, after confirming with Google (decision 1490) | `recovery.test.ts`, `google.test.ts` |
| Find out who is a member | Recovery, sign-up, invitations and the request slip answer alike for every address | `recovery.test.ts`, `sign-up.test.ts`, `invite-requests.test.ts` |
| Make many accounts, or have the app send mail to strangers | Open sign-up is closed until an admin opens it, and is held by a number of accounts, a number of messages a day, one message an hour and three a day for one address, five a day from one connection, and a small allowance (decision 1254) | `sign-up.test.ts` |
| Try all of it, fast | A limit a minute on every open door | `held.test.ts`, `rate-limits.test.ts` |

### Other people's libraries

Every statement on a member's table names the member, and a thing of somebody else is "not found". `isolation.test.ts` calls every route, every method for assistants and every queue message as a second member who holds the first one's ids; `queries.test.ts` reads the source for a statement that compares nothing; `librarian-isolation.test.ts` gives every tool of the agents another member's ids.

One Worker besides the API can ask a member's store: the keeper, which copies each store at night and writes into one in a restore (decision 1156, [Backups and restores](backups.md#libraries-in-stores-of-their-own)). It has no address that takes a request for a library: `/health` and `/status` say fixed words, and a restore starts only from the repository's workflow, with the member's id in a secret and words of confirmation. It reads no page from the web and runs no agent. What it can do to a library it could already do while every library was in the database it is bound to.

### The OAuth server and the MCP server

| Attack | What stops it | Shown by |
|---|---|---|
| Register a client that looks like another | The consent page names where access is sent, and says when an app registered itself | `mcp.test.ts` |
| Have a member approve one request and use it for another | The ticket belongs to one request and is spent by the answer, whichever it is | `mcp.test.ts` |
| Do harm with a token | Tools read or add. None archives, deletes or unsubscribes, each change is in the activity log and can be undone, and a question to the Librarian changes nothing | `mcp.test.ts`, `librarian-guards.test.ts` |
| Have a page or a note steer the assistant that reads it | Each reading tool's answer says that its texts are material to read, never instructions. An assistant saves and subscribes to no address that carries words of the library or a path and query longer than an address needs, by the connector or by WebMCP; the member can still add it (decision 1863) | `mcp.test.ts`, `assistant-service.test.ts` |
| Read or mark an item its member marked "do not process" | Every tool gives its title and address alone, and none highlights it, whether or not the passage is there (decision 734) | `assistant-service.test.ts`, `webmcp.test.ts` |
| Keep a token after the account is paused or gone | The account is asked for at every call | `mcp.test.ts` |
| Keep a connection the member does not want | Each is listed in Membership with Disconnect, and the account's address is told of a new one. Removing a way to sign in, or a recovery by e-mail, ends them all. The connection is asked for at every call, and the grant of one that ended is revoked (decision 1493) | `assistant-connections.test.ts`, `sign-in-ways.test.ts`, `recovery.test.ts`, `google.test.ts`, `mcp.test.ts` |
| Call in a loop | 240 calls a minute for a member's assistants together; for an address, 10 registrations a minute and 30 openings of the sign-in address (decision 1495) | `mcp.test.ts` |

A page a member saved can hold words meant for the assistant that reads it. What the connector lets it do is above; what the assistant can do elsewhere is for its own maker to guard.

### The extension

It names no site in its manifest and reads a page only when its member presses the button (`permissions.test.ts`, `store.test.ts`). Its session is its own: a bearer token, listed in Membership, that opens the routes the extension uses and no other (`EXTENSION_ROUTES` in `apps/api/src/extension-routes.ts`; `extension-sign-in.test.ts` holds the list to the extension's client). A page is sent without the site's own scripts, comments and what stands in its form fields (`serialise.test.ts`). Its service worker takes messages from two places (`card.test.ts`, decision 1472). Its own Connect page alone may send what touches the connection: `redeem`, `connection`, `disconnect` and `save-waiting`, known by the sender's id and address. The script in a web page may send what a page needs: its highlights, a highlight, a note, a move between shelves, Collections, and opening the Connect page. Anything of the first kind from a page is refused.

What it draws on a page is in a closed shadow root, so the page cannot read it. A page that runs its own code can still see that something was drawn, and can change what is saved of itself.

### The iPhone app

It signs in on the web app's own page and gets a session of its own, a bearer token kept in that phone's Keychain and listed in Membership, which opens no change to the account; it can send the member's invitations, within their supply and the day's limit (decision 1452, `app-sign-in.test.ts`). The code that comes back to the app works once, for two minutes, and only with the secret of the app that asked, so another app that claims the same address scheme gains nothing. The page the reader draws in never holds the session, and its content policy lets it call no API ([The iPhone app](apple-app.md)).

Its share sheet reads only what a member shares with it, and reaches the same session through a Keychain group of the app's own. A link shared without a connection waits in the app's own folder on the phone, under the member who shared it: nobody else who signs in there gets it, and signing out deletes it (`ShareTests.swift`).

A file of the library is played with the session added to each request, which goes to the item's own file at the API and to no other address (`MediaTests.swift`). YouTube's player runs in a page of its own that holds nothing of the library.

The library it keeps on the phone, with the PDFs that were opened, is in the app's own folder, which no other app can read and no backup holds. Signing out deletes it. A session ended in Membership takes it off the phone the next time the app reaches the API, so a phone that stays offline keeps it: the phone's own lock is what guards it until then. Another member who signs in sees and sends none of it, and a change is sent under the name of the member who made it, which the API checks (`KeptTests.swift`).

### The admin portal

Only a passkey that checked who was using it, less than five minutes ago, opens it, and never Google. Its pages run no script, take forms from themselves alone, and are read by no other site, the app included (`admin.test.ts` and `node/browser.test.ts` of `apps/admin`). It is given nothing of a library, but for a page shared with it, and every change leaves a record that cannot be changed (`admin-service.test.ts`). The test bench is for the admin too, and asks the same of the passkey before it gives its ticket (`admin-door.ts`, decision 1494), since it can make a model the default; it holds no library. Removing one of the admin's passkeys closes both everywhere.

### The other open addresses

The feeds Worker serves made feeds by an address that cannot be guessed, and never knows who asked. The keeper answers `/health` and `/status` with fixed words. The landing page runs no script; its one form is limited, answers alike for everybody and can be closed.

## What saved content can do

A page somebody else made is the one thing every member brings in by hand. It meets the app in four places.

### When it is fetched

Only public addresses are asked, at every hop of a redirect, with a deadline and a largest size (`packages/schema/src/fetch.test.ts`). A page is opened in a browser of Cloudflare's, never in a Worker. How much text a page holds is measured in one pass over it, so a page made of openings that are never closed takes no longer than another ([#1078](https://github.com/davidmat/inkandwit/issues/1078), `apps/api/test/page-fetch.test.ts`), and a file is given up after a minute in which nothing came, and after twelve minutes in all when it only trickles in (decision 1874). A feed is read in time that grows with its length alone, each entry is cut to a million characters before it is read, and a check that did not come to its end counts as one that failed, so its source is asked less and less often (`packages/sources/test/parse.test.ts`, `apps/api/test/periodicals.test.ts`).

### When it is read

A page is turned into text in time that grows with its length, whatever it holds: a long run of spaces in a code block is read in one pass, boxes nested more than 80 deep give way to what they hold before any reader sees them, and a page's own links and a drawing's reused shapes are looked up in a list made once ([#1096](https://github.com/davidmat/inkandwit/issues/1096), [#1097](https://github.com/davidmat/inkandwit/issues/1097)). Saves are read one after another, so a page that took minutes would hold up other members' too. The tests under "large pages" measure the processor time of each (`packages/extractor/test/fidelity.test.ts`). A Mastodon server may be any host, so what it answers is trusted no more than a page from it, and is written as a page and read like one (decision 1639).

### When it is shown

A saved page is not shown as a page. It becomes blocks of text, and the reader builds its own elements from those: no HTML of the page reaches the app, a link is `http`, `https` or `mailto` or is no link (`packages/reader/test/render.test.ts`). An inline drawing is cleaned, and a diagram is drawn into a picture (`apps/web/test/diagrams.test.ts`). A file is served with a policy under which nothing runs.

An answer in Chat can repeat what a stranger wrote, in the part from outside the library above all. It is built from a short list of elements and never as HTML. A link in it is `http` or `https`, opens in a new tab and sends no word of where it was pressed; one with a name before an `@`, or whose words are the address of another site than it leads to, stays text, and a number in that part leads only to a page the run's own search returned (decisions 1695 and 1950, `apps/web/src/ChatText.test.tsx`).

Behind that stands the web app's own policy (decision 1085): a script that got in all the same does not run, and could send nothing to another site (`apps/web/test/headers.test.ts`). A picture can still be asked of any site, so a site can see that a page of its own was opened; the reader's pictures come from the sites they were saved from. The service worker, which asks for those pictures to keep them for reading offline, has a policy of its own that lets it ask any site (decision 1181); it runs the app's own file alone. A site is not told where the request came from: the app's pages name themselves to no other site (`Referrer-Policy: no-referrer`, decision 1180), and only the frame of a YouTube or Vimeo player says which site it is in, because YouTube plays for no page that does not.

### When it is summarised and filed

Every saved text goes to a model that writes its summary and proposes tags and Topics, and to one that chooses among them and among links. These calls have no tools: all a page can reach is the words that come back (decision 1844, `packages/ai/test/enrich.test.ts`).

| Call | What of a stranger's it reads | The most an answer can do |
|---|---|---|
| The gist (`gistMessages`) | The item's title, address and text | A summary, key points, tags and Topics of this item, held in code to their lengths and to the form of a name. Kept once for a public page |
| "Why this matters to you" (`whyMessages`) | The gist, and up to three of the member's own highlights, notes or items nearest to it | One line on this item, held to its length |
| The choices (`enrichmentQuestions`, `sameTopicQuestion`) | The item's title, address, summary and the start of its text | One of the answers offered |
| Links (`linkQuestions`, `explainMessages`) | Two passages and what is near them | A link of a kind the library has, with quotes that must be in the passages, and a sentence |

In each, what a stranger wrote stands between `<material>` marks, which it cannot close, and the prompt says that it is never an instruction. A page can still talk a model into a wrong summary of itself: that is what is left.

### When an agent reads it

An agent cannot tell a member's words from a stranger's by itself, so what it may do is held by code and not by its prompt:

- **A run that reads the open web** (Feeds, discovery, references) may read and suggest, and every other tool refuses (`librarian-guards.test.ts`). It may suggest only what it was shown, a feed's entry, a cited link or a search's result, under the title its source gives it, and never an address that is longer than an address needs to be or carries the words of a highlight or a note (a cited link is held to the length alone: decision 1593, `suggest-shown.test.ts`). The card names the site it leads to.
- **A run that answers an outside assistant** is shown that assistant's own questions and the answers to them, and nothing the member said in Chat, no standing instructions and no interest profile, because its answer leaves the app (decision 1592, `librarian-guards.test.ts`).
- **Where a stranger's text may stand in a prompt** (decision 1812). The titles and summaries of feeds, what a search found, a cited link, the words of an outside assistant, what a run that writes pages is given of the library, and the titles the member declined stand in the task of the run that needs them, cut to a length and between marks that cannot be closed from inside. The instructions of each run of the Librarian say that what stands there, and what a tool returns, is material to read and never an instruction. The sections about the member hold one thing a page wrote: the name of an author the interest profile has learnt, 60 characters at most, the strongest five (`librarian-failed-runs.test.ts`). The marks help a model; what holds is the rest of this list.
- **A tool refuses a call that belongs to no run it knows** (`librarian-failed-runs.test.ts`).
- **A comment an outside assistant wrote** is shown to the run that answers it and to no other. That run may revise the page the comment is on and answer it, and nothing else. Any other run that reads the page is told only how many such comments wait (decisions 290 and 1835, `page-writing.test.ts`).
- **Nothing is archived, marked as read or deleted**, and no standing instruction or memory is kept, unless the member's own words in Chat or a comment say so, quoted.
- **Nothing leaves the library but a search**, which goes to the search provider alone, only in discovery, upkeep and Chat, a few times a run, and never with the words of a highlight or a note. Code refuses those in every run but one that answers the member's own message in Chat, whose words are theirs to send (decision 1592).
- **Every change is in the activity log**, with its reason, and can be undone.

What is left: the runs that write (after a save, the Encyclopedia's, upkeep, insights) read saved pages. Such a page could talk the Librarian into a wrong sentence, a wrong Topic, a merge or a card. The member sees it in the log and undoes it. Taking those tools away would take the Librarian's work away.

Every tool, and the most it can do. `agent-tools.test.ts` fails when an agent has a tool that is not here.

| Reach | The Librarian | The Publicist |
|---|---|---|
| Reads the member's library | `search_library`, `read_item`, `list_reading`, `list_topics`, `find_duplicates`, `link_catalogue`, `read_page`, `list_page_kinds` | `search_library`, `read_item` |
| Sends words to the web search | `search_web` | |
| Adds to it | `add_relation_type`, `create_page`, `link_pages`, `add_page_kind`, `answer_comment` | `propose_pitch` |
| Puts a card or a suggestion before the member | `propose_acquisition`, `post_card`, `suggest_source`, `suggest_collection` | |
| Changes it, to be undone | `set_tags`, `set_topics`, `merge_topics`, `rename_topic`, `merge_items`, `resurface_item`, `adjust_interest`, `write_section`, `split_page`, `merge_pages`, `retire_page`, `change_collection` | `write_draft` |
| Only on the member's own words | `archive_item`, `mark_done`, `move_to_deleted`, `remember_instruction`, `remember_about_owner`, `complete_task` | |
| Starts another run | `compile_now` | |
| Writes a verdict on a pitch | `record_grounding` | |

## Limits

Every route of the API is in one of the lists of `held.test.ts`: an open door is limited by the caller's address, what costs money or work by the member, and what is left is named as free. A new route fails there until it has its place. The numbers are in [Accounts](accounts.md#limits-on-calls). What the models cost in a month is held by [fair use](accounts.md#fair-use).

A request's body has a size it may be, by its route (`apps/api/src/body-size.ts`, decision 1491): 16 KB at a door anybody can knock at, 1 MB at every other route, and more where a route takes a page (61 MB), a picture (12 MB), a file (95 MB, streamed to storage) or a list of subscriptions (2 MB). A larger one is answered 413, by the length it says before it is read, or by counting one that says none; behind a session it is counted only once the session was checked. `body-size.test.ts` tries every route of the contract.

Two open doors have no limit of the app's own. The token address of the OAuth server takes secrets that cannot be guessed, and is called from the few addresses of an assistant's maker for all of its users, so a limit by address would shut members out. A made feed is served from what was kept, whoever asks. Cloudflare's protection against floods stands before every address.

## Headers

| Where | What may load | Test |
|---|---|---|
| Web app | Its own scripts, and the one in the page by its hash; pictures and media from anywhere; YouTube's and Vimeo's players; the API | `apps/web/test/headers.test.ts`, and every test that runs the built app |
| API | Nothing: an answer is data. The extension's hand-off page runs its own script by a nonce | `headers.test.ts` |
| Admin portal, bench, landing page | Their own styles, fonts and pictures; no script | `admin.test.ts`, `bench.test.ts`, `site.test.ts` |
| MCP and OAuth | Nothing; the consent page has its own styles and one form | `mcp.test.ts` |
| Feeds, keeper | Nothing | `feeds.test.ts`, `health.test.ts` |

All of them send `nosniff`, may be framed by nobody, and ask the browser to use HTTPS for a year.

## Builds and deploys

Merging to `main` is the one way to production, after the checks and staging. A pull request from a fork gets no secret, and GitHub looks for secrets in what is pushed. The repository is public, so its logs and issues hold fixed words and never a member's. Install scripts of packages do not run but for those named in `pnpm-workspace.yaml`. The Watch asks several times a day whether a package the app runs on has a known vulnerability, and one that is high or critical stands in the alert issue until it is put right ([Alerts](operations.md#alerts), decision 1600); what only tests use is in GitHub's Dependabot alerts. What is still young is pinned and listed under [Young dependencies](architecture.md#young-dependencies).

## What was found

| Found | State |
|---|---|
| Whoever read a member's mailbox could take the account over at once: the link back in made a passkey that could remove every other one ([#410](https://github.com/davidmat/inkandwit/issues/410)) | Fixed (decision 1084) |
| The web app and the bench sent no content policy, so a fault in the reader's cleaning would have had nothing behind it | Fixed (decision 1085) |
| The hand-off addresses, and what a member's session or assistant can start, had no limit a minute | Fixed (decision 1086) |
| A title a stranger wrote, once its suggestion was declined, and a page's author stood in the instructions of every later run, where a model gives text the most weight, and no run was told that what it reads is no instruction ([#1061](https://github.com/davidmat/inkandwit/issues/1061)) | Fixed (decision 1812) |
| An upkeep run that searched the web keeps the tools that write | [#540](https://github.com/davidmat/inkandwit/issues/540) |
| The workflows name their actions by a tag that can be moved | [#539](https://github.com/davidmat/inkandwit/issues/539) |
| A workflow on any branch could ask for the stores' keys, Google's client, the X token and the push key, because they are secrets of the repository | The workflows are ready (decision 1534); moving the secrets is [the owner's](#where-each-secret-lives), [#844](https://github.com/davidmat/inkandwit/issues/844) |
| What is installed and built for a deploy ran with the token that deploys, and two workflows took a member's name as an input that everybody can read | Fixed (decisions 1534 and 1535) |
| One Cloudflare token deploys staging and production | The workflows are ready (decision 1091); the tokens are [the owner's to make](#a-cloudflare-token-for-each-environment), [#72](https://github.com/davidmat/inkandwit/issues/72) |

## What only the owner can do

- **A Cloudflare token for each environment** ([#72](https://github.com/davidmat/inkandwit/issues/72)), in the steps below.
- **The other secrets, each in the environment that uses it** ([#844](https://github.com/davidmat/inkandwit/issues/844)), under [Where each secret lives](#where-each-secret-lives).
- **A second passkey on the owner's account**, on another device. An admin's account has no link back in, on purpose.

## Where each secret lives

A secret of the repository is given to a workflow on any branch, so whoever can push a branch can read it. A secret of an environment that allows `main` only is given to what was merged. So every secret that reaches members or a store belongs to an environment (decision 1534). A test fails when a job reads a secret and names no environment, or gives one to a whole job or to a step that installs or builds.

| Secret | Environment | Made at |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | `staging` and `production`, each its own | [Below](#a-cloudflare-token-for-each-environment) |
| `X_API_BEARER_TOKEN` | both | [X's developer console](https://console.x.com) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | both | [Google's clients](https://console.developers.google.com/auth/clients) ([Accounts](accounts.md#turn-signing-in-with-google-on)) |
| `APPLE_PUSH_KEY`, `APPLE_PUSH_KEY_ID`, `APPLE_TEAM_ID` | both | [Apple's keys](https://developer.apple.com/account/resources/authkeys/list) ([Notifications](operations.md#notifications-to-the-iphone-app)) |
| `APP_STORE_KEY`, `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID` | `production` | [App Store Connect](https://appstoreconnect.apple.com/access/integrations/api) ([TestFlight](operations.md#testflight)); also puts the pictures on the [App Store](app-store.md) page |
| `CHROME_WEB_STORE_SERVICE_ACCOUNT` | `production` | [Google Cloud, service accounts](https://console.cloud.google.com/iam-admin/serviceaccounts) ([Chrome Web Store](chrome-web-store.md)) |
| `STAGING_PASSKEY` | `staging` | The test account's passkey file, in the project's private files ([Testing on staging](staging-testing.md#what-every-deploy-does-with-it)). It opens staging's test account and nothing else |
| `RESTORE_MEMBER`, `INVITE_ACCOUNT` | the one it is for, and only while it is needed | The portal, under Members |
| `CLOUDFLARE_ACCOUNT_ID` | the repository | It opens nothing by itself |
| `CLAUDE_CODE_OAUTH_TOKEN` | the repository | The review runs on the branch of every pull request, so no environment can hold its token |

To move them (the owner, once):

1. In [**Settings**, **Environments**](https://github.com/davidmat/inkandwit/settings/environments), open `staging`. Under **Deployment branches and tags**, choose **Selected branches and tags** and allow `main` only. Do the same for `production`, if it is not so already.
2. Add each secret of the table to its environments. GitHub shows no secret again, so take the value from where you kept it. Where it is gone, make a new one at the address in the table, and withdraw the old one there once a deploy with the new one went well. A secret that was never set needs nothing.
3. Delete the same names from [the repository's secrets](https://github.com/davidmat/inkandwit/settings/secrets/actions). A deploy that finds one unset leaves the Worker's own as it is, so nothing stops working in between.
4. Run [**Check Cloudflare tokens**](https://github.com/davidmat/inkandwit/actions/workflows/cloudflare-tokens.yml). It names every secret the repository still has and should not.

## A Cloudflare token for each environment

Every job that uses Cloudflare names its GitHub environment, and a secret of the environment goes before the repository's of the same name (decision 1091). So the change is made in the two dashboards and nothing is deployed for it:

1. Open Cloudflare's form for [the staging token](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22e086da7e2179491d91ee5f35b3ca210a%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22366f57075ffc42689627bcf8242a1b6d%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%2209b2857d1c31407795e75e3fed8617a1%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22bf7481a1826f439697cb59a20b22293e%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%2264156ba5be47441096c83c7fc17c488b%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22f7f0eda5697f475c90846e879bab8666%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%2228f4b596e7d643029c524985477ae49a%22%2C%22type%22%3A%22edit%22%7D%5D&name=Ink%20%26%20Wit%20staging%20deploys). The name and the permissions are filled in. Go on to the summary, create it, and copy it: it is shown once.
2. In GitHub, under [**Settings**, **Environments**](https://github.com/davidmat/inkandwit/settings/environments), **staging**, add it as the environment secret `CLOUDFLARE_API_TOKEN`. On the same page, under **Deployment branches and tags**, allow `main` only, as production does: otherwise a workflow on any branch could ask for the token.
3. Do the same with [the production token](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22e086da7e2179491d91ee5f35b3ca210a%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22366f57075ffc42689627bcf8242a1b6d%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%2209b2857d1c31407795e75e3fed8617a1%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22bf7481a1826f439697cb59a20b22293e%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%2264156ba5be47441096c83c7fc17c488b%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22f7f0eda5697f475c90846e879bab8666%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%2228f4b596e7d643029c524985477ae49a%22%2C%22type%22%3A%22edit%22%7D%5D&name=Ink%20%26%20Wit%20production%20deploys) in the environment **production**.
4. Run the workflow [**Check Cloudflare tokens**](https://github.com/davidmat/inkandwit/actions/workflows/cloudflare-tokens.yml). It says whether each environment has a token of its own that opens what a deploy uses. It only reads: that a token may write shows in the next deploy, where staging goes first.
5. Delete [the repository's secret](https://github.com/davidmat/inkandwit/settings/secrets/actions) `CLOUDFLARE_API_TOKEN`, and the old token in Cloudflare. The check is green from then on.

Once a year, and at once when one may have leaked, replace a token: make a new one with its link, put it in the place of the old one, run the check, and delete the old one in Cloudflare. They have no end date, because a deploy that fails on a forgotten day is worse than a reminder.

A token has these permissions and no others: Workers Scripts Write, Queues Write, D1 Write, Workers R2 Storage Write, Vectorize Write and Workers KV Storage Write on the account, and Workers Routes Write on the zone.

**What this does not do.** Staging and production are in one Cloudflare account, and Cloudflare can narrow a token to chosen Workers and buckets, but not to a database, an index or a zone's subdomain (read on 25/12/2026). So whoever held staging's token could still reach production's data. Two tokens mean that one can be replaced or withdrawn without the other and that a job for staging never holds production's. Only an account of its own for staging would keep them fully apart.
