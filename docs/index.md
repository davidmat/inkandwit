# Ink & Wit docs

Read widely. Think for yourself. Ink & Wit is a personal library for everything the owner wants to come back to: articles, videos, tweets, PDFs, repos and tools. It has a reader, highlights, and two agent roles, the Librarian and the Publicist, that maintain the library and encourage writing from it.

These pages are the `docs/` folder of [davidmat/library](https://github.com/davidmat/library), rebuilt on every merge to `main`. They describe the app as it is on `main`, and say so where something is planned and not yet built.

| Document | What it holds |
|---|---|
| [Product spec](product-spec.md) | What the product does, its vocabulary, and what is in and out of scope |
| [Architecture](architecture.md) | Services, data flow and platform choices |
| [Data model](data-model.md) | Entities and relationships |
| [Brand guide](brand.md) | The Ink & Wit identity: name, voice, vocabulary, wordmark, colour, type, Riso print rules and imagery |
| [Design system](design-system.md) | The Riso design system that code follows |
| [Design review](design-review.md) | Milestone 15's review of every screen and flow and the redesign, and milestone 18's review of what milestone 17 added |
| [Decisions](decisions.md) | Every settled decision, its reason and the alternative considered |
| [Roadmap](roadmap.md) | The rules and order of the milestones; each milestone is a GitHub issue |
| [Test corpus](test-corpus.md) | The rules of the extraction test corpus |
| [Periodicals as a feed reader](periodicals-reader.md) | The analysis and specification for reading whole articles in Periodicals (planned) |
| [Feed corpus](feed-corpus.md) | The real feeds the Periodicals parser is tested against |
| [Modern web standards](web-standards.md) | The analysis and specification for installing the app, offline reading, sharing and push, and what was built |
| [Model test bench](test-bench.md) | The bench that compares models on every AI task, and its recorded runs |
| [Cloud setup](cloud-setup.md) | The cloud environment's settings and session prompts |
| [Connect an assistant](assistants.md) | The Ink & Wit connector for Claude and ChatGPT, and the Agent Skill that goes with it |
| [Chrome Web Store](chrome-web-store.md) | The extension's store listing, why it asks for each permission, and how it is published |
| [Moving to inkandwit.app](inkandwit-move.md) | The step-by-step move to the app's own domain and the repository's new name, with the owner's steps marked (planned) |

## What is built today

Milestones 1 to 15 are built: saving, the reader and highlights, the Chrome extension, enrichment and search, media and documents, Periodicals, the Librarian, the Publicist, the MCP server, the Library shelves with the generated API client, the Encyclopedia, Chat with Bulletin cards, media captures and the redesign of every screen. The model test bench is built too. Milestones 16 (acceptance, first round) and 17 (AI optimisation, with WebMCP) are in progress. Periodicals is a feed reader ([#152](https://github.com/davidmat/library/issues/152)): the whole article is read in the app.

The concept agreed on 08/12/2026 is the target the product spec, the architecture and the data model describe. Its new parts (shelves, the Encyclopedia, Chat and Bulletin cards, media captures) were milestones 11 to 14, and all of them are built. The [roadmap](roadmap.md) has the order, and each milestone's scope and acceptance criteria are in its [GitHub issue](https://github.com/davidmat/library/issues?q=label%3Aroadmap).
