# Ink & Wit docs

Ink & Wit is a library with a Librarian. You save articles, videos, podcasts, posts, PDFs, repos and tools, follow feeds, and read and highlight in it. The Librarian, which is software run by AI models, compiles what you read into the Encyclopedia, with a source for every sentence, shows where your sources disagree, and suggests what to read next. Your AI assistants can use all of it. Ink & Wit is run by one person and is free while it is small. Anybody can [make an account](https://members.inkandwit.app/sign-up) while new accounts are open, or [ask for an invitation](https://inkandwit.app/#invitation).

## Using Ink & Wit

Start with **[Getting started](getting-started.md)**: signing in, installing the app, and saving from every device you use.

| Guide | What it is for |
|---|---|
| [The Chrome extension](extension.md) | Saving a page as you see it, highlighting where you read, and what a "!" on the button means |
| [Link or extension](link-or-extension.md) | Which pages are fine saved as a link, and which need the extension (paywalls, sign-ins) |
| [The iPhone app](iphone-app.md) | Saving from other apps, reading without a connection, notifications |
| [Highlights, Collections and writing](highlights.md) | Marking what matters, keeping pictures and moments, grouping things, and the Writing desk |
| [Feeds](feeds.md) | Following sites, also one without a feed, and podcasts |
| [The Librarian](librarian.md) | Chat, the Bulletin, what it does by itself and how to undo it |
| [The Encyclopedia](encyclopedia.md) | The pages written from your reading, where each sentence comes from, and how to steer them |
| [The keyboard](keyboard.md) | Every key, in the Library, in Feeds and in Chrome |
| [Connect an assistant](assistants.md) | Using your library from Claude and ChatGPT |
| [Your data](your-data.md) | Offline copies, downloading everything, and deleting your account |
| [Accounts, invites and passkeys](accounts.md) | The ways to sign in, inviting someone, and what the admin sets for everybody |

Something not working? [Support](https://inkandwit.app/support) answers the commonest troubles.

### Coming from another app

What is the same, what is different, what is not here, and how to bring along what you have. What these pages say about another product carries the day it was read.

| If you use | Read |
|---|---|
| Pocket, Instapaper, Matter, Omnivore or another read-later app | [Coming from a read-later app](from-read-later.md) |
| Readwise | [Ink & Wit and Readwise](from-readwise.md) |
| NotebookLM (Gemini Notebook), or a wiki of your own that a model writes | [Ink & Wit, NotebookLM and the LLM wiki](from-notebooklm.md) |
| Feedly, Inoreader, Feedbin or another feed reader | [Bring your feeds from another reader](feeds.md#bring-your-feeds-from-another-reader), as an OPML file |

## How it is built

The rest of this site is for who builds Ink & Wit, or wants to know how it works. These pages are the `docs/` folder of [davidmat/inkandwit](https://github.com/davidmat/inkandwit), rebuilt on every merge to `main`. They describe the app as it is on `main`, and say so where something is planned. When a guide and one of these pages disagree, the guide is out of date (decision 631).

### What is built today

| Part | What it is | Where it stands |
|---|---|---|
| The web app | The whole library, at `members.inkandwit.app`; it installs, and reads without a connection | In use |
| [The iPhone app](apple-app.md) | The same library on the phone, in Swift | In TestFlight, on its way to the [App Store](app-store.md). A Mac app comes after it |
| [The Chrome extension](chrome-web-store.md) | Saving and highlighting on the page itself | In the Chrome Web Store |
| [The connector](assistants.md) | The library for Claude, ChatGPT and other assistants | In use |
| [The admin portal](admin-portal.md) | Accounts, invitations, health, figures and settings | In use |
| [The landing page](brand.md#landing-page) | `inkandwit.app`, with the terms, the privacy policy and support | In use |

What is being worked on is in the [roadmap](roadmap.md), and each milestone's scope in its [GitHub issue](https://github.com/davidmat/inkandwit/issues?q=label%3Aroadmap).

### Migration guides

One-off changes, written as numbered steps with the owner's steps marked. A finished guide stays as the record of how it was done.

| Page | What it is for |
|---|---|
| [Moving to inkandwit.app](inkandwit-move.md) | How the app, staging included, moved to its own domain and the repository got its name (done, but for some of the owner's own steps, which are still to be confirmed) |

### Product

| Page | What it holds |
|---|---|
| [Product spec](product-spec.md) | What the product does, its vocabulary, and what is in and out of scope. Start here for any question about behaviour or naming |
| [Brand guide](brand.md) | The Ink & Wit identity: name, voice, vocabulary, wordmark, colour, type, Riso print rules and imagery |
| [Translations](translations.md) | The 25 languages besides English: how they work, and the rules and terms for a translator |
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
| [A library in its member's own store](member-stores.md) | Each library in a store of its own, what is done once for everybody and what never is, and how members are moved (built; the old tables are still to be taken away) |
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
