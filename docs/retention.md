# What is kept, and for how long

Every kind of data Ink & Wit keeps has a period, and a background job deletes what is past it (milestone 20, decisions 961 to 964). This page is for the admin and for whoever changes the app; members read the short version in the [privacy policy](https://inkandwit.app/privacy).

The lists below are the code's own: `KEPT` and `STORES` in `apps/api/src/retention.ts`. A test fails when a table of the database is missing from them, and when this page does not hold them word for word. To change a period, change it there and copy the text the failing test prints.

## How a thing is deleted

1. **Deleting something in the app** marks it. For 30 days Undo can bring it back, and nothing shows it any more.
2. **An item** goes to Deleted with its highlights, notes and links. It waits there for its member, however long: Restore brings all of it back, and deleting it permanently, or emptying Deleted, removes all of it at once. From that moment it cannot be restored. Its vectors and files go first and its rows last; when a part of that fails, the **Retention** step finishes it, at the earliest five minutes later, and a library in a store of its own does so itself (decision 1516). A file that a stage still at work put there afterwards goes with the next daily measurement of files, once it is a day old.
3. **After the 30 days** the job **Retention** (`retention`, a step of the 15-minute schedule; for a library in its member's own store, the store's own alarm, which is set for the day the thirty days are over, decision 1150) deletes the thing itself, with its rows in the change log, its search entry, its vector, its file, the lines of the activity log about it and the Bulletin's cards that show it. In the change log one row stays, with the thing's number and that it is gone, so that a device that was offline hears of it.
4. **An account** goes 30 days after it was closed, with everything it has, by the job **Account removals** ([Accounts](accounts.md#what-deletion-removes)).

An Undo that would bring back something deleted for good is refused, and says so.

A thing that something else still needs waits for it, marked and shown nowhere: a subscription for the entries that were saved from it, a Topic that was merged into another for the page it had, a page for the comments on it. It goes in the first run after what needed it is gone, and with the account at the latest.

What the Librarian wrote is treated as what it is about. When an item, a highlight or a note is deleted, the Encyclopedia's pages are revised at once so that none cites it. An earlier version of such a page, which its history shows, may still tell what it said, and is deleted a year after it was replaced.

## Copies outside the database

| Copy | How deletion reaches it |
|---|---|
| Files and vectors | Deleted before the row they belong to, so none is left behind |
| The Librarian's memory | The account's deletion empties it. What a single deleted item left in an old conversation stays until then: the agent framework cannot delete a part of a conversation yet ([#305](https://github.com/davidmat/inkandwit/issues/305)) |
| Posts read from X | Kept once for every member. Once a post was kept for 30 days, the job looks every seven days whether a library, Deleted included, still holds it, and deletes it when none does. A library in its member's own store is asked there; when one cannot be asked, nothing is deleted until the next look |
| The database's history | Cloudflare keeps 30 days of it, to undo a mistake. It cannot be edited, and is read only if the whole database is put back to an earlier moment. After that, run **Account removals** and **Retention** at once: they delete again what they had deleted. An item its member deleted permanently in between is back in Deleted, so tell the members |
| Backups | A copy of every night is kept for 28 days, and one of a file for 28 days after a night found it gone, so what was deleted for good is out of every copy within 30 days. Nothing can be taken out of one sooner. They are read only to put back what was lost, and a restore leaves out what was deleted for good since ([Backups and restores](backups.md#what-a-deletion-means-here)) |
| Logs | They hold numbers and no words of a library, but for an error's own text; they are gone after 7 days |
| The mail service's log | Cloudflare keeps, for 31 days after a message, the address it went to, also once the account or the invitation is gone. An address that mail could not reach, or whose holder reported a message as unwanted, stays on the service's list of addresses it no longer writes to: the owner removes it there (Cloudflare dashboard, Email Sending, Suppressions) when its holder asks. No copy of a message is kept, because **Email preview** is off for the sending domain (decision 872) |
| Model providers, the web search provider, X | What they received to answer a call is under their own terms, which [Privacy records](privacy-records.md#who-else-handles-the-data) names |

## The lists

<!-- the lists, from apps/api/src/retention.ts -->

### In the database

| Table | What it is | How long it is kept |
|---|---|---|
| `users` | The account: name, e-mail address, state, when it was last used (to the hour) | As long as the account |
| `credentials` | Passkeys, their public half. Removing one deletes it | As long as the account |
| `identities` | The Google account that signs in. Removing it deletes it | As long as the account |
| `memberships` | Settings and the Notes to the Librarian | As long as the account |
| `member_storage` | How much the account's files take | As long as the account |
| `push_devices` | A device that receives notifications | Until notifications are turned off on it, or its browser no longer takes them |
| `push_sends` | When the last notification went out | As long as the account |
| `reembeds` | How far a change of the embedding model got | As long as the account |
| `sessions` | A signed-in browser or app | 30 days in the web app and 180 days in the extension and the iPhone app, or until signing out |
| `auth_challenges` | A sign-in under way (5 minutes) | Until it expires or is used, then a day at most |
| `sign_in_flows` | A round trip to Google under way (10 minutes) | Until it expires or is used, then a day at most |
| `assistant_sign_ins` | Connecting an assistant, under way (10 minutes) | Until it expires or is used, then a day at most |
| `assistant_connections` | An assistant connected to the account: the name it gave, and when it connected and was last used | Until 45 days after its last use, or after it was disconnected; at most as long as the account |
| `extension_sign_ins` | Connecting the extension or the iPhone app, under way (2 minutes) | Until it expires or is used, then a day at most |
| `bench_sign_ins` | The admin's way into the test bench (2 minutes), then the 12 hours it is open | Until it expires or is used, then a day at most |
| `admin_sign_ins` | The admin's way into the portal (2 minutes) | Until it expires or is used, then a day at most |
| `admin_sessions` | The admin's session in the portal | 12 hours |
| `email_confirmations` | A link that confirms an e-mail address | A day |
| `invites` | Invitations, with the address each is for | Used: as long as the account it made. Unused: 30 days after it closed. A link back into an account, and a link to sign up with that nobody used: a day |
| `invite_requests` | A request for an invitation from the landing page | Until answered, 90 days at most |
| `items` | What was saved. An item in Deleted waits there until its member restores it or deletes it for good | Until its member deletes it for good; at most as long as the account |
| `snapshots` | Where the saved copy of a page is | As long as the item it belongs to |
| `contents` | The text read from it | As long as the item it belongs to |
| `renditions` | Summary, key points, transcript | As long as the item it belongs to |
| `jobs` | How reading it went | As long as the item it belongs to |
| `item_tags` | Tags on an item | Until its member deletes it, then 30 days; at most as long as the account |
| `item_topics` | Topics of an item | Until its member deletes it, then 30 days; at most as long as the account |
| `tags` | Tags | Until its member deletes it, then 30 days; at most as long as the account |
| `topics` | Topics | Until its member deletes it, then 30 days; at most as long as the account |
| `collections` | Collections | Until its member deletes it, then 30 days; at most as long as the account |
| `collection_items` | What is in a Collection | Until its member deletes it, then 30 days; at most as long as the account |
| `highlights` | Highlights and captures | Until its member deletes it, then 30 days; at most as long as the account |
| `notes` | Notes | Until its member deletes it, then 30 days; at most as long as the account |
| `recall` | When a highlight is next asked about | As long as the highlight |
| `links` | Links between highlights, items and pages | Until its member deletes it, then 30 days; at most as long as the account |
| `relation_types` | The kinds of link | As long as the account |
| `search_index` | Search by keyword | As long as what it finds |
| `search_entries` | Where each entry of that search is | As long as what it finds |
| `data_requests` | What a member asked about the data kept about them, and the answer | Until a year after its answer; at most as long as the account |
| `announcements` | A message from the admin to every member | 90 days; its words go at once when the admin takes it back |
| `reports` | A page shared with the admin with Report a problem, and the admin's answer | 30 days, or until its member stops sharing; the admin's answer 30 days after it was given |
| `store_moves` | How the move of a library into its member's own store went: how far, and how it ended | As long as the account |
| `report_marks` | Where a page shared with the admin is: whose, and until when | As long as the share it points to |
| `pages` | Encyclopedia pages | Until its member deletes it, then 30 days; at most as long as the account |
| `page_revisions` | Versions of a page | The current one as long as the page; an earlier one a year after it was replaced |
| `page_citations` | What a page cites | As long as the version of the page |
| `page_links` | Links between pages | Until its member deletes it, then 30 days; at most as long as the account |
| `page_kinds` | The kinds of page | Until its member deletes it, then 30 days; at most as long as the account |
| `page_comments` | Comments on a page | Until its member deletes it, then 30 days; at most as long as the account |
| `page_comment_messages` | The answers to it | As long as the comment |
| `encyclopedia_pending` | What waits to go into a page | Until it is written up |
| `sources` | Subscriptions | Until its member deletes it, then 30 days; at most as long as the account |
| `entries` | What a subscription brought. Its title, address and short description stay while the feed may bring it again | Content 30 days unless saved; title, address and short description until the feed has not listed it for a month or the subscription ends, then 30 days |
| `entry_contents` | The text of an entry | 30 days |
| `owner_memories` | What the Librarian remembers about its member | The words until its member deletes it, and not a day longer; at most as long as the account |
| `interests` | The interest profile: Topics, authors and sites by weight | As long as the account |
| `acquisitions` | Suggestions and what became of them, so that a declined one is not made again | As long as the account |
| `cards` | Bulletin cards | A year, once closed |
| `chat_messages` | Chat | 7 days |
| `pitches` | The Publicist's pitches | Until its member deletes it, then 30 days; at most as long as the account |
| `drafts` | Drafts on the Writing desk | Until its member deletes it, then 30 days; at most as long as the account |
| `activities` | The activity log, with what undoes each change. A line about a thing goes with it when that is deleted for good | A year |
| `run_scores` | What a run of the Librarian cost and wrote | 400 days |
| `events` | What was opened, read on, finished: the interest profile is learned from it | 180 days |
| `usage` | The ledger: model calls, posts read from X and saves | 400 days |
| `changes` | The change log that keeps devices in step | As long as the thing it is about. Of a thing that was deleted only its number stays; of history that aged out, nothing |
| `idempotency_keys` | The answer to a change made offline, so it is made once | 7 days |
| `bulletin_entries` | The Bulletin before it had cards; nothing writes it | A year |
| `concept_pages` | Pages before the Encyclopedia; nothing writes them | As long as the account |
| `concept_page_versions` | Their versions | As long as the account |
| `concept_page_highlights` | Their highlights | As long as the account |
| `x_captures` | Posts read from X, kept once for every member | As long as a library holds the post, then 7 days or so, and at least 30 days in all; at once when X reports it deleted |
| `x_capture_posts` | Which posts it holds | As long as the kept post |
| `x_capture_claims` | A read of X under way | A minute |
| `x_edits` | Posts X reported as edited | As long as the kept post |
| `x_compliance_jobs` | Checks with X for deleted posts | 30 days |
| `x_read_posts` | Which posts X returned today, everyone together, so that each is counted once | Until X is read on a later day |
| `x_reads` | How many posts were read in a day, everyone together | As long as the service runs |
| `admin_audit` | What an admin did. It holds a member's number and no name or words, and cannot be changed: it is the evidence that the rules were kept | As long as the service runs |
| `ai_settings` | Which model does what | As long as the service runs |
| `ai_settings_changes` | What an admin changed about it | As long as the service runs |
| `portal_settings` | The service's settings | As long as the service runs |
| `integration_state` | Whether an outside service answers | As long as the service runs |
| `job_runs` | Runs of the background jobs | 14 days |
| `dead_letters` | Work that failed and is tried again: the item's number, or the address of a recording in it | 30 days |
| `stat_days` | Sums over every account together | As long as the service runs |
| `stat_rolls` | Which days were counted | As long as the service runs |
| `stat_groups` | Of those who joined in a month, how many came back each week and reached a first save, highlight, page and question; sums that name nobody | As long as the service runs |
| `stat_stores` | Sums of what the libraries in stores of their own counted | As long as the service runs |
| `spend_months` | What everyone spent in a month, in sum | As long as the service runs |

### Outside the database

| Place | What it is | How long it is kept |
|---|---|---|
| Files (R2) | Saved copies, uploads, recordings, captures and a book's pictures | As long as the item or the highlight; at most as long as the account |
| Search by meaning (Vectorize) | Numbers made from the text of items and their passages, highlights, notes and pages | As long as what it finds |
| The Librarian's own memory (Durable Object) | What the Librarian needs to go on where it stopped | Notes on a run 90 days; its conversations as long as the account |
| A member's own store (Durable Object, in the European Union) | The library of a member whose library has moved there. Nobody's has yet: it holds no row of a library | As long as the account |
| The connector's grants (Workers KV) | Which assistant may read the library | Until the assistant is disconnected, or 30 days without use |
| History of the database (D1 Time Travel) | Cloudflare's copy of every change, to undo a mistake. A deleted row is in it until it ages out | 30 days |
| Backups (R2, a bucket of its own) | A copy of the database made every night, without sign-ins and kept X posts, and of every file. Read only to put back what was lost | A day's rows 28 days; a file as long as the library holds it, then 28 days |
| The keeper's database | How often what failed, without any words of the error, and each backup and restore. Of a member's restore the account's id | Counts of errors 30 days; the list of backups and restores as long as the service runs |
| The Workers' logs | One line a request, with the internet address and without what follows the question mark; the words of an error, without the addresses and the quoted words in them where the app wrote the line | 7 days |
| Cloudflare's Issues | Errors that are alike, grouped by Cloudflare: a title made of the error's words as the log has them, the Worker, how often and when | What led to each error 7 days; the title until Cloudflare drops it, for which it names no time |
| The AI Gateway's log | Its logs are off since 25/12/2026. A call paid from the gateway's credits, as a web search is, still leaves its provider, time and cost, and never its text. Of calls before that day: which model, when, how much text and what it cost | Until the owner deletes it, or its room is full |
| The mail service's log | For each message the address it went to, its subject, which is the app's own words, and what became of it. Never its text, which holds a link | 31 days; an address that mail could not reach, or whose holder reported a message as unwanted, a day, seven days or until the owner removes it, by the reason |
| The model test bench's database | Runs on the project's own test pages. Nothing of a library | As long as the service runs |
| The database of the feeds made from pages | Feeds made from public pages, shared by everyone, and when each was last read. Never who asked for one or reads it | Until the owner deletes the feed, two days when nobody ever read it, or a year after it was last read; each feed's newest 100 entries |
| The shared work Worker's database and bucket | Work on public pages, done once for everybody, under a hash of the address or of the text. Never the address, who asked for it or who holds a copy | A page as our servers read it one day; what was made from it 30 days after it was last asked for |
| The member's own devices | Copies for reading offline and changes that wait to be sent: in the browser of the web app, and in the iPhone app, with the PDFs that were opened, the titles its widgets show, and the Librarian's places, the Collections, drafts, Deleted and Membership's settings as they were last read | Until signing out, or removing the offline copies; in the browser the oldest also go at the ceilings in [Web standards](web-standards.md), and what was deleted goes once the app finds it gone; when a session ends by itself, the iPhone keeps only the unsent changes, until the same member signs in or another does |

<!-- the lists end -->
