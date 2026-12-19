# Architecture

This file describes the target agreed on 08/12/2026 (decisions 203 to 232). Shelves, Up next, aging and the generated API client are built (milestone 11), and so are the Encyclopedia (milestone 12), Chat with Bulletin cards (milestone 13) and media captures (milestone 14). WebMCP, the last part that changed with it, is built too (milestone 17, decision 323).

## Principles

- **Twelve-factor.** Stateless Workers, configuration from environment bindings, backing services attached by binding, strict separation of build, release and run.
- **Decoupled responsibilities.** Capture, extraction, enrichment, agent roles, sync and MCP are separate deployable units that communicate through queues and one internal API.
- **One API, pluggable front ends.** The web app, the extension, the native apps, the MCP server and the agent roles all use the same API contract. It is defined once in `packages/schema`, published as an OpenAPI document, and generates the TypeScript and Swift clients. Front ends call the API only through a generated client and hold no rules of their own: shelf moves, aging, Up next ranking, card actions and comment handling run in the API (decision 204).
- **Web first.** The web app is completed before any other front end is started (decision 203).
- **Deterministic core, agentic edge.** Saving, snapshotting, extracting and enriching an item are plain jobs. The Librarian and Publicist sit on top and never block a save.
- **Everything reversible.** Agent actions are logged with undo data. Deletion is soft; permanent deletion is an owner-only action.
- **Keep the raw material.** Store the original snapshot beside every derived form so that extraction and enrichment can be re-run as they improve.

## Platform

Everything runs on Cloudflare.

| Need | Service |
|---|---|
| API and web app hosting | Workers |
| Relational data and keyword search | D1 |
| Embeddings | Vectorize |
| Snapshots, uploads, renditions | R2 |
| Pipeline stages | Queues |
| Agent roles, per-user coordination | Durable Objects |
| Pages that need a real browser | Browser Rendering |
| X posts, threads and Articles saved as a link | The X API, pay-per-use (decision 666) |
| All model calls | AI Gateway |
| Messages about an account: an invitation, a confirmation link, two notices | Email Service, in beta (decisions 766 and 809) |

The library's D1 databases (`library-staging-weur`, `library-production-weur`) have their primary in Western Europe, where the owner is (decision 410). Every query is a round trip from the Worker to the primary, so the database's region sets the floor of every API answer. D1 cannot move a database, so a move is a new database that the deploy creates and fills from the old one (`scripts/move-database.ts`); the old database stays, untouched, as a backup. A rollback of the API to a version from before the move would read that old database, frozen at the move, so past that point the fix is a forward one.

Postgres (PlanetScale, created and billed through Cloudflare, reached with Hyperdrive) is the documented escape route if D1 limits are reached. Do not adopt it without a decision record.

## Environments

- **Local:** the Workers runtime on the developer machine with local D1, R2 and Queues.
- **Staging:** `members.stage.inkandwit.app`, `api.stage.inkandwit.app`, `mcp.stage.inkandwit.app`, `bench.stage.inkandwit.app` and `admin.stage.inkandwit.app` (decisions 183, 331, 574 and 762), and the landing page at `stage.inkandwit.app` (decision 591). Deployed automatically on merge to `main`.
- **Production:** `members.inkandwit.app`, `api.inkandwit.app`, `mcp.inkandwit.app`, `bench.inkandwit.app` and `admin.inkandwit.app`, and the landing page at `inkandwit.app`. Deployed by GitHub Actions on merge to `main`, after the staging deploy and its smoke test pass. The owner's merge is the approval.

Coding agents never hold Cloudflare credentials. Deployment happens only in GitHub Actions. How a merge reaches production, rollbacks and every workflow are in [Deploys and workflows](operations.md).

The Chrome extension is built for each environment and attached to its Deploy run, to load unpacked. After production, the Chrome Web Store workflow uploads the production build to the store, unlisted, when it changed, and the store updates every Chrome that installed it. Until the owner has created the store item and added its credentials, the workflow only builds the package ([Chrome Web Store](chrome-web-store.md), decisions 500 to 504). Like deploys, store uploads happen only in GitHub Actions.

## Repository layout

A workspace monorepo.

```
apps/
  api/          Workers API, queue consumers, Durable Objects
  mcp/          MCP server and its OAuth server, for outside assistants (decision 183)
  bench/        Model test bench, its own Worker (decision 331)
  admin/        Admin portal, its own Worker with no data of its own (decision 762)
  web/          Web app
  site/         Landing page at inkandwit.app: static pages; its one form posts to the API (decisions 590, 810)
  extension/    Chrome extension
  apple/        SwiftUI app for iOS and macOS (backlog, see `docs/roadmap.md`)
packages/
  schema/       Data schema, validation, API contract
  api-client/   Generated TypeScript client
  extractor/    Content extraction (runs in the extension and on the server)
  reader/       Reading view and highlighter (used by web, extension and the native web view)
  ai/           Workload definitions, prompts, decision cascade, evaluation sets
  sources/      Source connector framework and the feed connector
corpus/         Saved pages and expected output for extraction tests
scripts/        Deploy, provisioning, icon and conformance scripts (TypeScript run by Node)
skills/         The Agent Skill for the Ink & Wit connector (decision 326)
docs/           These documents, also published as the docs site (decision 240)
```

Framework choices inside this layout are made in milestone 1 and recorded in `docs/decisions.md`.

## API contract

The contract is a list of operations in `packages/schema/src/contract.ts`: method, path, query, body and response, each a zod schema from `packages/schema`. `openApiDocument()` (`packages/schema/src/openapi.ts`) turns it into an OpenAPI 3.1 document, and the API serves it at `GET /openapi.json`. `packages/api-client` holds that document, the TypeScript types generated from it (openapi-typescript) and a small runtime client (openapi-fetch); the web app and the extension call the API only through it and still check answers with the zod schemas (decision 253).

Tests keep the three in step: the API's contract test fails when a route is not in the contract or the contract names a route the API does not serve, the client's test fails when its generated files are out of date (`pnpm --filter @library/api-client generate` rewrites them), and boundary tests in the web app and the extension fail on an import of the API's code or a network call outside the client.

The web app is a single-page app. Its links are plain `<a href>` elements, and one click handler on the document (`apps/web/src/links.ts`) turns a plain same-origin click into a router navigation, so changing screens does not reload the app; pointing at a link loads that screen's code and, for an item, fetches it ahead, kept for ten seconds (decision 411).

The web app is installable (epic #131, part 1). Its manifest is written at build time by a Vite plugin (`apps/web/manifest.ts`), named from the build variable `VITE_APP_NAME` that the deploy sets per environment, so the web Worker stays without a script; its screenshots are drawn by the screens harness (decision 520). `/share` opens the Add dialog and is the "Add" shortcut. A change of screen is a view transition of type `screen`, started by the router (decision 522).

A service worker keeps the web app on the device (part 2, decision 524). `apps/web/sw-plugin.ts` bundles `apps/web/src/sw.ts` in `vite build` with the list of files to keep and a version from their contents; the web Worker serves `sw.js` as a static asset. Navigations are answered with the kept `index.html`, and the app's own files from the kept copies of this version and the one before; what it does with API reads and pictures from other sites is in the next paragraph. A new version found while the app starts, before the owner has touched the page, takes over at once (not in a window opened with a file); one found later waits, with nothing shown, until the owner follows a link in the app (which loads that screen from it), the app is opened again, or no window of the old one is left (decisions 601 and 602). Building with the repository variable `SERVICE_WORKER=off` (`VITE_SERVICE_WORKER`) gives a service worker that removes itself and its caches. `vite dev`, the screens harness and the tests have none.

The same service worker keeps API reads for offline reading (part 3, decision 525). A `GET` to the API on the kept list (`KEPT` in `apps/web/src/offline-rules.ts`, an allow-list: a test fails until every read in the contract is on it or on `NOT_KEPT`) goes to the network first and its answer is kept in caches named after the signed-in user, which the worker learns from `GET /me` and from the app's `signed-in` message; without a network the kept answer is used, else a 503 with the offline message. Sign-out, or another user signing in, removes the copies. After start the app reads the Reading shelf ahead through the same route (`apps/web/src/offline.ts`), so the API sees ordinary reads. Changes go through an outbox (part 4, decisions 485 and 526): the app writes them to IndexedDB and sends them in order with an `Idempotency-Key`, each naming the account it was made in (`Library-User`, refused with 401 by any other session); the service worker sends the same outbox on Background Sync. The API keeps each key with its answer for seven days (`apps/api/src/idempotency.ts`, table `idempotency_keys`) on the routes the outbox uses, so a repeat gets the kept answer. A picture from another site, on a reader's screen, is read again with CORS and kept when the site allows it; a site that refuses is not asked again while the worker runs. Sharing into the app goes to `/share` (part 5, decision 527): the manifest's `share_target` sends title, text and address there with `GET`, and its `file_handlers` send PDF and EPUB files to `/share?open=file`, which the app reads from the launch queue (`apps/web/src/launch.ts`) and uploads through the Add dialog; nothing is saved from an address alone. Sharing out uses the Web Share API, else the clipboard (`apps/web/src/share.ts`). Pushes for the Bulletin (part 6, decision 528) are sent by the API Worker with Web Crypto (`apps/api/src/web-push.ts`: RFC 8291 encryption, VAPID signature) from the cron step `push` (`apps/api/src/push.ts`), to the devices stored in `push_devices`; the VAPID key is the Worker secret `VAPID_KEY`, which provisioning creates once and never replaces. The service worker shows a push, opens its page on a click and sets the app badge it carries.

## Capture and ingestion flow

1. **Capture.** A client calls the save endpoint with a URL and, where available, the rendered page content. The API creates the item immediately and returns. Nothing else is on the request path.
2. **Snapshot.** A queue consumer stores the original content in R2. If the client sent no content, it fetches the page, using Browser Rendering when plain fetch returns too little or a bot wall. A bot wall (a captcha or interstitial from DataDome, Cloudflare, HUMAN, Imperva, AWS WAF, Akamai or Vercel) is never stored as the item: the item fails with a message that says to save it with the extension, and a save whose page is a wall is refused. A client save of a page whose item failed, or is ready from a page the server fetched, captures that item again instead of making a second one (decision 466). A save of a link whose item failed fetches it again into that item. Every other save of a page the owner already keeps answers with that item and changes nothing: a client save of a page that is ready from the browser or is a file the server stored (decision 706), a link saved again, and any save while the item is still in the pipeline (decision 752). So a save never makes a second item for a page, by whatever route it comes (the save route, an entry, a suggestion, a thread's linked articles, an assistant). A link to an X post is read through the official X API before any fetch (`apps/api/src/x-api.ts`, decision 666): the post with its author, media and quoted post, the author's own replies in its conversation (a full-archive search), and an Article's text, cover and pictures in a request of its own (asked again without the pictures should the text be missing; decision 672), made into the same capture document the extension sends. What it reads is kept once for every member in `x_captures`, by post id, so a second save of any post in that thread, by anyone, asks X nothing (decision 667). Without the Worker secret `X_API_BEARER_TOKEN`, or when X refuses the read, the page is fetched as before; a rate limit or outage at X retries the stage.
3. **Extract.** The extractor produces the canonical content. Order: site-specific extractor if one matches, then Defuddle, then Readability if the result is thin, then model repair if both fail the quality check.
4. **Enrich.** Summary, key points, "why this matters to you", tags, Topics, embedding, shelf (Reading or Reference), triage score, and the item's source page in the Encyclopedia.
5. **Connect.** Candidate related items and highlights are retrieved by embedding; typed links are decided by the cascade described below.
6. **Notify.** The item's Durable Object is told so the Librarian can react.

Each stage is idempotent and retryable. A failed stage leaves the item usable with whatever earlier stages produced.

Every fetch of an address someone else chose (a saved page, a file, a caption track, a feed, an entry's page, an image for a capture, a bench case's media) goes through `publicFetch` and `readCapped` in `@library/schema/fetch` (decision 709). They follow redirects by hand and refuse any hop that is not on a public host (`isPublicHost`, which also reads IPv4 addresses carried inside IPv6 ones). They give each fetch a deadline and read a body only up to its limit. Browser Rendering fetches outside the Worker, so a page's host is checked before it is asked. A PDF or EPUB fetched by the server is held to the upload limit, and a media file sent without its size is held to 64 MB. The API, MCP and bench Workers also set `global_fetch_strictly_public`.


### Media captures (milestone 14)

A capture is a highlight with a kind (`image`, `pdf_region`, `video_moment`) and its media (decisions 217, 280 to 289, 421). `POST /items/{id}/captures` stores the image in R2 under `captures/<user>/<item>/<highlight>`, writes the highlight, its search entry and change row, and queues the connect stage. That stage first writes the description with the `describe` workload, then embeds and links the capture like any highlight, so the description is searched too. A YouTube moment has no image (decision 421): `watch` describes the clip 5 seconds either side of the moment. A moment in a video file carries the frame the web app drew. An item marked "do not process" gets no description and nothing is sent to a model. The media is served at `GET /highlights/{id}/media`; EPUB images are stored at extraction and served at `GET /items/{id}/assets/{name}`. A capture keeps its media and position when its item is extracted again, and permanent deletion removes the media with the item.

## Extraction

- **Core:** Defuddle, because it normalises code blocks, footnotes and math and runs both in the browser and on the server.
- **Fallback:** Mozilla Readability.
- **Site-specific extractors:** X threads, YouTube, GitHub repos, Hacker News, Reddit, arXiv, documentation sites. Add them as the corpus shows a need.
- **Model repair:** a small model converts raw HTML to clean Markdown when both generic extractors fail a quality check.
- **Canonical content format:** structured blocks (paragraph, heading, code with language, list, quote, image, table, math) so the reader, highlighter and enrichment all read the same form.
- **Regression:** the corpus in `corpus/` runs in CI. See `docs/test-corpus.md`.

## Media

- **Video and audio:** a page is a video or an episode by its metadata: `og:type` video, `og:audio`, or a JSON-LD `VideoObject` or `AudioObject` with the page's own title (decision 470). A page whose text is already the transcript (its opening says it is one, or a "Transcript" heading is followed by most of it, and it runs to 800 words or more, as news sites publish podcast episodes) keeps its text as the transcript; otherwise fetch a transcript where the platform provides one, and otherwise transcribe. Public YouTube links can be passed to Gemini directly for a visual pass. The visual pass runs automatically for videos on the Reading shelf and on demand for others.
- **PDF:** store the file, render pages client-side, extract text with positions so highlights map to page coordinates. At most 2,000 pages and a million text runs are read (`PDF_LIMITS`, decision 710); a file cut there keeps the pages read, is marked `truncated` in its content trace and page-layout data, and the reader shows only those pages.
- **EPUB:** convert to canonical content blocks. The zip directory is read once and files are inflated one at a time as they are read, each image at most 32 MB and each chapter at most 8 MB (counted at five times its size while it is parsed), and the book with its kept images and the chapter being read at most 110 MB together (images leave room for the text), and at most 256 MB inflated in all, kept or dropped, so entries sharing one compressed stream cannot make a book endless work, with at most 10,000 files, 2,000 chapters and 1,000 images (an image or a chapter past the limits is left out; the trace and the log count left-out chapters and images) (`EPUB_LIMITS`, decision 710).

## Models

All model calls go through AI Gateway. Application code names a **workload alias**; configuration maps it to a model. The defaults are in the API Worker's `WORKLOADS` variable, and an admin changes any alias's model, fallback and price in the admin portal (or on the app's admin page until it is removed, decision 778), which stores them in D1 over the defaults (decision 179).

| Alias | Purpose | Class of model |
|---|---|---|
| `decide` | Bounded choices: item type, shelf, tag and Topic selection, triage, extraction quality, related-or-not, relation type | Decision model |
| `repair` | HTML to Markdown repair | Small generative |
| `summarise` | Summaries, key points, "why this matters" | Mid-tier generative |
| `relate` | Low-confidence relation decisions, explanations, evidence quotes | Top-tier generative |
| `watch` | Video understanding: YouTube transcripts and the visual pass | Gemini multimodal |
| `transcribe` | Speech to text for audio and video files | Speech recognition model (Whisper) |
| `describe` | Descriptions of captures (an image, a PDF region, a video frame) so they can be searched | Small multimodal generative |
| `websearch` | The Librarian's web search, seeded from the owner's own items, highlights and pages (decision 460), through AI Gateway's Web Search API | Search provider (Exa) |
| `embed` | Embeddings | Multilingual embedding model |
| `agent` | Librarian and Publicist reasoning, including Chat and writing Encyclopedia pages | Top-tier generative |

The defaults since 09/12/2026 (decisions 400 and 401): `summarise`, `relate` and `agent` on Claude Sonnet 5.5, `repair` and `describe` on Claude Haiku 5.5, `watch` on Gemini 3.7 Flash, `decide` on Clef, `embed` on Qwen3 Embedding, `transcribe` on Whisper and `websearch` on Exa; `summarise`, `relate` and `repair` fall back to Mistral Small 3.1 on Workers AI. The admin page lists each workload's models best first, by the scores in `apps/api/config/models.json`.

**Decision cascade.** For any bounded choice, call `decide` first. Accept the result when its confidence clears the threshold for that workload; otherwise escalate to the generative alias. Thresholds are set per workload from the evaluation sets.

**Model test bench.** Models are chosen and regressions caught on the model test bench (`docs/test-bench.md`, epic #77), which runs any model on any workload against datasets drawn from the corpus, from its own Worker at `bench.inkandwit.app`. That Worker (`apps/bench`) has its own D1 database and R2 bucket and no library data. Like the MCP Worker it crosses into the API Worker only through a Service Binding, to a `BenchService` entrypoint: sign-in tickets, the admin check, the effective AI configuration, and "make default", which calls the admin page's own save and logs the change in `ai_settings_changes` (decisions 331, 332 and 338). A run is a `BenchRun` Workflow instance (decision 333).

**Budget.** Every call is metered per user into a ledger. The monthly cap and its 80% and 100% behaviours are enforced in one place, before the call is made.

**Run scores and tracing (milestone 17, decision 322).** Each Librarian run adds up the cost of its model calls in its Durable Object, and when it ends `apps/api/src/encyclopedia/scores.ts` scores what it wrote, without a model: support (the share of each sentence's content words found in the sources it cites; below 60% a sentence counts as unsupported; only sentences the run wrote or changed count), churn (the share of a page's sentences a revision rewrote), the contradiction cards it posted, and its cost per item taken in. The 30-day cost per article divides what all compile runs spent, failed ones included, by the items the finished ones took in. The scores go to the D1 table `run_scores`, shown at `GET /librarian/runs` and in Membership, and both Workers have Workers tracing on, with a span per model call and per scored run (`gen_ai.*` and `library.*` attributes). `apps/api/test/run-scores.test.ts` compiles three corpus articles from a recorded run and fails when the cost per article or the support moves past `apps/api/test/scorecard.json`, so a change to prompts or tools shows its before and after.

**Writes at the same time (decision 713).** The Librarian's tools that write run one at a time within a model turn (`executionMode: "sequential"`, `oneAtATime` in `apps/api/src/agent/gate.ts`). A page revision checks that the page is still as it was read (`EncyclopediaActions.revisionStatements`), so two runs revising one page never drop each other's change: the later one is told to read the page again.

**Runs in the Librarian's object (decision 712).** Requests into one Librarian interleave while one awaits D1, a model or a session, so the object runs the work for one operation id one call at a time, compiles one at a time, and drafts one pitch at a time; a second call gets the first one's run or draft. What a run's tools count (web searches, pages read, the open comments it was shown) is kept in the object's SQLite table `librarian_run_notes`, so an eviction does not reset a cap, and removed when the run is scored. Runs scored more than 90 days ago and daily review records older than 30 days are pruned whenever a run starts. Pi keeps each run's session, which it cannot remove yet: Pi Durable is adding a conversation delete ([earendil-works/pi#11026](https://github.com/earendil-works/pi/issues/11026)), and the prune will call it when a release has it (decision 735, [#305](https://github.com/davidmat/inkandwit/issues/305)).

## Agent roles

- **Runtime:** Pi Durable hosted in a Durable Object through Cloudflare's PiHarness, one object per user. Both are pre-release; pin versions and read the current documentation at https://developers.cloudflare.com/agents/harnesses/pi/ before building.
- **Isolation:** the runtime sits behind an internal interface (`AgentRuntime`) so it can be replaced.
- **Roles:** Librarian and Publicist are two sets of instructions and tools on the same runtime.
- **Triggers:** events (item saved, item marked Done, highlight, note or capture added, comment on a page, Chat message) and schedules (aging into the Stacks, Encyclopedia upkeep in rotation, Periodicals reading, discovery, pitch generation). Up next is re-ranked after the Library changes.
- **Sessions:** Chat is one conversation per user, streamed through the API, with messages stored for 7 days; standing instructions are written to the Librarian's notes so they outlive the scrollback. As built, each Chat message is a run of its own that is shown the stored conversation, so the 7-day rule holds for the Librarian's view too (decision 269). Every background run is a fresh session (decisions 153, 211).
- **Tools:** the same API the MCP server exposes, plus the Librarian's own actions (move to the Stacks, merge, write and reorganise Encyclopedia pages, post cards) and web search. On its own the Librarian changes no Collection and deletes nothing. Tools that archive, mark Done, change a Collection or move items to Deleted run only in a Chat or comment run started by the owner's own message, never in a background run and never for a message from an outside assistant (decision 227); no tool deletes permanently. Every tool call that changes the library writes an activity record with undo data. In Chat the Librarian can also start the compile run now (`compile_now`, decision 464), so a request to write the Encyclopedia goes to the run built for it.
- **Cross-check:** before a Publicist pitch is shown, the Librarian verifies each claim against the cited highlight or source.
- **Context:** Membership settings, the Notes to the Librarian and the learned interest profile are loaded on every run; what the Librarian knows about the owner only on Chat and comment runs that answer the owner's own words.
- **Memory of the owner (milestone 17, decision 325):** facts, dated events and tasks the owner mentions in Chat or a comment are kept in `owner_memories` with the owner's quoted words, by the tools `remember_about_owner` and `complete_task` through `InstructedActions`; like the other moves made on the owner's words, they refuse words that are not in the message or comment being answered, and an outside assistant's. A newer fact supersedes an older one, which is kept as replaced. The current ones, with today's date, are the "about the owner" prompt section (`apps/api/src/memories.ts`), loaded with the two tools as a separate extension only on Chat and comment runs answering the owner (not an outside assistant, whose answer goes back to it), so page-writing runs neither see nor pay for them; every change is in the activity log and undone with one tap, and the owner edits them in Membership (`/memories`).

## Encyclopedia

The Encyclopedia is the compiled layer over the immutable sources, after the "LLM wiki" pattern (decisions 213 to 216). Pages are records in D1 with revisions, typed links to other pages and citations; they are not files.

- **Ingest (deterministic).** The enrichment stage writes an item's source page. Highlights, notes and captures are linked as today. This never waits for an agent.
- **Compile (agentic).** A run in the Librarian's Durable Object, started once activity has settled, not per item. It finds the pages and passages the new material involves through hybrid search and links, reads only those, and rewrites only the pages and sections it touches. It creates, splits, merges and retires pages, answers the owner's comments with a new revision, and posts a card when a change is notable.
- **Upkeep (agentic).** A run that checks what changed plus a rotating slice of the rest for contradictions, stale claims, orphan pages and gaps, and turns gaps into web searches.
- **Recall cards (milestone 17, decision 328).** `apps/api/src/recall.ts` picks the highlights due for a question (spaced by the owner's answers in the `recall` table); the daily insights run lists them and the Librarian words each question with `post_recall`, a tool only that run carries. The card's answer is the highlight itself.
- **Dated claims (milestone 17, decision 327).** Extraction keeps the day a page says it was published (`items.published_on`, from Defuddle's metadata). Each citation carries when what it cites was true: that day, the day the item was saved when it has none, or the day the owner wrote a note (`apps/api/src/encyclopedia/dates.ts`). Compile runs see each source's day and date claims that can change; upkeep is told which pages rest on sources over a year apart.
- **Evidence and citations.** Highlights and notes rank first, then the key points, summaries, transcripts and scene descriptions of finished items, then Reference items, then unread items and anything in the Stacks. Pages hold only what the library holds, in English (decisions 226, 231). Deleting an item removes its citations and queues the pages that cited it for revision (decision 224). Every generated sentence cites a highlight, note, capture or item, and the API refuses a page revision with an uncited sentence.
- **Figures.** A page embeds a capture as a figure with a line `[figure:<highlight id>]` on its own. The line counts as a citation of that capture, and the check refuses it when the highlight is not a capture. The web app shows the image with its description and citation; a video moment links to the item with the player at that second (decisions 280 to 289).
- **Scale.** Nothing reads an index of everything. The work for one new item is bounded and does not grow with the library; a test holds this at 10,000 items (decision 215).
- **As built (milestone 12).** Ingest, compile and upkeep are as above, with these bounds and rules (decisions 256 to 263): source pages are written in code from the item's summary and key points, in the summary's language (English since decision 551); new material is marked in `encyclopedia_pending` and the API Worker's 15-minute cron starts a compile once nothing new has arrived for 10 minutes (the same cron first marks, 200 at a time, ready items that were never marked, such as those saved before milestone 12; decision 310); a compile takes at most 6 pending marks, of which at most 2 are house-style page rewrites (decision 563), and is shown at most 12 pages as outlines; upkeep runs daily on what changed plus a rotating slice, with at most 3 gap searches; a comment starts a run at once. Every revision passes a check in code (citations resolve, quotes are word for word, English, no new sentence about the library or the owner (decision 561), at most 12,000 characters) before it is stored, with its citations, its search entry and an activity record that undoes it. The code is in `apps/api/src/encyclopedia/` and the Librarian's tools in `apps/api/src/agent/encyclopedia.ts`.
- **Compile runs that fail.** Every Librarian and Publicist model call carries an output limit of 8,192 tokens (or the model's own, when lower), so no platform default cuts a reply short. A compile run takes its marks when it starts; when the run does not end done, or its last reply stops at the output limit, it gives them back for the next compile, at most 3 times per mark (decision 420).
- **Cards.** The Bulletin holds cards, one record each, with a kind and an origin (automatic or asked in Chat). Automatic runs post only to the Bulletin; a card made for a Chat request is shown in both (decision 212).
- **As built (milestone 13).** Chat and cards live in the API Worker: `apps/api/src/chat.ts` stores the conversation (`chat_messages`) and `apps/api/src/cards.ts` the board (`cards`), with the Librarian's card tools in `apps/api/src/agent/cards.ts`. `POST /chat` starts a `chat` run (standard priority) in the Librarian's Durable Object; the run writes the answer into its stored message as it is generated (it watches the partial answer in the Pi session's `pi.live` document and writes it at most every 250 ms, without citation marks until the answer is finished), and `GET /chat/:id/stream` relays it as server-sent events, polling one query every 500 ms that carries the text, so it arrives word by word; the web app reveals each update a few words at a time (decisions 268, 324). Answers cite items, highlights and pages, and keep outside-library content apart (decision 270). Cards are posted by the Librarian's tools (`post_card`, `suggest_source`, `suggest_collection`, `propose_acquisition`) and by code (the daily changes card, which the web app does not show since decision 315: its changes are under the Bulletin's Recent changes; resurfacing); background cards need a notability of 0.6 (decision 273), and every card and Acquisition the Librarian makes on its own must name the items, highlights or pages it builds on and mention them, and must not be a primer (`apps/api/src/specific.ts`, decisions 460 to 463). The 15-minute cron fades cards untouched for 7 days, reports housekeeping on the day's changes card and deletes Chat messages older than 7 days (decisions 269, 272, 274).

## Sources

A connector implements three operations: check for new entries, map them to the common entry format, and report a cursor for the next check. The feed connector (RSS, Atom, JSON Feed) is the only one in version one. Connector settings and credentials appear as a section in Membership.

A connector may also import and export a list of subscriptions (`importList`, `exportList`, with the format's name and file types in `listFormat`); the feed connector reads and writes OPML. The API and the web app stay generic: a boundary test in `packages/sources` fails when code elsewhere uses a connector's kind.

**The feed reader (epic #152, decisions 431 to 455).** The feed connector keeps each entry's content as HTML and classes it full, excerpt or none (`packages/sources/src/feed/kind.ts`). A check turns that HTML into canonical blocks with `feedBlocks` from `@library/extractor/server` and stores them in `entry_contents`; feed HTML is neither stored nor sent. `GET /entries/{id}/content` serves the feed's version or the entry's page: the page is fetched in the request on first opening (public hosts at every redirect, 15 seconds, 5 MB), extracted with the site, Defuddle and Readability stages and no model or Browser Rendering, and stored; a failure is kept with its reason for an hour (`apps/api/src/entry-content.ts`). A changed entry is updated in place and its stored page is read again at the next opening. The web reader (`apps/web/src/Periodicals.tsx`, `PeriodicalsArticle.tsx`) is one page for every Periodicals address and draws an entry with the reader package's `ReaderView`, as the item page does.

A Cron Trigger on the API Worker runs every 15 minutes: it queues a check message on the pipeline queue for each source that is due and expires entries older than 30 days. Checks are conditional and back off when a source fails (decisions 147 to 150). The same trigger queues pipeline stages that stalled again: a stage queued or running for 20 minutes without a change, because its consumer died or its message was lost (decision 361). It also starts again a re-embedding run (after the embed model changed) that has not moved for 20 minutes, by sending its next message again (decision 716). An enrichment waiting for its item's transcript is not stalled while the transcript is queued or running, a stage that finished stays finished when an error comes after it, and a delivery that finds extraction done queues the transcript or enrichment nothing queued yet (decision 715).

The trigger's nine steps are, in order: stalled pipeline stages, Periodicals checks and expiry, the Librarian's schedule, the Publicist's, the Encyclopedia's, the Bulletin and Chat housekeeping, the rewrite of summaries an older prompt wrote, twelve a run (decision 552), pushes (decision 528), and the X compliance check, which every six hours sends the kept X post ids to X's batch compliance endpoint and, when X has answered, removes every kept capture holding a post X reports deleted, private, deactivated or suspended, with the copy in each item saved from it (decision 668); on every run, that step also captures again the items the server read that hold an X Article kept in an older layout (decision 672) (`apps/api/src/jobs.ts`). Each run of a step is a row in `job_runs`, and a step that fails no longer stops the ones after it. The admin page lists each step with its last run and has "Run now": the run is queued on the pipeline queue as a `job` message and done by the consumer, at most one per step at a time; it treats what waits for a due time as due (every source not checked in the last 5 minutes and not backing off, every account's Librarian, Publicist and Encyclopedia runs), while the operation ids keep each agent run to once a day, week or hour as on schedule (decision 370).

## Search

Hybrid: keyword search in D1 full-text indexes and meaning-based search in Vectorize, merged and re-ranked. Indexed content: items, highlights and capture descriptions, notes, transcripts, Encyclopedia pages of every kind. Vector entries are namespaced per user. A deleted highlight and its note, and a retired or merged page, lose their vectors at once; an item in Deleted keeps its index entries and vectors (so a restore needs nothing) until it is deleted for good, and keyword search leaves its entries out meanwhile (decision 717).

## Sync

- Every mutation writes a row to a per-user change log with a monotonically increasing cursor. This exists from milestone 2, before any client syncs.
- The web app and extension talk to the API directly in version one.
- Native apps keep a local SQLite copy of metadata. They push a queue of small mutations and pull "everything since my cursor". Conflicts resolve by last write per field.
- Article bodies, snapshots and files download on demand and are cached.
- Enrichment and agent work stay server-side.

## Identity

- Invite-only accounts. The admin invites by e-mail address, and every member has a supply of invitations that the admin sets; no invite is made once members and open invites reach the ceiling on members (`apps/api/src/invites.ts`, `apps/api/src/limits.ts`, decision 808). An invite's link exists only in the message that carries it: the database holds its hash.
- An account has one e-mail address, unique once it is confirmed (one that nobody confirmed reserves nothing), and it is confirmed only when its mailbox showed that it receives mail: by holding the invitation, or by a link the member confirms on the web app's `/confirm-email` page (`apps/api/src/account-email.ts`, decision 807). The address is a contact, never a way in: nobody signs in with it. Changing it needs the web app's own session, and a passkey that checked who was using it less than 10 minutes ago (`sessions.passkey_at`, the same record the admin portal's sign-in reads).
- Mail is sent by the API Worker through the `EMAIL` binding of Cloudflare Email Service, from the address in `MAIL_FROM` (`apps/api/src/mail.ts`, decision 809). There are six messages and no other: an invitation, the link that confirms an address, a notice to the old address when it changes, a notice that an account was closed, and two notices to an address that already has an account, when a member invites it or another account asks to use it. Those two exist so that the member who asked is answered as for any address and learns nothing about who is a member. Sending never throws. When the service does not take a message, the admin's invite is shown once as a link to pass on, a member's invitation is not made, and a change of address is refused, so nothing waits on a message that never left. No address is written to a log or to the audit log.
- A person without an invitation asks for one on the landing page (`apps/api/src/invite-requests.ts`, decision 810). The page stays static and runs no script: its form is posted by the browser to the API's `POST /invite-requests`, the one route outside both the session routes and the JSON contract's shape, which answers with a 303 to one of three pages of the landing site. The route takes the form only from the landing page of its own environment (`SITE_ORIGIN`, checked against `Origin`), reads no session and sets no cookie, and the landing page's content security policy names the two API hosts in `form-action`. A request is a row with an address, a line and a time; the admin approves it in the portal, which makes and e-mails an invite in the batch that removes the request, or declines it. The answer to the form never depends on the address.
- What a caller may ask in a minute is counted by Workers Rate Limiting bindings on the API Worker (`ratelimits` in `apps/api/wrangler.jsonc`, `apps/api/src/rate-limits.ts`, decision 811): sign-in and registration by the caller's address (`CF-Connecting-IP`, which Cloudflare sets and a caller cannot), the request form by address, saving by member through every door a save has, the connector included. A caller past a limit gets 429 with `Retry-After: 60`; the web app's outbox sends a refused save again. The binding counts per Cloudflare location and approximately, and keeps nothing the app can read. The MCP Worker has its own limit on client registration (decision 707).
- Passkeys on the web from milestone 2. Sign in with Apple arrives with the native apps.
- A session is checked in D1, and an API Worker instance then trusts it for 30 seconds from its own memory, keyed by the token's hash; admin rights are always read from the database (decision 412).
- The web app's session is an HttpOnly cookie on the API's host. The Chrome extension has no host permission, not even for the API, so the browser sends it no cookie: it holds a session of its own (`sessions.client = 'extension'`, 180 days) and sends it as a bearer token, and the API answers its `chrome-extension://` origin with CORS headers. It gets that session by connecting once: its own page opens the API's `GET /extension-sign-in`, which (after the web app's sign-in when needed) shows a page that posts a one-time code to the tab that opened it, with the extension's origin as the only target; the extension exchanges the code at `POST /extension/sessions`, once, within two minutes, and only from that extension. A session works only the way its client sends it (decision 507; `apps/api/src/extension-sign-in.ts`).
- The same identity service is the OAuth authorisation server for MCP clients.
- The admin signs in to the admin portal with the same account and passkey, through a hand-off like the bench's, and the portal asks for more: a passkey check of the person (fingerprint, face or PIN) less than five minutes old (`sessions.passkey_at`) and a session of its own (decision 762, [Admin portal](admin-portal.md)).
- An account is open, paused or leaving (`apps/api/src/members.ts`, decision 801). Each door reads that state with the session or token it is shown, and a closed account's sessions and tokens are refused and kept, so resuming restores every device as it was; the 30-second session cache bounds how fast a pause takes hold. Sign-in answers a closed account with the reason, and with 409 for an account its member deleted and can still keep (`?keep=account` takes the deletion back). Work in the background asks before it starts, and the cron step `removals` deletes an account once its 30 days have passed ([Accounts](accounts.md), decisions 802 to 805).
- Every table carries the owning user; every query is scoped to it.

## Admin portal

The admin's own site, `admin.inkandwit.app`, is the Worker `apps/admin` (decision 762). It is apart from the web app on purpose: the app shows pages from the open web and runs an agent that reads them, and nothing that goes wrong there should be able to change a model, an invite or an account. The portal has no database, bucket or secret. Like the MCP Worker and the bench it crosses into the API Worker only through a Service Binding, to the `AdminService` entrypoint (`apps/api/src/admin-service.ts`; contract `AdminApi` in `packages/schema/src/portal.ts`). The API keeps the portal's sessions, and every call names its session and is checked against the admin role again.

Its pages run no script, a form is taken only from the portal's own origin, and a request from elsewhere is taken only as a person's navigation. Every change is written to an audit log that only grows, whichever door it came through. No answer to the portal carries anything from a library (decision 763). [Admin portal](admin-portal.md) has the sign-in, the guards and the log in full.

Until the owner has signed in to the portal on production, the web app's admin page and the API's `/admin` routes exist beside it and call the same functions (decision 778).

## MCP

A remote MCP server on Workers, authorised with OAuth. Tools: search, read item, read highlights, save, tag, highlight, annotate, add to Collection, and from milestones 12 and 13 read a page, list pages, read the Encyclopedia index, ask the Librarian, read Bulletin cards, accept an Acquisition, read Periodicals, subscribe to a feed, save an entry and comment on a page (decision 221). Read and add only: no tool archives, marks done, unsubscribes, dismisses or deletes. Follow the current MCP specification at build time. Milestone 12 added `read_page`, `list_pages`, `read_encyclopedia_index`, `list_acquisitions`, `list_sources`, `list_entries`, `comment_on_page`, `accept_acquisition`, `subscribe` and `save_entry` (decision 264); milestone 13 added `ask_librarian` and `list_cards` (decision 278); `ask_librarian` needs the write scope (decision 707).

Built in milestone 10 against MCP 2026-07-28 (decisions 171 to 173) and moved to its own Worker (decisions 177, 183 to 185). The MCP Worker answers at `/mcp` on `mcp.inkandwit.app` and is the OAuth issuer for that origin (discovery, `/authorize`, `/oauth/token`, `/oauth/register`). It holds OAuth clients, grants and tokens and no library data: it reads and adds through a Service Binding to the API Worker's `AssistantService` entrypoint, the internal API, which scopes every call to the token's user and logs every change. Who the owner is stays the identity service's answer: `/authorize` hands the browser to the API's `/assistant-sign-in`, which returns a one-time ticket for that request. A token belongs to one user and one client; every change it makes is in the activity log with that client as its origin. A token of a paused account is refused and kept, so it works again after a resume. When the API answers that the account no longer exists (`userGone`), the MCP Worker revokes every grant of that user; a grant nobody uses expires after 30 days by itself (decision 805).

## WebMCP

Where the browser exposes WebMCP (`document.modelContext`, a W3C community group draft in a Chrome origin trial), the web app registers tools for the browser's own agent: one feature-detected module that has no effect elsewhere. Tools act on what the owner has on screen, call the generated API client with the owner's session, follow the MCP server's read-and-add rule, and are logged with WebMCP as their origin (decision 222).

As built in milestone 17 (decision 323): `apps/web/src/webmcp.ts` registers nine tools from `main.tsx` (search the library, save a link, read the open item, highlight it, add a note to it, read the open Encyclopedia page, comment on it, ask the Librarian, read the Bulletin), with `readOnlyHint` and `untrustedContentHint` on the reading tools. Reads use the app's own routes; changes use the API's `/webmcp/*` routes (`apps/api/src/webmcp.ts`), which go through `AssistantActions` with the origin `{ via: "webmcp" }`, so they only add and are logged with undo steps, and a question to the Librarian is shown in Chat under "The browser's agent" as a question only. The origin-trial token is the GitHub environment variable `WEBMCP_TRIAL_TOKEN`, built in as `VITE_WEBMCP_TRIAL_TOKEN` and added to the page as a meta tag. `apps/web/test/webmcp.test.ts` checks the tools in Chromium with WebMCP turned on and that nothing is registered without it.

## Native apps

In the backlog, without a milestone: nothing starts before the web app has been through every milestone of the roadmap, up to scaling (decision 235).

SwiftUI, one codebase for iOS and macOS. Navigation, lists, gestures, menus, selection and settings are native. The article body renders in a web view using `packages/reader`. Acceptance: the owner cannot tell where the web view starts; if that fails on a device, the body gets a native renderer.

The share extension captures the page content from Safari where the system allows; for apps that pass only a URL, an in-app browser view with persistent logins captures the rendered page.
