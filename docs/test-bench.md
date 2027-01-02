# Model test bench

The model test bench lets the owner have any model try any AI task the app performs, on material from the test corpus, and compare quality, cost and speed side by side (epic [#77](https://github.com/davidmat/inkandwit/issues/77), decision 244). It is built in `apps/bench` (decisions 330 to 343) and replaces the "Evaluate models" workflow.

The screens are drawn on the "Model test bench design" canvas: https://claude.ai/artifact/S2ysDmpPLqSGrgiJ99QVNf (decision 330).

## What the owner can do

- **Start a run.** Pick workloads, then the models to try on each: from `apps/api/config/models.json`, or any model name the gateway knows, typed in with its price per million tokens in and out (the form does not start a run with an unpriced model). A model whose maker lets a caller say how hard it thinks can be picked at each level, and an embedding model with and without the words that tell it a text is a search. `relate` can also be tried through the app's cascade. The model each workload uses now is always included, so every run has a baseline. Set the run's budget; the page shows an estimate from list prices first.
- **Watch it.** A run works in the background and survives closing the page. Its page shows cases done, money spent against the run's budget, and per workload and model the score so far, cost, typical (median) time and failures. Stop ends it after the case in hand.
- **Compare.** Per workload: each model's score, what the checks alone say, its cost per case and for the run, its median time per call and its failures, and one sentence that sets it against the model in use: better or worse, on how many cases, or tied ([Comparing](#comparing)). Below, every case with each model's score, worst first. Two runs that asked the same cases the same way can be set beside each other too ("Compare" on a workload's history).
- **Look at one case.** What the models were given, what a good answer has, and each model's output side by side with its score, the judge's reason, tokens, cost and time.
- **Make a model the default.** From a comparison row. `BenchService.makeDefault` calls the same save the admin portal uses (decision 179): it writes the `ai_settings` row and, when the `embed` model changes, starts the re-embedding of every library as the portal does. Every change of a workload's model, from the admin portal or the bench, goes to the API table `ai_settings_changes` (decision 338); a bench change is recorded there with the run, its score, its case count and the dataset version as the source. It is offered only for a model that finished every case of the dataset in a run where the model in use finished them too, and that asked what the app asks today ([What was asked](#what-was-asked)). A page comes first that shows every field that would be stored, next to what is stored now: the level of thinking it was tried at, the fallback in use (kept unless the owner drops it there) and, for `embed`, the least similarity its own results suggest. The comparison in words is stored with the change. The model is then tried with one small call, like a model set in the portal (decision 1804).
- **See history.** Per workload: its dataset, and every model's score over the runs that used it, one line per model, compared only within the same dataset version. A score made with an older prompt or an older dataset says so.

## Where it runs

Its own Worker, `apps/bench` (`library-bench`), with its own small web front end, on `bench.inkandwit.app` (staging `bench.stage.inkandwit.app`), deployed by the Deploy workflow after the API (decision 331).

| Binding | What it is |
|---|---|
| `AI` | Workers AI, called through AI Gateway `library` like the API Worker, with metadata `{ bench: <run id> }` so bench calls can be told apart where the gateway keeps a line of one. Its logs are off (decision 973): a call leaves at most its figures there and none of its text. A run's searches, transcriptions and video passes are made on this binding and not through the app's integrations gateway, so the switches on the portal's Integrations page do not stop a run: a provider that fails can be switched off for the app and still be compared with another here (decision 844) |
| `DB` | Its own D1 database, `library-bench-<env>`: runs, results, sessions, monthly spend. The app's database holds none of it |
| `MEDIA` | Its own R2 bucket, `library-bench-<env>-media`: audio read aloud for `transcribe` and images for `describe`, made once and kept, so a dataset version never changes under a run |
| `ASSETS` | Static assets: the site's stylesheet and the datasets, built from the repository at deploy |
| `RUNS` | The `BenchRun` Workflow (below) |
| `LIBRARY` | Service Binding to the API Worker's `BenchService` entrypoint |
| `BENCH` | A variable: the judge's model and price, the voices that read text aloud, and the budgets (below) |

The bench calls models with the `Models` class from `packages/ai`, the same code the app uses, so a request is shaped exactly as production shapes it. It gets the app's workload configuration (`WORKLOADS` with the admin's settings over it, the gateway provider pins and the euro rate) from `BenchService`, and replaces only the model under test. No model identifier is in the bench's code: candidates come from `models.json` or the owner's typing, the judge and voices from the `BENCH` variable (decision 29).

## Who can open it

The admin only (decision 182). The bench has no accounts of its own. Sign-in is handed off from the app, like the MCP Worker's (decision 183), with the protections OAuth would give it (decision 332):

1. The bench makes a random `state`, keeps it in a short-lived HttpOnly cookie on the bench host, and sends the browser to the API's `/bench-sign-in?state=<state>`.
2. The API checks the web app's own session (signed out: the app's sign-in, then back), `users.admin`, and that the passkey checked the admin in the last five minutes (if not: the app's `/confirm`, then back), as for the admin portal (decision 1494), makes a one-time ticket bound to that `state` (only their SHA-256 are stored, 2 minutes), and redirects to the bench's `/auth` with the ticket and the state. The bench's address is the API's `BENCH_ORIGIN` variable, one per environment, never taken from the request, so the ticket cannot be sent anywhere else.
3. The bench's `/auth` checks that the state matches its cookie, so a ticket made for someone else's browser is refused, and redeems the ticket with `BenchService.signIn(ticket, state)`, which marks it used.
4. The bench keeps its own session: an HttpOnly, Secure, SameSite=Lax cookie on the bench host, its SHA-256 in the bench's D1, 12 hours.

Every request checks with `BenchService.isAdmin` at most once a minute, so removing the admin flag closes the bench within a minute. So does removing one of the admin's passkeys: the session names the ticket it began with (`opening`), and the API forgets that ticket's row (decision 1494). State-changing requests must come from the bench's own origin.

`BenchService` is a named `WorkerEntrypoint` of the API Worker, reachable only through the Service Binding. Its methods: `signIn`, `isAdmin`, `configuration` (the workload configuration in use and the model catalogue) and `makeDefault`.

## Runs

A run is a set of workloads, a set of models per workload, a budget and the dataset version of each workload. Starting one writes the run to D1 and creates a `BenchRun` Workflow instance with the run's id (decision 333). Every case of every model is one step; the Workflow allows 25,000 steps an instance (`limits.steps` in the bench's Wrangler configuration), and the New run form refuses a run of more than 20,000 cases, so a run never reaches the limit.

The Workflow takes the cases of a workload in rotation (see below), four steps at a time, each case and model in its own `step.do`: call the model, score the reply, write the result row. A step is retried by the Workflow if the Worker dies, and its result is kept, so a reload or a deploy loses nothing. An answer that cannot be used is a result too (score 0, the error kept): the comparison counts failures. A provider that is away is not the model's answer: after the retries every call of the app gets (decision 1802), the case is unavailable for that model and left out of its mean (decision 1806). `embed` embeds the documents once in a step of its own, then ranks each query as a case.

Before each case the step reserves the case's highest possible cost (its input's tokens and the reply's token limit at the model's price, and the judge's call when it has one) against both the run's budget and the month's. A hold is a row in a `reservations` table, written by one `INSERT … SELECT … WHERE` statement whose condition adds up the run's spend and holds and the month's spend and holds, so the check and the hold are one atomic statement and there is no half to release. A hold's id is its run, workload, model and case, so a step retried after the Worker died finds its own hold and uses it instead of holding again; a case that does not fit is not started. After the case one D1 batch (a transaction) deletes the hold, writes the result and adds the real cost to the run's and the month's spend. Holds a run still has when it ends are deleted with it. So parallel cases and runs started together cannot spend past either budget, except where a provider reports more tokens than the limit allowed. Every model in a run has a price, because a typed-in model needs one before the run starts, so every case can be reserved. Cases go in rotation: each case is run on every model of its workload before the next case starts, so a run stopped early has every model on nearly the same cases. A run that cannot reserve a case stops and is marked "Stopped at its budget"; every result so far is kept, and the comparison shows how many cases each model finished. Stop from the page marks the run stopping, and no further case is started.

Each case's step catches a failed model call and records it as a failed or an unavailable result, so it does not throw. The step is retried (up to twice) only when the Worker itself fails before the result is written, and it first looks for a result already written for that case, so a retry never calls the model twice for a written result.

## Datasets

A dataset is a workload's list of cases. `apps/bench/scripts/datasets.ts` builds every dataset from the repository at deploy and writes them as static assets, one JSON file per workload with its version (a hash of its content). A test fails when a workload in `WORKLOADS` (`packages/ai/src/workloads.ts`) has no dataset or fewer than 20 cases, so a workload added later needs its dataset first (decision 334).

The build reads only the repository, so it runs offline and spends nothing. Material from outside (images, the two recordings, the talks) is fetched by the bench Worker during a run, the first time a case needs it, and a case whose material cannot be had is unavailable, not failed. Each environment fetches an image or recording once and keeps the bytes in its `MEDIA` for good, so every run in that environment scores the same input; staging and production keep separate histories, which are never compared. Talks are the exception: the video model fetches them itself, so a talk taken down makes its case fail for every model alike. The `watch` phrases and the recordings' phrases are taken from published transcripts and were checked in the first staging run (see Recorded runs): a phrase that no model hears is reviewed and corrected in `apps/bench/data/`.

| Workload | Cases | Drawn from |
|---|---|---|
| `summarise` | 28 cases: the 15 of the old set, 9 corpus pages across languages and categories, two texts too long to send whole (decision 1841), one page beside things of the owner's that have nothing to do with it, and one beside a passage about the same thing (decision 1843) | `corpus/<page>/expected.md` as the item's text; language from the page |
| `repair` | 24 corpus pages that fit one reply | The page's HTML as the repair stage sends it; anchors from `expected.md` (issue #78) |
| `relate` | 28 passage pairs, among them pairs on one subject that should not be linked | `apps/bench/data/sets/relate.json` |
| `decide` | 31 cases, each the questions the app asks about one item or one pair of passages; in six, whether a new Topic is there already under another name (decision 1845) | `apps/bench/data/sets/decide.json` |
| `embed` | 67 queries over 47 passages: ten of the queries nothing there answers, and six of the passages are a title alone (#988) | `apps/bench/data/sets/embed.json` |
| `watch` | 20 public talks on YouTube | A list of addresses with phrases each talk says, and for 8 of them the talk's length |
| `transcribe` | 20 corpus paragraphs read aloud, and the 2 public-domain recordings of the old set | Paragraphs of `expected.md`, read by the `BENCH` voices the first time a run needs them and kept in `MEDIA`, paid from that run's budget (the hold includes it); a model is given at most the first 1 MB of a recording, so that all hear the same (decision 1990); the recordings have no reference text and are scored on phrases they say, like `watch` |
| `describe` | 20 figures with captions from corpus pages | The image's address in the page, its caption and alt text; the image is fetched by the bench Worker the first time a run needs it (with a User-Agent of its own, which Wikimedia requires) and kept in `MEDIA` |
| `websearch` | 10 searches for a known page and 10 questions about a subject | A corpus page's title, with its address as the expected result; and questions with the sites that answer them well (`apps/bench/data/websearch.json`) |
| `recipe` | 38 listing pages of sites that also have a feed, and 12 of other kinds written by hand, 4 of them with no list | `listing-corpus/<site>/`: the page's outline as the app sends it, the page to run the recipe on, and the feed's entries that the page links to; for a page written by hand, all it lists ([Generated feeds](generated-feeds.md#the-listing-corpus)) |
| `agent` | 20 questions over a shelf of 12 short items | Hand-written questions with the items to cite and phrases the answer needs (`apps/bench/data/agent.json`) |

The old sets of `packages/ai/eval/` that the bench still draws on are in `apps/bench/data/sets/`.

## Scoring

Every case scores from 0 to 1. Where the answer can be checked, it is checked; where quality is a matter of judgement, an LLM judge scores against a fixed rubric (decision 335).

| Workload | Score |
|---|---|
| `decide` | Share of questions answered right. The run also shows, for each kind of question, how often the model was sure enough for the app to take its answer, and how often it was right then |
| `embed` | Reciprocal rank of the first relevant passage, and for a query nothing answers whether every passage stays under the floor a search has (`queryMinSimilarity` for a model told that a text is a search, else `minSimilarity`); the run also suggests the similarity cut-off: the one that keeps the right passages of 95% of the queries |
| `relate` | Classification right (a half), evidence quotes found in the passages (three eighths), one sentence that calls neither text by a letter (an eighth); a pair may have more than one right answer, and one that should not be linked is right or wrong. Through the cascade, the link the app would make: right 1, a link of the wrong kind between related passages 0.5, else 0 |
| `repair` | Share of anchor lines found: every heading, the first paragraph and the first line of every code block |
| `watch` | Share of the talk's phrases in the transcript, times how far into the talk the transcript goes where its length is known. A reply that broke off counts half where it is not |
| `transcribe` | Paragraphs read aloud: 1 minus the word error rate against the text (at least 0). The two recordings: share of their phrases in the transcript |
| `websearch` | A known page: 1 when it is among the results, 0.5 when a page of its site is, else 0. A subject: 1 when two of its good sites are among the results, 0.5 for one |
| `summarise` | Half checks (valid reply, the item's language recorded, written in English, 3 to 5 key points, within the word limits, no word on who the reader is, and a tie to something of theirs only where it is about the same thing), half judge (faithful, covers the main points, says what reading it gives, concise; decisions 554 and 1843) |
| `describe` | Half the caption's key words found, half judge (accurate, specific, nothing invented) |
| `recipe` | The feed's entries the recipe finds on the page (0.5), their titles right (0.3), nothing else found among them (0.2). Whether dates are right is reported and not scored. On a page written by hand everything else found counts against it, below the last entry too, and where the page shows dates these weigh 0.1 (found 0.45, titles 0.25). A page with no list scores 1 for the answer that says so and 0 for a list (decision 1629) |
| `agent` | Citations right (0.4), required phrases (0.3), judge (0.3: answers the question, only from the shelf). Without a verdict, the first two alone |

The `agent` score is of questions without tools: the whole shelf is in the prompt and the model answers once. The Librarian's real work, a run that searches, reads and writes pages with its tools, is not measured here yet ([#1056](https://github.com/davidmat/inkandwit/issues/1056)). So the portal calls these scores "questions without tools", and they are no reason by themselves to change the Librarian's model. The judge is Gemini 3.8 Flash since January 2 2027 (decision 1991), so scores of judged workloads made before it are compared only with runs of the judge they had.

The judge is one model, pinned in the `BENCH` variable with its price, and its prompt is fixed in code with the rubric for each workload: it answers in JSON, a mark from 0 to 4 per criterion and one sentence of reason. Scores from different judges are not comparable, so for the judged workloads the dataset version is a hash of the cases, the rubric and the judge's version in code, and a run also records the judge's model; history and "make default" compare a judged workload only within the same dataset version and judge model. Judge calls are part of the run's cost but not of the model's. A verdict that cannot be read is asked for once more.

**A judge is tried before it is believed (decision 1807).** `apps/bench/data/judge.json` holds six pairs of answers for each judged workload: a fair answer, and the same answer with one fault planted in it, such as an invented figure. Before a judged run's cases, the judge marks both answers of each pair; it has to mark the faulty one lower. What it caught is kept in `judge_checks` and asked again only when the judge, a rubric or the pairs change. A judge that misses more than a third is not relied on, and neither is one that left an answer of the run without a verdict. The models are then compared on the checks alone, and the page says why. The judge's column is still shown, over the cases it marked for every model.

## Comparing

Two models are compared case by case on the cases both answered (decision 1808). The page gives the mean difference with an interval that would hold it 19 times in 20, drawn from the results by resampling them, and calls the two **tied** when that interval holds zero, when the difference is under 0.01 or when they share fewer than five cases. Only a model that is clear of every other in the run is marked the best. Of two that are tied, the cheaper or the faster is the better choice, so the sentence names the difference in price.

Time is the median of the calls that were answered, since one slow call moves a mean.

Each case is asked once. Asking it several times would show how much one model differs from itself, at as many times the cost, and is not built.

## What was asked

A score says something about the app only when the bench asked what the app asks. Each dataset therefore carries a fingerprint of its workload's request: one fixed sample goes through the workload's scorer with a stand-in model, and the prompts, the lengths and the format it sends are hashed (`apps/bench/src/asked.ts`, decision 1808). The fingerprints of today are in `packages/ai/src/prompts.json`. A test fails when a prompt or a limit changed and the file did not; `PROMPTS=write npx vitest run --config vitest.node.config.ts asked`, in `apps/bench`, writes it again.

A run keeps the fingerprint it was made with. Once the app asks something else, its scores are marked "older prompt" and offer no "Make default", and the same scores in the portal say "measured on an older prompt".

## Scores in the portal

The scores the portal ranks models by are in `apps/api/config/models.json`. Each names its run, its date, its cases and failures, and the fingerprint it was asked with (decision 1809). The report of a "Bench run" ends with these lines ready to be copied. The portal puts models whose scores are within 0.03 of each other in the order of their price, because a run repeated has moved a score by as much.

A test holds each model's price in that file to the one the harness's own list gives.

A case that every model in a run fails is marked "check the case": the dataset may be wrong rather than the models.

## Cost and speed

Each result keeps the tokens in and out as the provider reported them (or estimated, as the app estimates), the cost in euros from the model's price (`models.json`, or the price typed with a model name, which is required), and the time of the model call alone. The run's spend is the sum of its results and judge calls.

## Budget

The bench has its own budget, separate from the app's fair use (a member's allowance and the ceiling for everyone, decision 840): 25 EUR a month and a default of 5 EUR a run, both in the `BENCH` variable. Its calls are metered in the bench's own D1, not in the app's ledger, so a bench run never makes the app refuse a call. The gateway meters every call too (decision 336), and keeps no log of its text (decision 973).

## Storage

The bench's D1 holds `runs` (workloads, models, budget, dataset versions, state, spend), `results` (one row per case and model: output, score, score parts, judge reason, tokens, cost, time, error), `sessions` and `spend` (per month). Outputs are kept up to 64,000 characters each. `reservations` holds the money held for cases in flight, `judge_checks` what each judge caught of its planted faults. The API's database keeps the sign-in tickets (`bench_sign_ins`) and the log of model changes (`ai_settings_changes`).

## Tests

The bench's tests run offline like the rest of the repository: model replies are replayed from recordings, and the judge is a recorded reply too. They cover every scorer, the dataset rule above, the arithmetic of a comparison, the judge's check and the fingerprints (`apps/bench/test/node`, plain Vitest), and in the Workers runtime (`apps/bench/test/bench.test.ts`) the sign-in hand-off and sessions, a run driven step by step as the Workflow drives it (rotation, the budget stop, the month's budget, Stop, a retried step, failed calls, a changed dataset, a run started from Actions), the New run form and "make default". The API's side is in `apps/api/test/bench-service.test.ts`.

## Recorded runs

The first runs on staging, on Dec 9 2026, started from the "Bench run" workflow with the judge on. Staging's summarise model is Claude Sonnet 5.5 (set on its admin page), so that is the baseline there. Scores are the mean over the dataset's cases, and a failed case scores 0. Cost is the model's own calls per case; the judge and voices are the bench's cost and are not in this column.

Run `3ece86c5` (summarise and watch, 132 cases, €5.53 of a €10 budget):

| Workload | Model | Score | Failed | Cost a case | Time a case |
| --- | --- | --- | --- | --- | --- |
| summarise | anthropic/claude-sonnet-5.5 (in use) | 0.953 | 0 of 24 | €0.0127 | 5.4 s |
| summarise | @cf/mistralai/mistral-small-3.1-24b-instruct | 0.887 | 1 of 24 | €0.0009 | 6.0 s |
| watch | google/gemini-3-flash (in use) | 0.750 | 4 of 20 | €0.052 | 112 s |
| watch | google/gemini-3.7-flash (typed in) | 0.825 | 3 of 20 | €0.080 | 80 s |
| watch | google/gemini-3.1-flash-lite (typed in) | 0.050 | 19 of 20 | €0.053 | 76 s |

Run `98b4745e` (summarise, 72 cases, €1.31 of €3), adding a third summarise model:

| Workload | Model | Score | Failed | Cost a case | Time a case |
| --- | --- | --- | --- | --- | --- |
| summarise | anthropic/claude-sonnet-5.5 (in use) | 0.963 | 0 of 24 | €0.0126 | 5.4 s |
| summarise | anthropic/claude-haiku-5.5 | 0.886 | 2 of 24 | €0.0006 | 3.8 s |
| summarise | @cf/mistralai/mistral-small-3.1-24b-instruct | 0.858 | 1 of 24 | €0.0009 | 6.2 s |

Run `ed58e8d9` (agent, repair and describe, 196 cases, €2.78 of €8), for the model choices of decisions 400 and 401. Staging's repair model was Inkling 2 Small (set on its admin page), so it ran as the baseline:

| Workload | Model | Score | Failed | Cost a case | Time a case |
| --- | --- | --- | --- | --- | --- |
| agent | anthropic/claude-sonnet-5.5 | 0.945 | 0 of 20 | €0.0042 | 1.9 s |
| agent | anthropic/claude-haiku-5.5 | 0.944 | 0 of 20 | €0.0002 | 1.6 s |
| agent | @cf/mistralai/mistral-small-3.1-24b-instruct | 0.863 | 0 of 20 | €0.0003 | 1.5 s |
| repair | anthropic/claude-sonnet-5.5 | 0.981 | 0 of 24 | €0.0678 | 12.2 s |
| repair | anthropic/claude-haiku-5.5 | 0.954 | 0 of 24 | €0.0035 | 8.6 s |
| repair | @cf/mistralai/mistral-small-3.1-24b-instruct | 0.931 | 0 of 24 | €0.0071 | 55.1 s |
| repair | @cf/thinkingmachines/inkling-2-small (in use) | 0.855 | 1 of 24 | €0.0087 | 12.6 s |

`describe` measured nothing: 16 of its 20 figures could not be fetched by the bench Worker and count as unavailable, and both Claude models scored 0.25 on the other four. A first attempt at this run never started, because its request left out `typed`; the plan step now takes a request without it.

Run `61e407a3` (recipe, 152 cases, €0.62 of €3, not judged), the first of `recipe`, with replies limited to 500 tokens. Every failure of the two Claude models is a reply that ended at that limit, so the run measured the limit more than the models, and since then a model has 4,000 tokens to think in on top of a reply (decisions 1017 and 1018):

| Workload | Model | Score | Failed | Cost a case | Time a case |
| --- | --- | --- | --- | --- | --- |
| recipe | anthropic/claude-sonnet-5.5 | 0.915 | 1 of 38 | €0.0133 | 1.6 s |
| recipe | @cf/mistralai/mistral-small-3.1-24b-instruct | 0.749 | 2 of 38 | €0.0015 | 1.8 s |
| recipe | anthropic/claude-haiku-5.5 (in use) | 0.697 | 11 of 38 | €0.0007 | 2.5 s |

Run `589ca80e` (recipe and repair, 224 cases, €2.78 of €5, not judged), after every model got its room to think (decision 1018). It confirms Claude Haiku 5.5 as the default of `recipe` (decision 1019). Staging's repair model was still Inkling 2 Small, so it ran as the baseline:

| Workload | Model | Score | Failed | Cost a case | Time a case |
| --- | --- | --- | --- | --- | --- |
| recipe | anthropic/claude-sonnet-5.5 | 0.933 | 0 of 38 | €0.0134 | 2.2 s |
| recipe | anthropic/claude-haiku-5.5 (in use) | 0.919 | 0 of 38 | €0.0008 | 2.4 s |
| recipe | @cf/mistralai/mistral-small-3.1-24b-instruct | 0.789 | 1 of 38 | €0.0015 | 1.7 s |
| repair | anthropic/claude-haiku-5.5 | 0.998 | 0 of 24 | €0.0039 | 9.9 s |
| repair | anthropic/claude-sonnet-5.5 | 0.987 | 0 of 24 | €0.0752 | 14.7 s |
| repair | @cf/thinkingmachines/inkling-2-small (in use) | 0.981 | 0 of 24 | €0.0106 | 11.0 s |

Haiku ran twice on `recipe`, once as the model in use and once as a pick (0.930 the second time), because the bench took the setting with a fallback and the one without for two candidates. It no longer does: a candidate is always tried without its fallback. Mistral was not run on `repair` here, so its score on the admin page is still the one of run `ed58e8d9`.

Run `2bcd18c8` (recipe, 50 cases, €0.03 of €1, not judged), the first with the 12 pages written by hand ([#1177](https://github.com/davidmat/inkandwit/issues/1177)):

| Workload | Model | Score | Failed | Cost a case | Time a case |
| --- | --- | --- | --- | --- | --- |
| recipe | anthropic/claude-haiku-5.5 (in use) | 0.952 | 0 of 50 | €0.0006 | 2.1 s |

It was right on 11 of the 12, in every language among them, and said "no list" on three of the four pages that have none. On the fourth, `sections-it`, it took the site's sections for a list of pieces. It missed the dates of the Danish reports, which are reported and not scored.

What they showed:

- The judge varies a little between runs: Sonnet 5.5 scored 0.953 and 0.967 in the first run (a bug ran it twice there, fixed since) and 0.963 in the second, and Mistral 0.887 and 0.858. Read differences under about 0.03 as noise.
- On watch, most failures are replies that are not valid JSON on long talks, the same failure production has (issue [#114](https://github.com/davidmat/inkandwit/issues/114)). Gemini 3.1 Flash-Lite fails almost every case that way. The 77-minute lecture failed on both other models with "upstream provider unavailable" after about ten minutes.
- One `watch` case listed phrases no model heard ("Sweden", "bubbles"); the talk says "Swedish" and "bubble", and the dataset now uses those. The watch scores above were measured before that correction, on the older dataset version. Both transcripts of that talk contain the corrected phrases, so on the current dataset Gemini 3 Flash would score 0.775 and Gemini 3.7 Flash 0.850. Flash-Lite failed that case and stays at 0.050.

### Models and levels of thinking (02/01/2027)

Run `cd92abec` on staging (1,321 cases, €5.18 of €15, judged by `google/gemini-3.7-flash`, which caught 6 of 6 planted faults for each of the three workloads it marks). It compares Claude Sonnet 5.5, Claude Sonnet 5.6 and Claude Haiku 5.5 at several levels, and an embedding model told that a text is a search. Time is the median of a case. A model without a level ran at its own, which is high for Sonnet 5.5.

| Workload | Model | Score | Failed | Cost a case | Time a case |
| --- | --- | --- | --- | --- | --- |
| summarise | anthropic/claude-sonnet-5.5 (in use) | 0.967 | 0 of 28 | €0.0161 | 4.2 s |
| summarise | anthropic/claude-sonnet-5.5 (low) | 0.961 | 0 of 28 | €0.0160 | 4.0 s |
| summarise | anthropic/claude-sonnet-5.5 (medium) | 0.956 | 0 of 28 | €0.0159 | 4.0 s |
| summarise | anthropic/claude-sonnet-5.6 (low) | 0.973 | 0 of 28 | €0.0156 | 4.1 s |
| summarise | anthropic/claude-sonnet-5.6 (medium) | 0.965 | 0 of 28 | €0.0161 | 4.3 s |
| summarise | anthropic/claude-haiku-5.5 (medium) | 0.930 | 0 of 28 | €0.0009 | 2.7 s |
| summarise | anthropic/claude-haiku-5.5 (high) | 0.943 | 0 of 28 | €0.0011 | 6.2 s |
| relate, through the cascade | anthropic/claude-sonnet-5.5 (in use) | 0.964 | 0 of 28 | €0.0039 | 3.4 s |
| relate, through the cascade | anthropic/claude-sonnet-5.5 (low) | 0.964 | 0 of 28 | €0.0038 | 3.1 s |
| relate, through the cascade | anthropic/claude-sonnet-5.5 (medium) | 0.964 | 0 of 28 | €0.0041 | 3.2 s |
| relate, through the cascade | anthropic/claude-sonnet-5.6 (low) | 0.982 | 0 of 28 | €0.0035 | 2.7 s |
| relate, through the cascade | anthropic/claude-sonnet-5.6 (medium) | 0.982 | 0 of 28 | €0.0037 | 2.8 s |
| relate, through the cascade | anthropic/claude-haiku-5.5 (medium) | 0.964 | 0 of 28 | €0.0004 | 2.7 s |
| relate, through the cascade | anthropic/claude-haiku-5.5 (high) | 0.929 | 0 of 28 | €0.0004 | 2.9 s |
| relate, alone | anthropic/claude-sonnet-5.5 (in use) | 0.946 | 1 of 28 | €0.0035 | 2.3 s |
| relate, alone | anthropic/claude-sonnet-5.5 (low) | 0.946 | 0 of 28 | €0.0034 | 2.5 s |
| relate, alone | anthropic/claude-sonnet-5.5 (medium) | 0.982 | 0 of 28 | €0.0035 | 2.3 s |
| relate, alone | anthropic/claude-sonnet-5.6 (low) | 0.982 | 0 of 28 | €0.0037 | 2.5 s |
| relate, alone | anthropic/claude-sonnet-5.6 (medium) | 0.982 | 0 of 28 | €0.0040 | 2.7 s |
| relate, alone | anthropic/claude-haiku-5.5 (medium) | 0.929 | 0 of 28 | €0.0003 | 2.6 s |
| relate, alone | anthropic/claude-haiku-5.5 (high) | 0.929 | 0 of 28 | €0.0003 | 2.9 s |
| agent | anthropic/claude-sonnet-5.5 (in use) | 0.945 | 0 of 20 | €0.0041 | 2.1 s |
| agent | anthropic/claude-sonnet-5.5 (low) | 0.934 | 0 of 20 | €0.0041 | 2.0 s |
| agent | anthropic/claude-sonnet-5.5 (medium) | 0.944 | 0 of 20 | €0.0040 | 2.0 s |
| agent | anthropic/claude-sonnet-5.6 (low) | 0.930 | 0 of 20 | €0.0037 | 1.5 s |
| agent | anthropic/claude-sonnet-5.6 (medium) | 0.934 | 0 of 20 | €0.0038 | 1.5 s |
| agent | anthropic/claude-haiku-5.5 (low) | 0.941 | 0 of 20 | €0.0002 | 0.9 s |
| agent | anthropic/claude-haiku-5.5 (medium) | 0.940 | 0 of 20 | €0.0002 | 1.2 s |
| describe | anthropic/claude-haiku-5.5 (medium, in use) | 0.469 | 0 of 20 | €0.0002 | 2.0 s |
| describe | anthropic/claude-haiku-5.5 (low) | 0.546 | 0 of 20 | €0.0001 | 1.4 s |
| describe | anthropic/claude-sonnet-5.6 (low) | 0.615 | 0 of 20 | €0.0024 | 1.7 s |
| recipe | anthropic/claude-haiku-5.5 (medium, in use) | 0.933 | 1 of 50 | €0.0006 | 1.7 s |
| recipe | anthropic/claude-haiku-5.5 (low) | 0.951 | 0 of 50 | €0.0006 | 1.3 s |
| repair | @cf/thinkingmachines/inkling-2-small (in use) | 0.961 | 0 of 24 | €0.0108 | 7.5 s |
| repair | anthropic/claude-haiku-5.5 (low) | 0.953 | 0 of 24 | €0.0038 | 7.1 s |
| repair | anthropic/claude-haiku-5.5 (medium) | 0.951 | 0 of 24 | €0.0039 | 8.6 s |
| decide | @cf/cloudflare/clef (in use) | 0.964 | 0 of 31 | €0.0002 | 0.2 s |
| decide | @cf/cloudflare/clef-flash | 0.862 | 0 of 31 | under €0.0001 | 0.3 s |
| decide | google/gemini-decision-1 | 0.926 | 0 of 31 | €0.0001 | 0.2 s |
| embed | @cf/qwen/qwen3-embedding-0.6b (in use) | 0.911 | 0 of 67 | under €0.0001 | 0.2 s |
| embed | @cf/qwen/qwen3-embedding-0.6b (as query) | 0.985 | 0 of 67 | under €0.0001 | 0.2 s |
| embed | @cf/baai/bge-m3 | 0.957 | 0 of 67 | under €0.0001 | 0.1 s |

What they showed (the interval in brackets holds the mean difference 19 times in 20):

- **A level of thinking hardly changes what Sonnet costs or scores.** The text it is given is most of the cost. No two levels of one Sonnet differ by more than the noise on any workload.
- **Sonnet still writes better summaries than Haiku.** Against Sonnet 5.5, Haiku is 0.024 [0.005, 0.044] lower at high and 0.037 [0.017, 0.056] lower at medium. Sonnet 5.6 at low and Sonnet 5.5 are tied.
- **On relations Haiku is as good as Sonnet once the decision model has gone first**, as it does in the app, at a tenth of the cost. Alone it is 0.018 lower, which the 28 cases cannot tell from nothing.
- **Telling the embedding model that a text is a search helps**: 0.074 [0.024, 0.138] higher. It lowers the similarities, and the cut-off that keeps the right passages of 95 in 100 queries is 0.38. No passage reached 0.31 for a question that nothing answers. It is tied with BGE-M3.
- **`describe` was measured for the first time**, with all 20 figures fetched. Haiku at low is 0.077 [0.021, 0.135] better than at medium, and Sonnet 5.6 is 0.069 [0.002, 0.142] better again at twenty times the cost. The scores are low because the answer key is the caption, which the model is not shown ([#1055](https://github.com/davidmat/inkandwit/issues/1055)), so they rank models and say little of how good a description is.
- **`agent` is tied for every model**, on questions over a shelf in the prompt and without the Librarian's tools. That is no reason to change its model ([#1056](https://github.com/davidmat/inkandwit/issues/1056)).
- No OpenAI model answered on staging ([#579](https://github.com/davidmat/inkandwit/issues/579)), so `text-embedding-3-small` keeps its older score.

### The newest models (02/01/2027)

Run `5b4070c3` on staging (€2.25 of €8, judged by `google/gemini-3.8-flash`, which caught 6 of 6 planted faults for each of the two workloads it marks) compares the models added for [#1283](https://github.com/davidmat/inkandwit/issues/1283) with those in use. Time is the mean of a case. The judge is newer than that of `cd92abec`, so the scores of summarise and agent compare within this table only.

| Workload | Model | Score | Failed | Cost a case | Time a case |
| --- | --- | --- | --- | --- | --- |
| summarise | anthropic/claude-sonnet-5.6 (low, in use) | 0.962 | 0 of 28 | €0.0156 | 4.0 s |
| summarise | anthropic/claude-opus-5.6 (medium) | 0.968 | 0 of 28 | €0.0317 | 4.6 s |
| agent | anthropic/claude-sonnet-5.6 (high, in use) | 0.950 | 0 of 20 | €0.0043 | 1.9 s |
| agent | anthropic/claude-opus-5.6 (medium) | 0.930 | 0 of 20 | €0.0083 | 2.8 s |
| decide | @cf/cloudflare/clef (in use) | 0.964 | 0 of 31 | €0.0002 | 0.2 s |
| decide | @cf/cloudflare/clef-2 | 0.951 | 0 of 31 | €0.0002 | 0.1 s |
| decide | google/gemini-decision-2 | 0.890 | 0 of 31 | under €0.0001 | 0.2 s |
| transcribe | @cf/openai/whisper-large-v3-turbo (in use) | 0.943 | 0 of 21 | €0.0002 | 2.4 s |
| transcribe | xai/grok-stt | 0.947 | 0 of 21 | €0.0005 | 0.6 s |

What they showed (decision 1996):

- **Opus 5.6 is level with Sonnet 5.6 at twice the cost**, on summaries and on questions over a shelf. The Librarian's real runs are not measured here ([#1056](https://github.com/davidmat/inkandwit/issues/1056)).
- **Clef 2 is level with Clef**, and Gemini Decision 2 is below both.
- **Grok is level with Whisper** and four times as fast, at three times the cost, and sends the sound to one more company.
- **Nova-3 has no score**: it refused every recording for the shape of our request, which decision 1995 repairs.
- The recording `kennedy-american-university-1963` is over the bench's 20 MB for a file, so it was left out for every model.

### One call or two for a summary (25/12/2026)

Decision 1000 said the app would ask for a summary in two calls only once the bench found the two as good as the one. Two runs on staging the same afternoon, on the same 24 cases with Claude Sonnet 5.5, judged by `google/gemini-3.7-flash` (named in the request, decision 1002, because the configured judge gave no answer that day, [#579](https://github.com/davidmat/inkandwit/issues/579)):

| Run | Asked in | Score | Checks | Judge | Over the word limits | Cost a case | Time a case |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `47674b44` | one call | 0.975 | 0.949 | 1.000 | 4 of 24 | €0.0100 | 3.1 s |
| `4bfb5f64` | two calls | 0.988 | 0.975 | 1.000 | 4 of 24 | €0.0105 | 3.7 s |

The two are within the 0.03 the decision asked for, so the app asks in two calls since decision 1003. Read the judge's column with care: this judge gave every summary of both runs the highest mark on all four counts, so it found no difference and could not have shown a small one. The checks, which no model makes, are what tell the runs apart, and they are a little better for the two calls. An unjudged pair an hour before gave the same picture (checks 0.971 and 0.973, €0.0099 and €0.0105 a case). Two calls cost about 5% more for one member and take about half a second longer; the first of them is not made at all for a public page somebody saved before.

## The "Evaluate models" workflow

It is retired: its scorers moved to the bench, its sets became the bench's datasets, and runs happen on the bench instead of in Actions logs (decision 337). The "Bench run" workflow (`.github/workflows/bench-run.yml`, by hand only) starts a run on staging or production and writes the comparison to the job summary, so a run can be recorded in a pull request. It triggers the `BenchRun` Workflow with Wrangler, passing the run's request (workloads, models, budget, judge on or off); the Workflow's first step plans the run with `BenchService.configuration`, as the New run form does, so no extra secret is needed (decision 341). The job then waits for the run and reads its results from the bench's D1 (`apps/bench/scripts/report.ts`).

For example, to compare three models on `summarise`, with the judge:

```json
{ "workloads": { "summarise": { "models": ["anthropic/claude-sonnet-5.5"], "typed": "openai/gpt-5.5 5 30" } }, "budgetEur": 5, "judged": true }
```

The model in use is always added. A model in `apps/api/config/models.json` is named alone; any other is typed with its price in and out, in dollars per million. After either, `effort=low` (or another level) tries the model at that level, and `as-query` tries an embedding model with the words that tell it a text is a search. `"cascade": true` beside `models`, for `relate` only, tries each model through the app's cascade as well.

Every run asks for a summary as the app does, in two calls (decision 1003): one given the item alone, whose answer the app keeps once for a public page, and one given that answer and what of the owner's is near the item. Its scores carry the mark `<dataset>/in-two`. A summarise score without the mark is of a run from before 25/12/2026, which made the one call the app then made: like every run that asked something else than the app does now, it is marked "older prompt" and offers no "Make default". The request option `"summaryInTwo"` that compared the two (decision 1000) is gone, and a request that still carries it is refused.

A judged request may name its own judge with `"judge": "provider/model in out"` (decision 1002): the model's name and its price in and out per million, as a typed model is written. The run is judged by it in place of the configured judge and says so on its page. Its scores are compared only with runs of the same judge, so name the same one for each run of a comparison, and one of another vendor than the models it judges.
