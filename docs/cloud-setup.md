# Claude Code cloud setup

Last updated: 09/12/2026

For the owner. These steps happen in the owner's Claude and GitHub accounts.

## 1. Environment

Create a cloud environment named `library` at claude.ai/code with these settings.

| Setting | Value |
|---|---|
| Network access | Limited, with "Allow package managers" checked |
| Allowed domains | `developers.cloudflare.com`, `gateway.ai.cloudflare.com`, `github.com`, `raw.githubusercontent.com` |
| Setup script | `bash scripts/cloud-setup.sh` |
| Environment variables | none |
| Network secrets | none |

Tests run offline from saved fixtures, so Limited access is enough for all the work. The two jobs that need the open web happen in GitHub Actions instead:

- **Adding pages to the extraction corpus.** List them in `corpus/capture.txt` and add the `capture` label to the pull request; the "Capture corpus pages" workflow fetches them (`docs/test-corpus.md`).
- **Scoring models.** The model test bench runs models from its own Worker (`docs/test-bench.md`), started from its page or the "Bench run" workflow, so no gateway token goes into the environment.

Keep Cloudflare deployment credentials out of the environment. They live only in GitHub Actions secrets.

## 2. GitHub

- Install the Claude GitHub app on `davidmat/library` if prompted when selecting the repository.
- Add Actions secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- Create a GitHub environment named `production` that accepts deploys from `main` only.
- Protect `main`: require a pull request and passing checks.

## 3. First session

Start a cloud session on `davidmat/library` with the `library` environment and this prompt:

```
Read CLAUDE.md and docs/roadmap.md, then implement milestone 1.
Before writing code, list the framework and tool choices you intend to make
with a one-line reason each, and wait for my approval.
Then build the milestone on one branch and open one pull request whose
description shows how each acceptance criterion is met.
```

## 4. Every later session

```
Read CLAUDE.md and docs/roadmap.md, then implement the current milestone from its GitHub issue.
Open one pull request whose description shows how each acceptance criterion is met
and that closes the issue.
```

Review the pull request and merge it when you want it live. The merge deploys staging, runs a smoke test, then deploys production.

## 5. Accounts

Accounts are invite-only (decision 241). An admin makes invites on the web app's admin page: **Create invite** shows a one-time link once, to copy and send. The list below it shows which invites were used, by whom, and lets you withdraw an unused one.

The first account of an environment becomes its admin. To make that first invite, while the environment has no account:

1. On your computer, in a clone of this repository, run `node scripts/create-invite.ts token staging` (or `production`). Keep the link it prints to yourself.
2. In GitHub, open Actions, choose **Create first invite**, then **Run workflow**. Pick the environment and paste the hash it printed. The run stores only that hash, valid for one day, and refuses once the environment has an account.
3. Open the link in the browser you want to use, enter your name and create a passkey.

Sign in later from the web app's home page with **Sign in with a passkey**.

To add a passkey to an account that already exists, for example when the old one is lost (decision 578), do the same with the purpose **passkey**, and give the account's name, or leave it empty for the admin's account. The link adds a passkey to that account: the name typed on the page is ignored and the library is kept.

Models need no gateway routes: each workload's model is set on the web app's admin page, over the defaults in the API Worker's `WORKLOADS` (decision 179), and the provider keys are stored in the `library` AI Gateway under the alias `default`.

## 6. WebMCP origin trial

The web app's tools for Chrome's own agent (decision 323) need Chrome's WebMCP origin trial until WebMCP ships. Register at https://developer.chrome.com/origintrials (trial "WebMCP") once for each web host, `https://members.stage.inkandwit.app` and `https://members.inkandwit.app`, and put each token in GitHub: Settings, Environments, `staging` or `production`, Environment variables, `WEBMCP_TRIAL_TOKEN`. The next deploy builds it in. Without a token the tools appear only in a Chrome with `chrome://flags/#enable-webmcp-testing` turned on.

## 7. The iOS and macOS apps (backlog)

Run Claude Code locally on your Mac in a clone of this repository. The cloud environment cannot build or run Apple apps.
