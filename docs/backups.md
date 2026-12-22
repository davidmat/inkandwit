# Backups and restores

What is kept in case something is lost, and the steps to put it back (milestone 21, decisions 1070 to 1078). This page is for the owner on the day it is needed. Threads try the steps on staging only, and never on production ([Testing on staging](staging-testing.md)).

## What there is

A Worker of its own, the **keeper** (`apps/keeper`), works by its own clock, in staging and in production:

| When (UTC) | What |
|---|---|
| Every night at 02:00 | **A backup.** Every row of the library's database, and every file that is new or changed since the day before |
| Sundays at 04:00 | **The restore test.** The newest backup is put into an empty trial database, compared with what was backed up, and the trial database is emptied again, also when the test fails |

A backup goes to a bucket of its own (`library-<environment>-backups`). Only the keeper is bound to it: the API, which reads the open web and runs the Librarian, cannot reach it. The bucket itself refuses to have a day's rows overwritten or deleted for 27 days, also by the keeper, and deletes them after 28.

| In the bucket | What it is | How long |
|---|---|---|
| `db/<backup>/` | One day's rows, as packed text in parts of a few megabytes, and `manifest.json`: the database's tables and the hash of each part. It is written last, so a backup without one is not finished | 28 days |
| `files/` | A copy of each file the library holds now | As long as the library holds it |
| `gone/` | A file the library no longer holds | 28 days after the first backup that missed it |

A backup's name begins with its day and time: `2026-12-22-02-00-04-1f0c93ab`.

The library stays in use while a backup is made, so it is no single moment. A table is read before the tables its rows point to, so that what a row needs is in the backup too. A row whose parent was deleted for good in those minutes cannot be put back; the test allows for 20 such rows, or one in a thousand, and fails above that.

### What is not in it

- **Sign-ins.** Sessions, and what is kept for minutes while somebody signs in. After a restore of everything people sign in again. Passkeys are in it.
- **Copies of X posts** that are kept for every member. X wants a post gone soon after it was deleted there, which a copy in a backup could not follow. An item keeps the text it was saved with.
- **Vectors** (search by meaning). They are made again from the text. Until then search works by words.
- **The Librarian's own memory** of its conversations (its Durable Object). Everything it wrote is in the database: pages, cards, Chat, what it remembers about its member.
- **The assistants' grants** (Workers KV). An assistant is connected again.
- **The feeds made from pages, and the test bench's runs.** Neither holds anything of a library. A lost feed is made again by subscribing again.
- **Secrets.** They are in GitHub, or made again by the deploy. A new `VAPID_KEY` ends every device's notifications, which each member then turns on again.

The list of tables left out is `LEFT_OUT` in `apps/keeper/src/schema.ts`. A new table is in the next backup by itself.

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

The restores run from GitHub: **Actions**, **Back up or restore**, **Run workflow**, on `main`. The keeper copies inside Cloudflare, and the run shows counts and no word, name or address. For anything but `backup` and `test` it asks for the words `restore staging` or `restore production` under **Confirm**. Everybody can read what a run was asked, so whose library it is goes in a secret instead.

### One member

1. Find the account's id: in the portal under **Members**, or for a deleted account in the **Audit log**.
2. Choose the day: the last one on which the library was good.
3. In the repository, under **Settings**, **Environments**, the environment, put the id in the secret `RESTORE_MEMBER`. Then run the workflow with **what** `member`, the day under **backup**, and under **Confirm** the words with the last four characters of the id behind them, such as `restore production 2a11`: they stop a run with the id of the time before. Delete the secret afterwards.
   - Leave **replace** off to put back only what is missing. What is there now stays as it is.
   - Turn **replace** on when what is there is wrong: the library becomes what it was that day. What was there is set aside first, as a backup named `<run>-before`, so this can be taken back by running it again with that name. The run's id is in its first line. The ledger, the change log and data requests are never replaced.
   - Leave **deleted** off, unless the member asks for what they deleted for good, or that deletion was the damage. A deleted account comes back only with it on.
4. The account is **paused**, and a removal that was under way is off. Look at it in the portal, then press **Resume**. Their sign-ins stay as they were; somebody whose account was gone signs in again with their passkey. Devices hear of what came back, because the restore writes it into the change log once more.
5. Search by meaning comes back by itself: within half an hour the job **Stalled saves** starts to make the vectors again. **Run now** on it does it sooner.

No other member's rows are touched. When somebody else has the account's e-mail address by now, the account cannot be put back, and the run says so.

A page of the Encyclopedia that comes back as it was that day can still say what a since deleted item said, until the Librarian next revises it. With **replace**, look at the pages about such an item.

### Files

Run the workflow with **what** `files`, which looks at everybody's. It copies back each file that the library does not hold and an item in the database still needs. A file that is there is never overwritten.

There are 28 days for it. A backup that finds files missing moves their copies to `gone/`, where they stay that long, and the restore looks there too. A picture captured with a highlight comes back only while the highlight is there.

### The database as it was at a moment

Cloudflare keeps the database's own history for 30 days (D1 Time Travel), to the minute. It is closer to the damage than last night's backup, so try it first when the database is still there.

1. Stop what does the damage.
2. In the Cloudflare dashboard, open **Storage & databases**, **D1**, the database (`library-production-weur`), **Time Travel**, and restore it to the minute before.
3. In the portal, under **Background jobs**, run **Account removals** and then **Retention**: they delete again what they had deleted since.
4. If migrations ran since that minute, start **Deploy** by hand: it applies them again.

Everything written since is lost, for every member: tell them, with the moment. For damage to one member use [One member](#one-member) instead, which leaves the others alone.

### The database is gone

1. **Within 7 days of its deletion**, ask Cloudflare to bring it back first: `wrangler d1 undelete`, or their support. Then nothing below is needed.
2. Otherwise start **Deploy** by hand. It makes an empty database with every table (decision 1073).
3. Run **Back up or restore** with **what** `database`. It refuses a database that already has an account, and takes the newest finished backup when no day is named. From an older day it leaves out what the newest backup shows was deleted for good since, and closes the accounts that were closed since.
4. In the portal, run **Account removals**, then **Retention**.
5. Tell the members: what was saved since the backup is lost, everybody signs in again, and something they deleted for good, or an account they closed, after the last backup is there again. Ask them to do it once more.

If the files are lost too, the same run puts them back.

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

- Every Sunday, on real data, by the restore test above.
- In `apps/keeper/test`, against the API's own migrations: each kind of restore, a member who is gone, a damaged library, a part that is changed or missing, a run that stopped half way.
- By hand on staging after a change to the keeper: run the workflow with `backup`, then `test`.
