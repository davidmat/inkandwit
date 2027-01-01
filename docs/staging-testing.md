# Testing on staging

Claude threads see a change working in the real app on staging, never on production (decision 940). They sign in to staging as their own test account, an ordinary member, with a passkey kept in software.

## The rule

- **Staging only.** A thread may save, highlight, subscribe, chat with the Librarian and change settings on staging, as the test account. It never inserts, changes or deletes anything on production, and does not sign in there. There is one exception, which the owner asked for himself: the workflow "Move libraries" may ask for the move of the owner's own library into its store on production, and of no other (decision 1166).
- **The test account, not the owner's.** On staging a thread works in the test account, not in the owner's own staging account, so what a thread leaves behind is in one place and the owner's account stays as the owner left it.
- **No shortcuts into the database.** What a thread does on staging, it does through the app: the web app, the API, the extension or the connector. The test account is made and signed in to through the app's own invite and passkey sign-in. Two workflows are the exceptions, each for what the app gives a member no way to ask: "Move libraries" asks for an account's library to be moved into its own store (decision 1160), and "Back up or restore" with `rehearse` puts the test account's library back from a backup and opens the account again (decision 1162).

## The test account

| | |
|---|---|
| Environment | Staging (`members.stage.inkandwit.app`, API `api.stage.inkandwit.app`) |
| Name | Claude (test) |
| Role | Member. Not an admin, so it does not open the admin portal |
| Way to sign in | One passkey, kept as a file in the project's private files, and as the secret `STAGING_PASSKEY` of the staging environment; never in this repository |

The passkey is bound to staging's web host (its relying party), so the same file is refused anywhere else, and production has no such account. The script below also refuses to talk to any address but staging's and a local `pnpm dev`.

## Signing in

The script is `scripts/staging-account.ts`, run by Node:

```sh
node scripts/staging-account.ts sign-in --passkey <file> --storage-state /tmp/staging.json
```

It asks the API for a sign-in challenge, answers it with the passkey as a browser would, and writes the session as a Playwright storage state. A browser opened with it is signed in on staging:

```ts
const context = await browser.newContext({ storageState: "/tmp/staging.json" });
const page = await context.newPage();
await page.goto("https://members.stage.inkandwit.app/");
```

Without `--storage-state` it prints the account and the session's `Cookie` header, for calls to the API with `curl` or `fetch`. A state-changing call also sends `Origin: https://members.stage.inkandwit.app`, as the web app does. The session lasts 30 days, as any web session does. From it the extension's and the connector's sign-in hand-offs work as they do for any member.

The passkey answers that it checked who is using it (user verification), so a session it starts counts as a recent passkey check: Membership's changes that ask for one (an e-mail address, the ways to sign in) work too.

A thread's container reaches staging only when the cloud environment allows its hosts (`api.stage.inkandwit.app` and `members.stage.inkandwit.app`).

## What every deploy does with it

A deploy to staging signs in as this account, reads its library, saves `https://stage.inkandwit.app/?deploy-check=<time>` and deletes it again (`scripts/check-library.ts`, decision 1536); production follows only when that worked. It deletes nothing but pages with that address. So leave the account open, with its library in a store of its own, and do not use up its day's saves. The same check can be run by a thread:

```sh
STAGING_PASSKEY="$(cat <file>)" node scripts/check-library.ts https://stage.inkandwit.app
```

The deploy takes the passkey from the secret `STAGING_PASSKEY` of the [staging environment](https://github.com/davidmat/inkandwit/settings/environments), which holds the whole text of the passkey file. While it is not set, the deploy warns that nothing was proved and goes on.

## Making the account again

The account is made once. Should it be lost (removed in the portal, or its passkey file lost), make a new one from an invite of staging's:

```sh
node scripts/staging-account.ts register '<invite link>' --passkey <file>
```

The script registers a new passkey through the invite, as the register page would, makes the account "Claude (test)" (`--name` to change it) and writes the passkey to the file, which it will not overwrite. It keeps the passkey in the file before it sends it to the API, so an answer lost on the way never leaves an account nobody can sign in to. Put the new file's text in the secret `STAGING_PASSKEY` too, or the next deploy stops at staging.

The invite needs no one's passkey: a thread makes it with the **Create first invite** workflow, whose purpose **member** is for staging only.

1. `node scripts/create-invite.ts token staging` prints the link (kept by the thread) and its hash.
2. The workflow, run on `main` with the environment `staging`, the purpose `member`, and the hash, stores the hash as an invite valid for one day. It stores nothing on production, nothing while staging has no admin, nothing while an account of that name exists (paused or leaving too, since it may come back), and nothing while an invite it made for that name can still be used. The name it guards is the one the script registers with, so give the same name to both.

An admin of staging can also make the invite in the portal, like any other.
