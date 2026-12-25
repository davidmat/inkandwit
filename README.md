# Ink & Wit

Read widely. Think for yourself.

Ink & Wit is a personal library with a reader, highlights, a Librarian that maintains it and a Publicist that encourages writing from it. Runs on Cloudflare at `members.inkandwit.app`; the public landing page is `inkandwit.app`.

Status: milestones 1 to 17 are built, with the model test bench, the Periodicals feed reader and the landing page. The modern web standards epic is built too; it stays open for one check on the owner's iPhone (push notifications). Milestone 18 (polish and acceptance, second round) was accepted on 19/12/2026. Milestone 19, multi-user, was closed on 25/12/2026: its isolation tests, the admin portal at `admin.inkandwit.app`, accounts with e-mail, invitations and recovery, signing in with Google, fair use (what each member may use, set by the admin), the portal's statistics, the integrations gateway (a switch, state and figures for X, web search, page rendering and transcripts), Report a problem (a member shares one page with the admin for thirty days), a new member's welcome, the terms of use beside the privacy policy, and a limit on what a member keeps in files are built. The portal is the one door to an admin's work: the web app has no admin page and the API no admin route. It closed without the owner's walk through staging, by his choice (decision 874): signing in with Google stays off until he turns it on in the portal. Milestone 20, GDPR compliance, is current: a period for every kind of data, downloading everything, data requests, and the privacy records; the facts only the owner can give are listed in `docs/privacy-records.md`. The roadmap is on GitHub, one issue per milestone with the label `roadmap`; `docs/roadmap.md` has the rules and the order.

## Documents

`CLAUDE.md` holds the standing instructions for coding agents. Everything else is in `docs/`, also published as a site, https://docs.inkandwit.app/, rebuilt on every merge that changes it (`pnpm --filter @library/docs dev` previews it). Its home page lists every page by section:

- **Guides:** `docs/getting-started.md`, `docs/assistants.md` (the Ink & Wit connector and its Agent Skill), `docs/accounts.md` (invites, invitations, requests for one, e-mail addresses, passkeys, signing in with Google, limits on calls, fair use, pausing and deleting an account).
- **Migration guides:** `docs/inkandwit-move.md`.
- **Product:** `docs/product-spec.md` (what the product does, vocabulary, scope), `docs/brand.md`, `docs/design-system.md`, `docs/design-review.md`.
- **Feature specs:** `docs/periodicals-reader.md`, `docs/web-standards.md`, `docs/mixed-media.md`.
- **How it is built:** `docs/architecture.md`, `docs/data-model.md`, `docs/admin-portal.md`.
- **Testing and models:** `docs/test-corpus.md`, `docs/feed-corpus.md`, `docs/test-bench.md`.
- **Operations:** `docs/operations.md` (deploys, rollback, workflows, secrets), `docs/cloud-setup.md`.
- **Project:** `docs/roadmap.md` (rules and order; each milestone is a GitHub issue), `docs/decisions.md` (every settled decision and its reason).

## Owner setup checklist

These need the owner's accounts and cannot be done by an agent.

- [x] Cloudflare account with Workers, D1, R2, Queues, Vectorize, Durable Objects and AI Gateway enabled
- [x] GitHub Actions secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
- [ ] A `CLOUDFLARE_API_TOKEN` of its own for each GitHub environment, in place of the repository's ([steps](docs/security.md#a-cloudflare-token-for-each-environment))
- [x] Model access in AI Gateway: provider keys stored in the gateway under the alias `default`
- [x] `inkandwit.app` as a Cloudflare zone, so Workers custom domains can serve `members.inkandwit.app`, `api.inkandwit.app`, `mcp.inkandwit.app`, `bench.inkandwit.app`, `admin.inkandwit.app`, `feeds.inkandwit.app` and the landing page at the apex, and the same under `stage.inkandwit.app` (decisions 574, 591 and 762)
- [x] GitHub environment `production`, deploys from `main` only (decision 69)
- [x] `main` protected: pull request and the `Lint, type-check and test` check required
- [ ] Optional: more URLs that current tools parse badly, to grow the extraction corpus
- [ ] Apple Developer membership (needed for TestFlight, push and the App Store, part 5 of the [iPhone app](docs/apple-app.md); not for building it or for trying it on your own phone)
