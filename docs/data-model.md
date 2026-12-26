# Data model

This file describes the target agreed on 08/12/2026 (decisions 203 to 232). Shelves, Up next, aging and the generated API client are built (milestone 11), and so are the Encyclopedia (milestone 12), Chat with Bulletin cards (milestone 13) and media captures (milestone 14). WebMCP, the last part that changed with it, is built too (milestone 17, decision 323): a change made through a WebMCP tool is an Activity by the assistant role whose data records `from: "webmcp"` in place of an MCP client id.

This describes entities and relationships, not final column lists. Milestones define the exact schema in `packages/schema`. Every entity belongs to one user, carries created and updated timestamps, and is soft-deleted.

## Core

| Entity | Purpose | Key fields and relations |
|---|---|---|
| User | An account | identity, invite used, admin; its e-mail address, lower-cased, and when that address was confirmed: a confirmed address is unique, an unconfirmed one reserves nothing (decision 807); how many invitations it was given (decision 808); when it was paused and by whom (the admin or its member), and the day it is deleted when it is being removed (decision 801); when its member was last seen, to the hour, which the Librarian's scheduled runs ask (decision 990); where its library lives: `shared` (this database, everybody today), `moving`, or its `own` store (decision 1005) |
| Item | Anything saved | type, URL, title, author, the day it says it was published (decision 327), source site, language, shelf (reading, reference, done, stacks) with when and by whom it was moved, progress (unread, in progress or finished, with the share read and the text offset, PDF page or playback position, and when that place was reached, `place_at`, so one sent late does not undo a later one, decision 1106; never changes the shelf), places in the videos and recordings of its body that are ten minutes or longer (the block's address and the second, at most twenty, the newest last; decision 1055), last touched, resurfaced (a Stacks item brought back to Up next), triage score, "not for publication" flag, "do not process" flag (no content sent to model providers) |
| Snapshot | Original content at save time | belongs to Item; pointer to R2 object; capture method (client or server); origin (`fetched` by our servers from a public address, read by a `public-id`, or `private`: decision 999, only the first two may ever ask shared work); content hash |
| Content | Canonical extracted form | belongs to Item; structured blocks, of any kind in any item ([Content blocks](#content-blocks)); extractor name and version; quality score |
| Rendition | A derived form of an item | belongs to Item; kind (summary, key points, why-it-matters, transcript, later audio and others); generator and version; status; pointer to data (a transcript's data names its source and language, and carries `partial: true` when the model's answer broke off and lines may be missing, decision 616; a visual pass's data carries its scenes and `partial` the same way, decision 917) |
| Highlight | A marked passage or a capture | belongs to Item; kind (text, image, PDF region, video moment); quoted text; prefix and suffix context; position in Content; timestamp range or page coordinates where relevant; for a capture, what it was captured from (an image's address, or the address of the video in the body a moment is of, decision 1054), the media in R2 and its generated description |
| Note | Owner's writing | attaches to a Highlight, an Item or a Page |

Renditions are the extension point for future forms. Adding a kind requires no schema change.

## Content blocks

An item's content and an entry's are a list of blocks (`Block` in `packages/schema/src/content.ts`). An item's type says what it mainly is, not what its body may hold (decision 1040), so any block may stand in any item.

| Block | Fields | Text in the text model |
|---|---|---|
| `paragraph`, `heading` | `content`; a heading's `level`; a transcript passage's `time` | The words |
| `code`, `math` | `text` and `language`; `latex` | The code, the LaTeX |
| `list`, `quote`, `table` | `items`, `ordered`, `start`; `blocks`; `rows` | What they hold |
| `image` | `src` (an address, or for a drawing made in the page the drawing itself, `data:image/svg+xml`, decision 1059), `alt`, `caption`, `description` (what it shows, in a model's words, decision 1065) | The caption |
| `video` | `src` (a file, or the canonical page of a YouTube or Vimeo video), `poster`, `caption`, `duration` in seconds, `loop` for a silent repeating clip, `captions` (the page's own captions files: `src`, `language`), `transcript` (paragraphs with a `time`) | The caption, then the transcript |
| `audio` | `src`, `title`, `caption`, `duration`, `captions`, `transcript` | The caption, then the transcript |
| `embed` | `url`, `title` | None |

Of the last three only `src` and `url` are always there (decision 1041). No file of theirs is kept: they play from where their author published them (decision 1042). A transcript is part of its block (decision 1049): when it arrives, the item's content is written again and its highlights are found again, and content that is written again keeps the transcript of a block whose address it still holds (`keepTranscripts` in `apps/api/src/body-media.ts`). A picture's description is kept in the same way (`keepDescriptions`), but is not in the text model, so nothing moves when it arrives; `describedText` in `packages/reader/src/text.ts` is the text with the descriptions in it, which search, the summary and the Librarian read. A diagram is not a block of its own: it is an `image`, or `code` in the language `mermaid`, which the reader draws (decision 1060). A block of a kind a reader does not know draws nothing and adds no text.

## Organisation

| Entity | Purpose | Key fields and relations |
|---|---|---|
| Collection | Manual grouping, changed only by the owner | name; "not for publication" flag; many-to-many with Item |
| Topic | Automatic grouping | name, description; many-to-many with Item; maintained by the system; has a Page of kind Topic |
| Tag | Automatic keyword | many-to-many with Item |

## Encyclopedia

| Entity | Purpose | Key fields and relations |
|---|---|---|
| Page kind | Entry in the catalogue of page kinds | name, definition, who added it (seed or Librarian), status. Seeded with source, Topic, concept, technology, organisation, person, answer |
| Page | One Encyclopedia page, written by the Librarian | kind; title; generated body with a citation on every sentence (to a Highlight, Note or Item); the Item or Topic it stands for, where it has one; current revision; owner Notes kept separately |
| Page revision | One version of a page's body | belongs to Page; body; what caused it (compile, upkeep, a Comment, Chat); the Comments it answers |
| Comment | The owner's steer on a page | belongs to Page; quoted text with prefix and suffix context, or the whole page; kind (correction, suggestion, mark, question); state (open, answered, reopened); the Librarian's reply and the revision that answered it |
| Relation type | Entry in the relationship catalogue | name, definition, who added it (seed or Librarian), status |
| Link | A typed relationship | source and target (each a Highlight, Item or Page); Relation type; one-sentence explanation; evidence quotes; confidence; how it was decided (decision model, generative or capture) |

Pages form a graph: a page relates to other pages through Links (`part_of`, `made_by`, `example_of` and the rest of the catalogue) and can have several parents.

As built in milestone 12 (decision 257): the tables are `page_kinds`, `pages`, `page_revisions`, `page_citations` (per page and revision), `page_links` (page-to-page links on the relation catalogue), `page_comments` with `page_comment_messages`, and `encyclopedia_pending` (new material waiting for a compile; `given_back` counts how often a failed or cut-off compile run gave a mark back, at most 3, decision 420). Citations are written `[item:<id>]`, `[highlight:<id>]` or `[note:<id>]` after each sentence. Notes and links that point at a page store the target type `concept_page`, which the API calls `page`. Pages, page kinds, page links and page comments are in the change log; revisions and citations are read with their page.

## Periodicals

| Entity | Purpose | Key fields and relations |
|---|---|---|
| Source | A subscription | connector kind, address, settings, cursor, last checked; the owner's name, folder and content setting (`auto`, `feed`, `page`); icon |
| Entry | One incoming piece | belongs to Source; title, URL, published date, content; expiry date; state (unread, read by Librarian, promoted, saved, expired); the owner's read time; full, excerpt or none; lead image; enclosures |
| Entry content | An Entry's content as blocks | one per Entry and origin: `feed` (what the feed sent) or `page` (its page, extracted); word count; the extractor for a page; why a page could not be read |

An Entry becomes an Item only when the owner saves it or accepts it from Acquisitions.

As built for the feed reader (migration 0034, decisions 446 to 452; migration 0070 added `read_set_at`, when the owner last marked the entry read or unread, by which a phone's late mark is compared, decision 1108): `entries` gained `read_at` (the owner's reading; entries stored before it were taken as read), `content_kind`, `image`, `enclosures` (JSON) and `content_hash` (a changed hash updates the entry in place). `entry_contents` holds blocks, never feed HTML; its rows are deleted when the Entry expires, or for a saved or promoted Entry when its 30 days in Periodicals are over. `sources` gained `name` (the owner's; `title` stays the feed's own), `folder`, `content` and `icon_url`. Entries and Sources carry the new fields in the change log (`readAt`, `contentKind`, `image`; `title`, `feedTitle`, `folder`, `content`, `iconUrl`); entry contents are read on demand and not synced. When a check updates an entry in place, its `page` row is deleted, so the page is read again at the next opening. An OPML import writes its new sources with their name and folder in batches.

## Agent roles

| Entity | Purpose | Key fields and relations |
|---|---|---|
| Activity | Log of every agent action and every action an external assistant or browser agent takes, and of a page its owner shared with the admin (decision 847) | role (Librarian, Publicist, assistant, or owner for the member's own act), origin (MCP client or WebMCP), action, target, reason, undo data, undone flag |
| Card | One thing on the Bulletin | kind (recommendation, acquisition, insight, contradiction, connection, source suggestion, Collection suggestion, Encyclopedia update, changes, question); origin (automatic or asked in Chat); state (new until the board has shown it or Discuss opened it, then seen; acted on, dismissed, faded); body; actions; the records it points to |
| Chat message | One turn of the owner's conversation with the Librarian; kept for 7 days | author (owner, Librarian, or an outside assistant by name); body; the Cards it shows; the Card it discusses |
| Acquisition | A suggested piece of content, shown as a Card | URL or Entry; reason; origin (Periodicals, reference followed, web search); state (pending, accepted, declined) |
| Pitch | A Publicist suggestion | angle, why now, format, topic, claims with the Highlights, Notes or Items each cites, supporting Highlights and Notes, grounding check result, state |
| Draft | Writing on the Writing desk | belongs to a Pitch or stands alone; format; topic; body with citation marks; published flag and link |
| Membership | Owner preferences | structured settings; Notes to the Librarian; Publicist settings |
| Interest profile | What the system has learned | weighted Topics, authors and sites; owner corrections |
| Recall schedule | When a highlight is next asked about on a recall card (decision 328) | highlight, gap in days, when due, times asked and forgotten, last answer; table `recall` (migration 0036) |
| Owner memory | Something the Librarian knows about the owner (decision 325) | kind (fact, event, task), body, date (when an event happens or a task is due), state (current, superseded, done), what superseded it, where it was kept from (Chat message, comment, or the owner in Membership) and the owner's quoted words; table `owner_memories` (migration 0030); synced as `memory` |
| Run score | One Librarian run's cost and quality (decision 322) | kind, how it ended, model, model calls, tokens in and out, cost, items taken in, revisions and pages written, sentences, support, unsupported sentences, churn, contradiction cards; table `run_scores` (migration 0019) |

As built in milestone 13 (migration 0017, decisions 268 to 278): cards are the table `cards` (kind, origin, state, body, refs, a `data` column with what its actions need, the subject it is about, the Chat answer that shows it, the changes card's day, notability, when it fades) and are in the change log as `card`. Chat messages are the table `chat_messages` (author, the assistant's name, body, outside-library text, citations, the steps shown while it works, status, the message it answers, the card it discusses, the page it was saved as); they are not synced and are deleted after 7 days. `activities.card_id` names the changes card that reported an action. The old `bulletin_entries` table stays, unused (decision 237). A faded Acquisition is `withdrawn`.

## Operations

| Entity | Purpose | Key fields and relations |
|---|---|---|
| Event | Behaviour signal | kind (saved, opened, progress, highlighted, done, archived, aged, returned to Reading, accepted, declined); target; time |
| Change | Sync change log | per-user cursor, entity, field-level change |
| Job | Pipeline stage state | item, stage, target (what of the item the stage is about: a highlight for `connect`, the address of a video or a recording in the text for `transcribe`, a digest of the address of a picture in the text for `visual`; empty for the item itself), status, attempts, error |
| Usage | The ledger of what a member used: one row for each model call, one for each read of posts from X (workload `x`, units: the posts X returned; the row is written before X is asked, holding posts of the member's day at no cost, and takes what X returned after the read), and one for each save (workload `save`, no cost), from which a day's saves are counted, so a save still counts when its item is deleted | user, workload alias, tokens or units, cost, time |
| Spend month | What everyone spent in a calendar month, in sum: read for the ceiling on fair use, added to with every ledger row, and kept when an account is removed (decision 840) | month, amount |
| AI setting | The model behind a workload alias, set in the admin portal; applies to every account | workload alias, model and request options, price, changed by, time |
| AI setting change | Every change of a workload's model, from the admin portal or the model test bench (decision 338) | workload, setting before and after (after empty: back to the default), changed by, source (admin, or the bench run with its score, case count and dataset version), time |
| Invite | What makes one account, or adds a passkey to one (decisions 241, 578 and 808) | token hash (the link itself is stored nowhere), the address it is for, when it was e-mailed (empty when it was passed on as a link), who sent it, whether it came out of a member's supply, note (the admin's own, never sent), expires, used and by whom, withdrawn; for a passkey link, the account it is for, and whether it is a link back into that account, asked for by e-mail (decision 813). One that nobody used is deleted 30 days after it expired or was withdrawn (decision 812), and a link back into an account a day after it was made, used or not |
| Invite request | A request for an invitation from the landing page's form, kept until the admin approves or declines it and for 90 days at most (decision 810). It belongs to no account. Where it came from is not kept | id, e-mail address (one request an address), the line its sender wrote, created |
| E-mail confirmation | A link sent to an address a member wants on their account; the address changes when the link is confirmed (decision 807); 24 hours, and a new one replaces the old | user, address, token hash, created, expires, used |
| Identity | A way to sign in that somebody else vouches for: the Google account that opens an account (decision 816). One a provider for an account, and one account for an identity | user, provider (`google`), the provider's own id for the person, which is all a sign-in is matched by, the address the provider shows (a label for the member, matched on nowhere and written to by nobody), created, last used |
| Sign-in round trip | A round trip to Google that is under way: made when the browser leaves, taken out when it comes back, gone after ten minutes (decision 816) | hash of the state Google hands back, hash of the cookie only the browser that began holds, what it is for (sign in, a new account, add, confirm), nonce, PKCE verifier; for a new account the invite and the name that was typed; for a member's own the account and the hash of the session that asked; where to go on to; expires |
| Portal setting | A setting of the whole environment that the admin changes in the portal: the ceiling on members and the number of invitations a new member starts with (decision 808), whether the landing page's request form is open (decision 810), whether members can sign in with Google (decision 818), the amounts of fair use (decision 840), and whether each outside service is on (decision 844; no row means on) | key, value, time |
| Bench sign-in | One-time ticket that signs the admin in to the model test bench (decision 332) | ticket hash, user, state hash, expires, used |
| Admin sign-in | One-time ticket that signs an admin in to the admin portal (decision 762); a table of its own, so a bench ticket opens nothing there | ticket hash, admin, state hash, expires, used |
| Admin session | A session in the admin portal, kept by the API because the portal Worker holds no data; twelve hours | token hash, admin, created, expires |
| Admin audit record | What an admin did, from the portal or the test bench (`app` marks the records of the web app's admin page, removed by decision 871); written with the change itself and never changed or deleted, which three triggers enforce ([Admin portal](admin-portal.md)). It holds ids and settings, and no name but the admin's own and no text a person typed (decision 800) | sequence number, id, admin id and name as it was, door (portal, app, bench), action, what it was done to, value before and after, time |
| Report | A page its member shared with the admin with Report a problem, for 30 days (decisions 763 and 847). One open share an item. Stopping it marks it ended and empties the note; the `removals` step deletes the rows that ended or ran out, and deleting the item for good deletes its share | user, item, note (the member's words, 500 characters at most), the activity log's line, created, expires, ended, first opened by an admin; table `reports` (migration 0055); routes `GET`, `POST` and `DELETE /items/{id}/report` |
| Data request | What a member asked about the data kept about them, and the admin's answer (decision 966). Due a month after it was asked. At most five of a member's wait at once; the `retention` step deletes one a year after its answer | user, kind (`access`, `correction`, `erasure`, `restriction`, `objection`), words (4,000 characters at most), created, due, answer, answered; table `data_requests` (migration 0061); routes `GET` and `POST /membership/data-requests` |
| Re-embed | Progress of re-embedding one account after the embedding model changed | user, model, kind and cursor reached, done, total, started, last moved, finished |
| Idempotency key | A change sent with an `Idempotency-Key` by the web app's outbox, and its answer, kept seven days so a repeat is not applied twice (decision 485) | user, key, method, path, body hash, state (running, done), kept status, content type and body, time |
| Push device | A browser, or the iPhone app on a phone, that receives the Bulletin's push notifications (decisions 528 and 1116) | user, push endpoint and its keys (an app has none), time zone, name, created, last pushed |
| Push send | When a user was last sent a push, and the newest card it told of, so at most one goes out a day (decision 528) | user, last push time, last card time |
| X capture | An X post's thread as the X API gave it, kept once for every member by post id, so a post is read from X once (decision 667) | first post id, thread (posts as the extension sends them), the thread's post ids (each also a row in a lookup by post id), all ids with quoted posts, fetched, last compliance check, removed (thread emptied), when it was last looked at for a library that holds it: after its first 30 days, one that no library holds is deleted within about a week (decision 964). A short-lived claim row per post being read makes a second save close behind wait for the first one's capture instead of reading X again |
| X compliance job | One batch compliance job at X, started every six hours (decision 668) | X's job id, status (uploaded, done, failed), download address, post count, captures removed, created, finished |
| X edit | A kept post that X's compliance check reported as edited, so that the captures holding it are read again once (decision 845). One report a post id: the same report in a later check changes nothing. Like the captures, it belongs to no member | post id, reported, reads X answered without a whole thread (given up at two), done with (read again or given up; empty while it waits) |
| Integration state | How an outside service of the integrations gateway last answered (decision 844): one row a service, named from the app's own list (X, web search, page rendering, transcripts, podcast directory), written after every call. It holds nothing of a library | service, last success, last failure and its kind (limited, refused, down, unreachable, other; never the error's words), failing since (the first failure after the last success; empty when the latest call succeeded) |
| Member storage | What an account keeps in files, for the limit the admin sets (decision 870): one row an account, written by the `storage` step's measurement of its files in R2 and by each large file that comes or goes between two measurements | user, bytes as last measured, when, bytes that came and went since, and the place of a measurement under way (started, prefix, last file listed, bytes and files so far, what had come and gone when it began) |
| Dead letter | A message of the pipeline's queue that failed on every try (decision 1082), kept as it was so that it can be sent again; deleted when it is sent, and after 30 days | user (none for an admin's run of a job), kind, message, when it is sent again (empty once it waits for the admin), created |
| Job run | One run of a step of the cron trigger, on schedule or asked for in the admin portal (decision 370); kept 14 days | step, trigger (schedule or admin), the admin who asked, status (queued, running, ok, failed), counts of what it did, error, queued, started, finished |
| Statistics day | One number for one UTC day and one figure, over every account together (decision 843): how many items were saved, what a workload cost, how long a stage of the pipeline took in sum. It names no member, holds nothing of a library, and is not deleted with an account. Most figures are counted from the tables; an account's deletion, a read of X the app made by itself and every call to an outside service (decision 844) are added as they happen, and what is measured (the database's size, the vectors, the queue, the weight of a table; decision 991) is set when it is measured | day, figure, value |
| Statistics roll | When a day was last counted and whether it is closed: a closed day's figures are final and never counted again | day, counted at, closed |

The model test bench keeps its runs in its own D1 database (runs, results, reservations, spend, sessions); `docs/test-bench.md` describes them.

## Where each table lives

Today every table is in one D1 database. Once a library is in its member's own store (decisions 998 and 1004, [A library in its member's own store](member-stores.md)), each table is in one of three places. The list is `PLACE` in `apps/api/src/store/places.ts`, and `apps/api/test/places.test.ts` fails when a table has no place in it, so a new table needs one. Nothing has moved yet: this is what the move goes by.

| Place | Rule | Tables |
|---|---|---|
| **The member's store** | The member's library. Every row names its member, except the catalogue every account starts with (`SEEDED`), and nothing of another member is in it | `acquisitions`, `activities`, `bulletin_entries`, `cards`, `changes`, `chat_messages`, `collection_items`, `collections`, `concept_page_highlights`, `concept_page_versions`, `concept_pages`, `contents`, `drafts`, `encyclopedia_pending`, `entries`, `entry_contents`, `events`, `highlights`, `idempotency_keys`, `interests`, `item_tags`, `item_topics`, `items`, `jobs`, `links`, `memberships`, `notes`, `owner_memories`, `page_citations`, `page_comment_messages`, `page_comments`, `page_kinds`, `page_links`, `page_revisions`, `pages`, `pitches`, `recall`, `relation_types`, `renditions`, `reports`, `search_index`, `snapshots`, `sources`, `tags`, `topics` |
| **The register** | What the app must know about every account at once, or without opening a library: who may come in, what was spent, what the schedule did, what an admin sees | `admin_audit`, `admin_sessions`, `admin_sign_ins`, `ai_settings`, `ai_settings_changes`, `assistant_sign_ins`, `auth_challenges`, `bench_sign_ins`, `credentials`, `data_requests`, `dead_letters`, `email_confirmations`, `extension_sign_ins`, `identities`, `integration_state`, `invite_requests`, `invites`, `job_runs`, `member_storage`, `portal_settings`, `push_devices`, `push_sends`, `reembeds`, `run_scores`, `sessions`, `sign_in_flows`, `spend_months`, `stat_days`, `stat_rolls`, `stat_stores`, `usage`, `users`, `x_compliance_jobs`, `x_edits`, `x_reads` |
| **Shared** | Kept once for everybody, and names no member | `x_capture_claims`, `x_capture_posts`, `x_captures` |

Shared work and the made feeds are shared too, in Workers and databases of their own, so they are not in this list.

Some tables could have gone either way (decision 1004):

- `memberships` is the member's: it holds the member's own settings and what they wrote for the Librarian. One read of it is over every account today, the push step's, which is the one that has to come apart ([#557](https://github.com/davidmat/inkandwit/issues/557)): see `push_devices` below.
- `idempotency_keys` is the member's: a key is looked up only by its member's own request, with the change it stands for.
- `reports` is the member's, because a share lives and ends with its page. The register keeps which accounts have an open share, so the portal's list opens only those stores.
- `usage`, `run_scores` and `member_storage` are the register's, although each row is about one member: a limit is counted from them before a cost is made, for every door at once, and the admin's Fair use page reads them for every account.
- `push_devices` and `push_sends` are the register's: the step that sends pushes looks at every device in one statement. Which kinds of push a member wants is in `memberships`, so the store tells the register when that changes.
- `dead_letters`, `reembeds` and `data_requests` are the register's: each is a list an admin or the schedule reads over every account, and a letter can be about no account at all.
- `relation_types` and `page_kinds` are the member's, although the kinds every account starts with are rows that name nobody (`SEEDED` in the same file). Each store gets those rows with its schema ([#555](https://github.com/davidmat/inkandwit/issues/555)), so a statement that reads the catalogue and the member's own kinds together stays as it is, and the mover copies only the rows that name its member. A test fails when another table of a store may hold a row without its member.
- `jobs` is the member's, with the items its rows are about. The schedule's looks over every account's jobs become each store's own alarm.

A statement cannot read two places, and a batch cannot change two. The same test lists every statement and batch that does so today (21 statements and 3 batches on 26/12/2026), each with how it comes apart:

| Today | After the move | Issue |
|---|---|---|
| A step of the schedule chooses accounts by what their library holds (jobs that stalled or may be tried again, pages not rendered, sources due, summaries of an older prompt, the Encyclopedia's backlog, pitches waiting for checks, cards for what the Librarian did) and asks in the same statement whether the account is open | The store wakes itself for this work, and asks the register only whether its account is open | [#557](https://github.com/davidmat/inkandwit/issues/557) |
| The day's statistics count every account's rows through `users` | Each store counts its own day, and the register adds what the stores hand it | [#558](https://github.com/davidmat/inkandwit/issues/558) |
| The portal's Reports page joins shares, accounts and items | The register keeps which accounts have an open share, and each of those stores answers for its own. The audit record is written in the register first, and the store then marks the share as opened | [#558](https://github.com/davidmat/inkandwit/issues/558) |
| The member's card reads the account and the library's counts in one statement | The account's line from the register and the counts from the store, put together in code | [#556](https://github.com/davidmat/inkandwit/issues/556) |
| The push step joins devices to the member's settings | The devices stay in the register, and the store tells it when its member turns a kind of push on or off | [#557](https://github.com/davidmat/inkandwit/issues/557) |
| A save books its line in the ledger in the batch that makes the item | The register counts the day and books the save in one statement, before the store makes the item, and takes the line back when no item was made | [#556](https://github.com/davidmat/inkandwit/issues/556) |

The test reads the source as text. It sees a statement written in one piece and a batch written in one place. Work that reads one place and then the other in two statements (an account's removal, export, the measurement of storage, retention, what the phone reads through `GET /sync`) is not in its list, because it already is in two steps: it changes where it asks, in the issues above.

## Rules

- **Scoping:** every read and write is scoped to the user. AI settings are an exception: they belong to the deployment and only admins change them (decision 179). X captures are the other: they hold only public posts, read with the deployment's own X key, and each member's item keeps its own snapshot and content made from one (decision 667). The isolation tests show it by running every route, connector method, queue stage and agent tool as a second member holding the first one's ids, who reaches nothing (decision 760). Queries are not run one by one: a check of the API's source (`apps/api/test/queries.test.ts`) fails on a statement that reaches a table with a `user_id` column and compares `user_id` to nothing, unless it is listed there with its reason. A statement that compares it once passes that check, so a join that filters one table and reaches another by a wrong key is caught only by the tests that run the route.
- **Accounts:** an account is open, paused or leaving (paused with a day of deletion). Every door reads that state: the web app's session, the extension's, a connector's token, the sign-in hand-offs and sign-in itself. Background work for a member asks `accountOpen` (`apps/api/src/members.ts`) before it starts; retention, X compliance and re-embedding go on for a paused account (decision 802). When the day comes, the `removals` step deletes everything the account has (`apps/api/src/account-removal.ts`): its `MEMBER_TABLES` lists every table with a `user_id` column in an order where a row goes before what it refers to, and a test fails when a table with `user_id` is missing from it or when a row, file, vector or agent state of a deleted member is left ([Accounts](accounts.md), decisions 803 to 805).
- **Change log:** every mutation of a synced entity writes a Change in the same transaction.
- **Events:** record them from the first milestone that produces them. Resurfacing, triage and the interest profile depend on this history.
- **Shelves:** only the owner moves an item to Done, to Reference or back to Reading, and only the owner archives. On its own the Librarian's one move is aging a Reading item the owner has not touched for 30 days into the Stacks, logged with undo; it makes the other moves only on the owner's instruction (decision 227).
- **Pages:** only the Librarian writes a page's body, and it never reads or writes the owner's Notes on it. A Collection changes only by the owner's action or instruction.
- **Deletion:** soft first. An item waits in Deleted until its owner deletes it permanently, which removes its files and vectors too. Anything else that was deleted goes for good after 30 days, by the `retention` step (`apps/api/src/retention.ts`, decision 962), and leaves one row in the change log, which says that it is gone. History (activity, answered cards) ages out after a year and leaves none (decision 963): the web app keeps no copy of them past the next reading, and a client that keeps a synced copy (the Apple apps, planned) has to drop them by the same age.
- **Periods:** every table has a line in `KEPT` in `apps/api/src/retention.ts` with how long its rows stay, and a test fails when one is missing ([What is kept](retention.md), decision 961).
- **Highlights survive re-extraction:** when Content is regenerated, re-anchor each Highlight by its quoted text and context.
- **Copies on the iPhone:** the iPhone app keeps items, highlights, notes, sources, entries and texts in a SQLite file of its own, with what other places last showed (the Librarian, Collections, drafts, Deleted, Membership) and the changes that wait to be sent (decision 1107), and beside it the PDFs that were opened (decision 1113). The API stays the source of truth. Both are in no backup and are emptied at sign-out, when the session ends (but for the unsent changes) and when another user signs in.
- **Copies on the web app's device:** the web app's service worker keeps the API's answers, PDF and EPUB files and reader pictures in Cache Storage under the signed-in user's id, as read-only copies for offline reading (decision 525). They are never a source of truth, are never served to another user, and are removed at sign-out or when another user signs in. Changes made offline wait in the web app's outbox (IndexedDB, `library-outbox`) under the user's id until they are sent (decision 526).
