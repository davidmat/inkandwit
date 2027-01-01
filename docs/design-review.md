# Design review and redesign (milestones 15 and 18)

Written in December 2026, before three names changed (decisions 1182 and 1183): Periodicals is Feeds now, the Stacks are the Archive, and Done is Read.

Milestone 15 rethought every screen and flow of the web app and the extension (decision 233). This file is the review of the app as milestones 11 to 14 left it, and the design that replaces it. The designs are drawn on the "Library design" canvas, https://claude.ai/artifact/XvnCF81E4hUbxXo1hG9Tso, one page per area, for phone and desktop, in light and dark, with the empty, loading and error states. Decisions 292 onwards in `docs/decisions.md` record the choices.

The screens on the canvas are drawn by the screen harness: `pnpm --filter @library/web screens <dir> [screen]` renders every screen of the real web app on demo data (`apps/web/screens/`), at desktop (1440×900) and phone (390×844) size, in both themes and in each state (decision 293).

## What is wrong across the app

These faults run through every screen, so the redesign fixes them once, in shared components.

- **Everything shouts.** Every list row is a card with a 2px border and a hard offset shadow, every page title carries the pink overprint, and every row shows all of its actions as outlined pills. Nothing stands out because everything does. The design system says "one misregistration per screen" and "loud chrome, quiet reading"; the app has loud everything.
- **Rows are crowded and actions are always on.** A Library row shows Done, Archive and Keep as reference at all times, three pills per row and twenty-seven on a screen. On a phone the pills sit on top of the title (Library, All view), which is a bug as well as noise.
- **Every page explains itself, every time.** Each screen opens with a two-line lede ("What the Librarian found and did, one card each…"). It helps on day one and is noise on day thirty, and it pushes the content below the fold on a phone.
- **States are inconsistent.** Loading is the word "Loading…", sometimes shown under an error at the same time. Errors are a red line with no way to try again. Empty states are dashed boxes on some screens and nothing on others (the reader shows "Highlights and notes" when the item failed to load).
- **The navigation does not follow the information architecture.** The spec groups the sidebar as Read (Library, Periodicals), Know (Encyclopedia, Collections), Librarian (Chat, Bulletin) and Write (Writing desk). The app shows five flat places, then Collections, then Periodicals alone under "Browse". Library and Periodicals are meant to be the two entry points; Periodicals is the last link. Nothing shows a count: the Bulletin's new cards and the unread entries in Periodicals are invisible until opened.
- **Signed out shows the whole app.** The sign-in screen is the full shell, sidebar and tab bar included, with a sign-in button in an empty page and the build commits under it.
- **Developer details are in the owner's way.** The build commits sit under the Library list. The Deleted link sits under it too.
- **The phone layout is the desktop one, narrowed.** Long titles wrap to four lines, chips wrap into piles, the Chat composer sits under the tab bar, and Membership's Save button floats over the form.
- **Keyboard use is incidental.** Focus rings exist, but there are no shortcuts (search, add, next and previous row), row actions are reached by tabbing through every pill of every row, and the account menu does not close on Escape.

## Screen by screen

Each entry names what is wrong in interaction, hierarchy and feel, then the design.

### The shell (sidebar, top bar, tab bar)

- Interaction: Add and Search are there, but neither has a shortcut. The account menu opens upwards and does not close on Escape or a click outside.
- Hierarchy: flat list of five places; Periodicals buried under "Browse"; Collections listed but never counted; no badges.
- Feel: the plate sidebar is the strongest identity element and works; the items are a little loose.
- Design: the sidebar follows the spec's groups, Read, Know, Librarian and Write, each a small label over its places, with counts where they mean something (Reading count, unread entries, new cards). Add stays the one pink button at the top with Search beside it, both with shortcuts (`n` for Add, `/` for Search). Collections show the six most recently used under Know, like recent chats. The account menu sits at the bottom and closes on Escape and outside clicks. On a phone the tab bar holds Library, Periodicals, Encyclopedia, Librarian and More, the same five as the iOS design (decision 296); Librarian opens Chat with a switch to the Bulletin.

### Sign-in and register

- Interaction: one button, fine. Register asks for a name and a passkey, fine.
- Hierarchy: the app's navigation shows around it, which promises a library the visitor cannot reach.
- Feel: an empty page with a small button.
- Design: a screen of its own without the shell: the wordmark large with its overprint, one line, one primary button. Errors appear under the button with Try again.

### The Library and its tabs

- Interaction: three action pills on every row; no keyboard way to move along rows; Delete only on Stacks rows; the All view had no filters (decision 255; added in decision 309).
- Hierarchy: the Up next rail is five big offset cards competing with the list; the list rows are as loud as Up next. Counts are on the tabs, which is right.
- Feel: busy. GoodLinks and Feedbin both show a list as quiet rows with hairline dividers.
- Design: rows are plain, separated by hairlines: title, then site, type and age in muted ink, with the thin progress bar at the end of that line once the item is started (decision 820). On hover or focus a row shows its one primary move (Done on Reading, Move to Reading on Stacks) and a More menu with the rest (Archive, Keep as reference, Add to Collection, Delete). On a phone the More button is always there and the primary move is in the menu. Up next becomes one quiet rail with numbered entries and its reason; only the first entry gets the offset card. A move or a delete is answered by a notice with Undo at the foot of the page, which moves nothing and leaves after eight seconds (decision 827; until then it was a paragraph above the list). The All view gets the filters of decision 255 as a row of chips (shelf, type) above the list. The build commits move to Membership (since decision 600, to the admin page; since decision 601, to no page).
- States: loading shows six skeleton rows; an error shows a notice with Try again; empty shows one line and the Add button.

### Add (dialog and drop)

- Interaction: works; Save is a dashed button until there is something to save, which reads as disabled but is not labelled.
- Hierarchy: fine.
- Feel: the dialog's frame is thin against the dimmed page.
- Design: a proper modal sheet with the offset shadow, the link field first, the file area second, and Save as the primary button (pink at first; filled with the ink since decision 794, which keeps pink for Add). Escape closes it, focus starts in the link field and returns to the Add button on close. On a phone it is a bottom sheet.

### The reader

- Interaction: Done, Archive and More are at the top; nothing stays in reach while reading on desktop, and the phone bottom bar the design system describes (Highlight, Mark done) is missing.
- Hierarchy: the enrichment card (summary, key points, why it matters, tags, Not for publication, Do not process, Collections, links) sits between the title and the first sentence, so the article starts below the fold. Highlights and notes come after the whole article.
- Feel: the article itself reads well: Spectral at a calm measure, highlights in mark pink.
- Design: the title and a single meta line, then the text at once. A Details button in the toolbar opens the item's details in a quiet order: Summary and key points, Why it matters, Highlights and notes (the owner's words first), Collections, Links, then the item settings. They are closed until asked for: beside the text from 1280 px, a sheet over the right edge on narrower screens (decision 753), which on an upright phone is as wide as the screen (decision 907). A toolbar stays at the top while reading: back, Done, Archive and More; on a phone it stays at the top too, under the top bar, since the tab bar holds the bottom (decision 301). Selecting text still brings up Highlight. A failed item shows its site and "Couldn't read this page" instead of the raw address as a giant title, with Retry, Open original and Delete, and without the shelf moves (decision 828); it and a page still being read stand in the reading column like every other item, and a page with no text yet does not ask for highlights (decision 907). Something done in the reader that did not work is said in a notice, and a text that could not be loaded where the text would be. The bar carries the reader's position: a line along its foot, and the time the rest takes. The way back is in the bar in every state. In the details a highlight is its quote and one More menu, and the Collections are found by name once there are more than eight (decision 835).

### Media (video, audio, PDF, EPUB)

- Interaction: the player and transcript are stacked, so the transcript scrolls the player away.
- Hierarchy: Capture this moment and Run visual pass are equal-weight buttons under the player.
- Design: a video's page is 760 px wide. On desktop the player and Capture this moment stay at the top of the column while the transcript scrolls under them, and take no more than about half of the window's height; the scenes of the visual pass are rows with their times, above the transcript (decision 836). PDFs keep their pages with highlights drawn on top, and the toolbar is the same as for articles.

### Periodicals

- Interaction: entries and subscriptions share a page; the subscribe form is always open; each source has three buttons.
- Hierarchy: entries are big cards; the source list is a second column of cards with buttons; Feedbin, the owner's reference, uses a source list beside an entry list.
- Design: two panes on desktop, Feedbin's way: sources on the left (All, then each source with its unread count and a status dot for a failing feed), entries on the right as quiet rows (source, title, one line of summary, age, Save). Subscribe is a button that opens a dialog. A source's actions (Check now, Unsubscribe) are in its menu. On a phone the source list is a chip row (decision 304).

### The Encyclopedia home

- Interaction: search and kind chips work.
- Hierarchy: the Topics grid is right; Recent changes are cards and look like more Topics.
- Design: a field first, with no button, that finds a page by its name as it is typed (decision 902), kind chips with counts under it (one row that scrolls sideways on a phone), then Recent changes: the six pages changed latest as tiles that carry the page's own sentence and a line on what changed, each page once (decision 829). Topics follow as a grid of quiet tiles (name, the pages under it, counts), and the changes before those six as a plain list. Empty explains that pages grow as you save, highlight and finish.

### An Encyclopedia page and its comments

- Interaction: comments are at the end, far from the passage they are about; Part of and implements are lines above the text.
- Hierarchy: the sources list is long and at full weight, above the comments.
- Design: on desktop the text column with a right rail: Part of and related pages, the owner's notes, the comment threads with their state and the passage they quote, then the Sources, one entry an item, and the revisions (decision 822, which put the owner's own above the Sources and grouped them; before it the Sources were a numbered list of every passage, above the comments). The comment box closes the text column, straight under the text (decision 302; pinning each thread beside its passage is left for later). On a phone the rail's content follows the text.

### Collections

- Interaction: Rename and Remove Collection are pink and red buttons beside the title; Remove from Collection is a pill on every row.
- Design: Collections is a list of quiet tiles with item counts. A Collection's page uses the Library's rows, with Remove from Collection in the row's menu, and the Collection's own actions (Rename, Not for publication, Delete) in a menu by the title.

### Chat

- Interaction: the composer is at the end of the conversation, not fixed; on a phone it sits under the tab bar. Steps are invisible; Save as a page is a pill on every answer.
- Hierarchy: owner and Librarian messages have the same weight, told apart by a coloured rule.
- Feel: the Spectral answers read well.
- Design: the conversation scrolls in a column with the composer fixed at the bottom (Enter sends, Shift+Enter breaks the line). The owner's messages are compact right-aligned notes; the Librarian's answers are full width with citations as numbered links and a list of sources under them, the steps it took shown while it works, the outside part in its dashed box, and Save as a page as a quiet text button (decision 303). Each day of the conversation is said once over its first message, and a message says its time of day; a source is one line, its title cut where it is too long; the field is one line and grows with what is written in it, to a ceiling (decision 903). Phone: Chat and Bulletin share the Librarian tab with a switch at the top.

### The Bulletin

- Interaction: every card has Discuss and Dismiss as large pills; changes lines have no visible Undo until hovered.
- Hierarchy: the kind is a pink label, the date large; all cards equal.
- Design: cards stay (the Bulletin is a board), quieter: kind and age in a small line, the body, the references as links, the card's own actions as buttons on the right, and Discuss and Dismiss as quiet text buttons. New cards come first with a dot; changes cards list their lines each with Undo (since decision 315 these lines are under the Bulletin's Recent changes tab, not on a card). History is a tab. Since decision 823 the board is one list on hairlines with only the newest card framed while it is new, a card is new until the board has shown it, and a card that only tells something has one way off the board, Noted.

### The Writing desk and a draft

- Interaction: the new draft form is always open; pitches show all their claims.
- Design: pitches are a list (angle, format, why now) with Write a starter draft as the primary action and the claims behind a disclosure; drafts are a list with format and state. New draft is a button. The draft page is a calm editor column with a live character count and the citations and publishing state in a side rail (decision 304). Since decision 838 a pitch is headed by its topic with the angle as text under it, each item a pitch rests on is named once, and a draft's citations are numbers: `[source 2]` in the editor, and the same number beside the source in the rail.

### Search

- Interaction: works; filters are four selects.
- Hierarchy: each result is a card with a kind badge.
- Design: results are quiet rows (a small kind label, the title, the snippet with the query's words marked, and how it matched), kept in ranked order rather than grouped by kind (decision 304); the kind filter is a row of chips, the Type, Topic and Collection filters stay compact selects. Before anything is typed the page says what it searches. `/` opens Search from anywhere. Since decision 838 the kinds and the filters are one row that scrolls sideways on a phone, the rows lie on hairlines, and a link under the results hands the words to Chat.

### Membership

- Interaction: one long form with a floating Save; the build commits are elsewhere.
- Design: sections on hairlines with a contents list beside them on desktop and a chip row on phones (Appearance, Reading, The Librarian, The Publicist, Connectors, Interest profile, Keyboard shortcuts; Budget until decision 840 made what the Librarian may use the admin's to set; About this build until decision 600 moved it to the admin page and decision 601 removed it). Save sits in a bar at the end of the form that says whether anything changed; with changes it stays at the bottom of the screen, without them Save is off (decision 305). Since decision 825 there is no Save bar: a field saves by itself and says "Saved" after its own words, and the interest profile shows the ten strongest lines, each with a bar of five steps in place of its score. Since decision 826 the page shows one part at a time, named in the address: the contents list beside the form is the list of parts, with the one that is shown marked, and on a phone and an upright tablet the chip row is gone: Membership is the card over the list of parts, and a part is a page with the round arrow back. The design review of December 2026 measured one page of 8,329 pixels; no part is 3,500.

### Activity

- Design: a timeline of quiet rows: what, who (Librarian, Publicist or an assistant by name), why, when, and Undo; undone rows struck through. Filters by role as chips, over the changes loaded so far (decision 305). Since decision 824 the rows stand under a label for their day, each with its time; the chips choose a place (Everything, Library, Encyclopedia, Periodicals, Writing desk) and a field chooses the role, both asked of the API so they reach past the loaded page; and three or more changes of one kind to one thing on one day fold into one row that opens into each.

### Deleted

- Design: the Library's rows with Restore and Delete permanently; Empty Deleted at the top (the owner's own click, decision 197), with how many wait; each row says when it was deleted (decision 1663). Reached from the account menu and from Stacks.

### Admin

This page is gone: milestone 19 moved an admin's work to the admin portal, a site of its own ([Admin portal](admin-portal.md), decision 871). The review of the page as it was:

- Interaction: each workload is a large card with a form always open.
- Design: a list of workloads as rows (what it does, the model, changed when); Change opens the row's form in place. Invites are a second section of quiet rows (decision 305).

### The extension

- Interaction: the popup saves at once and offers Collection chips and a note (capture flow), which is right.
- Design: the popup gets the same quiet rows and buttons: the saved title, Collections as chips with suggestions first, the note field, and Open in Library. The highlight button on pages keeps the pink fill and its single Highlight action; notes are written in the reader (decision 305). Since decision 905 the button appears where the pointer let go, a card with more than eight Collections finds them by name, and nothing on the card is dashed.

## What milestone 17 added (milestone 18)

Milestone 18 brings what milestone 17 added or changed to this design ([#54](https://github.com/davidmat/inkandwit/issues/54), decision 510). Milestone 17 changed six things on screen; WebMCP itself has no screen. Each has a screen in the harness, so the accessibility test checks it too: `chat-working`, `bulletin-recall-answer`, `membership-memories` and `membership-runs`, beside the existing `chat` and `encyclopedia-page`.

### Chat while the Librarian answers

- Interaction: the answer streams word by word (decision 324), but the page scrolled only when a message was added, so the growing answer ran under the composer, which stays at the bottom of the screen. On a phone only the first step showed.
- Hierarchy: the steps and "Writing…" sat above the text being written, so the status was never where the eye was.
- Design: the steps come first in muted ink, then the answer as it is written, then one status line with a pulsing pink dot ("Thinking…", then "Writing…") where the next words appear; the dot holds still with reduced motion. The page follows the answer while the owner is at the bottom, and stops following once they scroll up to read. The end of the conversation clears the composer and, on phones, the tab bar.

### The browser's agent in Chat

- Hierarchy: a question asked through WebMCP was labelled "The browser's agent (connected assistant)", which is the label for assistants connected over MCP.
- Design: it reads "The browser's agent (WebMCP)", the same name the Activity page gives it.

### Recall cards

- Feel: once revealed, the answer was a plain italic line that looked like part of the question.
- Design: the answer is the owner's highlight, shown as the reader shows it: a small "Your highlight" label over the passage in the reading face, marked in highlight pink. "I remembered" stays the primary action, "I forgot" the second.

### What the Librarian knows about you (Membership)

- Interaction: Done was an outlined pill between two text buttons, and the actions moved left and right with the length of each line.
- Hierarchy: the details ran on from the sentence in the same line ("… trees. · you said …"), dates were ISO days (2026-12-18), and a done task looked like a current one apart from the word "done".
- Feel: the Librarian writes "The owner is…", so the owner read about themselves in the third person.
- Design: rows in three columns: the kind as a small label, the sentence with its details on a second line (Done or Replaced, "Due Dec 18, 2026" or "Overdue since …", "You said “…”"), and the row's actions as quiet text buttons on one line (Done or Not done, Correct, Forget). On phones the actions go under the sentence. Done and replaced rows are in muted ink. The list speaks to the owner: a memory that opens "The owner is", "was" or "has" reads "You are", "were", "have", and "the owner's" reads "your"; anywhere else ("the owner lives", "told the owner is late") it keeps "the owner" rather than risk a wrong word. The stored wording is unchanged, and Correct edits it.

### The Librarian's runs (Membership)

- Hierarchy: the month's figures were one sentence, and each run's time came in the browser's numeric format with seconds (12/8/2026, 9:00:00 AM), with its details on the same line, so rows of different kinds did not line up.
- Design: the last 30 days as figures (runs, and the share supported by its sources with the sentences to check; cost and cost per article too until decision 840 took every amount out of a member's view), each as wide as its caption (decision 910; in four equal columns, and two by two on phones, before it), and none while there is no run. Each run is a row: its kind as a small label in a column of its own, and the day in the app's format with its details under it, with a Failed chip when it failed.

### Dated sources (Encyclopedia)

- Hierarchy: a published day had no label while a saved or written day did, and the shelf was in lower case ("reading · Nov 12, 2024"), so the two read as one phrase.
- Design: every day says what it is ("published Nov 12, 2024", "saved …", "written …"), and the shelf takes its name from the Library ("Reading").

### Membership, all sections

- On phones a section reached from the contents list scrolled under the top bar; it cleared it until decision 826 gave each part a page of its own. The add forms for memories and interests keep their field and buttons on one line where they fit ("Want less" wrapped alone).

## The five walkthroughs as flows

The concept document's five walkthroughs, designed from the first click to where the item ends up. Each is drawn on the canvas's Flows page, screen by screen. `pnpm --filter @library/web flows <dir>` draws them from the screen harness, one picture per step.

1. **An article you read, highlight and finish.** Save (extension, Add dialog or drop) → the row appears at the top of Reading with "Saving…" → open it → read; the progress bar moves → select a passage → Highlight, add a note in the rail → press Done in the toolbar → back in the Library the row is gone, with Undo in the notice → the item is in the Encyclopedia as a source and under All.
2. **An article that, on second thought, isn't interesting.** Save → in Reading, open the row's More menu → Archive → notice "Moved to the Stacks" with Undo → in the Stacks it keeps its progress; Delete is in its menu there.
3. **A GitHub repo.** Save → the row appears in Reference (the notice says so and links there) → open it → the README in the reader, the toolbar without Done, Archive and Collections in reach.
4. **A repo that turns out to be deprecated.** Reference tab → open the repo → More → Delete (one step further away than Archive) → notice with Undo → the Bulletin's Recent changes lists the revised pages (decision 315) → Deleted holds it with Restore. Or: add a note "deprecated" and Archive.
5. **The same repo, found through the Encyclopedia.** A technology page → select the passage → Comment → "this repo is deprecated, drop it" → the Librarian answers in the rail: it revised the page and moved the repo to the Stacks, with Delete offered as a button in its reply.

## Keyboard, focus and contrast

- Every screen is usable with the keyboard alone: skip link to the content, the sidebar in reading order, then the page. Shortcuts: `/` search, `n` Add, `j` and `k` next and previous row in lists, `Enter` opens, `e` Done and `a` Archive on the focused Library row, `x` selects it (decision 1661), `Escape` closes menus, dialogs and sheets and ends selecting. Shortcuts are ignored while typing, and Membership lists them. A row counts as focused when focus is anywhere in it; after a move, focus goes to the row that took its place.
- Menus and dialogs trap focus while open and return it to what opened them. A dialog closes on Escape, on Close and on a click on the dimmed page, and the page behind it does not scroll (decision 830).
- Contrast is checked by an automated test over every screen in both themes: text at 4.5:1, large text and controls at 3:1. The walk over every screen (`apps/web/test/walk.ts`) runs axe (WCAG 2.1 AA) on every harness screen, size, theme and state, and walks Tab on each screen checking the skip link comes first and every stop is visible with a focus ring (decision 306).
