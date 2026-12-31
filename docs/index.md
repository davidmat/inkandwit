# Ink & Wit docs

Read widely. Think for yourself. Ink & Wit is a personal library for everything the owner wants to come back to: articles, videos, tweets, PDFs, repos and tools. It has a reader, highlights, and two agent roles, the Librarian and the Publicist, that maintain the library and encourage writing from it. The app is at [members.inkandwit.app](https://members.inkandwit.app), and membership is by invitation.

These pages are the `docs/` folder of [davidmat/inkandwit](https://github.com/davidmat/inkandwit), rebuilt on every merge to `main`.

## How these docs are organised

There are two kinds of page (decision 631). **Guides** are written to you and walk through a task in steps: setting up, connecting an assistant, inviting someone, or a one-off migration. **Reference** pages describe the app as it is on `main`, and say so where something is planned and not yet built. When a guide and a reference page disagree, the reference page is right and the guide is out of date.

### Guides

| Page | What it is for |
|---|---|
| [Getting started](getting-started.md) | Signing in, installing the app, and saving from Chrome, Android and the iPhone |
| [Link or extension](link-or-extension.md) | Which pages are fine saved as a link, which need the Chrome extension (X, paywalls, sign-ins), and what each looks like saved |
| [Connect an assistant](assistants.md) | The Ink & Wit connector for Claude and ChatGPT, and the Agent Skill that goes with it |
| [Accounts, invites and passkeys](accounts.md) | Inviting someone, a member's invitations and the limits, requests for an invitation from the landing page, the account's e-mail address, limits on calls, fair use (what each member may use, and what a member sees of it), the ways to sign in and signing in with Google, the first account of an environment, adding a passkey, pausing or removing a member, deleting your own account, and what deletion removes |

### Migration guides

One-off changes, written as numbered steps with the owner's steps marked. A finished guide stays as the record of how it was done.

| Page | What it is for |
|---|---|
| [Moving to inkandwit.app](inkandwit-move.md) | Moving the app, staging included, to its own domain and renaming the repository (in progress: the owner's steps from 11 on) |

### Product

| Page | What it holds |
|---|---|
| [Product spec](product-spec.md) | What the product does, its vocabulary, and what is in and out of scope. Start here for any question about behaviour or naming |
| [Brand guide](brand.md) | The Ink & Wit identity: name, voice, vocabulary, wordmark, colour, type, Riso print rules and imagery |
| [Design system](design-system.md) | The Riso design system that code follows |
| [Design review](design-review.md) | Milestone 15's review of every screen and flow and the redesign, and milestone 18's review of what milestone 17 added |

### Feature specs

The analysis and specification of an epic, written before it was built, with an "as built" part once it is. The product spec has the short version of each.

| Page | What it holds |
|---|---|
| [The feed reader](periodicals-reader.md) | Feeds, built on Feedbin's model: reading whole articles in the app (built, epic #152) |
| [Generated feeds](generated-feeds.md) | Feeds made from pages that have none: the recipe, the Worker that keeps them, and the listing corpus (built, #154) |
| [Modern web standards](web-standards.md) | Installing the app, offline reading, sharing and push, standard by standard (built, epic #131) |
| [Mixed media in one item](mixed-media.md) | Video, audio, embeds, diagrams and what pictures show, inside any item's body (all five steps built, epic #496) |

### How it is built

| Page | What it holds |
|---|---|
| [Architecture](architecture.md) | Services, data flow, platform choices, the API contract, models, the agent roles, MCP and WebMCP |
| [Scaling](scaling.md) | An analysis, built for its first stage only: what 10, 100, 1,000, 100,000 and a million members need, with measurements, limits and the order of work |
| [A library in its member's own store](member-stores.md) | A design, not yet built: each library in a store of its own, what is done once for everybody and what never is, how members are moved, and the order of work |
| [Data model](data-model.md) | Entities and relationships |
| [Admin portal](admin-portal.md) | The admin's own site: what it holds, how an admin signs in, what guards it, and its audit log |
| [The iPhone app](apple-app.md) | What it does so far, how it signs in, how it is made, and how it is built and tested |

### Testing and models

| Page | What it holds |
|---|---|
| [Test corpus](test-corpus.md) | The saved pages the extractor is tested against, and how to add one |
| [Feed corpus](feed-corpus.md) | The real feeds the feed parser is tested against |
| [Model test bench](test-bench.md) | The bench that compares models on every AI task, and its recorded runs |
| [Testing on staging](staging-testing.md) | The rule that threads test on staging and never on production, and the test account they sign in as |

### Operations

| Page | What it holds |
|---|---|
| [Deploys and workflows](operations.md) | The environments, how a merge reaches production, rolling back, every workflow, and where configuration and secrets live |
| [App Store](app-store.md) | What is left before the iPhone app is published, and the listing, privacy answers, age rating and review notes |
| [Backups and restores](backups.md) | What is backed up and what is not, and the way back for each kind of loss |
| [Security](security.md) | Who could attack the app, what stops them and the test that shows it, every tool an agent has, and what only the owner can do |
| [What is kept, and for how long](retention.md) | The period of every kind of data, how a deleted thing goes for good, and the copies outside the database |
| [Privacy records](privacy-records.md) | What the law asks the owner to have on paper: what is done with personal data and on what ground, the companies that handle it, cookies, the rule for reading stored data, the assessment of the AI, and what to do when data leaks |
| [Claude Code cloud setup](cloud-setup.md) | The cloud environment that builds the app, and the prompts that start a session |
| [Chrome Web Store](chrome-web-store.md) | The extension's store listing, why it asks for each permission, and how it is published |

### Project

| Page | What it holds |
|---|---|
| [Roadmap](roadmap.md) | The rules and order of the milestones; each milestone is a GitHub issue |
| [Decisions](decisions.md) | Every settled decision, its reason and the alternative considered |

## What is built today

Milestones 1 to 17 are built: saving, the reader and highlights, the Chrome extension, enrichment and search, media and documents, Feeds, the Librarian, the Publicist, the MCP server, the Library shelves with the generated API client, the Encyclopedia, Chat with Bulletin cards, media captures, the redesign of every screen, the first acceptance round, and the AI optimisation round with WebMCP. So are the model test bench, the feed reader, the landing page at [inkandwit.app](https://inkandwit.app), and the modern web standards epic (installing, offline, sharing and push), which stays open for one check of push on the owner's iPhone.

The web app was accepted for one user on 19/12/2026, and milestone 19, multi-user, opened it to invited members: it was closed on 25/12/2026. GDPR compliance (20) is current, with hardening (21) and scaling (22) started beside it; the [iPhone app](apple-app.md) is being built beside them, and the Mac app follows it. The [roadmap](roadmap.md) has the order, and each milestone's scope and acceptance criteria are in its [GitHub issue](https://github.com/davidmat/inkandwit/issues?q=label%3Aroadmap).
