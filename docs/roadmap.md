# Roadmap

The roadmap lives on GitHub, not in this file (decision 241). Every milestone is one issue with the label `roadmap`, and the issue holds the milestone's scope and its acceptance criteria. The owner follows them on the GitHub Project board "Library roadmap": https://github.com/users/davidmat/projects/4 (private, on his account; a session cannot change the board itself, it follows the issues).

- All milestones: https://github.com/davidmat/inkandwit/issues?q=label%3Aroadmap
- From a session: `gh api 'repos/davidmat/inkandwit/issues?labels=roadmap&state=open&per_page=100'`, then `gh api repos/davidmat/inkandwit/issues/<number>` for one.

This file keeps what does not change from milestone to milestone: the rules and the order.

## Current milestone

The open `roadmap` issue with the lowest milestone number: milestone 19 ([#55](https://github.com/davidmat/inkandwit/issues/55)). Its analysis was agreed with the owner on 19/12/2026 (decisions 760 to 771) and its acceptance criteria are in the issue; it was built in eight parts. Built: the tests that show every library stays private, the admin portal (decisions 773 to 778), which is the one door to an admin's work since the web app's admin page and the API's admin routes were removed (decision 871), pausing, removing and deleting an account (decisions 779 and 800 to 805), e-mail on accounts with invitations by e-mail, a supply for each member and a ceiling on members (decisions 806 to 809), requests for an invitation on the landing page, answered in the portal, with limits on how often the open doors and saving may be called (decisions 810 to 812), a member's passkeys in Membership with a way back in by e-mail when all are lost (decisions 813 to 815), signing in with Google, which stays off in an environment until the owner has made a Google OAuth client and turned it on in the portal (decisions 816 to 818), and fair use: the admin sets each member's monthly allowance, a ceiling for everyone and a day's saves and X posts, the Librarian does less at 80%, 100% and 200% of an allowance, X reads are booked to their member, no member sees an amount, and model calls leave no text in the AI Gateway (decisions 819 and 840 to 842), the portal's statistics: counts, sums and durations for everyone together from a daily roll-up, whose totals stay when an account is removed (decision 843), and the integrations gateway: X, web search, page rendering and transcripts are called through one place, each with a switch, its state and its figures in the portal, and a post edited on X is read again once (decisions 844 and 845), and Report a problem: a member shares one page with the admin for 30 days, the portal's Reports pages show it, and each opening is in the audit log (decisions 846 and 847), and a new member's start: the empty Library welcomes them with Add, the Chrome extension and the connector for an assistant, short terms of use stand beside a privacy policy that names what the owner can see and what the logs keep, the Workers' logs keep no query string and no traces, and a reading of the database outside the portal is written into the audit log (decisions 848 and 849), and the limit on what a member stores: the admin sets how much one account may keep in files, a daily measurement counts it, and at the limit a new file finds no room while links still save (decision 870). What is left is the walk through staging by hand (criterion 23), which is the owner's. Milestone 20, GDPR compliance ([#354](https://github.com/davidmat/inkandwit/issues/354)), is built at the same time, because what is left of milestone 19 waits for the owner (decision 960). Built so far: a period for every kind of data and the job that enforces it (decisions 961 to 964, [What is kept](retention.md)), Download everything in Membership (decision 965), and data requests, asked in Membership and answered in the portal within a month (decision 966), and the privacy policy, the terms and the records behind them (decisions 967 to 971, [Privacy records](privacy-records.md)). What is left is the owner's: the list at the end of that page. Milestone 21, hardening ([#56](https://github.com/davidmat/inkandwit/issues/56)), is started for the same reason (decision 1070). Built so far: a backup every night, a restore test every week, and the restore of one member, of files and of everything (decisions 1071 to 1078, [Backups and restores](backups.md)); and the count of errors in the portal with alerts in a GitHub issue (decisions 1079 and 1080, [Alerts](operations.md#alerts)); and what fails while something is away: it is tried again for a day, then waits for the admin, and an agent's interrupted run always comes to an end (decisions 1081 to 1083, [Architecture](architecture.md)); and a security review with what it found put right: a hold on a passkey made by e-mail, security headers everywhere, a limit on every door and a list of what each agent tool can do (decisions 1084 to 1087, [Security](security.md)); and a list of what is experimental or in beta, pinned, with rules for migrations a running version survives (decisions 1088 and 1089, [Architecture](architecture.md#young-dependencies)). Milestone 22, scaling ([#57](https://github.com/davidmat/inkandwit/issues/57)), is started for the same reason (decision 996): its twelve criteria are in the issue as proposed, the stage for 10 members is built ([Scaling](scaling.md)), and where a library lives beyond one database is the owner's choice ([#449](https://github.com/davidmat/inkandwit/issues/449)). Milestone 18 was accepted on 19/12/2026 (decision 514); small polish and fixes go on outside a milestone, each as its own issue and pull request. The issue carries the label `in progress` once work on it has started.

## Rules

- Work on one milestone at a time, in the order below. Milestones 16 and 17 were the exception and ran side by side.
- Milestones up to 14 are one branch and one pull request each. Milestones 15 to 22 are made of many pull requests, as each issue describes.
- A milestone is complete when every acceptance criterion in its issue is demonstrated by an automated test or a recorded check in the pull request description, and CI is green. Where a criterion is the owner's word, it is recorded in `docs/decisions.md`.
- Scope is what the issue lists. Anything else waits for its own milestone.
- The web app comes first (decisions 203, 235). Milestones 11 to 14 are the foundation: they build the concept agreed on 08/12/2026 (decisions 203 to 232). Then come design (15), a first acceptance round (16) alongside the AI optimisation round with WebMCP (17), polish and a second acceptance round (18), multi-user (19), GDPR compliance (20, added on 19/12/2026 by decision 770), hardening (21) and scaling (22). Everything on the roadmap is built in the cloud, the iPhone app included (decision 1101); only trying it on a real phone needs the owner's Mac.
- Milestones 11 to 14 are built with the design system as it stands: a new screen is laid out from the existing components and patterns and gets no design canvas of its own, because every screen is redesigned in milestone 15 (decision 233).
- The model test bench is an epic without a number ([#77](https://github.com/davidmat/inkandwit/issues/77)). It starts when milestone 15 is complete and runs alongside milestones 16 and 17 in its own threads, in two phases: design, then implementation (decision 244).
- Periodicals as a feed reader is an epic without a number ([#152](https://github.com/davidmat/inkandwit/issues/152)), asked for by the owner on 09/12/2026 as soon as possible. It runs alongside milestones 16 and 17 in its own threads, in two phases: the analysis and specification (`docs/periodicals-reader.md`, with the feed corpus), then the build in four pull requests (decision 430).
- Modern web standards (PWA and more) is an epic without a number ([#131](https://github.com/davidmat/inkandwit/issues/131)). It is built after milestone 18's polish and before the owner walks its second acceptance round, so that round covers it too (decision 523), in two phases. The analysis is done: `docs/web-standards.md` has a recommendation per standard and the scope and acceptance criteria of the build, which the owner confirmed on 10/12/2026 (decisions 380 and 480 to 493). The build is six pull requests, each with its own issue ([#131](https://github.com/davidmat/inkandwit/issues/131) lists them).
- The landing page at inkandwit.app ([#198](https://github.com/davidmat/inkandwit/issues/198)) is not a milestone. The owner asked for it on 11/12/2026, to be built before milestone 19; it was built in pull request #208.
- The iPhone and Mac apps are an epic without a number ([#58](https://github.com/davidmat/inkandwit/issues/58)). The owner started it on 25/12/2026, beside milestone 22 and not after it (decision 1100). It has five parts, each its own issue and pull request; part 1, signing in with the Library and the reader, is [#564](https://github.com/davidmat/inkandwit/issues/564) ([The iPhone app](apple-app.md)).

## Keeping the issues current

- Starting a milestone: add the label `in progress` to its issue.
- A pull request for a milestone names the issue. The one that completes it says `Closes #<number>`, shows in its description how each criterion is met, and the criteria are ticked in the issue. Merging closes the issue, and the label `in progress` is removed.
- Scope and criteria change only with the owner's agreement: edit the issue, and record the change in `docs/decisions.md` in a pull request, because an issue edit is not reviewed.
- Milestones 19 to 21 have a scope in outline. Their acceptance criteria are written into the issue with the owner when each starts.
- A new milestone is a new issue with the label `roadmap`, titled `Milestone <n>: <name>`, and a new row below.

## Order

| # | Milestone | Issue |
|---|---|---|
| 1 | Foundation | [#37](https://github.com/davidmat/inkandwit/issues/37) |
| 2 | Sign-in and saving | [#38](https://github.com/davidmat/inkandwit/issues/38) |
| 3 | Reader and highlights | [#39](https://github.com/davidmat/inkandwit/issues/39) |
| 4 | Chrome extension | [#40](https://github.com/davidmat/inkandwit/issues/40) |
| 5 | Enrichment, search and links | [#41](https://github.com/davidmat/inkandwit/issues/41) |
| 6 | Media and documents | [#42](https://github.com/davidmat/inkandwit/issues/42) |
| 7 | Periodicals | [#43](https://github.com/davidmat/inkandwit/issues/43) |
| 8 | The Librarian | [#44](https://github.com/davidmat/inkandwit/issues/44) |
| 9 | The Publicist | [#45](https://github.com/davidmat/inkandwit/issues/45) |
| 10 | MCP server | [#46](https://github.com/davidmat/inkandwit/issues/46) |
| 11 | Library, capture and the API client | [#47](https://github.com/davidmat/inkandwit/issues/47) |
| 12 | The Encyclopedia | [#48](https://github.com/davidmat/inkandwit/issues/48) |
| 13 | Librarian Chat and Bulletin cards | [#49](https://github.com/davidmat/inkandwit/issues/49) |
| 14 | Media captures | [#50](https://github.com/davidmat/inkandwit/issues/50) |
| 15 | Design | [#51](https://github.com/davidmat/inkandwit/issues/51) |
| 16 | Acceptance, first round | [#52](https://github.com/davidmat/inkandwit/issues/52) |
| 17 | AI optimisation, with WebMCP | [#53](https://github.com/davidmat/inkandwit/issues/53) |
| | Epic: Model test bench, alongside 16 and 17 | [#77](https://github.com/davidmat/inkandwit/issues/77) |
| | Epic: Periodicals as a feed reader, alongside 16 and 17 | [#152](https://github.com/davidmat/inkandwit/issues/152) |
| 18 | Polish and acceptance, second round | [#54](https://github.com/davidmat/inkandwit/issues/54) |
| | Epic: Modern web standards (PWA and more), before 18's acceptance walk | [#131](https://github.com/davidmat/inkandwit/issues/131) |
| | Landing page at inkandwit.app, before 19 | [#198](https://github.com/davidmat/inkandwit/issues/198) |
| 19 | Multi-user | [#55](https://github.com/davidmat/inkandwit/issues/55) |
| 20 | GDPR compliance | [#354](https://github.com/davidmat/inkandwit/issues/354) |
| 21 | Hardening | [#56](https://github.com/davidmat/inkandwit/issues/56) |
| 22 | Scaling | [#57](https://github.com/davidmat/inkandwit/issues/57) |
| | Epic: iPhone and Mac apps, alongside 22 | [#58](https://github.com/davidmat/inkandwit/issues/58) |
| | Feed discovery, after the feed reader (built 22/12/2026) | [#153](https://github.com/davidmat/inkandwit/issues/153) |
| | Feeds for sites that have none, after feed discovery (built 22/12/2026) | [#154](https://github.com/davidmat/inkandwit/issues/154) |
