# Moving to inkandwit.app

A migration guide: a one-off change, written as steps in order, kept as the record of how it was done once it is finished (decision 631).

The step-by-step guide for moving the app, staging included, from `davidmat.com` to `inkandwit.app` and renaming its GitHub repository (decisions 573 to 579, issue [#195](https://github.com/davidmat/inkandwit/issues/195)). A step has happened only where the status below says so.

Status on 14/12/2026: the domain is bought (steps 3 to 5), the `docs` record is in the zone (step 6), and the cutover is merged and deployed to staging and production, with the old custom domains gone (steps 9 and 10, [#203](https://github.com/davidmat/inkandwit/pull/203)). The app is live at `members.inkandwit.app`, and the landing page at `inkandwit.app` goes live with the deploy of [#208](https://github.com/davidmat/inkandwit/pull/208). On 14/12/2026 the docs moved to `https://docs.inkandwit.app` (step 8, decision 614). Not done yet: the account-level domain verification (step 7), which the custom domain does not need but which stops another GitHub account claiming `inkandwit.app`, and the owner's steps from 11 on.

Status on 18/12/2026: the repository is renamed to `davidmat/inkandwit` (steps 23 to 26, [#342](https://github.com/davidmat/inkandwit/issues/342)). The old git and web addresses redirect, so an old clone or link keeps working, but set a clone's remote to the new address.

Status on 01/01/2027: the app, the landing page and the docs are on `inkandwit.app`, and nothing of the old addresses is in use. [#195](https://github.com/davidmat/inkandwit/issues/195) is still open for the owner's own steps, which only they can confirm: the account-level domain verification (step 7) and their passkey and clients (steps 11 to 22). [#194](https://github.com/davidmat/inkandwit/issues/194) is open for the trademark check.

The move is a clean cutover. Nothing redirects from the old addresses: they stop working, and every client is set up again once (decision 575).

Steps marked **Owner** are David's, because they spend money, need his browser or his passkey, or change a setting a thread cannot reach. Steps marked **Thread** are done by a Claude thread. Do them in order.

## The new addresses

| What | Production | Staging |
|---|---|---|
| Landing page | `https://inkandwit.app` ([#198](https://github.com/davidmat/inkandwit/issues/198)) | `https://stage.inkandwit.app` (decision 591) |
| Web app | `https://members.inkandwit.app` | `https://members.stage.inkandwit.app` |
| API | `https://api.inkandwit.app` | `https://api.stage.inkandwit.app` |
| MCP server | `https://mcp.inkandwit.app/mcp` | `https://mcp.stage.inkandwit.app/mcp` |
| Model test bench | `https://bench.inkandwit.app` | `https://bench.stage.inkandwit.app` |
| Docs site | `https://docs.inkandwit.app` | none |
| Repository | `https://github.com/davidmat/inkandwit` | |

Passkeys belong to the web app's host: `members.inkandwit.app` and `members.stage.inkandwit.app` are separate relying parties, so a production passkey is never offered to staging (decision 576).

## 1. Before buying

1. **Owner.** Search TMview (`https://www.tmdn.org/tmview/`) for "INK & WIT" and "INK AND WIT" in classes 9, 41 and 42 (decision 572). Stop here if a live mark of that name exists for software or publishing.
2. **Thread.** The cutover pull request ([#203](https://github.com/davidmat/inkandwit/pull/203)) is ready as a draft: hosts in every `wrangler.jsonc`, the deploy and rollback smoke checks, the extension's defaults, the `__Host-` session cookies (577), the passkey link (578), and the addresses in the README and the docs. It must not merge before step 3, because merging deploys, and a deploy cannot attach a custom domain in a zone the account does not have.

## 2. Buy the domain

3. **Owner.** In the Cloudflare dashboard, open Domain Registration, then Register Domains, and buy `inkandwit.app` (about $8.20 the first year, $14.20 after that). Leave `inkandwit.ai` (decision 571).
4. **Owner.** On the domain's page, turn on auto-renew. It is off for a new registration.
5. **Owner.** Tell the thread the domain is bought. The zone `inkandwit.app` then appears in the same account as `davidmat.com`, and the deploy token can reach it if it is scoped to "all zones". If the token lists zones one by one, add `inkandwit.app` to it (Profile, API Tokens, the token the deploy uses, Zone Resources).

## 3. The docs site

6. **Thread.** Add a DNS record in the `inkandwit.app` zone: `docs` as a CNAME to `davidmat.github.io`, DNS only (not proxied), so GitHub can issue its certificate.
7. **Owner.** Verify the domain for GitHub Pages: on GitHub, Settings, Pages (your account's settings, not the repository's), Add a domain, `inkandwit.app`. GitHub shows a TXT record; give it to the thread, which adds it, then press Verify. A verified domain cannot be claimed by another GitHub account's Pages site.
8. **Thread.** Set the repository's Pages custom domain to `docs.inkandwit.app` and turn on Enforce HTTPS. The Docs workflow then builds with base `/` by itself (`DOCS_BASE` comes from Pages), and `davidmat.github.io/library` moves to the new address.

## 4. The cutover

9. **Thread.** Mark the cutover pull request ready and merge it when CI is green. The Deploy workflow deploys staging, checks `https://api.stage.inkandwit.app/health`, then deploys production. Each Worker's custom domain is created with its DNS record and certificate on the first deploy; the first smoke check may wait a minute for the certificate.
10. **Thread.** Remove the old custom domains from the Workers (`library.davidmat.com`, `api.`, `mcp.` and `bench.library.davidmat.com`, and the `library.stage.davidmat.com` hosts), which also removes their DNS records. Check in the dashboard (Workers & Pages, each Worker, Settings, Domains & Routes) that only the `inkandwit.app` hosts are left. Nothing else in `davidmat.com` changes.

Everyone is signed out now: the session cookies have new names (decision 577), and passkeys made on `library.davidmat.com` no longer work.

## 5. Your passkey

Do this for production, then for staging.

11. **Owner.** On your Mac, in the repository: `node scripts/create-invite.ts token production`. It prints a link (keep it to yourself) and a hash.
12. **Owner.** In GitHub Actions, run the "Create first invite" workflow: environment `production`, purpose `passkey`, the hash, and leave the account empty for the admin account (yours). The link now works for one day.
13. **Owner.** Open the link and add a passkey (the page asks for a name; it is ignored). It is added to your existing account: the library, the Encyclopedia and every setting are as they were (decision 578).
14. **Owner.** Delete the old passkeys for `library.davidmat.com` and `library.stage.davidmat.com` in Passwords (macOS) or your password manager.
15. **Owner.** Repeat steps 11 to 13 with `staging`. Any other account in either environment gets its own link the same way, with its name in the workflow's account input.

## 6. Clients

16. **Owner.** The Claude and ChatGPT connectors: remove the old connector (named Library) and add `https://mcp.inkandwit.app/mcp`, then sign in once ([Connect an assistant](assistants.md)). The OAuth issuer is the API host, so the old connection cannot be carried over.
17. **Owner.** The Chrome extension: download `inkandwit-extension-production` from the last Deploy run's artifacts, remove the old unpacked extension in `chrome://extensions`, then load the new folder unpacked. It keeps the same extension ID. A Chrome Web Store build ([#180](https://github.com/davidmat/inkandwit/issues/180)) is made from the new addresses too.
18. **Owner.** An installed web app (PWA) or a Home Screen icon for the old address no longer opens: remove it and install the app again from `https://members.inkandwit.app`. Update bookmarks.
19. **Owner.** The model test bench: sign in once at `https://bench.inkandwit.app`.
20. **Owner.** WebMCP origin trial: register `https://members.inkandwit.app` and `https://members.stage.inkandwit.app` at the Chrome origin trials page (trial "WebMCP") and replace `WEBMCP_TRIAL_TOKEN` in the `production` and `staging` GitHub environments ([Cloud setup](cloud-setup.md), section 6). A trial token is bound to its origin, so the old ones no longer apply. The next deploy builds the new ones in.

## 7. GitHub

The repository is renamed last, because Claude threads reach it by its name.

21. **Thread.** Set the repository's description to "Read widely. Think for yourself." and its homepage to `https://inkandwit.app`.
22. **Owner.** Rename the Project board to "Ink & Wit" (the board's settings), because a thread's token cannot reach Projects.
23. **Owner or thread, on the owner's go.** Rename the repository to `davidmat/inkandwit` (Settings, General, Repository name). GitHub redirects the old git and web addresses; secrets, environments, rulesets, issues, pull requests, the board's items and the Claude app installation stay with it.
24. **Owner.** In the Claude project's settings, replace the repository `davidmat/library` with `davidmat/inkandwit`, so new threads can reach it.
25. **Owner.** On your Mac: `git remote set-url origin https://github.com/davidmat/inkandwit.git` in `~/Developer/library` (renaming the folder is optional; update the project instructions if you do).
26. **Thread.** In a pull request, replace `davidmat/library` with `davidmat/inkandwit` in `CLAUDE.md`, the README and the docs, and mark this guide done.

## Afterwards

- **Owner.** Renew the collaborator-only interaction limit as before; it moves with the repository.
- The landing page at `https://inkandwit.app` is its own app, `apps/site` ([#198](https://github.com/davidmat/inkandwit/issues/198)), and the app's name in the interface is [#196](https://github.com/davidmat/inkandwit/issues/196).
