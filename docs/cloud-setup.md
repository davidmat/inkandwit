# Claude Code cloud setup

For the owner: how the Claude Code cloud environment that builds Ink & Wit is set up, and the prompts that start a session. These steps happen in the owner's Claude and GitHub accounts.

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

- Install the Claude GitHub app on `davidmat/inkandwit` if prompted when selecting the repository.
- Add the Actions secret `CLOUDFLARE_ACCOUNT_ID`.
- Create two GitHub environments, `staging` and `production`, that accept deploys from `main` only, each with a `CLOUDFLARE_API_TOKEN` of its own ([Security](security.md#a-cloudflare-token-for-each-environment) has the links that make them).
- Protect `main`: require a pull request and passing checks.

## 3. First session

Start a cloud session on `davidmat/inkandwit` with the `library` environment and this prompt:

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

## 5. Accounts and models

Accounts, invites and passkeys, including the first account of a new environment, are in [Accounts, invites and passkeys](accounts.md). Every workflow and secret the deploy uses is in [Deploys and workflows](operations.md).

Models need no gateway routes: each workload's model is set in the admin portal, over the defaults in the API Worker's `WORKLOADS` (decision 179), and the provider keys are stored in the `library` AI Gateway under the alias `default`.

## 6. WebMCP origin trial

The web app's tools for Chrome's own agent (decision 323) need Chrome's WebMCP origin trial until WebMCP ships. Register at https://developer.chrome.com/origintrials (trial "WebMCP") once for each web host, `https://members.stage.inkandwit.app` and `https://members.inkandwit.app`, and put each token in GitHub: Settings, Environments, `staging` or `production`, Environment variables, `WEBMCP_TRIAL_TOKEN`. The next deploy builds it in. A token ends on a day of its own: the [alert issue](operations.md#alerts) names it three weeks before, and a new one from the same page replaces it here (decision 1865). The trial runs to Chrome 162. Without a token the tools appear only in a Chrome with `chrome://flags/#enable-webmcp-testing` turned on.

## 7. The iPhone app

The cloud environment has no Xcode. A session writes the app there, and GitHub's Mac runner builds and tests it on the pull request, with pictures of its screens on request ([The iPhone app](apple-app.md#building-and-testing)). Your Mac is needed only to put it on your phone.
