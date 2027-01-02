# Backups and restores

What is kept in case something is lost, and the steps to put it back (milestone 21, decisions 1070 to 1078). This page is for the owner on the day it is needed. Threads try the steps on staging only, and never on production ([Testing on staging](staging-testing.md)).

## What there is

A Worker of its own, the **keeper** (`apps/keeper`), works by its own clock, in staging and in production:

| When (UTC) | What |
|---|---|
| Every night at 02:00 | **A backup.** Every row of the library's database, every row of each library that is in a store of its own, and every file that is new or changed since the day before |
| Sundays at 04:00 | **The restore test.** The newest backup is put into an empty trial database, compared with what was backed up, and the trial database is emptied again, also when the test fails. Then five of the stores' copies, each by itself. Of each it looks for some of the files its rows name (saved pages, uploads and captures), in the backup and in the library, and fails when more than three are gone from the library that a row there still needs |

A backup goes to a bucket of its own (`library-<environment>-backups`). Only the keeper is bound to it: the API, which reads the open web and runs the Librarian, cannot reach it. The bucket itself refuses to have a day's rows overwritten or deleted for 27 days, also by the keeper, and deletes them after 28.

| In the bucket | What it is | How long |
|---|---|---|
| `db/<backup>/` | One day's rows, as packed text in parts of a few megabytes (the value of a column declared as bytes says in front whether it was `blob:`, in hexadecimal, or `text:`, decision 1163), and `manifest.json`: the database's tables and the hash of each part. It is written last, so a backup without one is not finished | 28 days |
| `db/<backup>/stores/<member>/` | The same for one library in a store of its own: its rows and a `manifest.json` of its own, written last | 28 days |
| `files/` | A copy of each file the library holds now | As long as the library holds it |
| `gone/` | A file the library no longer holds | 28 days after the first backup that missed it |

A backup's name begins with its day and time: `2026-12-22-02-00-04-1f0c93ab`.

The library stays in use while a backup is made, so it is no single moment. A table is read before the tables its rows point to, so that what a row needs is in the backup too. A row whose parent was deleted for good in those minutes cannot be put back; the test allows for 20 such rows, or one in a thousand, and fails above that.

### Libraries in stores of their own

A library that was moved into its member's own store ([A library in its member's own store](member-stores.md)) is in none of the database's tables, so the database's backup does not hold it. The keeper copies it too (decision 1156): after the database's rows it goes through the accounts whose library is in a store, and asks each store for its rows, table by table, as it asks the database. Each library gets a place of its own in the day's backup, with its own manifest.

- **The keeper asks the store.** The keeper is bound to the API Worker's class of stores (`MEMBER_STORE` in `apps/keeper/wrangler.jsonc`), and a store answers statements the way it answers the API's own code. The store, and the API it is part of, get nothing in return: the bucket is still the keeper's alone, and nothing that goes wrong in the API can reach a backup. The design first said that a store writes its copy "through the keeper"; that would have given the API a way to add to the backups, and a restore a reason to let it read them.
- **Every store, every night.** The bucket deletes a day after 28 days, so a library nobody touched needs a fresh copy as much as a busy one. A night's backup of a few thousand libraries is a few thousand short calls.
- **A night with a store that could not be copied is not a good one.** The others are copied, the day's manifest is written and says how many failed, and the backup is listed with "2 of 31 libraries in stores of their own could not be copied". [Health](admin-portal.md#health) then counts the hours since the last good one, as for any other failure. A restore of a member whose store was not copied that night is refused, and says so: choose another day.
- **The account is the register's.** A member's own row, their sign-ins, what they used and their devices stay in the database and are in its backup, wherever the library is.
- **Files** are in the files bucket for every member alike, and are copied as before.
- **On a developer's machine** the keeper is not bound to the stores, and no library is in one.

A run of the keeper may take 25,000 steps, and a store takes two or more of them. So one run copies about ten thousand stores; before there are that many, the night's work has to be dealt over several runs ([Scaling](scaling.md)).

### What is not in it

- **Sign-ins.** Sessions, and what is kept for minutes while somebody signs in. After a restore of everything people sign in again. Passkeys are in it.
- **Copies of X posts** that are kept for every member. X wants a post gone soon after it was deleted there, which a copy in a backup could not follow. An item keeps the text it was saved with. The next check with X after a restore takes the posts to ask about from the items themselves, so one that was removed on X since the backup goes again (decision 1909).
- **Vectors** (search by meaning). They are made again from the text. Until then search works by words.
- **The Librarian's own memory** of its conversations (its Durable Object). Everything it wrote is in the database: pages, cards, Chat, what it remembers about its member.
- **The assistants' grants** (Workers KV). An assistant is connected again.
- **The feeds made from pages, and the test bench's runs.** Neither holds anything of a library. A lost feed is made again by subscribing again.
- **Shared work** (the database and bucket of the Worker `apps/shared`). What it keeps can be done again, and a library has its own copy of what it used. What cannot be made again is its list of the addresses an admin removed, which was promised to somebody. So after that database was lost or made anew (a new `database_name` makes an empty one), press **Repeat the removals** on the portal's Shared work page: it tells the Worker every removal again from the audit log, which is in the backup (decision 1512). Until then a removed page can be kept and given again.
- **Secrets.** They are in GitHub, or made again by the deploy. A new `VAPID_KEY` ends every device's notifications, which each member then turns on again.

The list of tables left out is `LEFT_OUT` in `apps/keeper/src/schema.ts`. A new table is in the next backup by itself. `search_entries`, where each entry of the search index is, is left out too: a restore writes it again from the index (decision 1518). A restore puts nothing back into a table that the next release drops (`LEAVING` in `packages/schema/src/table-places.ts`, decision 1910).

## Which way back

| What happened | Way back |
|---|---|
| A member deleted something by mistake | **Undo** in the activity log, or **Restore** in Deleted. No backup is needed |
| One member's library is damaged, or the account was deleted | [One member](#one-member) |
| Files are missing | [Files](#files) |
| A change damaged the whole database, less than 30 days ago | [The database as it was at a moment](#the-database-as-it-was-at-a-moment) |
| The database is gone | [The database is gone](#the-database-is-gone) |
| The backups may be damaged | Run **Back up or restore** with `test`, for a day if you name one |

Every way but the first starts with the same rule: **find out what broke it and stop that first**, for example with **Roll back** ([Deploys and workflows](operations.md#when-a-deploy-goes-wrong)). A restore into a database that is still being damaged is lost as well.

The restores run from GitHub: **Actions**, **Back up or restore**, **Run workflow**, on `main`. The keeper copies inside Cloudflare, and the run shows counts and no word, name or address. One that fails ends with the reason in the keeper's own words, which name a table and never an account. For anything but `backup` and `test` it asks for the words `restore staging` or `restore production` under **Confirm**. Everybody can read what a run was asked, so whose library it is goes in a secret instead.

### One member

1. Find the account's id: in the portal under **Members**, or for a deleted account in the **Audit log**.
2. Choose the day: the last one on which the library was good.
3. In the repository, under **Settings**, **Environments**, the environment, put the id in the secret `RESTORE_MEMBER`. Then run the workflow with **what** `member`, the day under **backup**, and under **Confirm** the words with the last four characters of the id behind them, such as `restore production 2a11`: they stop a run with the id of the time before. Delete the secret afterwards.
   - Leave **replace** off to put back only what is missing. What is there now stays as it is.
   - Turn **replace** on when what is there is wrong: the library becomes what it was that day. What was there is set aside first, as a backup named `<run>-before`, so this can be taken back by running it again with that name. The run's id is in its first line. The ledger, the change log and data requests are never replaced. A page shared with the admin is no longer shared afterwards: the share's row goes with its page, as when a page is deleted for good. No restore opens a share again: its member can.
   - Leave **deleted** off, unless the member asks for what they deleted for good, or that deletion was the damage. A deleted account comes back only with it on.
4. The account is **paused**, and a removal that was under way is off. Look at it in the portal, then press **Resume**. Their passkeys, their Google sign-in and their devices stay as they are now, also with **replace** (decision 1503): one they removed since that day does not come back, and one they added is still there. Somebody whose account was gone signs in again with the passkey they had that day. Devices hear of what came back, because the restore writes it into the change log once more.
5. Search by meaning comes back by itself: within half an hour the job **Stalled saves** starts to make the vectors again. **Run now** on it does it sooner.

No other member's rows are touched. When somebody else has the account's e-mail address by now, the account cannot be put back, and the run says so.

For a member whose library is in a store of its own the steps are the same, and the run finds out by itself where each table goes: the account's own rows into the database, the library's rows into that member's store and no other. What was there before a **replace** is read from the store and set aside as before. A library that was moved since the day of the backup is put into its store from the database's rows of that day; an account that was deleted comes back with its library where it was that day. Nobody else's store is asked anything.

A page of the Encyclopedia that comes back as it was that day can still say what a since deleted item said, until the Librarian next revises it. With **replace**, look at the pages about such an item.

### Files

Run the workflow with **what** `files`, which looks at everybody's. It copies back each file that the library does not hold and an item in the database still needs. A file that is there is never overwritten.

There are 28 days for it. A backup that finds files missing moves their copies to `gone/`, where they stay that long, and the restore looks there too. The same night it asks whether a row still needs each of them. A file whose row is there was lost and not deleted: the portal's list of backups counts it under **Files gone** as lost, and the [alert](operations.md#alerts) "Files of a library were lost" opens (decision 1523). It closes when this restore has run for everybody after that night. Find out first what takes the files away, or the next night finds them gone again. A picture captured with a highlight comes back only while the highlight is there.

### The database as it was at a moment

Cloudflare keeps the database's own history for 30 days (D1 Time Travel), to the minute. It is closer to the damage than last night's backup, so try it first when the database is still there and the damage is in it.

**Only the database goes back.** A library in a store of its own ([above](#libraries-in-stores-of-their-own)) is not in the database and stays as it is now. So this helps when accounts, sign-ins, settings or the ledger were damaged, or libraries that are still in the database. It does nothing for a damaged library in a store: put that back as [one member](#one-member).

The register, which says where each library is, goes back too. Of a library that moved into its store after that moment it then says that it is in the database, and the database has its rows of that day again. Its member is shown that old copy, and the nightly backup copies their store no more. Step 3 puts that right, so do it at once, before anything else is pressed: what a member writes into the old copy meanwhile is deleted with it.

1. Stop what does the damage. Note the name of the newest backup, on the portal's **Health** page.
2. In the Cloudflare dashboard, open **Storage & databases**, **D1**, the database (`library-production-weur`), **Time Travel**, and restore it to the minute before.
3. If migrations ran since that minute, start **Deploy** by hand and wait for its end: it applies them again. Then run **Back up or restore** with **what** `register`, and the backup of step 1 under **backup** (decision 1501). It asks the store of each account the register does not place in one. Where a store says that a library lives in it, the account is set to say so, and the database's old rows leave within the hour, as after any move. Nothing is written to a store. An account whose store holds nothing is left as it is. `rows` in its answer is the number of accounts it set right.
4. When the answer names stores that could not be asked, run step 3 again until it names none.
5. When the answer says that the backup has accounts the database does not have, somebody joined after that moment and their account is gone while their library is not. The portal's **Health** page shows the ids of up to five of them beside the run. Put each back as [one member](#one-member), from that backup and with **deleted** on. Who joined after that backup is in no backup: they are invited again.
6. In the portal, under **Background jobs**, run **Account removals** and then **Retention**: they delete again what they had deleted since.

What was written to the database since is lost, for every member: what they used, the invitations they sent, their devices and passkeys of those days, and for a library that is still in the database everything in it. Tell them, with the moment. The portal's sums over libraries in stores ([Statistics](admin-portal.md#statistics)) stay short by what the stores had told since, and a page shared with the admin since is not found until its member shares it again.

Until step 3 has run, nothing empties a store on the register's word: a store that says a library lives in it refuses, and the portal's page **Stores** names the move as failed (decision 1500).

For damage to one member use [One member](#one-member) instead, which leaves the others alone.

### The database is gone

1. **Within 7 days of its deletion**, ask Cloudflare to bring it back first: `wrangler d1 undelete`, or their support. Then nothing below is needed.
2. Otherwise start **Deploy** by hand. It makes an empty database with every table (decision 1073).
3. Run **Back up or restore** with **what** `database`. It refuses a database that already has an account, and takes the newest finished backup when no day is named. From an older day it leaves out what the newest backup shows was deleted for good since, closes the accounts that were closed since, and takes everybody's passkeys, Google sign-ins, devices and shared pages from the newest backup, so that none that was removed since is there again. With **deleted** on, all of it is as it was that day.
4. In the portal, run **Account removals**, then **Retention**.
5. Tell the members: what was saved since the backup is lost, everybody signs in again, and something they deleted for good, or an account they closed, after the last backup is there again. Ask them to do it once more.

If the files are lost too, the same run puts them back.

The libraries in stores of their own are not in the database and are not lost with it: each store still holds its library, and finds its account again once the database is back. A store that lost its library is put back as [one member](#one-member).

A library that was moved after the day the database comes back from is still among that day's rows of the database (decision 1159). It is not put back there: a second copy in the database would be the library as it was before the move, with everything its member deleted since. The register that knew where each library is is the thing that was lost, so the restore asks each store of that day's accounts whether a library lives in it (a store notes so itself, the first time the register tells it). For those it leaves the library's rows out, sets the account to say `own`, and ends the move that day's backup may hold as still open. The store is not written to. Asking writes nothing, so the store of a member who never moved stays empty. A store that cannot be asked does not stop the restore: it is asked three times, and then the newest backup answers for it, which holds a copy of every store there was that night. A store that the newest backup does not know either is treated as that of a member who never moved, which nearly every such store is: the library is put back, and the restore ends saying how many stores it could not ask. That sentence is kept where a restore's error is, so the portal shows a restore that put everything back as one to look at, as it shows a backup that copied all but some stores. Only a library that moved since the last night's backup could be among them, and it would then be in both places, so look at the day's moves (`store_moves`) before the app is opened again.

### The keeper itself

Its own list of backups and restores is in a small database (`library-keeper-<environment>`). If that is lost, nothing else is: a restore finds the backups in the bucket.

## Whether it works

The portal's **Health** page shows the last seven backups and restores with their outcome ([Admin portal](admin-portal.md#health)). When no good backup was made for 36 hours, or no restore test passed for nine days, it is named in the alert issue ([Alerts](operations.md#alerts)).

## What a deletion means here

Members are told that what they delete for good is out of every copy within 30 days ([What is kept](retention.md)). So:

- A backup is kept for 28 days. A night's backup notices a file is gone up to a day late, and Cloudflare deletes within a day of a rule's time, which makes 30. The lock is why nothing can be taken out sooner.
- **A restore leaves out what was deleted for good since the backup.** The change log keeps the id of each such thing, and the restore skips the thing and every row about it. An account that is gone is refused. What only waits in Deleted comes back as it was.
- An account that was to be deleted has that mark in every backup that is left by the time it goes, because it waits 30 days and a backup lives 28. Put back with everything else, it is deleted again by **Account removals**.
- **deleted** turns this off, for the member who asks or when the deletion was the damage. Write down who asked and when.

What nothing can know after a loss of the whole database is what was deleted between the last backup and the loss. Tell the members, as step 5 above says.

## How it is tested

- Going back to a moment: a keeper's test sets an account back to `shared` while its store holds the library, runs `register`, and finds the account right, the store untouched and copied again by the next backup, and the accounts whose stores hold nothing as they were. The Time Travel itself has not been tried with a library in a store.
- Every Sunday, on real data, by the restore test above. Of the libraries in stores it takes five a week, others each week: a store numbers its own rows, so two cannot be in the trial database together, and each is put there by itself, compared and counted.
- In `apps/keeper/test`, against the API's own migrations: each kind of restore, a member who is gone, a damaged library, a part that is changed or missing, a run that stopped half way.
- A library in a store: in the same tests, where a store is a second database asked the way a store is (`useStores`), because the API's class cannot be loaded into the keeper's tests. The nightly copy, a restore with and without **replace**, an account that was deleted, what was deleted for good, a store that cannot be reached, the weekly test, and the whole database coming back from a day before a library moved.
- What opens an account or a shared page: removed after the backup, and looked for after each kind of restore.
- By hand on staging after a change to the keeper: run the workflow with `backup`, then `test`.
- The restore of one member is rehearsed on staging with **what** `rehearse` (decision 1162). It is the restore of a member with **replace** on, of the staging test account ([Testing on staging](staging-testing.md)), whose library is in a store of its own since December 2026. The run looks the account up by its name, so it needs no secret, and GitHub hides the id in its log. When the restore is over the run opens the account again, which the test account could not ask anybody to do: it sets what **Resume** sets, for that one account and only when this restore paused it: an account that was paused before the run stays paused. No audit record is written for it, since no admin acted; the run itself is the record. It runs on staging only, and asks for the words `restore staging`.

### The rehearsal of 26 December 2026

The first restore of a library that lives in its member's own store, on staging, the day the test account's library was moved there ([#560](https://github.com/davidmat/inkandwit/issues/560)).

1. **Backup.** A backup made by hand: 18,167 rows, the store's among them. The restore test on the backup before it had put 18,118 rows into the trial database, the store's too, and found them the same.
2. **Damage**, through the app as the test account: one item moved to Deleted, a setting of another changed. Eleven of 34 reads of the library then answered otherwise than before.
3. **Restore**, with `rehearse` from that backup: 426 rows written, none skipped, the account opened again by the run.
4. **Compared.** 32 of the 34 reads answered byte for byte as before the damage: the shelves, the list, each item with its text and highlights, the Topics, the Encyclopedia's pages, the activity log, Chat and Membership. The feed list differed by the time in its answer alone. Search differed until its vectors were made again, which the page says above.
5. **Another member.** The run wrote 426 rows, which is the test account's library and account, and the keeper's tests hold that a member's restore names no other member's rows. The one other account on staging is the owner's, which a thread does not read, so it was not compared row by row.

**What it found.** After the restore the test account's passkey was refused. A passkey's public key is kept as text in a column declared as bytes, a backup wrote such a column as hexadecimal, and a restore put bytes back where a text had been. It was so for every kind of restore and every account, moved or not, and no test saw it because the comparison read both sides the same way. Since decision 1163 a value says what it was, and a backup from before is read knowing that this one column held text. No restore had been run on production.

**Again, with the fix deployed**, the same evening:

1. The same restore from the same backup, which was written the old way: 426 rows, and the test account's passkey signed in again.
2. A new backup, the first written the new way: 19,575 rows. The restore test put 19,572 of them into the trial database and found them the same.
3. Damage through the app: one item moved to Deleted, one Collection made.
4. `rehearse` from the new backup: 426 rows written, none skipped, the account opened again. The passkey signed in, and 32 of 34 reads answered byte for byte as before the damage; the two that differed are the feed list's time and search, as the first time. The Collection made after the backup was gone, as **replace** says.

