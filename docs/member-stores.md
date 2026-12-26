# A library in its member's own store

This is a design, not yet built. It follows the owner's choice of 25/12/2026 ([#449](https://github.com/davidmat/inkandwit/issues/449), decision 998): each member's library lives in a store of its own, and work on public content is still done once for everybody (decision 999). The page says what moves, what stays, what is shared and what never is, how members are moved, and in which order it is built. [Scaling](scaling.md) has the measurements that led here.

Until the build's pull requests merge, the app is as [Architecture](architecture.md) describes it: every library in one D1 database.

## Why

One D1 database holds 10 GB, and Cloudflare does not raise that. Slimmed to 40 KB an item it is full at about 250 typical members. A store for each member has no such ceiling, and three things come with it:

- A library is one unit: to place, to export, to restore and to delete.
- Libraries are apart by construction. Today a missing `user_id` in one statement shows one member another's library, and tests hold the rule (decision 760). In a store of its own there is nobody else's row to read.
- A read costs what the member's own library costs. The load rig's first rule, that no read grows with other members, stops being something to test for.

## What Cloudflare gives, as read on 25/12/2026

| | |
|---|---|
| A store | A Durable Object with SQLite storage: 10 GB each on Workers Paid, any number of them, no limit for the account |
| Full-text search | FTS5 is part of a Durable Object's SQLite, so each store has its own index |
| A row | 8 MB at most in a store, where D1 allows 2 MB, so every row of today fits; 100 bound parameters a statement, as D1. A function takes 32 arguments where D1 takes 127: the widest call in a statement of today takes 28 (a `json_object` in `periodicals.ts`), so all fit, with little room there ([limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [D1's](https://developers.cloudflare.com/d1/platform/limits/)) |
| Throughput | One object does one thing at a time, about 1,000 requests a second: far more than one member asks |
| Where it is | Made near the first request, or where a hint says; it does not move afterwards. A namespace can be held to a jurisdiction (`eu`), which is a promise and not a hint |
| Going back in time | Point-in-time recovery of one object, in place, to any moment of the last 30 days |
| A copy outside | Cloudflare's export of one object is for debugging (ten a minute for the account), not for backups: a backup is written by the object itself |

Vectors stay in Vectorize, one namespace a member as today; its limit of 50,000 namespaces is the next wall and is in [Scaling](scaling.md).

## What lives where

Three places, each with one rule.

| Place | Holds | Rule |
|---|---|---|
| **The member's store** (a Durable Object of a new class, one a member) | Everything that is the member's: items and their text, highlights, notes, tags, Topics, Collections, the Encyclopedia, Chat, the Bulletin's cards, subscriptions and what was read, the activity log, the change log, jobs, the search index | Nothing of another member is ever in it |
| **The register** (the D1 database of today, much smaller) | Accounts, sessions, passkeys, invites, settings, the ledger and fair use, statistics, job runs, the audit log, the integrations' state | Nothing of a library's words is in it |
| **Shared work** (a Worker of its own, with its own database and bucket) | What was made from a public address or public content, kept by what it was made from | It is never told who asked |

The Librarian's own object (its sessions with the model) stays as it is, beside the member's store. They are two classes on purpose: a run of the Librarian takes minutes and must not stand between a member and their Reading shelf.

Files stay in R2, under the member's prefix, as today.

Which table goes where is settled table by table (decision 1004): the list is `PLACE` in `apps/api/src/store/places.ts`, shown in [the data model](data-model.md#where-each-table-lives) with every statement that reads two places today and how each comes apart. Two placements are worth knowing: the ledger's rows and what an account stores stay in the register although each is about one member, because a limit is counted from them before a cost is made; and a page shared with the admin is in its member's store, with the register keeping only which accounts have one open. The list's third place, shared, is the three tables of posts kept from X, which stay in D1 beside the register; shared work, in the table above, is a Worker of its own and has no table in that list.

## Work done once

The owner's question: when fifty members save the same article, is it fetched and summarised fifty times? Today, yes, except for posts on X (decision 667) and made feeds (decision 1012). With stores of their own it would stay so unless shared work is built with them. It is part of this design.

**The rule: work is shared when its input is public and nothing of a member went into it.** Shared work is a cache. A member's store always keeps its own copy of what it uses, so nothing a member has depends on the cache still holding it.

| Work | Shared? | Kept by |
|---|---|---|
| Fetching a public address from our own servers, rendered or not | Yes, for a day from when it was fetched (a page changes) | A hash of the address, normalised as the library does it |
| A feed and its entries (Periodicals) | Yes ([#442](https://github.com/davidmat/inkandwit/issues/442)) | The feed's address |
| Extraction of a fetched page into text and blocks | Yes | A hash of the fetched page and the extractor's version |
| A transcript of a public video or recording | Yes: the dearest work on a save, and the most often the same | The recording's address, or a hash of the file our own servers fetched from a public address (never of an uploaded one) |
| What a picture in a public page shows | Yes | A hash of the picture and the prompt's version |
| Summary and key points | Yes, once their call is split (below) | A hash of the text, the prompt's version and the model |
| Embeddings of the text | Yes | A hash of the passage and the model |
| Topics chosen for the item | No: chosen from the member's own Topics | |
| "Why this matters to you", the triage score, links to the rest of the library, the Librarian's every run | No: made from the library | |
| A page saved with the extension | **Never.** It is what the member's own browser showed, perhaps behind their sign-in or made for them | |
| An uploaded file, pasted text, a capture, a highlight, a note | **Never** | |

**The summary is asked for in two calls.** Until 25/12/2026 one call wrote the summary, the key points and "why this matters to you" from a prompt that held the member's main Topics and their recent highlights and notes, so nothing of it could be shared. Since decision 1003 there are two: `gistMessages` is given the item alone and writes the summary, the key points, the language, the tags and the subject areas it proposes, which is kept once for a public page; `whyMessages` is given that summary, the key points and the member's context and writes "why this matters to you", which never is. Which of the member's own Topics the item joins, its type and its triage score are chosen afterwards by the decision cascade, which stays the member's. The bench found the two calls together as good as the one before the app changed (`docs/test-bench.md`, "One call or two for a summary").

What our own servers fetched without anybody's sign-in is public by construction: it is what any stranger gets from that address. That is the line, and it needs no judgment about a page.

**Where the content came from travels with it.** A hash says what a text is, not where it came from: the same hash can be made from a page the extension saved, an upload or pasted text. So an item's content carries its origin through every stage of the pipeline, and only content whose origin is public ("fetched by our own servers, with no sign-in", or "read by its public id", below) ever asks shared work, to read from it or to add to it. Everything else never calls it: it is not looked up and not kept, and so a lookup can never tell a member that their private text matches something another member has. What is derived keeps the origin of what it was derived from (a transcript of an uploaded recording is an upload's). A test tries each private origin at each stage and fails on any call to shared work. The origin is recorded since migration 0068: each snapshot has an `origin` (`fetched`, `public-id` or `private`), decided where the capture is made (`captureOrigin` in `packages/schema/src/urls.ts`), and an item's is its newest snapshot's, or `private` once any snapshot it keeps is private (`Library.origin`): a page the member's own browser gave is never outweighed by a later read of ours. Snapshots kept before that are all `private`, as is anything in doubt.

**The Worker is built, and a page's fetch is the first work that asks it** (`apps/shared`, decision 1001). The snapshot stage reads a page through `fetchedOnce` (`apps/api/src/shared-work.ts`): for an address `sharedAddress` lets through it asks shared work first, under the hash of that address, and keeps what it read when nothing was there; any other address, and anything the member's browser or an upload gave, never reaches that function. A read that had to do without a browser because page rendering is switched off is not kept, since the page may hold more than it got. Shared work is a cache, so a call to it that fails is a miss and the save goes on. Extraction asks it next (`workedOnce`, in the extract stage), for an item whose origin is public: under the hash of the address, of the address as the member wrote it (the page's links are read against it), of the page as it was read, of the extractor's version, of the commit that runs (so a fix to the extractor is never held back by work an older one kept) and of the repair model, or none for a member whose page is read without one. A post on X asks nothing: its copies are X's to recall (decision 667). The summary's first call and the item's vector ask it last, in the enrich stage (`onceFor`, decision 1003): the first under the hash of that call's whole prompt, which holds the item's title, type, address and text and nothing of a member, of the summarise model with its fallback (whose answer it may be) and of the names of the answer's fields (work is kept once and never replaced, so an answer of another shape needs another key); the vector under the hash of the text it is made from (the title, the summary and the start of the text) and of the embedding model. The second call, the decision cascade and everything they write stay the member's own, and are made for every save. Work found done calls no model, so nothing is booked for it. It has a database and a bucket of its own and no address: the only way in is its `SharedWorkService` entrypoint, whose contract is `SharedWorkApi` in `packages/schema/src/shared-work.ts`. A piece of work has a kind (`fetch`, `extract`, `transcript`, `describe`, `gist`, `embed`), a key and a source, and the two last are hashes (`sharedKey`): the Worker is given no address, and so keeps none and logs none. The source is the hash of the address or public id the content came from. It is what lets the admin remove all that was made from one page by its address, though the page's own fetch ran out weeks before: every entry is linked to each source it was kept or found for, and a removed source is given nothing and keeps nothing from then on, until the admin lets it in again. The two clocks are held where the work is kept: a fetch that is still good is never replaced, so its day counts from the first read, and other work is kept once and only linked again. A test in `scripts/shared-work.test.ts` reads the contract and fails when a method takes anything but a kind, two hashes and the work, or when its types name a member, an account, an item or an address.

**The admin removes a page's work by its address** on the portal's Shared work page (`AdminService.setSharedRemoved`, `apps/api/src/admin-shared.ts`), which also shows what is kept by kind. The address is hashed as a save hashes it, so however it is written it names the same work; the audit record is written first and holds the hash, never the address. A removed address is given nothing and keeps nothing until the admin lets it in again. An address shared work never holds (a query string, a sign-in, a post on X) is answered with a sentence and no record.

**What a public page shows and plays asks it too.** A figure's description (`describePicture`) is kept under the picture's address, a hash of the picture itself, a hash of what the model is told about it and the model's name. A transcript a model makes is kept under the address of what is played and the model's name: a video in a page or a video item (`watch`), and a recording in a page (`transcribe`), where a hit also spares fetching the file. That key holds no hash of the recording, because fetching it to hash it is the cost being spared: a file changed behind the same address keeps its old transcript for as long as somebody asks within 30 days, which is accepted for addresses that in practice name one recording. A transcript a model broke off, or an empty one, is its member's alone and is not kept (`whole` in `workedOnce`). Captions a page publishes are read by each member's save, since reading them costs no model. Not yet shared: the transcript of an audio item's own recording, which is tied to the file the member's library keeps.

How it is kept safe:

- **No member in it.** No method of its contract takes a member, an account or an item, as with the feeds Worker today. A test fails when one does. So a kept page cannot say who saved it, or that anybody still has it.
- **It runs out, and never by a count of who holds it**, which would need to know who. Two clocks. A fetch is good for 24 hours from the moment it was made, however often it is asked for, so a page that is edited is read again the next day and nobody is given an old copy for long; a feed is read again on its own schedule. Work kept by a hash of its input (extraction, a transcript, a description, a summary, embeddings) cannot go stale, since the same input gives the same work, and goes 30 days after it was last asked for.
- **An address that is itself the secret** (an unlisted document, a link with a token in it). A fetch is shared only for an address with no query string left once the tracking parameters the library already drops are gone, with no name or password in it, and with no made-up id in its path (a part of twenty characters or more that is not all words and numbers, as a document's id, a share token or a UUID is; `sharedAddress`); any other address is fetched for its member alone and its content has a private origin. A site the app reads by a known public id is a second public origin, "read by its public id": a video by its id and a podcast episode by its feed's entry are read by our own servers with no member's sign-in, as a fetch is, and what differs is only the key, which is the id whatever the address around it looked like (so the rule about query strings does not apply to it). Posts on X stay where they are, in `x_captures` (decision 667), read with the app's own token and under X's own rules for deleting; they do not move into shared work, though what is derived from one (its embeddings) may ask it as work of a public origin. Nothing else is taken off an address, so two pages are never taken for one. Where the secret in a path is short, or made of words and numbers alone, no rule can tell: such a page is kept like any other, under a hash of its normalised address (the library's own key for "already saved") and never the address itself, so it is given only to somebody who already has the address and could fetch it themselves, and it runs out with the rest. That is accepted and is in decision 999. A fetch is one view of a page, from our servers and without cookies; a page that differs by country or device is kept as that view.
- **Timing.** A save that finds work done is faster, and with ten members that could hint that somebody else saved the page. A member is shown no timing and a save goes through the queue, so the difference is seconds inside a wait that already varies. The rest of that risk is accepted and written into decision 999.
- **Cost.** Work found done costs nothing and is booked as nothing. The member who came first paid from their allowance, as with X posts today.
- **Being forgotten.** When a member deletes an item, their copy goes at once, as now. The shared entry is nobody's and runs out by age. A page that has to go for everybody (its author asks, or a court) is removed from shared work by its address in the admin portal; copies in libraries are their members' own.

How much it saves, honestly: with ten friends, little, because few of them save the same page. It grows with members, and it matters most for feeds, podcast episodes and popular videos, which many members hold. It does nothing for the largest cost, the Librarian (88% of a member's models), which is personal throughout.

The privacy policy gets a sentence when this is built: a public page you save by its address may be kept, without your name, so that it is read once for everybody.

## How the code gets there

The API has 239 places that take a `D1Database` and 167 batches. Rewriting them is not the plan.

1. **The same statements, another database.** A member's store offers the D1 interface (`prepare`, `bind`, `first`, `all`, `run`, `batch`) over the object's SQLite, with a batch as one transaction. `Library` and its neighbours then run inside the object unchanged. The API Worker checks the session, as now, and hands a library's request to its member's object.
2. **Two handles instead of one.** Code gets the register and the store apart. A statement that reads both (a library table joined to `users`, a save booked in the batch that makes its item) is split, and what was one batch becomes two steps of which the second is safe to do twice. Each such statement is found first: `queries.test.ts` already lists every statement on a table with `user_id`.
3. **The schema is rolled out store by store.** A store brings itself up to date when it wakes. Old and new code meet old and new stores for a while, so the rule of decision 1088 (add first, take away in a later release) becomes the only way to change a table.
4. **Nothing walks every member.** The cron step of today chooses accounts with one statement. A store sets its own alarm for its own work (the Librarian's review, retention, measuring storage), and tells the register its day's figures when it has any: a member who is away costs nothing and is asked nothing. Feeds stay a schedule, because they are shared.
5. **Tests.** The API's tests share one database and give each test its own user; with stores each test's user has its own store. The isolation tests stay, at the one door where a request is handed to an object. The load rig measures a store.

## What the trial found

The trial ([#552](https://github.com/davidmat/inkandwit/issues/552), 25/12/2026) built the first step above and ran the app on it. It says the plan holds, and it changes one thing in it.

- **The interface** is `storeDatabase` in `apps/api/src/store/database.ts`, about 150 lines. Its test (`apps/api/test/member-store.test.ts`) puts the same statements to D1 and to a store and compares the answers: what a statement changed, the row it made, a batch that is whole or not at all, a blob, a boolean, a value that is missing.
- **The library's code runs on it unchanged.** `pnpm --filter @library/api store` runs the API's whole test suite with a store where D1 was. Of 1,063 tests 958 pass, and no failure is a statement a store answers differently. The 105 that fail do so for one of two reasons: the test hands work to the Librarian's object (a Chat answer, a run, an account's removal), or the test file writes to the database before its tests begin.
- **Search works in a store.** Every migration D1 has applies in a store as it is, the search index's FTS5 tables and triggers among them, and an item saved there is found by search there.
- **One object cannot read another's store.** The runtime refuses it outright ("Cannot perform I/O on behalf of a different Durable Object"). Today the Librarian's object reads and writes the library through the D1 binding, in every tool it has. With the library in a store of its own, each of those is a call from one object to the other, or the Librarian's tools run inside the store. This is the largest piece of work the trial found that this page had not named, and it is decided with the Librarian's object in [#555](https://github.com/davidmat/inkandwit/issues/555).
- **The limits could not be tried locally.** The local D1 is the same engine as a local store, so both take a row up to 8 MB and both take a function of 120 arguments there; what Cloudflare documents is what counts. Today's statements are inside both sets of limits: a row that fits D1's 2 MB fits a store's 8 MB, and the widest function call takes 28 arguments of 32.
- **Timing, locally only.** The median of 60 calls through the app, on a clock that counts whole milliseconds: a save took 6 ms on D1 and 3 ms in a store, a search 21 to 25 ms on D1 and 4 ms in a store, and a single read 1 ms or less on both. The store is faster because a statement there is a function call, where each statement to D1 is a trip. These are a laptop's figures and say nothing of the trip from the API Worker to an object in the `eu` jurisdiction, which is what a member will wait for. That is measured on staging once the class is deployed there (#555), since a class is only deployed by a merge to `main`.

## The store and its door, as built

Built with [#555](https://github.com/davidmat/inkandwit/issues/555) (decision 1005). Nobody's library lives in a store yet: every account's `store` is `shared`, and only the mover ([#560](https://github.com/davidmat/inkandwit/issues/560)) will change that.

- **The class** is `MemberStore` (`apps/api/src/store/member-store.ts`), a SQLite Durable Object of the API Worker, one a member, found by the member's id. On staging and production it is made in the `eu` jurisdiction and nowhere else (`storeOf` in `door.ts`). The local runtime has no jurisdictions, so a developer's machine and the tests make it without one.
- **Its tables are the database's own.** The Worker carries the migrations of `apps/api/migrations` as text (`schema.gen.ts`, written by `pnpm --filter @library/api store-schema`; a test fails while the two differ). A store keeps the list of what it applied and applies the rest the first time it is asked for anything after it wakes, each migration whole or not at all, before it answers. It does not do so when it is only emptied, so an account that never had a library there leaves no store behind. A store that a newer release brought forward is left as it is by older code, which is what a rollback meets; decision 1088 (add first, take away later) is what makes that safe, and a test shows both directions.
- **It holds every table, and uses its own.** A store has the register's tables too, empty, because the migrations are applied as they are. A statement in a store that reaches a table of another place is refused before it runs (`storeDatabase`'s `only`, by the list of decision 1004). The one exception is a single row of `users` with the member's id and nothing else, which the library's tables point at.
- **The door** (`door.ts`) is one middleware of the API, after the session check. It finds the store by the session's own member, so no parameter, body or header chooses one, and the header in which it names the member is written over whatever the caller sent. The store answers only its member, with the API's own routes, given its SQLite where they expect the database.
- **Route by route.** For a member whose library is their `own`, a route is answered by the store once it is in `IN_STORE` (so far reading the shelves, the list, an item and its text), by the register when it reads nothing of a library (`AT_REGISTER`), and otherwise with "not ready yet": answering from the database would show an empty library as if it were theirs. [#556](https://github.com/davidmat/inkandwit/issues/556) brings the routes over.
- **The flag** is `users.store`: `shared`, `moving` or `own`. The session check reads it with the session and keeps it as long as it keeps the session (`SESSION_CHECK_MS`, 30 seconds), in each instance of the Worker for itself, so for that long after the flag changes some instance still acts on the old one. The mover's rule ([#560](https://github.com/davidmat/inkandwit/issues/560)) follows from it: after it sets `moving` it waits that long before it copies, so no write lands in the database behind the copy; and after it sets `own` it waits that long again before it deletes the rows in the database, so no instance reads a library half gone. Reading the flag on every request instead would add a trip to the database to every answer of every member, for a change that happens once in an account's life.
- **An account's removal** empties the store. The store asks the register for itself whether the account's time to undo has passed, as the Librarian's object does.
- **Timing on staging.** There a signed-in member can ask for one answer from their own, empty store with the header `Library-Store-Trial: 1`, on the routes the store answers and no others. Production ignores the header.
- **What the door does not cover yet.** It stands in front of the API's own routes and nothing else. A library is also read and written without it: by an assistant's tools (`AssistantService`, for the connector), by the Librarian and the Publicist, by the queue's stages, by the schedule's steps and by the keeper. Each of them still goes to the database, where a member whose library is their `own` has nothing. They are brought to the store in [#556](https://github.com/davidmat/inkandwit/issues/556) (the assistant's tools with the routes) and [#557](https://github.com/davidmat/inkandwit/issues/557) (background work), each with a test like the door's. Until every one is, no account may be set to `own` outside a test: the mover ([#560](https://github.com/davidmat/inkandwit/issues/560)) is built last for that reason, and one of its criteria is a test that fails while any of these reads the database for such a member.

Still open in #555: how the Librarian's tools reach a library in a store, and whether the Librarian's own object gets a class in `eu`.

## What changes around it

| Today | With stores |
|---|---|
| Search: one shared FTS5 table ([#447](https://github.com/davidmat/inkandwit/issues/447)) | The store's own index. #447 is closed into this |
| Read replicas for the database ([#444](https://github.com/davidmat/inkandwit/issues/444)) | Not needed: a store is near its member. #444 is closed into this |
| Statistics counted from the tables | Each store reports the day's counts; the register adds them |
| Backups: the keeper copies the database | Each store writes its own copy, through the keeper, into the keeper's bucket; the register is copied as today. Restoring one member no longer touches another |
| Removing an account: rows deleted table by table | The store is emptied whole, then the register's rows |
| Export: read from the shared tables | Written by the store |
| A page shared with the admin (Reports) | Read through the store, by the same three methods |
| Re-embedding every library | Asked of each store through the queue |

## Where a store is

Every store is made in Cloudflare's `eu` jurisdiction: what is in the store then stays in the European Union as a property of where it lives. That is more than today, where the databases are placed in Western Europe (what the privacy policy says) and a placement is not a promise. It covers the store only. The Librarian's object, which holds the member's runs and so words of the library, is not in a jurisdiction today and cannot be put in one afterwards; whether it gets a new class in `eu`, with its sessions begun afresh, is settled with the store's class ([#555](https://github.com/davidmat/inkandwit/issues/555)), and until then nothing says a library as a whole stays in the Union. The privacy policy and [Privacy records](privacy-records.md) change with the build, to say exactly which. A member far from Europe waits a little longer for a page. A store cannot be moved later, so this is chosen once; if members elsewhere become many, new stores get their own region and old ones stay.

## Moving the members

- New code reads a member's `store` in the register: `shared` (D1, as today), `moving`, or `own`.
- A member is moved by copying their rows, table by table in the order account removal already knows, into their store. While it runs (seconds for a library of today, minutes for a large one) that member's library can be read and not changed, by anybody. `moving` closes every door that writes, in one place under them all (the write path of `Library` and of `recordContent` and `recordTranscript`), not door by door: the web app and the extension are answered "try again in a moment" (the web app's outbox holds what it can queue), an assistant's tool and a WebMCP tool are answered the same, a queue message for that member is put off without using up its tries (a stage's job waits with `again_at`, as a stage that failed for a passing reason does; a message with no job is sent anew with a delay and the old one acknowledged, which is safe because every message may arrive twice), so a long move sends nothing to the dead letters, and the member's Librarian, Publicist and scheduled steps do not start, with a run under way let finish before the copy begins. A test writes through each door while a member is `moving` and fails if a row lands in either place.
- Counts and a checksum of each table are compared before the flag turns, and the member's rows in D1 are deleted in the step that turns it. They are not left as a second copy: a copy nobody reads would be out of reach of what a member deletes for good, of an account's removal and of a data request, and would keep words the member had asked to be gone. The way back from a move that went wrong is the keeper's last backup of the database, under the rules it already has; and a restore of the register never puts back library rows of a member whose store is their own, so it cannot bring back what they deleted there since.
- Order: the staging test account; every staging account; on production the owner's account first, then the others in groups. New members start in a store of their own from the day the owner's account has moved.
- The move of production is a step for the owner's go, with a rehearsal on staging written up first.

## Order of work

Each line is an issue. The first three are useful by themselves and decide nothing that cannot be undone.

1. **A trial** ([#552](https://github.com/davidmat/inkandwit/issues/552)): the D1 interface over a store, `Library`'s own tests run against it, and the time a read and a save take. Done on 25/12/2026, except the timing on staging, which waits for the class to be deployed there: see "What the trial found".
2. **The inventory** ([#553](https://github.com/davidmat/inkandwit/issues/553)): every table named as the member's, the register's or shared; every statement that reads across; a test that holds the list. Done on 26/12/2026: see "What lives where".
3. **Shared work** ([#554](https://github.com/davidmat/inkandwit/issues/554)): the Worker, its contract, and the save pipeline asking it first. It pays from the day it is merged, with the database as it is.
4. **The store** ([#555](https://github.com/davidmat/inkandwit/issues/555)): the class, the door that hands requests to it, the schema's roll-out. The class, the door, the schema and the flag are built (26/12/2026): see "The store and its door, as built".
5. **The library's reads and writes** ([#556](https://github.com/davidmat/inkandwit/issues/556)) through the store, behind the member's flag.
6. **Background work** ([#557](https://github.com/davidmat/inkandwit/issues/557)): the pipeline's stages, the Librarian's tools, alarms in place of the member walks.
7. **What looked across members** ([#558](https://github.com/davidmat/inkandwit/issues/558)): statistics, capacity, storage, retention, re-embedding, export, removal, Reports.
8. **Backups and restore** ([#559](https://github.com/davidmat/inkandwit/issues/559)) with the keeper.
9. **The mover** ([#560](https://github.com/davidmat/inkandwit/issues/560)), the rehearsal on staging, and production's move.
10. **Taking the member tables, by then empty, out of D1** ([#561](https://github.com/davidmat/inkandwit/issues/561)), a release later.

It has to be finished before the database passes 70% of its 10 GB, which is about 175 typical members. On 20/12/2026 it held 12 MB, so nothing presses; but every milestone adds statements that must later be moved, so the trial and the inventory come now.
