# Design system: Ink & Wit Riso

The owner chose the Riso direction on 08/12/2026 from twelve explored directions (decision 194). This file is the summary that code follows. The brand that sits above it (the name, voice, wordmark, the meaning of the two inks and the print rules) is in [brand.md](brand.md). The full reference, with component previews, is the "Ink & Wit Riso" design system artifact (first published as "Library Riso"): https://claude.ai/artifact/SpG3TBodJ34fF2eXDkbB36. The exploration canvas is https://claude.ai/artifact/7TWS41y5WEX7obFqS86srv.

Milestone 15, Design, redesigned the whole app end to end (decision 233). Its review of every screen and the design that replaces it are in `docs/design-review.md`; the designs are drawn on the "Library design" canvas, https://claude.ai/artifact/XvnCF81E4hUbxXo1hG9Tso, from the screen harness (`pnpm --filter @library/web screens`, decision 293).

Tokens are in `docs/design/riso-tokens.json`, the source of truth for both the web app and the Apple apps. Change a value there first, then in code.

## Principles

- Two inks on paper: the `ink` blue and the `pink` second ink on `paper`. Other colours appear only as states (`danger`, `success`) or inside the content.
- The inks mean something (decision 582): blue is the published text, what the owner collects; pink is their own reading, such as highlights, notes and the Add button; where the two overprint is understanding, such as the Encyclopedia and the misregistered page title.
- One pink button a screen (decision 794): inside the app it is Add, in the sidebar and the phone's top bar, so no page has a pink button of its own. The button a page is about is filled with `action`, the ink (`ink-line`'s blue by day, its light blue by night), with `on-action` words, and `action-hover` under the pointer. What is chosen is drawn the same way everywhere: a chip, a kind of page, a segment of a switch. Pink stays for what is the member's own: highlights, a note's edge, the dot on what is unread or new, the current tab on the phone, the avatar. Signed out there is no Add, so the card's one button is pink. In the dark theme links are the light ink (`link`), never pink. `apps/web/test/design.test.ts` looks for a pink button on every screen of the harness.
- Pink is a fill, never text (2.1:1 on paper). Text on pink uses `on-pink`, the dark navy in both themes, so a pink button's label passes 4.5:1 at any size (decision 306).
- Contrast is tested: `apps/web/test/a11y.test.ts` runs axe over every screen of the screen harness, at phone, desktop and two iPad sizes (decision 753), light and dark, every state, and fails on any WCAG 2.1 AA finding (decision 306). What axe does not measure is measured in `apps/web/test/design.test.ts` (decisions 780 to 782): a progress bar's fill against its track and the focus ring against the surface behind it at 3:1, a placeholder against its field at 4.5:1.
- Depth comes from hard offset shadows (`offset`, `offset-selected`) and 2px `ink-line` borders. No blur, no soft shadow, and nothing that what lies behind it shows through (decision 798): a bar, a menu, a card and a sheet are paper with a line, so what scrolls under a bar is cut off at its edge. Two things are lighter prints, not glass. A tint is a lighter print of the plate: the sidebar's row under the pointer and its open account menu. A scrim dims the page behind a dialog, the phone's drawer or a file being dropped. The halftone's dots are the one gradient, and nothing fades. `apps/web/test/design.test.ts` fails on a blur or a soft shadow in the stylesheet.
- A solid line holds what the library has. A dashed line means that something is not here (decision 793): nothing yet (an empty state, the place a dropped file lands, a highlight not yet sent), no longer (a card that left the Bulletin's board, where it stands alone in a Chat answer), or not the library's (words from outside it in Chat). A control is never dashed, whether it can be pressed or not. `apps/web/test/design.test.ts` lists every rule that draws a dashed line.
- Loud chrome, quiet reading: the reader body is Spectral at 60 to 70 characters a line in `ink-reading`. The column's width is the measure, `--measure` (decision 834): 30 times the text's size, 570 px at 19 px, about 66 characters a line. The reader chooses the text's size (17, 19 or 22 px) and may choose wide lines (35.8 times the size, about 80 characters); the measure is counted in the text's size, so a line holds the same at each size. The reader's page, its column beside the details and an article in Periodicals take the same property.
- One misregistration per screen: the pink overprint ghost sits behind the page's title only, and only where the title is the app's or the member's own, at display size, 32 px or more (decision 798): a place, a Collection, a draft, an Encyclopedia page. An article's and an entry's title is the published text's and is printed in blue alone, so a page for reading stays quiet. Smaller type never carries it: a draft's title on a phone is 20 px and has none, because a ghost of 3 px behind small type reads as a blur.
- Quiet lists, one focal element (decision 294): a list is rows on 1px `hairline` dividers, not a card per row. An item is the same row in every list (`ItemRow`, decision 837): its title, then one line of where it is from, what it is, its shelf, its age and its progress (none in Deleted, where nothing can be read on; decision 839). A standalone card keeps its 2px border without a shadow; the offset shadow marks the one element a screen is about, such as the first Up next entry. The Bulletin's board and its history are such a list (decision 823): a card there is a row, and only the newest card, while it is new, is framed with the offset. A filled button on a card decides something; "Noted" only says a card was read, so it is outlined. A log is such a list read by day (decision 824): its rows stand under a label for the day, each row gives its time in its line of metadata, and three or more rows that say the same of one thing fold into one row that opens into each.
- A row shows its one primary move on hover or focus, and the rest behind a More menu; on a phone the More button is always shown. In the reader's details a highlight or a note is such a row (decision 835): its words, which show the passage in the text when pressed, and one More menu with the note's moves and, last and marked, what removes it. A set too large to show whole is found by name: the details show the Collections an item is in and the suggested ones as chips, and one field finds or names any other once the library has more than eight.

## Appearance

Follows the system setting by default. Light and Dark can be forced in Membership; on the web the choice is kept per browser (decision 195). Every token has a light and a dark value. The web app's styles are in `apps/web/src/riso.css`; change a token in `docs/design/riso-tokens.json` first, then mirror it there.

## Wordmark

"ink & wit" in lowercase Spectral ExtraBold, drawn as outlines so no font ships for it, with the `pink` ink misregistered behind the front ink (decision 581). `scripts/wordmark.ts` draws it and writes `apps/web/src/wordmark-path.ts`, `docs/design/wordmark.svg` and `docs/design/wordmark-plate.svg`; `Wordmark.tsx` renders it in the web app. The sidebar and the top bar use it in one ink, the signed-out card shows the full lockup (descriptor, wordmark, rule, tagline, motto), and the membership card's front carries it with its pink. Change the drawing in the script and run `pnpm --filter @library/scripts wordmark`. Sizes, lockups and misuse are in [brand.md](brand.md).

## Mark

Three book spines, the last one leaning, in `on-plate` white on a rounded `plate` tile, with the `pink` ink misregistered behind them; from 128 pixels up the tile carries the halftone (decision 350). It has no letters, so it does not depend on the app's name, and it carried over unchanged when the app became Ink & Wit. `scripts/icons.ts` draws it and writes every icon file: the web app's favicon, Apple touch icon and manifest icons in `apps/web/public/`, and the extension's in `apps/extension/icons/`. Change the drawing there and run `pnpm --filter @library/scripts icons`.

## Membership card

The one printed object in the app (decision 390), in `apps/web/src/MembershipCard.tsx` and `membership-card.css`. It is the single place where the principles above are bent on purpose: a holographic foil (rainbow gradients seen through the halftone dots, a glare and a foil seal) and soft-light grain sit on the `plate`, and the pink ink misregisters by an amount that follows the tilt. The card tilts in 3D towards the pointer, or the phone's tilt, drifts slowly when left alone, and flips to a back with a signature strip, terms, a foil sticker and a Codabar barcode. With reduced motion it is drawn flat and still, and turns over without animation. It is laid out at twice its size and scaled down, because Chrome rasterises a 3D-turned layer at one pixel per CSS pixel.

## Type

- Bricolage Grotesque (`display`): titles, item titles, buttons, chips, navigation.
- Spectral (`reading`): article bodies, transcripts, excerpts.
- System font: iOS and macOS controls, search fields, toolbars and tab labels, so Dynamic Type works. Large titles and item titles stay in Bricolage.

The web app has thirteen sizes (decisions 796 and 834), custom properties at the top of `apps/web/src/riso.css`. Every font size in that file is one of them, or an `em` of the text it sits in, and `apps/web/test/design.test.ts` fails on any other, so a size that fits none is a decision, not a number. The membership card is the exception: it is drawn in units of its own width.

| Token | Size | Used for |
| --- | --- | --- |
| `--text-overline` | 11 px | A label in capitals: a rail's heading, a card's kind, a group in the sidebar, a tab's name on the phone |
| `--text-meta` | 12 px, 13 px on a phone and under a finger | Source, time and counts |
| `--text-small` | 13 px | A second line: a row's summary, a hint, a caption |
| `--text-label` | 14 px | Buttons, chips, navigation |
| `--text-body` | 15 px | The interface's sentences and fields |
| `--text-title` | 16 px | An item's title in a list or a card; a field's text under a finger |
| `--text-prose` | 17 px | The Librarian's words and quotes, in Spectral |
| `--text-reading` | 19 px | An article, an Encyclopedia page, a draft |
| `--text-reading-l` | 22 px | An article whose reader chose Large (Small is `--text-prose`) |
| `--text-heading` | 20 px | A section of a page; a rank, a large figure |
| `--text-display-s` | 24 to 32 px | An entry's title in a pane (where the entry is the page, it is `--text-display-l`, decision 901) |
| `--text-display-m` | 32 px | A page's title where room is short, and a draft's |
| `--text-display-l` | 32 to 44 px | A page's title, and an article's |

- **Metadata steps back by its ink** (decision 797). `ink-muted` is lighter than `ink` by 1.6 to 1 or more and still 4.5 to 1 on `paper` and `paper-raised`; metadata is set at weight 500, not bold. It never sits on a tinted surface. On a phone, and under a finger, metadata is 13 px, so little of a page is smaller than that: only labels in capitals.
- **One set of tokens, six copies.** The web app, the landing page, the admin portal, the bench, the connector's sign-in pages and the extension each hold a copy of the tokens they print, because each has a stylesheet of its own. `scripts/tokens.test.ts` reads every colour a surface declares under a token's name against `docs/design/riso-tokens.json`, in light and in dark, so a copy cannot go stale unseen (#408). A copy that differs on purpose is named in that test with its reason; none does today.
- **Headings inside text that is read** follow the text's size: `h2` at 1.15em, `h3` at 1em, deeper ones at 0.9em, so none is smaller than a deeper one. A quotation there keeps the text's ink, beside a pink rule.
- **A section of a page has one heading** (decision 799): an `h2` at `--text-heading`, weight 800, in sentence case ("Up next", "Topics", "Pitches"). The name of a thing inside a section is at `--text-title`. A rail, a strip or a group has a **label** instead: `--text-overline` in capitals, in `ink-muted`. Nothing is set in large capitals.
- **Back is one control** (decision 799): the round arrow that opens a page's bar, named "Back to" and the place for a screen reader. An item, an Encyclopedia page, a draft and an entry keep their bar in reach while the page scrolls; a Collection, which is a list, leaves it at the top of the page, with the Collection's menu at its other end.

Both web fonts are under the SIL Open Font License and are bundled in the Apple apps.

## Platforms

| Surface | Navigation |
|---|---|
| Web, desktop | `plate` sidebar with halftone dots: the four sections (Reading, Reference, Periodicals, and the Librarian with its Bulletin, Chat and Encyclopedia under it), then Collections and the Writing desk, with counts (decision 850), Add and Search at the top and the account menu at the bottom (decision 296); Library list with the Up next rail beside it; reader with a sticky toolbar and the text alone; Details opens the item's details as a right rail from 1280 px, a sheet over the right edge below that (decisions 301, 753) |
| Web, tablet upright (801 to 1100 px) | The sidebar folds to a 72 px rail of icons (Add, Search, the four sections, Collections, the Writing desk and the account's avatar; the Librarian's icon is marked on any of its three places), its names kept for screen readers; the account menu opens beside it (decision 753) |
| Web, mobile | Top bar with search and Add; tab bar of Reading, Reference, Periodicals, Librarian and More (decision 850; More opens a sheet that rises from the tab bar and holds Collections, the Writing desk and the account menu, decision 904), whose places draw no page title of their own, with a dot on Periodicals and Librarian while something is new there; Up next as a strip of cards above the Library's list; reader with its toolbar at the top (back, Done, Archive, Details, More); the bars step away while a page for reading scrolls down; Details opens the details as a sheet over the text (decisions 301, 753, 789, 791, 792) |
| Web, signed out | No shell: a welcome card on the plate with the full lockup and one form (decisions 297, 581) |
| iOS | Large title, system search field, tab bar on `paper-raised` (Library, Periodicals, Encyclopedia, Librarian, Desk) with the current tab on a pink pill; reader toolbar (Aa, highlight, ask the Librarian, Done); Done and Archive are swipes on Library rows |
| macOS | Source list on `plate`, unified toolbar, list and reader |

Every page starts at one left edge (decision 795). Beside the sidebar the content has a margin of 56 px (5% of a narrow window, never under 16), and a page starts where a page of 1180 px in the middle of that room would: at the margin in a window of up to 1548 px, further in on a wider one. Pages differ only in how far they reach to the right, and there are two widths: 760 px to read at (`--page-reading`), and 1180 px (`--page-wide`) for a page with a second column, such as the Library with Up next, an Encyclopedia page, a draft, and the reader with its details open. So the title is in the same place on every page: 312 px from the left of a 1440 px window. Three pages keep the middle instead: the reader while its details are closed, a column of the measure (570 px at the medium size, decision 834) with nothing beside it; Periodicals, whose panes run from edge to edge; and the signed-out card, which has no shell. A video's page is the reader's at the width to read at, 760 px, so its player has a page's width while the text under it keeps the measure (decision 836). `apps/web/test/design.test.ts` measures where every screen of the harness starts at 1280, 1440 and 1920 px.

A page that splits into panes counts them from the width it has beside the sidebar, not from the window's: the sidebar takes 256 px of a wide window and 72 px of an upright tablet's, so the window's width says little about the room a page has. Periodicals does (decision 786): three panes from 1130 px of page, two from 780, one below, and text that is read beside another pane keeps a column of 520 px or more. `apps/web/test/design.test.ts` measures the column at the harness's sizes and at the widths between them.

A page with a rail beside its text puts the member's own first (decision 822). An Encyclopedia page's text is followed straight by the comment box, and its rail reads, from the top: related pages, the member's notes, the comment threads, the Sources, the revisions. A source is listed once for each item: the numbers it is cited under, its title, where it sits and when it was true, and its highlights and notes folded behind their count ("2 highlights and 1 note"). A draft's sources are listed the same way under the numbers its text shows, `[source 2]`, one entry for each citation (decision 838). A list that only supports the page is cut to five with a button for the rest ("Show all 40"), as a Topic's items are. Under 1100 px the rail follows the text in the same order.

## Dates and ages

One way of saying when, for the whole app (decision 831, `apps/web/src/when.tsx`):

- How long ago something happened is relative for a week: "just now", "12 min ago", "3 h ago", "2 d ago". After a week it is the day, "Dec 9", and "Dec 9, 2025" once the year is not this one.
- A day that is not an age (a deadline, an invitation's last day, the day a task is due) is that same day form. The day that dates what a source says always names its year, this year too ("Dec 9, 2026"): the day a cited source was published, and the day an article was published in the pane that opens it in Periodicals, whose row in the list says its age.
- A day named in a sentence has its month written out: "It will be gone for good on 18 January 2027.", "The Librarian is resting until 1 January." The API writes the same sentences for Chat and for mail that way.
- The exact moment ("Dec 9, 2026, 7:00 AM") is the `title` of the `time` element, so a pointer finds it, and its `dateTime` says it to a machine. A date is never broken across two lines.
- A list under day headings (the activity log, and Chat's conversation since decision 903) heads each day "Today", "Yesterday" or the day by its name, and its rows say the time of day.
- The order of a date's parts and the clock (12 or 24 hours) are the reader's own, from the browser. The day in a sentence is the exception: it is day, month, year for everyone, as the API writes it.

## States

Every page shows exactly one of these while it is not ready (decision 295), from `apps/web/src/Layout.tsx`:

- Loading: halftone skeleton rows in `skeleton`, announced as "Loading…".
- Failure: the error in `danger` inside a 2px `danger` frame, with Try again when the load can be retried. Being offline is no fault (decision 832), and neither is an app that cannot be reached: the page says so as a status, in `ink-muted` inside an `ink-line` frame, with the same Try again. A thing that is not there (an item that was deleted, an address that is not right) is said in the same quiet frame, and since asking again would find the same nothing it offers "Go to your Library" in place of Try again (decision 906).
- A failure is always a sentence of the app's (decision 906): the API's own where it gave one, otherwise "Ink & Wit could not answer just now." or "Ink & Wit could not be reached. Check your connection." A member never reads a status number, "Request failed" or the browser's "Failed to fetch".
- Where a failure is said depends on what failed (decision 907). A page, or a part of one, that could not be loaded says so in the place of what did not load, with Try again there. Something a member did in the reader, on an Encyclopedia page or on a draft that did not work is said in a notice, which stays until it is closed (decision 908 for the last two): the page is long, and a line above its title was out of sight of the control that was pressed.
- An address the app has no page for shows "Nothing here" with the empty state's dashed frame and "Go to your Library". A page that breaks while it is drawn shows "This page could not be shown" in the failure frame with "Reload the page"; what broke goes to the console. Both stand inside the shell (decision 906).
- Empty: a dashed frame with one line on what the page is for and its first action. Where the line says to add something, the action is the button that adds it: the empty Reading shelf and an empty All offer "Add a link or a file". A library that holds nothing at all shows its welcome on Reading instead, three cards with the same Add in the first (decision 848).

A state keeps the place of what it stands in for (decision 832). The Library, drawn again in the same tab, keeps the counts on its tabs while its list is read and when it cannot be, and holds Up next's room with bars, also on the way from another of its tabs to Reading, so nothing under or beside it moves when the page is back. It keeps the shape only, in the page's memory and for the member it was read for: never an item or a title, which may be gone by then. The first draw knows nothing and guesses nothing.

The drop overlay, shown while a link or a file is dragged over a page that takes one, covers the window 12 px in from its edges, not the page's column.

## Keyboard

`/` opens Search and `n` opens Add from any page, never while typing (decision 298); `z` does what the newest notice offers, which is Undo (decision 827). A skip link leads to the content. Menus and dialogs close on Escape and give focus back to what opened them; menu items move with the arrow keys. A dialog also closes on a click on the dimmed page beside it, and the page behind it does not scroll while it is open; the Add dialog stays open on such a click while it holds links or files that would be lost (decision 830). A More button says whether its menu is open and names what it opens; it does not claim the menu role, because its items are ordinary buttons and links. A menu opens below its button, or above it where there is no room below, as on the last rows of a list over the phone's tab bar (decision 784). The focus ring is 3px at a 2px offset everywhere: `focus` on paper, and `on-plate` white on the plate (the sidebar, the phone's top bar and the skip link), where the pink is 1.3:1 (decision 781).

## Touch

Where the pointer is a finger (`pointer: coarse`: a phone, an iPad), every control answers a press over 44 by 44 pixels or more, and no control's area is cut short by its neighbour's (decision 788). The rules are one block at the end of `apps/web/src/riso.css`; with a mouse nothing changes.

- A field or a select is drawn 44 tall, with its text at 16 px, because Safari on the iPhone zooms the page in on a field with smaller text. A title edited in place (a draft's title) is a field too, and keeps its own larger size; it is one line that grows, so a long title wraps and is never cut (decision 908).
- A row of filters that does not fit a phone scrolls sideways, on one line, and runs to the screen's edges, so what is cut off there shows that there is more (Search, decision 838). It does not wrap into rows above what it filters.
- In a list a row's one small button stands beside its words. Two buttons with words on them (Restore and Delete permanently in Deleted, Send a test and Remove on a device) stand under the row's words, so the title keeps the row's width (`wide-actions`, decision 839).
- A button keeps a shape smaller than its hit area: 40 px tall, a small one 36, an icon button 40 across, a chip that is pressed 32. The hit area grows around the shape to 44 (an `::after` on the control), into room that the control's margin or its row's gap keeps free.
- Tabs, the places of More's sheet, menu items, the sources of Periodicals, and the label of a checkbox or a radio button are 44 tall. A box is drawn at 20 px.
- In a list, the title's hit area is all of the row's text. The site's name under a Library row's title is text on every screen (decision 820), not a second link 14 px tall: the reader and the row's More menu open the original.
- Words that act (Dismiss, Discuss, Correct, Forget) have no shape to keep, so their row is 44 tall.
- A link in a sentence stays text, as WCAG's target size rule allows: its line sets its height. A citation's number takes its line's height and a finger's width around the figure.

`apps/web/test/touch.test.ts` opens every screen of the harness as a phone (every state) and as an iPad both ways up, and presses around each control by asking the browser what is under each point, so an area grown by `::after` counts and one covered by a neighbour does not. A control under a layer the app opens on purpose (a dialog, a menu, the phone's sheet behind More, the reader's details as a sheet: `OVERLAYS` in the test) is left out; anything else that covers a control, a sticky bar or a positioned card, fails the test. It also fails when a phone page scrolls sideways. The harness draws its phone and tablet sizes with touch on, so the pictures show these sizes.

## The phone's bars

On a phone the top bar, a page's own toolbar and the tab bar are 173 px of a screen 844 tall. They are there to move about, and they step aside for what is read (#360).

- **Pages for reading** (an item, an entry of Periodicals, an Encyclopedia page) put all three away while the reader scrolls down, and the first scroll up of more than a nudge (32 px) brings them back (decision 789). They are also back within 96 px of the page's top, at its end, where Done is the next move, when focus enters one of them, and they stay while a menu is open in one. A page that opens where the reader left off keeps its bars: only a scroll that follows a touch, the wheel or a key counts. The bars slide in 0.2 s, or jump where motion is reduced. A list keeps its bars. A page for reading calls `useBarsAway` (`apps/web/src/bars.ts`), which marks the document; `riso.css` moves the bars, and only at phone width.
- **The places of the tab bar** (Reading, Reference, and the Librarian's Bulletin, Chat and Encyclopedia) draw no page title on a phone: the tab bar names the place, and the title is still said to a screen reader (decision 791). Periodicals keeps its title, which shares its row with Subscribe and the page's menu. Pages reached from More keep theirs.
- **Up next** above the Library's list is a strip with a small label, and cards of at most two lines of title and two of reason, so the list starts in the first 300 px.
- **The tab bar's dots.** Periodicals carries a dot while entries are unread, and Librarian while the Bulletin has new cards: pink in an ink ring, 10 px, at the icon's shoulder, with the count said to a screen reader (decision 792). The sidebar gives the numbers; the tab bar has no room for them.
- **An entry's toolbar** is one row: Back, Save, previous and next, and More, which holds Mark as read or unread, the other version and Open original (decision 790). Previous and next are the icon set's chevrons, up and down, always both and always in the same places; the one with nowhere to go is drawn as a button that cannot be pressed (decision 901). It folds this way wherever the article has no room for the whole row: under 540 px, or under 630 px once the entry is saved (`BAR_NEEDS` in `PeriodicalsArticle.tsx`).

`apps/web/test/design.test.ts` scrolls the three pages for reading as a phone and measures how much of the window the bars cover, and where the Library's list and the Bulletin's cards start.

## The tab's title

Every page names itself in the browser's tab (decision 785): what is open, then its place, then the app's name, such as "Agent scaffolding · Encyclopedia · Ink & Wit". The shell names the place from the address (`apps/web/src/title.ts`), so a page has a title while it loads; a page that shows one thing (an item, an Encyclopedia page, a Periodicals entry, a source or folder, a Collection, a draft, a Library view other than Reading, a search) adds its name with `usePageTitle`. On staging the last part is "Ink & Wit staging", as in the manifest.

## Components

Button, Chip, QueueCard, SidebarNav, TabBar, DisplayTitle, Highlight and Note are specified in the artifact, each with guidelines and a live preview in both themes. Milestone 15 adds, in the web app: PageHeader, Loading, Failure, Empty and Menu (`Layout.tsx`).

A page of settings is written in one hand (decision 839). What a setting means stands under its heading or its field as a hint, in `ink-muted` at `--text-small` and the text's own weight. A field is in the display face whatever its height, a text area as a one-line field; only a draft's body, which is read while it is written, is in the reading face. A thing the owner can act on in a setting (a device that gets notifications) is a row as an item is: its name, a line under it, and its moves as small buttons at the row's end. The keyboard shortcuts are listed where the device has something that can hover, which is where it is taken to have a keyboard.

A setting saves by itself (decision 825): a choice when it is made, words when their field is left or typing has stopped for a moment. What became of the save is said after the field's own words, in `ink-muted` at `--text-small` ("Saving…", then "Saved"), so nothing on the page moves; a save that failed is a line in `danger` under the field, with the reason and "Try again". A page of settings has no Save button. A measure the owner reads at a glance, such as how much of an interest the Librarian brings, is a bar of five steps in `ink`, never a score.

A notice is what the app says after something was done: "Marked “…” Done." with Undo, what a drop saved, an item restored, a link copied, what a draft's bar did, a change the API refused (decision 827), and what could not be done in the reader, on an Encyclopedia page or on a draft (decisions 907 and 908). All of them have one place, at the foot of the window on the page's left edge, and across the screen above the tab bar on a phone, so a notice never moves the page and is in sight wherever the page is scrolled to. It is a card on `paper-raised` with the `ink-line` frame and the offset shadow: one line, at most one button and one link, and a cross with no ring to close it. It leaves after eight seconds, stays while the pointer or the keyboard is on it, and stays until closed when it says that something went wrong. A page calls `notify` (`apps/web/src/notify.ts`) and draws no notice of its own; an answer that belongs to a form ("Saved", decision 825) stays beside the form.

A page of settings too long to read as one shows a part at a time (decision 826), and the address names the part. On a wide window the parts are a list beside the part: plain links in `ink` at `--text-label`, the one that is shown on `paper-raised` with an `ink-line` line inside its edge, as the open source is in Periodicals. The page keeps its title, and each section of the part its heading. Under 900 pixels the parts are a list of their own, quiet rows on hairlines with a line in `ink-muted` on what each holds, and a part is a page: the round arrow back opens its bar, its name is the page's title, and the section heading that would repeat the title is not drawn.

A progress bar is a thin `ink-line` outline on `paper`, filled with the same `ink-line` (decision 780). The reader's is a line of that ink, 3 pixels tall, along the foot of its bar and over the bar's hairline, with the time the rest takes in `ink-muted` beside the moves where there is room; while a phone's bars are away, the same line runs across the top of the window, under the status bar (decision 828). A button that cannot be pressed is a solid `hairline` outline on a `skeleton` fill with `ink-muted` words and the not-allowed cursor; a note is a sticker with a solid `pink` edge; a notice is a tinted block with a solid `ink-line` edge on its left (decision 793). A `fieldset` groups fields and draws nothing itself: no frame, fill or shadow (decision 783). A placeholder is `ink-muted` at full strength (decision 782).

A button is as wide as its words (decision 908), at the start of its line, or at the end of the line of the field it sends. A button as wide as its box, with its words at the left, reads as a field that cannot be typed in. The one button of the signed-out card is as wide as the card.
