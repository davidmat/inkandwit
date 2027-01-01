# Deploys and workflows

How code gets from a pull request to production, and every GitHub Actions workflow the repository has. Threads never deploy: everything below runs in GitHub Actions, with the Cloudflare credentials that live only there.

## Environments

| What | Production | Staging |
|---|---|---|
| Landing page | `https://inkandwit.app` | `https://stage.inkandwit.app` |
| Web app | `https://members.inkandwit.app` | `https://members.stage.inkandwit.app` |
| API | `https://api.inkandwit.app` | `https://api.stage.inkandwit.app` |
| MCP server | `https://mcp.inkandwit.app/mcp` | `https://mcp.stage.inkandwit.app/mcp` |
| Model test bench | `https://bench.inkandwit.app` | `https://bench.stage.inkandwit.app` |
| Generated feeds | `https://feeds.inkandwit.app` | `https://feeds.stage.inkandwit.app` |
| Admin portal | `https://admin.inkandwit.app` | `https://admin.stage.inkandwit.app` |
| Keeper (backups, errors) | `https://keeper.inkandwit.app/status` | `https://keeper.stage.inkandwit.app/status` |
| Docs site | `https://docs.inkandwit.app` | none |

Locally, `pnpm dev` runs the API on port 8787 (with its D1 migrated first), the MCP Worker on 8788, the model test bench on 8791, the admin portal on 8792, the feeds Worker on 8793, the web app on 5173, and `pnpm --filter @library/docs dev` the docs on 5174.

## From pull request to production

1. **CI** runs on every pull request: "Lint, type-check and test the rest" (Biome, and the type-checks, tests, builds and MCP conformance suite that read what changed, except the web app's tests), "Web app tests" on three runners beside it when the web app or a package it uses changed (decision 914), the docs build (which fails on a dead link), and the secret scan. "Lint, type-check and test" passes when the first two did. `main` is protected: a change needs a pull request and a passing "Lint, type-check and test" check.
   What reads a change is decided task by task (decision 1530). `turbo.json` names every path a task reads outside its own package, so a change to a workflow, a migration or a page of `docs/` runs the tests that hold it to the code, wherever they are. A test that starts to read another part of the repository needs that path there, and `scripts/turbo-inputs.test.ts` fails until it has it. A change to `turbo.json`, to CI itself or to the corpus runs everything, and one to the lockfile runs the packages that use what changed there.
2. **Claude code review** reviews every pull request with inline comments and one summary. The thread that owns the pull request answers each comment before it merges.
3. **The owner's merge is the approval** (decision 69). Merging to `main` starts **Deploy**:
   - it runs CI again on `main`;
   - it deploys staging: sees that no rollback holds the deploys and that nothing newer is live (`scripts/may-deploy.ts`), creates any missing Cloudflare resources (`scripts/provision.ts`), applies the D1 migrations, deploys the keeper (first, because every other Worker reports to it) and the feeds Worker (before the API, which is bound to both), then the API, the MCP Worker, the bench, the admin portal, the web app and the landing page, then checks in a browser that each one reports this commit, that the admin portal shows no page and takes no form without a session, and that the landing page's request slip posts to this environment's API and its policy allows that (`scripts/check-deploy.ts`);
   - on staging it then signs in as the [test account](staging-testing.md), reads its library, which lives in a store of its own, saves staging's landing page, waits up to 90 seconds until that has text, and deletes it for good (`scripts/check-library.ts`, decision 1536). So a migration that breaks a read, a store that does not wake or a queue that takes nothing stops the deploy before production. It takes about half a minute, tries twice, and names the step that failed;
   - only when staging passed, it deploys production the same way;
   - each environment's run attaches the Chrome extension built for it, as `inkandwit-extension-staging` and `inkandwit-extension-production`.
4. **Docs** publishes this site to GitHub Pages when a merge touches `docs/` or `skills/`.

Two deploys never run at once, and a deploy in progress always finishes.

## When a deploy goes wrong

- **A step failed on a transient Cloudflare error** (for example API code 10013): run the newest **Deploy** again, with **Re-run failed jobs** on its page. An older run is refused once something newer is live, and deploys nothing (decision 1531).
- **"Staging does not work":** the test account could not sign in, read or save on staging, and the error names which. Production was not touched. Fix it with a pull request; when the reason was staging's own (its account removed, a day's saves used up, the landing page not answering), put that right and choose **Re-run failed jobs**.
- **The check shows as cancelled, and nobody cancelled it:** "Lint, type-check and test the rest" stops after 25 minutes, as does each "Web app tests" runner (`timeout-minutes` in `.github/workflows/ci.yml`), and GitHub shows a job cut at its limit as cancelled. A deploy whose check was cut deploys nothing, so production stays behind `main` until a later deploy passes. A waiting deploy that a newer merge replaced is cancelled too, and that one is fine: it never started a job, and the newer deploy carries its commit. To tell them apart, look at the check's length: a cut one ran for the whole limit and its log ends with "The operation was canceled". Find what grew before raising the limit; on 20 December 2026 it was the web app's tests, which walk every harness screen ([#481](https://github.com/davidmat/inkandwit/issues/481)). Since [#480](https://github.com/davidmat/inkandwit/issues/480) they draw each screen once for every check and run on three runners of their own: when one comes near its limit, give the walk another part (`walk-5.test.ts`) or the job another runner.
- **Production is broken after a deploy:** run [**Roll back**](https://github.com/davidmat/inkandwit/actions/workflows/rollback.yml) from the Actions tab, with the environment and a reason. It puts every Worker on one commit: the one you name, or else the one that was live before (`scripts/rollback.ts`, decision 1532). It stops a deploy that is under way, and fails when a Worker does not end on that commit, naming it. Pressing it again changes nothing; to go back further, name the commit. D1 migrations are not undone, so a rollback is safe only while migrations only add columns and tables, and Cloudflare refuses to go back past a change to a Durable Object's class.
- **After a rollback of production every deploy is held.** An open issue with the label `deploys held` says so, and while it is open each deploy stops before it changes anything: otherwise the next merge, by anybody, would put the broken commit live again. Put it right with a pull request that says `Closes #<that issue>`; its own deploy is then the first to go out. Or close the issue by hand and run the newest deploy again. A rollback of staging holds nothing: the next deploy replaces it.
- **Data was lost or damaged:** [Backups and restores](backups.md) has the way back for each case.
- **"Create missing Cloudflare resources" stops and names two names:** the configuration names another database, bucket, index, queue or namespace than the live Worker uses, and a deploy would leave what is in the old one behind (decision 1537). Nothing was created or changed. Put the name back, or, when it is meant, enter a database in `MOVES` and anything else in `REPLACED`, with the decision.
- **Never roll back past a database move** (decision 410): the API would ask for the old database, which stopped taking writes at the move and, for the move of 09/12/2026, is deleted (decision 974). Fix forward instead.

## Every workflow

| Workflow | Runs | What it does |
|---|---|---|
| CI | Every pull request, and inside Deploy | Lint, type-check, tests, build and MCP conformance: on a pull request what reads the change, inside Deploy everything |
| Secret scan | Every pull request, by hand | gitleaks over the history of `main` and of the pull request (decisions 238 and 1539); by hand from `main`, over every branch. The allowances are those in `.gitleaks.toml` on the base branch, so a pull request cannot allow its own leak (decision 711) |
| Claude code review | Every pull request | An independent review by Claude (decisions 236 and 279) |
| Capture corpus pages | A pull request with the label `capture` | Fetches the pages in `corpus/capture.txt` the feeds in `feed-corpus/capture.txt` and the listing pages in `listing-corpus/capture.txt` and commits them to the branch ([Test corpus](test-corpus.md), [Feed corpus](feed-corpus.md), [Generated feeds](generated-feeds.md#the-listing-corpus)); slugs are plain names and addresses named public hosts (decision 711) |
| Deploy | Every merge to `main`, by hand | Staging, the smoke check, then production (above) |
| Deploy one environment | Called by Deploy | The steps for one environment |
| Roll back | By hand | Every Worker of one environment back on one commit (above) |
| Docs | Merges that touch `docs/` or `skills/`, by hand from `main` | Builds and publishes this site, with the Agent Skill as `library-skill.zip` |
| Back up or restore | By hand, from `main` | Starts a backup, the restore test or a restore, and waits for it; on staging, rehearses a member's restore on the test account ([Backups and restores](backups.md)) |
| Check Cloudflare tokens | By hand, from `main` | Says whether staging and production each have a Cloudflare token of their own that opens what a deploy uses; it only reads ([Security](security.md#a-cloudflare-token-for-each-environment)) |
| Watch | Up to four times an hour, by hand | Asks whether the app answers and is well, scans every branch for secrets (decision 1539), asks whether a package it runs on has a known vulnerability (decision 1600), and keeps one issue open while something is wrong ([Alerts](#alerts)) |
| Create first invite | By hand | The first account of an environment, a passkey for an existing account, which no input names ([Accounts](accounts.md)), or the staging test account ([Testing on staging](staging-testing.md)) |
| Move libraries | By hand, from `main` | On staging, asks for the test account's library or every library to be moved into its member's own store, and on production for the admin's own library alone, with `move production` typed to confirm (decision 1166); in either environment, counts the accounts in each place and the moves in each state ([A library in its member's own store](member-stores.md#the-mover-as-built)) |
| Chrome Web Store | After production in Deploy, daily, by hand | Builds the extension for the store and uploads and submits it when it changed ([Chrome Web Store](chrome-web-store.md)) |
| iPhone app | Pull requests that touch the app | Builds it and runs its tests in a simulator on a Mac, unless exactly this app passed before in the same pull request (decision 1538); one part alone when none of the app's own files changed (decision 1601; [The iPhone app](apple-app.md#building-and-testing)) |
| TestFlight | By hand, from `main` | Builds, signs and uploads the iPhone app ([below](#testflight)) |
| Bench run | By hand, from `main` | Starts a run on the model test bench and reports its comparison ([Model test bench](test-bench.md)) |

## Alerts

While something is wrong, [the issue with the label `alert`](https://github.com/davidmat/inkandwit/issues?q=label%3Aalert) is open and says what, and since when. The workflow **Watch** looks at staging and at production, and writes it. It asks GitHub for a run every 15 minutes, but GitHub starts such runs late and leaves many out, so hours can pass between two looks (decision 1090). To look now, start it by hand in the Actions tab. It is always the same issue: it is edited while things change, and closed after a day in which all was well (decision 1080). The portal's **Health** page says the same, but for what stops the portal or the keeper itself.

| What it names | What it means | Where to look |
|---|---|---|
| An address that does not answer | Three tries in a row failed at the API, the web app, the MCP Worker, the portal, the bench, the feeds Worker, the keeper or the landing page, or the keeper could not say whether all is well | The last deploy; Cloudflare's status page; the Worker's log in the Cloudflare dashboard |
| The library's database | The keeper could not read it | [Backups and restores](backups.md#which-way-back) |
| The schedule | No scheduled step has started for 45 minutes; they run every 15 | The API Worker's cron events in the Cloudflare dashboard |
| A scheduled step | Its last three runs failed | **Background jobs** in the portal |
| The backup | No good one for 36 hours | **Health** in the portal, then **Back up or restore** with `backup` |
| The restore test | None passed for nine days | **Health** in the portal, then **Back up or restore** with `test` |
| A package with a known vulnerability | `pnpm audit` names one that is high or critical, in what the app runs on | The advisory it links: take the version that puts it right, by an override in `pnpm-workspace.yaml` when another package asks for the old one |
| Work that was given up on | Messages failed for a whole day and are no longer tried again | **Health** in the portal, under **Work that failed**: send them again once what was wrong is over |
| Saves that failed through a fault of ours | At least one save failed for good in the last 24 hours, and not because of its page | **Health** in the portal, which names the stage; the API's **Issues** and log in the Cloudflare dashboard have the reason |
| Many errors | 25 or more within an hour that nobody caught, those of the web app and failed saves not counted | **Health** in the portal, which says where |
| The deploy | The last deploy that ended did not go through | [When a deploy goes wrong](#when-a-deploy-goes-wrong) |
| A branch that holds something like a key | gitleaks found it in a branch, which may have no pull request | The newest run of Watch, which names the file and the commit. Replace a real key where it was made, at once |

All but the first and the last come from the keeper, which says at `/status` what is wrong, in fixed words that anybody may read. The repository is public too, so the issue is made of fixed words only: no error's text, no address of a page, nothing of a member. When the keeper does not answer, what it said last stays in the issue.

An issue somebody closes by hand is opened again at the next look while the thing is still wrong. GitHub stops the scheduled runs of a public repository in which nothing happened for 60 days; the workflow is turned on again in the Actions tab.

**No e-mail.** The app sends none. GitHub does by itself, to whoever watches the repository, when an issue is opened or closed and not when it is edited; that is why there is one issue and why it waits a day before it closes, so a fault that comes and goes makes no stream of mail. To have none at all:

- For everything you watch: in GitHub, **Settings**, **Notifications**, under **Watching**, deselect **Email**. What is new still shows in GitHub's own inbox.
- For this repository alone: on its page, **Watch**, **Custom**, and leave **Issues** out.
- For runs of workflows that failed: the same **Notifications** page, under **System**, **Actions**.

## Configuration and secrets

Configuration comes from environment bindings and variables (`apps/*/wrangler.jsonc`), never from code. The deploy fills in the D1 IDs, which the repository keeps as `PROVISIONED_IN_CI`.

- **GitHub Actions secrets** (which environment holds which: [Security](security.md#where-each-secret-lives), decision 1534): `CLOUDFLARE_API_TOKEN` (one in each environment, [Security](security.md#a-cloudflare-token-for-each-environment)), `CLOUDFLARE_ACCOUNT_ID`, `CLAUDE_CODE_OAUTH_TOKEN` (the code review), and `X_API_BEARER_TOKEN`, the bearer token of the owner's X developer app, which every deploy copies to the API Worker (decision 666). Set its monthly spending limit in X's Developer Console. The API also stops reading from X for the rest of a UTC day once fewer than 10 of 2000 posts are left, every member together (decision 667); to change that, set `X_DAILY_POST_LIMIT` under `vars` in `apps/api/wrangler.jsonc`. `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are the owner's Google OAuth client for signing in with Google, copied to the API Worker by every deploy too; without them there is no Google sign-in, and with them it stays off until the admin turns it on in the portal (decisions 816 and 818, [Accounts](accounts.md#turn-signing-in-with-google-on)).
- **GitHub environment variables** (`staging`, `production`): `WEBMCP_TRIAL_TOKEN`, the WebMCP origin-trial token for that environment's web host ([Cloud setup](cloud-setup.md)).
- **Repository variables:** `CONTROLLER_NAME` and `CONTACT_EMAIL`, the name and the address of who answers for the data (a person's own name, never a business name: the policy says that a private person answers, decision 976), which the deploy writes into the privacy policy and the terms ([Privacy records](privacy-records.md#who-is-responsible), decision 967). `CONTROLLER_COUNTRY` is the country the owner lives in, whose law the terms are under (decision 873): its name alone, as it reads after "the law of" ("Belgium", "the Netherlands"). It stands by itself, and until it is set the terms say "the country where the owner lives".
- **Repository variable:** `SERVICE_WORKER=off` builds a web app whose service worker removes itself (decision 524).
- **Chrome Web Store:** the secret `CHROME_WEB_STORE_SERVICE_ACCOUNT` (the service account's JSON key) and the variables `CHROME_WEB_STORE_PUBLISHER_ID` and `CHROME_WEB_STORE_ITEM_ID`, read only by the Chrome Web Store workflow's upload step; the item ID also lets production's API accept the store extension (decisions 501 and 502).
- **Worker secrets** go live with the API's code, in one version (`scripts/api-secrets.ts`, decision 1533). Made by the deploy: `VAPID_KEY` for pushes, made once and never replaced, because a new key ends every push subscription (decision 528). `X_API_BEARER_TOKEN`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APPLE_PUSH_KEY`, `APPLE_PUSH_KEY_ID` and `APPLE_TEAM_ID` are copied from the GitHub secrets on every deploy, each only when it is set; when one is unset, the Worker's copy is left as it is. Without the token X is read as a page, and without both parts of the client nobody signs in with Google. Without all three of Apple's the iPhone app has no notifications ([below](#notifications-to-the-iphone-app)).
- **AI Gateway:** the provider keys (Anthropic, OpenAI, Google, Exa) are stored in the gateway under the alias `default`. Web searches with Ceramic, the default, or Linkup have no key and are paid from the gateway's credits, at $0.25 and $5 per 1,000. Nothing tops the credits up by itself: when they run out a search fails, which shows on the portal's Integrations page, and nothing else stops. Add credits in the Cloudflare dashboard under AI, AI Gateway. Which model each workload uses is set in the admin portal (decision 179).
- **What the gateway's log holds (decisions 842 and 973):** its logs are off (`collect_logs` of the gateway `library`, which staging and production share), and they stay off, since with them on a search paid with a provider's own key was kept with its query and results (decision 1033). A call paid with a provider's key leaves nothing. A call paid from the gateway's credits, as a web search is, still leaves its figures (provider, time, cost) and no text, which Cloudflare always keeps for billing. The entries that held text, from before 20/12/2026 and of searches since, were deleted on 25/12/2026. Each call goes on telling the gateway to keep no text (`cf-aig-collect-log-payload: false`), for the day the logs are turned on again. The app does not read the gateway's log: what the portal shows comes from its own ledger.
- **Fair use:** the allowance of a new member, the ceiling for everyone and a member's saves and X posts a day are set in the admin portal, under Fair use, and take effect at once ([Accounts](accounts.md#fair-use)). The deployment's own stops stay beside them: `X_DAILY_POST_LIMIT` for every member together, and the spending limits in X's console and at the model providers.
- **Outside services:** X, web search, page rendering, transcripts and the podcast directory each have a switch in the admin portal, under Integrations, which takes effect at once and needs no deploy; the page also says whether each one answers ([Admin portal](admin-portal.md#integrations), decision 844). A service that is off loses nothing a member saved: what has another way goes that way, and what has none waits. A page that needed rendering is not held: it fails with the reason, so that its member can try it again or save it with the extension.
- **The request slip:** the landing page is built with `VITE_API_URL`, this environment's API address, which the deploy sets; its one form posts there (`/invite-requests`, decision 810). The API takes the form only from the address in `SITE_ORIGIN` (`vars` in `apps/api/wrangler.jsonc`), and the page's policy (`apps/site/public/_headers`) names both API hosts under `form-action`. A new host for the API or the landing page needs all three changed; a test and the post-deploy check fail until they agree. Whether the form takes requests is a switch in the admin portal, under Requests.
- **Rate limits:** Workers Rate Limiting bindings on the API Worker (`ratelimits` in `apps/api/wrangler.jsonc`, decision 811). There is nothing to provision: a namespace is a number that only has to be the account's own, and the API uses 7081 to 7098, one per limit and environment (the MCP Worker holds 7071 to 7073). To change a limit, change `limit` there and deploy; `period` can only be 10 or 60 seconds.
- **E-mail:** the API Worker sends through Cloudflare Email Service with the binding `EMAIL`, from the address in `MAIL_FROM` (decision 809): `members@inkandwit.app` in production and `staging@inkandwit.app` on staging, so one domain serves both. There is no key. The owner onboarded the domain `inkandwit.app` for sending on 25/12/2026, in the Cloudflare dashboard (Compute, Email Service, Email Sending, Onboard Domain). That added the DNS records that let it send: the records for returned mail and the keys on `cf-bounce.inkandwit.app`, and a DMARC record that asks receivers to refuse mail in the domain's name that it did not send. Were the domain ever taken off there, the service would refuse every message with a code that the Worker logs as "mail not sent"; nothing breaks then, and the portal shows an invite's link to pass on by hand. No mailbox is behind the sending addresses, and every message says that replies are not read.
- **Mail to the domain (decision 976):** Email Routing is on for `inkandwit.app` since 25/12/2026. It added three `MX` records, an SPF and a DKIM record on the domain itself, all locked; Email Sending keeps its own on `cf-bounce.inkandwit.app` and does not need them. One rule is meant to forward the contact address to the owner's mailbox; it is set in the dashboard only (Compute, Email Service, Email Routing) and never written here. Mail to any other address of the domain is refused. An answer from that mailbox comes from its own address, not from the contact address.
- **What the mail service keeps (decision 872):** a record of each message for 31 days, with the address it went to, its subject and what became of it; and a list of addresses it no longer writes to, because mail could not reach them or their holder reported a message as unwanted. The service refuses a message to an address on that list, and the app answers as for any message that was not taken; the owner removes an address there when its holder asks (Email Sending, Suppressions). One setting is the owner's: **Email preview**, under Email Sending, `inkandwit.app`, Settings. Cloudflare turns it on by itself for a new domain, and it then keeps every message, link included, for about seven days and shows it in the dashboard. It is off, so no copy of a message is kept. Turn it on only to look into a fault, and off again afterwards.

## Notifications to the iPhone app

The iPhone app's notifications go through Apple's service, which asks for a key of the owner's Apple developer team (decision 1116). Without it everything else works, and the app says that notifications are not set up.

1. On [developer.apple.com](https://developer.apple.com/account/resources/identifiers/list), under Identifiers, open `app.inkandwit` and `app.inkandwit.staging` and turn on **Push Notifications** for each. Signing the app once with the team makes them, if they are not there.
2. Under Keys, make a key with **Apple Push Notifications service (APNs)**, for the whole team. Choose the environment that covers both Sandbox and Production when it is offered, otherwise Production: an app from TestFlight or the App Store uses Production, one put on a phone from Xcode uses Sandbox. Download the `.p8` file, which Apple gives once.
3. In the repository's [Settings, Environments](https://github.com/davidmat/inkandwit/settings/environments), add three secrets to `staging` and to `production`: `APPLE_PUSH_KEY` (the whole text of the `.p8` file), `APPLE_PUSH_KEY_ID` (the key's ten characters) and `APPLE_TEAM_ID` (the team's ten characters, under Membership details).
4. The next deploy copies them to the API Worker. In the app, open Membership, Notifications, turn them on and press **Send a test**. If none arrives, the API Worker's log says why in Apple's own word: `InvalidProviderToken` is a wrong key, key ID or team, `TopicDisallowed` a wrong app and `BadDeviceToken` a key or an app of the other environment.

The key does not run out. To replace it, make a new one, change the first two secrets, deploy, and then revoke the old one: the phones keep their place, since they are tied to the app and not to the key.

## TestFlight

The workflow **TestFlight** builds the iPhone app on GitHub's Mac, signs it and uploads it, so a phone gets a new version without a Mac (decision 1118). It needs the paid membership of the Apple Developer Program and this, once:

1. In [App Store Connect](https://appstoreconnect.apple.com/access/integrations/api), under Users and Access, Integrations, make a **team key** with the role **Admin** (cloud signing asks for that role) and download the `.p8` file, which Apple gives once.
2. In the repository's [Settings, Environments](https://github.com/davidmat/inkandwit/settings/environments), add to `production` the secrets `APP_STORE_KEY` (the whole text of that file), `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID` (both on the page of the keys) and `APPLE_TEAM_ID` (the team's ten characters).
3. On [Apple's developer site](https://developer.apple.com/account/resources/identifiers/list), under Identifiers, register the App IDs `app.inkandwit` (with App Groups and Push Notifications) and `app.inkandwit.share` (with App Groups), and the App Group `group.app.inkandwit` (the page puts `group.` in front itself). Then open each App ID, choose Configure beside App Groups and tick that group. The upload cannot do this: Apple refuses a key the list of App Groups, and the run then says only "Authentication failed" and "No profiles for 'app.inkandwit' were found".
4. In App Store Connect, under Apps, add an app for `app.inkandwit`. Under TestFlight, make an internal group that gets every build, with yourself in it.
5. Run the workflow from the Actions tab and choose the app. It takes about five minutes, and some minutes later TestFlight on the phone offers the version. The first time, accept Apple's invitation, which comes by e-mail.

The staging app is another app to Apple: for it, steps 3 and 4 are done again with `app.inkandwit.staging`, `app.inkandwit.staging.share` and `group.app.inkandwit.staging`.

**Links of the web app in the iPhone app** (decision 1140): turn on Associated Domains for `app.inkandwit` on the same page, add the repository variable `APP_LINKS` with the value `on`, and then deploy and run TestFlight once more. Without the variable the app is uploaded without them.

No phone has to be registered with Apple, and none has to be connected to a Mac (decision 1119).

A build of production's app can also be sent to the App Store: the version that was tried is the one that goes in, and uploading it submits nothing ([App Store](app-store.md), decision 1251). A build of the staging app is marked for testers alone.

A version in TestFlight works for 90 days; running the workflow again gives the next. The key does not run out. To replace it, make a new one, change the two secrets, and revoke the old one. What fails is written on the run's page: a missing secret by its name, and otherwise Xcode's own words.

A trial of decision 1538, closed without a merge.
