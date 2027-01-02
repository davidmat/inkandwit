# Privacy records

What the law asks the person who runs Ink & Wit to have on paper (milestone 20, decisions 967 to 971): a record of what is done with personal data, who else handles it, an assessment of the AI in it, who may look at stored data, and what to do when data leaks. It is written for the owner, and it is public because the rest of the project is. Members read the short version in the [privacy policy](https://inkandwit.app/privacy). This page describes the app and the terms as they were read on 22/12/2026; it is not legal advice.

Facts only the owner can give are not made up here. They are listed under [To be confirmed](#to-be-confirmed).

## Who is responsible

The controller is the person who runs Ink & Wit: a private person, with no company behind it. The law asks for none. It does apply in full, because the library is also used by people outside the owner's own household. Their name and contact address are not in this repository: the deploy writes them into the privacy policy and the terms from two repository variables, `CONTROLLER_NAME` and `CONTACT_EMAIL` (decision 967). Until both are set, the pages say that the owner of inkandwit.app is responsible and that there is no public address yet. A third variable, `CONTROLLER_COUNTRY`, names the country the owner lives in, whose law the terms of use are under (decision 873); until it is set, the terms say "the country where the owner lives".

To set them: in GitHub, open **Settings**, **Secrets and variables**, **Actions**, **Variables**, add both, and run the Deploy workflow. The address is shown to everybody, so use one made for it.

The address is one on the app's own domain, forwarded by Cloudflare's Email Routing to the owner's mailbox ([Deploys and workflows](operations.md)), so that no private address is public. An answer sent from that mailbox does show its address: write from the app's domain, or answer a member in the portal.

There is no data protection officer. One is needed for a public body, for monitoring people on a large scale, or for sensitive data on a large scale, and a library for the few dozen accounts the admin allows is none of these.

## What is done with personal data

The record of processing (article 30). How long each kind is kept is on [What is kept, and for how long](retention.md), table by table, and is not repeated here.

| Purpose | Whose data | Which data | Ground (article 6) | Who receives it |
|---|---|---|---|---|
| Keeping a member's library | Members; people named in what they save | What they save, highlight and write, where they stopped in it, and what is made from it: text, summaries, links, tags, Encyclopedia pages, drafts, Chat | Agreement (b); for people named in it, legitimate interest (f): a private copy for reading | Cloudflare, Anthropic, Google, Ceramic; OpenAI, SpaceXSI (Grok), Linkup or Exa when chosen |
| The account and signing in | Members | Name, e-mail address, public half of passkeys, sessions, when the app was last used (to the hour), the version of the iPhone app and the day it was last counted, Google's id and address when used | Agreement (b) | Cloudflare; Google when signing in with it |
| Suggestions that fit a member | Members | What they opened, saved, highlighted, accepted and turned down, and the interests learned from it | Agreement (b) | Cloudflare, Anthropic |
| Feeds made from pages that have none | People named on a public page | The titles, links, dates and summaries a public page lists; never which member asked | Legitimate interest (f): following a public page | Cloudflare; Anthropic, an outline of the page; whoever has the feed's address, which is listed nowhere |
| Notifications | Members who turn them on | The device's push address, name and time zone | Agreement (b): asked for on each device | The browser maker's push service, which cannot read them; for the iPhone app Apple's, which can read how many new cards there are and nothing else |
| Requests for an invitation | Visitors who ask | E-mail address, a line about themselves | Steps before an agreement, at their request (b) | Cloudflare |
| Making an account without an invitation | Visitors who ask | E-mail address | Steps before an agreement, at their request (b) | Cloudflare |
| Invitations | People a member or the admin invites | E-mail address, who invited them | Legitimate interest (f): asking a person one knows to join | Cloudflare |
| Messages to every member | Members | The time of the last message from the admin they put away | Agreement (b) | The member |
| Report a problem | Members who share a page | That page, what they wrote about it, and the admin's answer | Agreement (b): their own act | The admin |
| Data requests | Members who ask | What they ask, and the answer | Legal duty (c) | The admin |
| Letters to the contact address | Whoever writes | Their address and what they write | Legal duty (c) for a request about data; legitimate interest (f): answering a letter | Cloudflare, which forwards it; the owner's mailbox |
| Whether the service is of use | Members | Totals of how many came back each week and what they used, by the month they joined; no row about one member | Legitimate interest (f): knowing what to improve | Cloudflare |
| Safety, faults, cost | Members and visitors | Request log with internet address, errors by class and place, limits, figures of use, the admin's audit log | Legitimate interest (f): a service that works and is not misused | Cloudflare |

How it is protected: every connection is encrypted, and Cloudflare encrypts what it stores. Signing in takes a passkey or a Google account, and no member has a password to leak; the one password there can be opens a demo account for the App Store's reviewer (decision 1252). Every statement on a member's table names the member, which tests hold ([Architecture](architecture.md)). The admin portal shows accounts and counts, never a library ([Admin portal](admin-portal.md#what-it-never-shows)). A backup is made every night, kept for 28 days, into a bucket that only the backup Worker can reach, and its restore is tested every week ([Backups and restores](backups.md)). The Workers' logs hold no search words and no titles, and the AI Gateway keeps no text of a model call or a web search (decision 973). The code is public, reviewed on every change, and scanned for secrets.

## Who else handles the data

**Processors** work for the owner and under the owner's instructions, so the law asks for an agreement with each (article 28). A test fails when a model provider or an outside service in the app's configuration has no line here (`scripts/privacy.test.ts`).

| Company | In the app's configuration | What for | Which data | Where | Terms on data | State |
|---|---|---|---|---|---|---|
| Cloudflare, Inc. | Workers AI, Page rendering | Hosting, database, files, search index, queues, logs, mail, AI Gateway; models for embeddings, sorting, speech and as a fallback; opening pages in a browser | Everything | Databases in Western Europe; a member's own store, and the Librarian's memory of a member whose library lives in one, in the European Union and nowhere else (Cloudflare's `eu` jurisdiction, decisions 1005 and 1006; no library lives in a store yet); the network and the company worldwide, United States | [Data Processing Addendum](https://www.cloudflare.com/cloudflare-customer-dpa/) 6.4 (03/04/2026): standard contractual clauses and the EU-US Data Privacy Framework | In force: the [Self-Serve Subscription Agreement](https://www.cloudflare.com/terms/) (12/09/2025, section 6.1) makes the addendum part of itself, and using the service is agreeing to it (read 25/12/2026) |
| Anthropic | Anthropic | Summaries, relations, the Librarian and the Publicist, describing captured pictures and figures in saved pages, the recipe of a feed made from a page | Text of what is saved, highlights, notes, captured pictures, at most four figures of a saved page, Chat, interests and what the Librarian was told | United States | [Data Processing Addendum](https://privacy.claude.com/en/articles/7996862-i-am-a-commercial-customer-how-do-i-view-your-data-processing-addendum-dpa), part of the commercial terms: standard contractual clauses. Input and output [deleted within 30 days](https://privacy.claude.com/en/articles/7996866), with exceptions for misuse and the law. Claude Opus 5.6, which can be chosen and is no default, is [kept for 30 days everywhere](https://support.claude.com/en/articles/15425996-claude-opus-5-6-and-data-retention), and reviewers may read what safety systems flag (read 02/01/2027, decision 1992) | In force: the [commercial terms](https://www.anthropic.com/legal/commercial-terms) cover every use of an API key, make the addendum part of themselves and rule out training on what is sent (read 25/12/2026). For a customer in Europe the company is Anthropic Ireland |
| Google | Google, Transcripts | Watching a YouTube video, saved or inside a saved page, for its transcript and what is on screen; sorting items when chosen | A video's address; an item's text when chosen for sorting | European Union and United States | [Gemini API terms](https://ai.google.dev/gemini-api/terms) (23/03/2026), with the [processor addendum](https://business.safety.google/processorterms/): an adequacy decision, the Data Privacy Framework or standard clauses. Paid use is not used to train; it is logged for a limited time that is not given | What is sent is not used to train: in the EEA the terms for paid use hold for the free quota too (read 25/12/2026). To be confirmed: the key's project has billing on, which the terms ask of an app offered to people in the EEA |
| OpenAI | OpenAI | Can be chosen for text and embeddings; not in use by default | The same as the model it replaces | European Union (OpenAI Ireland) and United States | [Data Processing Addendum](https://openai.com/policies/data-processing-addendum/) (01/01/2026): standard contractual clauses. API data is not used to train by default and is [kept up to 30 days](https://developers.openai.com/api/docs/guides/your-data) | To be confirmed before it is chosen |
| SpaceXSI | xAI | Under the full name SpaceX Super Intelligence LLC it runs Grok. Can be chosen to write down what is said in a recording; not in use by default | The sound of a recording that is saved, or that is inside a saved page | United States; its general address promises no region | [Data Processing Addendum](https://spacexsi.com/legal/data-processing-addendum) (22/09/2026), part of its enterprise terms: standard contractual clauses. It [does not train](https://docs.grok.com/developers/faq/security) on what is sent without permission, and keeps it for 30 days to look for misuse | To be confirmed before it is chosen (read 02/01/2027). Reached through Cloudflare and paid from its credits |
| Exa | Exa | Can be chosen for web search; not in use since 25/12/2026 (decision 972) | The words of a search | United States | [Agreement in its trust center](https://exa.ai/docs/reference/security), on request. Its [public policy](https://exa.ai/privacy-policy) says queries are used to improve and train its products, and that a customer's agreement goes before the policy | Not to be chosen as it stands: keeping nothing and an agreement come with its [Growth plan](https://exa.ai/docs/reference/pricing), and without them queries train its products (read 25/12/2026) |
| Linkup | Linkup | Can be chosen for web search; not in use | The words of a search | Not stated for a search made through Cloudflare | Reached through Cloudflare, which lists it as [keeping nothing](https://developers.cloudflare.com/web-search/providers/). Its [own pages](https://docs.linkup.so/pages/security-and-privacy/data-privacy) offer an agreement on request and do not say whether queries train anything | To be confirmed before it is chosen |
| Ceramic, Inc. | Ceramic, Web search | The Librarian's web searches | The words of a search; no account | United States | Reached through Cloudflare, which lists it as [keeping nothing](https://developers.cloudflare.com/web-search/providers/) of a search. Its [terms](https://www.ceramic.ai/terms-of-service) (27/02/2026, section 13) rule out training on a query without consent; they allow anonymous or added-up use to improve its ranking. Its Data Processing Agreement is part of the terms (section 9.5) | In use since 25/12/2026 (decision 972). Outside Chat a search never repeats a highlight or a note (decision 460). In force: its terms make the agreement part of themselves (read again on 25/12/2026, decision 975). The text of that agreement is still to be read: see [below](#to-be-confirmed) |

A private person can be the customer under these terms: Cloudflare's speak of an individual, and Anthropic's of "you or the organization" (read 25/12/2026). Anthropic and Google do rule out consumer use, and Ceramic gives a licence for "internal business purposes": they mean a person who builds an app with the service, which is what happens here, and not one who chats with it.

**On their own account.** These receive something small and decide for themselves what they do with it, so they are named in the privacy policy and need no processor's agreement.

| Company | In the app's configuration | What it receives |
|---|---|---|
| X | X | The number of a post a member saved a link to. The API's terms ask the app to delete a post that X reports as deleted, which it does |
| Apple | Podcast directory | The number of an episode or a show a member saved or followed a link to, on Apple Podcasts or Overcast |
| Bluesky | Mastodon and Bluesky | The address of a post a member saved a link to. Not who asked |
| Sites that run Mastodon | Mastodon and Bluesky | The number of a post on that server a member saved a link to. Not who asked |
| Google, Vimeo | (players) | When a member presses play on a video inside a page, or in the iPhone app the video of an item, that platform's own player opens and sees their internet address. The page of an item that is itself such a video opens with the player in place. Inside a page, before play is pressed, only the still picture is loaded, for YouTube from Google |
| Google | (signing in) | That a person signed in to Ink & Wit, and when, if they chose to |
| Google, Apple, Mozilla, Microsoft | (notifications) | An encrypted message for a device |
| Sites members save from and follow | (fetching) | A request from Cloudflare for a page, a feed or a figure to describe; from the member's own browser for a video or picture shown from the site |

GitHub holds the code and runs the deploys. No member's data is there.

**A new company, or another provider chosen in the portal.** Before it is switched on: read its terms on data, add its line here with the date, name it in the privacy policy, and tell members when it receives something new about them.

## Cookies

Each is needed to sign in, so the law asks for no consent and there is no banner. No Worker may set another: a test reads every one that is set in the code (`scripts/privacy.test.ts`). The landing page sets none. On a developer's own machine the admin portal's and the test bench's go without the prefix `__Host-`.

| Cookie | Set by | What for | How long |
|---|---|---|---|
| `__Host-session` | API | A member is signed in | 30 days |
| `__Host-google` | API | Ties the way to Google to the way back | 10 minutes |
| `__Host-admin_session` | Admin portal | An admin is signed in to the portal | 12 hours |
| `__Host-admin_state` | Admin portal | Ties the portal's sign-in to the browser that began it | 10 minutes |
| `__Host-bench_session` | Test bench | An admin is signed in to the bench | 12 hours |
| `__Host-bench_state` | Test bench | Ties the bench's sign-in to the browser that began it | 5 minutes |

What the web app keeps in a browser besides (offline copies, waiting changes, the look you chose) is there to do what you asked and is sent to nobody.

## Reading stored data

This is the one place for the rule; the portal and the privacy policy follow it.

The admin portal cannot show a library. But whoever runs a service can open its database and its files with the host's own tools, and encrypting a library so that only its member could read it would leave the Librarian with nothing to read (decision 763). So there is a rule instead:

1. Nobody reads a member's library outside the portal, except for one of two reasons: the law requires it (`legal`), or a security incident has to be dealt with (`security`).
2. Curiosity, support and finding a fault are not reasons. For a fault, the member can share the one page with **Report a problem**.
3. Read as little as answers the question, and keep no copy after it.
4. Write it down the same day, in the portal under **Audit log**, **A reading outside the portal**: what was read, the database (`database`) or the files (`files`), and which of the two reasons. The log cannot be changed afterwards.
5. Claude sessions that work on the code follow the same rule: they never open production's data ([Testing on staging](staging-testing.md)).

## The AI in it

Models read what a member saves and write summaries, links, Encyclopedia pages, answers and suggestions. Whether that needs an assessment of its effects (a DPIA, article 35) is decided with the [nine criteria of the European guidelines](https://datenschutz.hessen.de/sites/datenschutz.hessen.de/files/2022-11/wp_248rev_01.pdf) (WP 248):

| Criterion | Here |
|---|---|
| Evaluation or scoring, profiling | Yes: interests are learned from what a member reads |
| Automated decisions with legal or similar effect | No |
| Systematic monitoring | No: only what is done inside the member's own library is counted |
| Sensitive or highly personal data | Yes: what a person reads and notes is personal, and can touch on health, belief or politics |
| Large scale | No: at most a few dozen members, a number the admin sets |
| Combining datasets | No |
| Vulnerable people | No: adults only, by the terms |
| New technology | Yes: language models |
| Keeps people from a right or a service | No |

The guidelines say that two are in most cases enough. Three apply, so this is the assessment, and not a reason why none is needed.

**What happens and why.** The text of an item goes through the AI Gateway to a model, and the answer is stored in the member's library. Without it there is no summary, no search by meaning and no Librarian, which is what a member comes for. Only what a task needs is sent: one item for a summary, with up to three of the member's own passages, notes or titles nearest to it for the line on why it matters, passages for a relation, what the Librarian opens for an answer.

| What could go wrong | What is done about it | What is left |
|---|---|---|
| A provider keeps or trains on what it receives | Paid API use only; the terms above; no text in the gateway's log of model calls | Copies for up to 30 days at a model's provider. The search provider keeps none, by Cloudflare's list. A search made in Chat can hold a person's name, and the search provider's agreement is in force without its text having been read here |
| A summary or page is wrong and is believed | Pages name the source of each sentence; the terms say to read the source; everything can be corrected and undone | Low: it is about a text, seldom about a person |
| The library learns something a member would rather it did not | Each interest is shown in Membership and can be turned down; events go after 180 days | A subject can still be sensitive. The member sees it, nobody else does |
| A saved page carries instructions for the model | Tools can only read and add, or change what can be undone; nothing is sent outside but a web search | Low: a search could carry words of a library to the search provider |
| One member's text reaches another | Every tool is bound to one member; tests try each of them | Low |
| The admin reads along | The portal shows no library; the rule above | Rests on the owner keeping the rule |

**Outcome.** The text of the search provider's agreement is still to be read. With these measures no high risk is left that would need the authority's advice before starting (article 36). Look at this again when a new kind of data is sent to a model, when a model may act outside the library, when the ceiling on members goes past a hundred, or in December 2027.

## When data leaks

A breach is more than a theft: it is also data lost, changed or shown to the wrong person. The clock starts when the owner knows of it with reasonable certainty, and there are **72 hours** to tell the authority (article 33).

1. **Stop it.** Close what leaks: pause the account, turn the service off under **Integrations**, roll the deploy back ([Deploys and workflows](operations.md)), or replace the leaked secret where it was made and in GitHub.
2. **Keep what shows what happened.** The Workers' logs last seven days, so save the lines that matter first. The audit log stays. The database can be read as it was in the last 30 days, and data that was lost or changed can be put back ([Backups and restores](backups.md)).
3. **Write down** when it began, when you knew, what data, how many people, what may follow from it, and what was done. Reading a library to find out is a `security` reading: log it.
4. **Judge the risk to people.** What somebody reads and notes is personal, so assume a risk unless there is a reason not to (what leaked cannot be read, or nobody can have seen it).
5. **Tell the authority within 72 hours**, unless a risk is unlikely. Use the form of the authority of the country the owner lives in. Say what is known and send the rest later; after 72 hours, say why it is late.
6. **Tell the members concerned without delay** when the risk to them is high (article 34): what happened in plain words, what may follow, what was done, what they can do, and where to ask. Their addresses are under **Members** in the portal.
7. **Keep the record**, also of a breach that was not reported and why. It belongs in the owner's own private files, not here.

A processor has to tell the owner of a breach on its side without undue delay, at the address of the owner's account there. Read that mailbox.

## Requests from people

A member asks in Membership and the admin answers in the portal within a month ([Admin portal](admin-portal.md#data-requests)). Somebody without an account writes to the contact address. Ask for no more proof than a reply from the address the data is about.

## To be confirmed

| What | By | State on 01/01/2027 |
|---|---|---|
| The controller's name and a contact address (`CONTROLLER_NAME`, `CONTACT_EMAIL`) | The owner | Done on 01/01/2027, after a test message to the address arrived |
| The country whose law the terms are under (`CONTROLLER_COUNTRY`), set with the two above | The owner | Done on 01/01/2027 (decision 873) |
| Cloudflare's addendum is agreed to for this account | The owner | Covered, by the terms read on 25/12/2026: the self-serve agreement makes the addendum part of itself, so there is nothing to sign. The account was not checked |
| Anthropic's key belongs to an account under the commercial terms | The owner | Covered, by the terms read on 25/12/2026: they cover every use of an API key, and the app calls Anthropic with one. The account was not checked |
| Google's key belongs to a project with billing on | The owner | Done: the owner saw on 01/01/2027, in Google AI Studio, that it is on |
| An agreement with Exa, or another provider for web search | Claude | Another provider since 25/12/2026: Ceramic, which Cloudflare lists as keeping nothing and whose terms rule out training without consent (decision 972). Its agreement is part of its terms, on the next line |
| A data processing agreement with Ceramic, since a search can hold personal data, such as a name asked about in Chat | Claude | Nothing to sign, by the terms read again on 25/12/2026: section 9.5 makes Ceramic's agreement part of them wherever it handles personal data for a customer (decision 975) |
| What Ceramic's agreement says of other companies it uses and of data leaving Europe | The owner | Open: its text is in Ceramic's [trust center](https://trust.ceramic.ai/), which could not be opened from a Claude session |
| The old AI Gateway log, from before texts were left out of it, is deleted | Claude | Done on 25/12/2026: the 5,248 calls from before 20/12/2026 07:00 UTC and all 81 searches with Exa |
| Whether the AI Gateway's log is turned off, so that it keeps no web search either (decision 1033) | Claude | Done on 25/12/2026, and seen on staging: 20 searches with Exa left no line, and 40 with Linkup and Ceramic left figures and no text (decision 973) |
| **Email preview** is off for the sending domain, so that the mail service keeps no copy of a message and its link (decision 872, [#549](https://github.com/davidmat/inkandwit/issues/549)) | The owner | Done on 25/12/2026: Cloudflare turned it on when the domain was onboarded, and it was turned off before the first message was sent |
| The old databases, kept since the move of 09/12/2026 as a backup, are deleted | Claude, with the owner's yes | Done on 25/12/2026: `library-production` and `library-staging` are deleted. No Worker was bound to them, and nothing had asked them anything since that day (decision 974) |
| The owner has read the privacy policy, the terms and this page | The owner | Open |
