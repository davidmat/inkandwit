# Accounts, invites and passkeys

A guide for the admin. Accounts are invite-only (decision 241): there is no sign-up page, and the landing page says "Membership is by invitation." Each environment, staging and production, has its own accounts.

## Invite someone

In the [admin portal](admin-portal.md), under Invites, **Create invite** shows a one-time link once. The web app's admin page does the same until it is removed (decision 772). Copy it and send it yourself. The list below it shows which invites were used and by whom, and lets you withdraw one that is still unused.

The person opens the link, types their name and creates a passkey ([Getting started](getting-started.md)).

## The first account of an environment

The first account of an environment becomes its admin. While an environment has no account there is no admin to make an invite, so the first one is made like this:

1. On your computer, in a clone of the repository, run `node scripts/create-invite.ts token staging` (or `production`). It prints a link, which you keep to yourself, and a hash.
2. On GitHub, open Actions, choose **Create first invite**, then **Run workflow**. Pick the environment and paste the hash. The run stores only the hash, valid for one day, and refuses once the environment has an account.
3. Open the link in the browser you want to use, type your name and create a passkey.

## Add a passkey to an existing account

When a passkey is lost, or after the move to a new address (a passkey belongs to the web app's address, decision 576), the same workflow adds a passkey to an account that already exists (decision 578):

1. Run `node scripts/create-invite.ts token production` (or `staging`) as above.
2. Run **Create first invite** with the purpose **passkey** and the hash. Give the account's name, or leave it empty for the admin's account.
3. Open the link. The page asks for a name, which is ignored: the passkey is added to that account, and its library, Encyclopedia and settings are kept.

Delete the old passkey in Passwords (macOS) or your password manager afterwards, so it is not offered again.

## Signing out

Sessions are kept in the database and checked on every request (an API instance trusts a session for at most 30 seconds, decision 412), so signing out in the app ends that session at once. Signing out also removes the offline copies kept on that device.
