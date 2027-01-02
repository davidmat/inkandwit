# Scaling from 10 to a million members

An analysis, written on 20/12/2026 at the owner's request, of what the app as it stands on `main` needs to carry 10, 100, 1,000, 100,000 and 1,000,000 members. It began as raw material, with nothing built and nothing decided, and is now the working page of milestone 22 ([#57](https://github.com/davidmat/inkandwit/issues/57)): the work for 10 members is built, the page says so where it is, and one thing is decided, where a library lives beyond one database (decisions 998 and 999, [A library in its member's own store](member-stores.md)). Everything else here is still analysis. The work for the first two stages is filed as issues with the label `scaling`; the later stages are described so that the early work does not close a door.

Limits and prices are Cloudflare's as documented on 20/12/2026. They move, mostly upward: read them again when a stage starts.

## The short answer

- **Money is the first limit, not machines.** Models are nearly all of what a member costs, and the Librarian is 88% of that. The one member measured cost 1.69 euros a day, about 50 euros a month, before the allowance held anything back; with it a member costs about 10, and 20 at the very most. Cloudflare itself costs a few euros until well past 1,000 members.
- **The database is the first technical limit, and it comes early.** One D1 database holds 10 GB and Cloudflare does not raise that. At the 245 KB an item measured today that is about 40,000 items for everyone together, 40 members with 1,000 items each; at the 150 KB the sums below hope for, 65,000 items and 65 members.
- **The scheduled work is the second.** The cron tick walks members and feeds with fixed caps that 40 to 400 members use up.
- **Up to about 250 members the architecture holds**, with the database slimmed and the schedules moved to the queue. **Beyond that the library has to live with its member**, in a store of its own (a Durable Object of a new class, beside the Librarian's), and the shared database shrinks to accounts and bookkeeping. That is the one real change of architecture on this path, and it was decided on 25/12/2026 (decision 998, [A library in its member's own store](member-stores.md)); it has to be built before the database passes 70% of its 10 GB.
- Workers, R2, Queues and Durable Objects themselves need nothing at any stage.

## What was measured

Production on 20/12/2026: one member, thirteen days of real use.

| What | Figure |
|---|---|
| Items, highlights, Encyclopedia pages | 48, 35, 66 |
| D1 file | 11.8 MB, about 245 KB an item |
| Of which canonical blocks | 0.94 MB, about 20 KB an item |
| `changes` rows | 3,264, or 68 an item |
| Vectors | 94, about 2 an item (before passages, decision 1855) |
| Spend, 8 to 20/12 (13 days) | 21.95 euros, 1.69 a day |
| Of which the `agent` workload | 19.39 euros (88%) |
| Summaries, relations, decisions, embeddings together | 1.15 euros, about 2 cents an item |

These figures are higher than what was paid: until decision 1590 (01/01/2027) a token the model read from its cache was booked at the price of a new one. How much higher was measured on staging on 01/01/2027, in the test account's library of 40 items, from the tokens each run keeps in `run_scores`:

| Run | Runs | Prompt read from the cache | Cost, average | The same at the old price |
|---|---|---|---|---|
| A Chat answer | 5 | 60% | 0.043 euros | 0.075 |
| A compile | 1 | 59% | 0.074 | 0.116 |
| A feed reading, the cache still warm from another run | 1 | 71% | 0.014 | 0.029 |
| A feed reading, the cache cold | 1 | none | 0.037 | 0.030 |

Together these eight runs cost 62% of what they would have been booked at. A run of several steps reads its own beginning back and costs about 60% of the old figure; a run of one step with a cold cache costs a quarter more, because writing to the cache has a price and nothing reads it again. It is a small library and a handful of runs: it says which way the figures below are wrong and roughly how far, not what a member costs. Production's averages below, and the sums made from them further on, are still those booked before.

Average cost of one Librarian run: upkeep 0.48 euros, compile 0.30, discovery 0.18, insights 0.13, a Chat answer 0.11, a feed reading 0.05.

The 245 KB an item includes fixed overhead and a young library's churn, so it will fall somewhat as a library grows. Which tables hold it is measured by the app itself since decision 991 ([What the tables weigh](#what-the-tables-weigh)). The sums below use 150 KB an item as a hopeful figure, 7 vectors an item (2, and 5 passages of a text of 3,000 tokens since decision 1855), and two kinds of member: typical (1,000 items) and full (10,000, the size milestone 22 names).

### What the tables weigh

Since decision 991 the app measures this itself: the **Statistics** step weighs the tables that grow once a day, and the portal's Statistics page shows them under **Capacity**, with the database, the vectors, the members and the month's spend against their limits and the queue's backlog ([Admin portal](admin-portal.md#statistics)). So the figures for production are on that page, from the first count after the deploy, and they stay current, which a table in this document cannot.

A weighing reads every row of its table in one statement, once a day, and once a week from the day the database's file is over a gigabyte (issue [#503](https://github.com/davidmat/inkandwit/issues/503)): by then it reads the whole database, and a table's weight a week old says the same. That is nothing now and will not stay so: the rows it reads are billed, and somewhere in stage 100 a table grows past what one statement may read in its time. A table that could not be weighed shows no figure for the day and is tried again once an hour, and the fix then is to weigh a sample of it, or to keep its weight as rows are written.

The same statements on staging on 22/12/2026, read through Cloudflare's API as sums only. Staging is the test library: 2 accounts, 7 items, 11 Encyclopedia pages, 33 feed entries, a file of 5.65 MB. It is far too small to multiply, and it shows where the weight sits.

| Table | Rows | Its rows hold | For each item (or as said) |
|---|---|---|---|
| The schedule's record of its runs (`job_runs`) | 11,198 | 1.25 MB | none: about 850 rows a day whatever the library, kept 14 days |
| The search index (its copy of the text, and the index) | 20 | 504 KB | 72 KB |
| The text of saved items (`contents`) | 7 | 444 KB | 63 KB |
| The full text of entries (`entry_contents`) | 32 | 198 KB | 6 KB an entry |
| The record of changes (`changes`) | 744 | 192 KB | 27 KB, 106 rows |
| Entries of Feeds (`entries`) | 33 | 170 KB | 5 KB an entry |
| Earlier revisions of pages (`page_revisions`) | 45 | 110 KB | 10 KB a page, 4 revisions |
| The activity logs (`activities`) | 53 | 109 KB | 16 KB |
| Encyclopedia pages (`pages`) | 11 | 15 KB | 1.4 KB a page |
| The ledger of calls (`usage`) | 233 | 14 KB | 2 KB |
| Together | | 3.0 MB | |
| The file | | 5.65 MB | |

What this says:

- **The rows explain half the file.** The other 2.6 MB is 180 indexes, the pages of 87 tables that are mostly empty, and room SQLite keeps free. It is a fixed cost of some megabytes and does not grow with members in that proportion; on a database of gigabytes it is the indexes that remain, which the portal shows as the gap between the file and the tables.
- **The search index weighs more than the text it indexes**, because it keeps its own copy of the text beside the index. The figure above counted its title and body and the index, and left out the four columns it stores beside them for each row (the account, the kind and two ids): for staging's 20 rows that is a few kilobytes, but a row of a short highlight or note is mostly those, so the app's own weighing counts them (a row of no text grew the figure by 7 bytes before, and by what its ids hold now). Moving long text out of D1 ([#439](https://github.com/davidmat/inkandwit/issues/439)) therefore saves under half of an item's weight unless the index stops keeping its copy as well ([#447](https://github.com/davidmat/inkandwit/issues/447)).
- **An item's own text and index are about 135 KB here**, with the change log, the activity log and the ledger adding 45 KB. That is in line with the 150 KB the sums below use, and it is seven items: production's page is the figure to plan with.
- **The schedule's record is the largest table of a small database** and is no risk: it is already pruned after 14 days, so it stays near 12,000 rows.
- **Files in R2** were 3.1 MB for the 7 items, about 440 KB an item, nearly all of it the saved copies of pages. **Vectors** were 13, about 2 an item, as on production.

### What the load rig measured

The largest library that exists holds 48 items, so nothing had been timed at size. The load rig (`apps/api/test/load`, decision 992) fills libraries in bulk with no model call, calls every read of the API contract as one member and every step of the schedule through a database that counts, and reports what D1 itself says each one read. `LOAD=10x10000 pnpm --filter @library/api load` prints the full report for ten members of 10,000 items; it fills a database of more than a gigabyte, so it takes minutes on a laptop.

Run on 22/12/2026 in the local Workers runtime, at 100,000 items both ways. The synthetic items are short (2 KB of text, a tenth of a real one; the database was 1.6 GB), so the row counts are the finding and the milliseconds are a local machine's, not D1's.

Reads, as one member. The other 46 reads the rig calls read 501 rows or fewer at both sizes, most of them under 10.

| Read | Rows read, 10 members of 10,000 | Rows read, 100 members of 1,000 | In the database, ms |
|---|---|---|---|
| `GET /search` | 160,043 | 106,045 | 166 and 153 |
| `GET /items/{id}/enrichment` | 20,023 | 2,023 | 6 and 1 |
| `GET /membership` | 20,009 | 2,011 | 3 and 0 |
| `GET /shelves` | 20,003 | 2,003 | 5 and 0 |
| `GET /membership/card` | 15,021 | 1,611 | 6 and 0 |
| `GET /encyclopedia` | 11,183 | 1,283 | 10 and 2 |
| `GET /pages/{id}` | 10,015 | 1,014 | 2 and 0 |
| `GET /up-next` | 10,007 | 1,007 | 12 and 1 |
| `GET /sources` | 5,065 | 565 | 2 and 1 |

Steps of the schedule, on the first tick over a full database with nothing due for anyone. On that tick the statistics step counts 31 days at once; every later tick counts one day or none.

| Step | Rows read, 10 of 10,000 | Rows read, 100 of 1,000 | In the database, ms |
|---|---|---|---|
| `statistics`, counting 31 days | 39,376,546 | 39,435,477 | 2,543 and 3,138 |
| `stalled` | 400,005 | 400,005 | 23 |
| `bulletin` | 101,022 | 110,022 | 14 and 25 |
| `librarian` | 83,373 | 83,703 | 12 and 21 |
| `encyclopedia` | 10,829 | 11,009 | 3 |
| `periodicals` | 214 | 2,014 | 1 |
| the other six | under 230 | under 230 | under 1 |

What this says:

- **One read crosses libraries: keyword search.** It reads every member's matches in the one index and then keeps the asker's. It stays so until a library has a store and an index of its own ([#447](https://github.com/davidmat/inkandwit/issues/447) was closed into that, decision 998, [#556](https://github.com/davidmat/inkandwit/issues/556)). Every other read costs the same however many members there are, and a test now keeps it so: it measures each read alone and among five members and fails when one grows (`apps/api/test/load/load.test.ts`).
- **Eight reads scan the member's own library to answer something small**: one item's enrichment reads 20,000 rows in a library of 10,000 items. No wall, but D1 bills rows read and these are the pages opened most ([#505](https://github.com/davidmat/inkandwit/issues/505)).
- **The statistics step is the heaviest thing the app does**: the 39 million rows are 31 days counted at once, about 1.3 million rows for each count of one day at this size. After that it counts the open day again once an hour, so 24 counts and about 30 million rows a day in steady state, and ten times that at a million items ([#503](https://github.com/davidmat/inkandwit/issues/503)).
- **The stalled-stages step reads every pipeline job every 15 minutes**, 38 million rows a day at this size to find nothing ([#504](https://github.com/davidmat/inkandwit/issues/504)). A partial index ends it, and it is the cheapest fix on this list.
- **The Bulletin and Librarian steps read with the size of the libraries, not the number of members** ([#506](https://github.com/davidmat/inkandwit/issues/506)). On the tick where a daily review was due, the Librarian's step took 18 seconds for 100 idle members, one Durable Object after another inside one invocation, which is the measurement behind [#441](https://github.com/davidmat/inkandwit/issues/441).
- **Not measured**: account removal, the pipeline under a burst of saves (a stage by itself is, since 01/01/2027), and anything with a model in it. The rig fills D1, and a member's store for the reads measured there; R2, Vectorize and the Librarian's own storage hold nothing for the synthetic members.

At D1's price of a dollar for a billion rows read these are cents a day at 100 members. They are in the order of work because they grow with every item, and the first two steps are paid by an empty tick.

What was fixed since, and measured again the same day at 10 members of 10,000 items (migration 0063, decision 993):

| Read or step | Rows read before | After | How |
|---|---|---|---|
| `stalled` step | 400,005 | 4 | An index of the jobs still queued or running ([#504](https://github.com/davidmat/inkandwit/issues/504)) |
| `bulletin` step | 101,022 | 35 | An index of the housekeeping no card has reported ([#506](https://github.com/davidmat/inkandwit/issues/506)) |
| `librarian` step | 83,373 | 40 | It asks the accounts who is here, then one look for an unread entry each ([#506](https://github.com/davidmat/inkandwit/issues/506)) |
| `GET /items/{id}/enrichment` | 20,023 | 23 | An index of an item's tags |
| `GET /pages/{id}` | 10,015 | 13 | An index of what the Librarian did for a comment |
| `GET /shelves` | 20,003 | 10,002 | Counted from an index in its own order: one row an item, not two |
| `GET /search` | 160,043 | 140,100 | The items it withholds are looked up by id; the rest goes with the store's own index ([#556](https://github.com/davidmat/inkandwit/issues/556)) |
| `statistics` step, a month of days in which the rows were made | 33,986,741 | 6,552,076 | It goes from each account to its rows of the day ([#503](https://github.com/davidmat/inkandwit/issues/503), decision 994) |
| `statistics` step, a month of days in which nothing was | 31,936,456 | 321,807 | The same: what is left is the count of what there is, a row for each item and page |

The full report of 25/12/2026 showed one more step: with nothing due, the Encyclopedia step still read every page of every library (10,027 rows) to find source pages that have no body yet. They have an index of their own now, and the step reads 24 rows (decision 997). The rig's test had not seen it, and why is not understood: in the test's own database the same statement read a handful of rows at both sizes. The report now names, for each step, the statement that read the most, so that the next one is seen at a glance.

One read went unseen because the rig's libraries held nothing of its kind: a page's comments read the messages of every member's comments, and the rig made no comments. It makes them now, and the statement goes from the page's comments to their messages (found when the test failed in CI on what other tests had left in the shared database).

The load rig's test now holds these: it runs every read at two sizes of the member's own library and every step at two sizes of everyone's, and fails on one that grows without being listed with its reason. Still reading with the size of a library, and still open in [#505](https://github.com/davidmat/inkandwit/issues/505): `GET /membership` and every search sum the month's ledger rows (20,009, until the ledger is rolled up in [#440](https://github.com/davidmat/inkandwit/issues/440)), the membership card counts (15,021), the Encyclopedia's front page (9,183) and the sources' unread counts (5,065). Up next read every item to find the Reading shelf (10,007); since 25/12/2026 it reads the shelf it ranks (2,507, decision 997). The export's first page lists every item to cut the archive into parts (60,030, a read added since the first run). The Encyclopedia step ran a backfill that finished long ago and looked through every item at every tick (10,829 rows); it now looks once a day ([#531](https://github.com/davidmat/inkandwit/issues/531), decision 995).

The rig measures a member's store as well (26/12/2026, [#556](https://github.com/davidmat/inkandwit/issues/556)). A store's statements run inside its object, where no counting binding can be put, so the store tells the rig each statement with the rows SQLite says it read, and the database is counted beside it for what a read asks of the register. The test measures the 49 reads the store answers for a library of 400 items in the database, copies it into a store and measures again: every read answers as it did and reads no more rows, the register's part counted with it (Membership reads one row in its store and the month's ledger in the register, as before). A search read 3,702 rows in the database and 2,104 there, 813 of them the ledger's, because a store's search index holds one member's text. A second store with 1,600 items shows that a read grows with the library only where it does in the database (`OWN_GROWS`): the same list holds for both.

Since 01/01/2027 ([#831](https://github.com/davidmat/inkandwit/issues/831), decision 1519) the rig also makes every change of the contract a store answers, with the stages it hands to the queue, and runs each stage by itself (`apps/api/test/load/changes.test.ts`). Each is done in a library of 30 items and in one of 330, and a statement that reads more in the second fails unless it is listed with its reason. What it found at once, now fixed: whether an item waits for a transcript was answered from every job of the member, at each save; an item or a thing deleted for good read every line of the activity log, and an item's every job; an undone deletion read the activity log. Each had its index, and SQLite took the one by member. Still growing, and listed: the ledger's sums for the month and the day ([#440](https://github.com/davidmat/inkandwit/issues/440)), the items of a page's site at each save ([#349](https://github.com/davidmat/inkandwit/issues/349)), the events of an item deleted for good, and a subscription's own entries when it ends.

The statistics step now counts a day from that day's rows, and what there is at its end (members, items, pages) as one row each: about 110,000 rows for a count at this size where it was 1.1 million, so 2.6 million rows a day in steady state where it was 30 million. That count is left a count on purpose (decision 994). The weighing of the tables, which reads the whole database, is weekly once the file is over a gigabyte.

## The limits that matter

| Resource | Limit | Reached at |
|---|---|---|
| D1, one database | 10 GB, fixed | 65,000 items at 150 KB: 65 typical members, or 7 full ones (40,000 items and 40 members at the measured 245 KB) |
| D1, one database | One query at a time, about 1,000 short queries a second | About 100,000 members at peak |
| D1, primary in Western Europe | Every query travels there | The first member on another continent |
| Keyword search | One FTS5 table for everyone, the member filtered after the match | Slows with everyone's text; not measured. A change of the index is by row number and does not ([#830](https://github.com/davidmat/inkandwit/issues/830)) |
| feed schedule | 500 checks a tick, 2,000 an hour | 40 members with 50 feeds each |
| Librarian schedule | 100 members a tick, one after another | 9,600 members for daily runs; a member's feeds are read four times a day at most, so 2,400 for readings |
| One queue for everything but what watches or listens (decision 1987) | A backlog of feed checks delays saves | One member's import of 300 pages |
| Vectorize, one index | 20 million vectors, 50,000 namespaces, two a member | About 2,900 typical members; 25,000 of any kind |
| Browser Run | 200 browsers at once, 3 new a second | About 500,000 members |
| Model providers | Requests and tokens a minute, on the owner's keys | Around 100 members whose runs start together |
| The ceiling on spend | 150 euros a month for everyone | 15 members at a full allowance of 10 euros (as few as 8 at the bound of 20) |

Not limits at any stage: Workers requests, R2 (about 1 MB an item to keep, 15 dollars a month per terabyte), Queues throughput (5,000 messages a second), the number of Durable Objects.

## What a member costs

A member's Librarian, left alone, runs upkeep and insights every day whether or not anything changed: 0.61 euros a day, 18 a month, for an account nobody opens. A daily reader adds compiles, feed readings and Chat: the member measured spent 21.95 euros in 13 days, 1.69 a day, about 50 a month. Those days included the owner's acceptance walks, so an ordinary daily member is probably lower, somewhere between the idle 18 and that 50; nobody else has been measured. The measured account is the owner's, an admin's, which keeps its own amount and was not held by the 10 euros.

The allowance of 10 euros (decision 840) holds this, in steps and not as one cap: from 8 euros the Librarian's own initiatives wait, from 10 work on request waits too, and the summary and transcript of a new save go on until 20. At the measured rate a member would reach 8 euros on the fifth day of a month. Past 10 only saves cost anything, at about 2 cents each, so 10 is what a member costs in practice and 20 is the bound, reached only by saving several hundred pages after the allowance is used. The table below is at 10; the worst case is twice it.

| Members | Models, at a full allowance | Cloudflare, about |
|---|---|---|
| 10 | 100 euros a month | 5 |
| 100 | 1,000 | 10 |
| 1,000 | 10,000 | 100 |
| 100,000 | 1,000,000 | 10,000 |
| 1,000,000 | 10,000,000 | 100,000 |

### What the vectors cost

Vectorize charges by the month for what is stored and, each month, for what is stored and asked together: (vectors asked + vectors stored) × 1,024 × 0.01 dollars a million, and vectors stored × 1,024 × 0.05 dollars per 100 million (its prices on 01/01/2027). The Workers plan includes the first 50 million dimensions asked, about 48,000 vectors over every member together, and 10 million stored.

| Library | Vectors | A month, past the free part |
|---|---|---|
| The whole of production on 01/01/2027, before passages | 148 | nothing: free |
| Passages of 1,000 items of 3,000 tokens | 5,000 | 0.05 dollars |
| Passages of 10,000 items of 3,000 tokens | 50,000 | 0.54 dollars |
| 1,000 typical members, 7 vectors an item | 7 million | 75 dollars |

Making them costs once about 0.36 dollars for 10,000 items. A passage of 300 tokens would double the monthly cost and one of 1,000 would take two fifths off it; 600 was chosen (decision 1855).

### What an idle day costs now

Since decision 990 (22/12/2026, [#437](https://github.com/davidmat/inkandwit/issues/437)) a scheduled run starts only when it has something to do. The sums below are from the average cost of each kind of run above, not from a month of measurement, and leave out what a save itself costs (about 2 cents) and compiles, which only follow saves.

| Member | Before, a day | After, a day |
|---|---|---|
| Away for more than three days, with pages and feeds that bring entries six hours a day | upkeep 0.48, insights 0.13, six readings 0.30, a seventh of discovery 0.03: 0.94 euros | nothing |
| Here twice a week, adding something each time | 0.94: every run started every day, whoever came | seen on six days of seven, so readings and discovery on those (0.26 and 0.03), upkeep and insights on the two days after something new (0.61 × 2/7 = 0.17): about 0.46 |
| Here every day, adding something every day | 0.94 | 0.94: everything has something to do |
| Here every day, reading and adding nothing for a week | 0.94 | readings 0.30, a seventh of discovery and of the weekly upkeep: about 0.40 |

So an account nobody opens went from 19 to 28 euros a month to nothing. A member who comes by twice a week costs about half of what they did, some 14 euros a month instead of 28, and more than half of that is the reading of new feed entries on the days they count as here: that is still above a new member's allowance of 10 euros, and the next lever for it is [#445](https://github.com/davidmat/inkandwit/issues/445). Since decision 1822 (01/01/2027) a recall question no longer starts insights: it is one small call, a cent or two by its length and not measured yet.

Since decision 1820 (01/01/2027) new feed entries are read four times a day at most instead of once in each hour that brought some. In the table that is four readings where it says six, 0.20 euros instead of 0.30; a member whose feeds bring something every hour goes from up to 24 readings to four. Measured after it is live, the figure belongs here.

So each stage is also a question of what a member's month may cost and who pays it. The levers, in the order they pay back: run nothing when nothing changed ([#437](https://github.com/davidmat/inkandwit/issues/437)); cheaper models, prompt caching and batch calls for runs nobody waits for ([#445](https://github.com/davidmat/inkandwit/issues/445)); doing the same work once for a page many members saved (stage 1,000); and from there a price for membership, which is the owner's decision and not this document's. A target worth holding from stage 100: under 3 euros a month for a daily member.

## Stage 10: friends

**The architecture stays exactly as it is.** Milestone 19 is this stage. Ten typical members are 1.5 GB of database and 100 euros a month. What can go wrong is one full library (a seventh of the database by itself) and not seeing a limit coming.

- See the limits: bytes per item by table, and the database, vectors, queue and spend against their limits in the portal ([#436](https://github.com/davidmat/inkandwit/issues/436)). Built on 22/12/2026 (decision 991): see [What the tables weigh](#what-the-tables-weigh).
- Stop paying for idle accounts ([#437](https://github.com/davidmat/inkandwit/issues/437)). Built on 22/12/2026 (decision 990): see [What an idle day costs now](#what-an-idle-day-costs-now).
- A load rig with synthetic members, because the largest library that exists holds 48 items ([#438](https://github.com/davidmat/inkandwit/issues/438)). Built on 22/12/2026 (decision 992): see [What the load rig measured](#what-the-load-rig-measured). What it found that belongs to this stage, the stalled-stages step ([#504](https://github.com/davidmat/inkandwit/issues/504)), was fixed the same day.
- Built: the limit on what a member stores (decision 870, [Accounts](accounts.md#room-for-files)).
- Already filed and needed here: backups with a tested restore ([#65](https://github.com/davidmat/inkandwit/issues/65)), alerts ([#63](https://github.com/davidmat/inkandwit/issues/63)).
- The owner's: raise the ceiling on spend with the number of members, or everyone's Librarian rests when fifteen have used their allowance.

## Stage 100: a community

**Same services, same shape, but each shared thing is made to carry many.** Without work, 100 typical members need 15 to 25 GB of a 10 GB database and 5,000 feed checks an hour of a possible 2,000.

- The database holds what is queried and R2 what is read whole ([#439](https://github.com/davidmat/inkandwit/issues/439)); the logs stop growing ([#440](https://github.com/davidmat/inkandwit/issues/440)). Together they should bring an item under 40 KB, which makes 10 GB last for 250,000 items: about 250 typical members, so this buys the stage and not the next one.
- The cron tick only chooses who is due; the queue does the work, a member at a time ([#441](https://github.com/davidmat/inkandwit/issues/441)). A feed is fetched once for all its followers ([#442](https://github.com/davidmat/inkandwit/issues/442)).
- A save never waits behind background work or another member's import ([#443](https://github.com/davidmat/inkandwit/issues/443), with the dead-letter queue of [#64](https://github.com/davidmat/inkandwit/issues/64)).
- Read replicas ([#444](https://github.com/davidmat/inkandwit/issues/444)) are not built: closed into decision 998, since a store is placed by itself.
- Half the cost of a member's month ([#445](https://github.com/davidmat/inkandwit/issues/445)), and patience when a provider says slow down ([#446](https://github.com/davidmat/inkandwit/issues/446)).
- Search that depends on the member's library only comes with the store's own index ([#556](https://github.com/davidmat/inkandwit/issues/556)); [#447](https://github.com/davidmat/inkandwit/issues/447) was closed into it.
- The decision on where a library lives was taken on 25/12/2026 ([#449](https://github.com/davidmat/inkandwit/issues/449), decision 998): each member's own store. The ways are compared under stage 1,000, and the design is [A library in its member's own store](member-stores.md).
- Already filed: one request starting every account's re-embedding ([#435](https://github.com/davidmat/inkandwit/issues/435)), unsafe migrations ([#69](https://github.com/davidmat/inkandwit/issues/69)), the Members page's 500 ([#422](https://github.com/davidmat/inkandwit/issues/422)). `scripts/move-database.ts` copies the whole database inside a deploy and stops being usable somewhere in this stage.

## Stage 1,000: a service

**The stage the single database cannot reach: its replacement is built on the way here.** Even at 40 KB an item, 1,000 typical members are 40 GB of a possible 10, and the wall is at about 250. Vectors (7 million of 20 million) and throughput are still comfortable.

What has to be decided before this stage, in stage 100, is where a library lives. Three ways:

| Way | For | Against |
|---|---|---|
| The library in a Durable Object of its member's (a class of its own beside the Librarian's; SQLite, 10 GB each, with its own full-text index), the shared D1 kept for accounts, sessions, invites, settings, the ledger, statistics, shared feeds and kept X posts | No ceiling on members; a library is one unit to place near its member, export, restore and delete; search reads locally; isolation by construction, not by a `user_id` in every query | The largest change the app has seen: every library query moves behind the object; anything across members (statistics, re-embedding, migrations) becomes a fan-out; a schema change is rolled out object by object |
| Several D1 databases, members assigned to one | Smallest change to the code | Bindings are fixed at deploy, so a few hundred databases at most; still shared tables; moving a member is a copy |
| Postgres through Hyperdrive, the escape route `docs/architecture.md` names | One database, ordinary tools | A second vendor and a server to size; 1,000,000 members are 40 TB and need sharding again |

**Decided on 25/12/2026: the first** (decision 998, design in [A library in its member's own store](member-stores.md), build in issues #552 to #561). The recommendation was the first: it is the only one that also serves the two stages after this, each member has a Durable Object already (the Librarian's, beside which the store is a class of its own), and the isolation tests of milestone 19 (decision 760) turn from a rule into a property. It starts as a decision record and a design in stage 100 ([#449](https://github.com/davidmat/inkandwit/issues/449)), then moves one kind of data at a time behind an interface (`Library` is already most of one), with both stores readable while members are moved in groups, and is finished before the database reaches 70% of its 10 GB.

Also in this stage:

- **Work shared between members.** The same article saved by fifty members is fetched, extracted and summarised fifty times. Kept once by content, as X posts already are (decision 667), with only "why this matters to you" and the links made per member. This is the largest saving left on the cost of a save. What may be shared is decided (decision 999) and it is built ahead of the stores ([#554](https://github.com/davidmat/inkandwit/issues/554)).
- **A price, or a sponsor.** At 10,000 euros a month the allowance is no longer pocket money.
- **Running it as a service.** Somebody is called when it breaks: alerts with an owner, a status page, restore of one member rehearsed, load tests in CI from the rig, the pre-release dependencies (Pi Durable, PiHarness, Email Service) on released versions. Milestones 20 and 21 cover most of this and should be done before this stage, not during it.
- **Vectors:** choose the index by a hash of the member now, with one index, so that adding indexes later is configuration. With passages one index is full at about 2,900 typical members, so the second comes in this stage.

## Stage 100,000: a product

**Every library lives with its member; the shared database is the control plane only.** By now this is forced three times over: size (4 TB of libraries against an account limit of 1 TB for D1), throughput (peak traffic meets the one-query-at-a-time limit of a single database), and namespaces (50,000 an index).

- **Schedules belong to the member.** Each object sets its own alarm for its next review, upkeep or reading; no tick walks 100,000 rows. The cron keeps only what is truly global.
- **Backups in several runs.** The keeper copies every store each night in one run, which may take 25,000 steps: about ten thousand stores ([Backups and restores](backups.md#libraries-in-stores-of-their-own), decision 1156). Before that many, the night's stores are dealt over several runs, or each store is copied on the days it changed and its last copy kept longer.
- **Vectors:** about thirty-five indexes chosen by hash, or none: 7,000 vectors of a typical library can be searched inside the member's object in a few milliseconds, which removes a service and a limit. To be measured against full libraries before choosing.
- **Place and law.** Objects are created near their member, and a jurisdiction (the EU's) becomes a property of an account. Milestone 20's GDPR work has to assume this.
- **Statistics and the ledger** stop being counted from library tables: objects report counts as they happen (the pattern `AS_IT_HAPPENS` already has), into Analytics Engine or a pipeline.
- **Contracts in place of defaults.** An enterprise agreement with Cloudflare (limits, support), committed rates with model providers, and the small workloads (`decide`, `embed`, `repair`) on models that cost nearly nothing. A million euros a month at today's cost per member means the target of 3 euros has become 1.
- **Trust and safety.** Sign-up without an invitation, abuse of saving and of the Librarian's web search, takedown requests for kept copies of pages, and a legal position on keeping them at this number.
- **People.** This is no longer one owner and his threads: on-call, support, security review, finance.

## Stage 1,000,000: an institution

**The same architecture, repeated.** Nothing new is invented; everything is made to fail in parts.

- **Cells.** Members are assigned to a cell of about 100,000: its own control-plane database, queues, indexes and deploy. A bad migration or a runaway job stops one cell. A thin global layer knows only which cell an account is in.
- **Deploys become rollouts:** by cell, with a library's schema version moving object by object and the code reading two versions at once.
- **Storage:** about a petabyte in R2 (15,000 dollars a month), which makes shared copies by content and a rule for cold items (snapshots of the Archive in infrequent-access storage) worth their complexity.
- **Models:** at this size the unit cost is the business. Background runs on batch and on small or self-hosted models, the top tier only where the member is waiting, and the quality of each held by the bench.
- **Capture:** 3 million saves a day and a fifth of them needing a browser is past Browser Run's default rate; the extension and the native apps, which send the page with the save, become the main road and server rendering the exception.

## Order of work

The database's size, as the portal will show it (#436), sets the pace, not the number of members.

1. Now, inside milestone 19 and the hardening milestone: the three stage 10 issues, with #65 and #63.
2. Before the database passes 25% of its 10 GB, which at today's 245 KB an item is about 10 typical members: the slimming (#439, #440). The schedules and feeds (#441, #442) before inviting past a few dozen members, then the rest of stage 100.
3. The decision on where a library lives (#449) was taken on 25/12/2026, ahead of this order: each member's own store (decision 998). It was due before the database passes 50%, which slimmed to 40 KB an item is about 125 typical members, and its build before 70%, about 175. If 50% comes into sight before the slimming is done (about 20 typical members), the slimming is late and comes first.

The issues: [label `scaling`](https://github.com/davidmat/inkandwit/issues?q=label%3Ascaling).
