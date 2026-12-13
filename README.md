# Ink & Wit

Read widely. Think for yourself.

Ink & Wit is a personal library with a reader, highlights, a Librarian that maintains it and a Publicist that encourages writing from it. Runs on Cloudflare at `members.inkandwit.app`; the public landing page is `inkandwit.app`.

Status: milestones 1 to 17 are built, with the model test bench, the Periodicals feed reader and the landing page. The modern web standards epic is built too; it stays open for one check on the owner's iPhone (push notifications). Milestone 18 (polish and acceptance, second round) is current and waits on the owner's second acceptance walk. The roadmap is on GitHub, one issue per milestone with the label `roadmap`; `docs/roadmap.md` has the rules and the order.

## Documents

| File | Contents |
|---|---|
| `CLAUDE.md` | Standing instructions for coding agents |
| `docs/product-spec.md` | What the product does, vocabulary, scope |
| `docs/architecture.md` | Services, data flow, platform choices |
| `docs/data-model.md` | Entities and relationships |
| `docs/decisions.md` | Every settled decision and its reason |
| `docs/roadmap.md` | The rules and order of the milestones; each milestone is a GitHub issue |
| `docs/brand.md` | The brand guide: name, voice, vocabulary, wordmark, colour, type and print rules |
| `docs/design-system.md` | The Riso design system that code follows |
| `docs/design-review.md` | Milestone 15's review of every screen and flow, and the redesign |
| `docs/test-corpus.md` | Extraction test corpus rules |
| `docs/test-bench.md` | The model test bench: runs any model on any workload against the corpus |
| `docs/cloud-setup.md` | Claude Code cloud environment settings and session prompts |
| `docs/assistants.md` | The Library connector for Claude and ChatGPT, and its Agent Skill |

`docs/` is also published as a site, https://davidmat.github.io/library/, rebuilt on every merge that changes it. `pnpm --filter @library/docs dev` previews it.

## Owner setup checklist

These need the owner's accounts and cannot be done by an agent.

- [x] Cloudflare account with Workers, D1, R2, Queues, Vectorize, Durable Objects and AI Gateway enabled
- [x] GitHub Actions secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
- [x] Model access in AI Gateway: provider keys stored in the gateway under the alias `default`
- [x] `inkandwit.app` as a Cloudflare zone, so Workers custom domains can serve `members.inkandwit.app`, `api.inkandwit.app`, `mcp.inkandwit.app`, `bench.inkandwit.app` and the landing page at the apex, and the same under `stage.inkandwit.app` (decisions 574 and 591)
- [x] GitHub environment `production`, deploys from `main` only (decision 69)
- [x] `main` protected: pull request and the `Lint, type-check and test` check required
- [ ] Optional: more URLs that current tools parse badly, to grow the extraction corpus
- [ ] Apple Developer membership (needed only for the iOS and macOS apps, which are in the backlog)
