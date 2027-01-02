# Ink & Wit

Read widely. Think for yourself.

Ink & Wit is a library with a Librarian. You save what you read (articles, videos, podcasts, posts, PDFs and feeds), and the Librarian compiles it into an encyclopedia with a source for every sentence, shows where your sources disagree, and suggests what to read next. Your AI assistants can use all of it, and a Publicist encourages writing from it. Runs on Cloudflare at `members.inkandwit.app`; the public landing page is `inkandwit.app`. How it is positioned, and beside what, is in `docs/brand.md` ("Positioning").

Status: the web app, the Chrome extension, the connector for assistants, the admin portal and the landing page are in use. The iPhone app is in TestFlight, on its way to the App Store; a Mac app comes after it. Anybody can make an account while the admin has sign-up open, and members can invite others. Milestones 1 to 19 are done. Milestone 20 (GDPR compliance) waits for facts only the owner can give, listed in `docs/privacy-records.md`; hardening (21) and scaling (22) are largely built beside it. The roadmap is on GitHub, one issue per milestone with the label `roadmap`; `docs/roadmap.md` has the rules and the order.

## Documents

`CLAUDE.md` holds the standing instructions for coding agents. Everything else is in `docs/`, also published as a site, https://docs.inkandwit.app/, rebuilt on every merge that changes it (`pnpm --filter @library/docs dev` previews it). Its home page lists every page by section:

- **Guides** for members: `docs/getting-started.md`, `docs/extension.md`, `docs/link-or-extension.md`, `docs/iphone-app.md`, `docs/highlights.md`, `docs/feeds.md`, `docs/librarian.md`, `docs/encyclopedia.md`, `docs/keyboard.md`, `docs/assistants.md` (the Ink & Wit connector and its Agent Skill), `docs/your-data.md`, `docs/accounts.md` (sign-up, invitations, requests for one, passkeys, signing in with Google, limits on calls, fair use, pausing and deleting an account), and three for who comes from another app: `docs/from-read-later.md`, `docs/from-readwise.md`, `docs/from-notebooklm.md`.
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
- [x] Apple Developer membership (needed for TestFlight, push and the App Store, part 5 of the [iPhone app](docs/apple-app.md); not for building it or for trying it on your own phone)
