# Product specification

## Purpose

One place to capture anything worth coming back to, read it well, mark it up, and have the system turn it into an encyclopedia of what the owner knows, without manual upkeep.

Version one is built for a single owner. The system is multi-tenant from the start. Anybody can make an account while the admin has sign-up open (decision 1254); the admin invites people by e-mail, every member has a few invitations to give, and anyone may ask for an invitation on the landing page, which the admin answers in the admin portal (milestone 19). There is no open sign-up, billing or onboarding.

Success test for version one: the owner uses nothing else for 30 days.

The concept was realigned with the owner on 08/12/2026 (decisions 203 to 232). The Library's shelves, Up next, the Add dialog, drag and drop and the generated API client are built (milestone 11), and so are the Encyclopedia (milestone 12), Chat with Bulletin cards (milestone 13) and media captures (milestone 14). WebMCP is built too (milestone 17, decision 323; see `docs/architecture.md`).

## Principles

- **The API is the product, and front ends plug in.** Every capability is an operation in one API contract. The web app, the extension, later Apple apps and outside agents are clients of it, and no rule lives in a front end.
- **Web first.** The web app is complete before any other front end is started.
- **The Librarian owns the Encyclopedia, and the owner owns Collections.**
- **The owner moves things, and the Librarian suggests.** Mark as read, Archive and Delete happen when the owner does them or tells the Librarian to. The one automatic move, items untouched for 30 days aging into the Archive, is logged and can be undone.
- **The owner's words outweigh the model's.** Highlights and notes rank above generated summaries, and every sentence on a generated page cites its source.
- **Organic growth.** Structure appears when the material calls for it. The design works with one item and with 10,000.
- **Everything is reversible.** Every action of an agent role is logged with its reason and can be undone. An item is deleted for good only by the owner's own hand. Anything else that was deleted (a tag, a note, a highlight, a page) can be brought back for 30 days and is then gone, and the log itself goes back a year ([What is kept](retention.md), decisions 962 and 963).

## Vocabulary

Use these names in code, API and UI. Plain words for core actions; the library analogy for everything the agent roles do.

| Term | Meaning |
|---|---|
| Ink & Wit | The app's name (decision 570), with the tagline "Read widely. Think for yourself." Ink is the published world the owner collects; wit is what they make of it. "Library" stays the name of the shelves and of the code. How to use the name is in [brand.md](brand.md) |
| Item | Anything saved: article, video, audio, tweet thread, PDF, EPUB, repo or tool |
| Save | The one-tap act of adding an item |
| Add | The dialog and the drag and drop that save links and files in the web app |
| Shelf | Where an item sits: Reading, Reference, Read or Archive. Every item is on exactly one |
| Reading | The shelf of items the owner means to read, watch or listen to |
| Reference | The shelf of items the owner uses rather than reads: repos, tools, and anything kept as reference |
| Read | The shelf of items the owner has finished, a video or a recording too. The action "Mark as read" moves an item there and "Mark as unread" takes it back; what is still on Reading is "Unread" (decision 1183) |
| Archive | The shelf of items the owner archived or left untouched for 30 days, kept and searchable; and the owner's act of moving an item there. Its stored value is `stacks`, from its old name |
| Up next | The Librarian's ranked few from the Reading shelf, five at most, shown in the Library |
| Snapshot | The permanent copy of an item's original content, taken at save time |
| Highlight | A marked passage in an item, or a captured image, PDF region or video moment, with an optional note |
| Collection | A manual grouping, managed only by the owner. Many-to-many, like a playlist |
| Encyclopedia | The body of pages the Librarian compiles from everything the owner reads |
| Page | One Encyclopedia page. Its kind is source, Topic, concept, technology, organisation, person or answer, or one the Librarian adds |
| Topic | A page that gives the overview of a subject. Items are filed under Topics automatically |
| Comment | The owner's correction, suggestion, mark or question on a page, which the Librarian acts on |
| Link | A typed relationship between two things in the library |
| Rendition | A derived form of an item: summary, key points, transcript, and later audio or diagrams |
| Librarian | The agent role that maintains the library, writes the Encyclopedia and finds new material |
| Chat | The owner's continuing conversation with the Librarian |
| Bulletin | The board of cards for what the Librarian finds and does |
| Card | One thing on the Bulletin: a recommendation, an Acquisition, an insight, a contradiction, a suggestion, a set of changes, or a recall question on something the owner highlighted |
| Acquisitions | Content the Librarian suggests, as Bulletin cards; enters the library only when accepted |
| Publicist | The agent role that pitches things for the owner to write |
| Feeds | The section with the owner's feed subscriptions. Entries are not items until saved. Code and addresses say `periodicals`, its old name |
| Membership | The owner's preferences and notes to the agent roles |
| Report a problem | A member's act of sharing one page with the admin for 30 days, so that a problem with it can be looked at. The only way the admin reads anything of a library (decisions 763 and 847) |
| Writing desk | Where the Publicist's pitches and the owner's drafts live |

"Queue" and "concept page" are retired names (decision 223), and so are "Periodicals" (now Feeds) and "Stacks" (now Archive, decision 1182) and "Done" (now Read, decision 1183). Code, routes, addresses and stored values keep `periodicals`, `stacks` and `done`.

## Information architecture

The app has four sections (decision 850): Reading, Reference, Feeds and the Librarian. Reading and Reference are the Library's two halves, what the owner means to read and what they keep to look things up; Feeds are the owner's subscriptions; the Librarian holds the Bulletin, Chat and the Encyclopedia it writes.

| Section | Entry | What it is |
|---|---|---|
| | Add | One dialog: paste one or more links, or drop or choose a PDF or EPUB; a feed is subscribed to, a repo or tool goes to Reference, anything else to Reading |
| | Search | One box across items, highlights, notes, transcripts and pages |
| Reading | Reading | The Reading shelf with Up next, and two more views: Archive and All (`/`) |
| Reference | Reference | The Reference shelf, a list of its own (`/reference`) |
| Feeds | Feeds | Subscriptions and their entries (`/periodicals`) |
| Librarian | Bulletin | The board of cards |
| Librarian | Chat | One continuing conversation |
| Librarian | Encyclopedia | The Librarian's pages |
| | Collections | The owner's own groupings, below the four sections with the six most recent |
| | Writing desk | Pitches and drafts, below the four sections |
| Footer | Membership, Activity, Deleted | Settings, the full action log and the trash. An admin's menu also has **Admin portal**, a link to the site where the models, invites and background jobs are set ([Admin portal](admin-portal.md)); the app has no admin page (decision 871) |

In the sidebar the Bulletin, Chat and the Encyclopedia are listed under the Librarian's name, which leads to the Bulletin. Where the sidebar has no room for them (an upright tablet's rail, a phone), each of the three has a switch at its top to the other two. On a phone the tab bar is Reading, Reference, Feeds, Librarian and More, and More opens a sheet from the tab bar with the rest: Collections, the Writing desk and the account menu.

There is no Queue, Acquisitions, Topics or Concepts screen: Up next, Bulletin cards and Encyclopedia pages replace them. The Archive is a view of Reading, not a screen of its own.

## The item model

Every saved thing is one item with these properties:

- **Type:** article, video, audio, tweet, PDF, EPUB, repo, tool.
- **Shelf:** Reading, Reference, Read or Archive. At save the system puts repos and tools on Reference and everything else on Reading; the owner can move an item between the two.
- **Progress:** how far the owner has read, watched or listened. It is a measure only and never changes an item's shelf.

How an item changes shelf:

| Move | Who | From and to |
|---|---|---|
| Mark as read | The owner: a button on the web, a swipe on a phone | Reading to Read |
| Archive | The owner | Reading or Reference to the Archive |
| Aging | The Librarian, automatically | Reading to the Archive, when the owner has not touched an item for 30 days, whether or not it was started |
| Keep as reference, Move to Reading | The owner | Between Reading and Reference |
| Move to Reading; Mark as unread from Read | The owner, also by opening an item the Librarian resurfaced | The Archive, Reference or Read to Reading |
| Delete | The owner | The Archive, or an item's menu, to Deleted; restored or deleted permanently from there |

Only the owner's own actions reset the 30 days: opening, reading further, highlighting, adding a note, adding to a Collection. Being ranked in Up next does not. A Reference item never ages. Nothing is deleted or dismissed for age.

The Librarian makes the other moves only when the owner tells it to, in Chat or in a comment.

Each shelf is a signal to the Librarian. Every item is evidence for the Encyclopedia from the moment it is saved, at low weight while it is unread or in the Archive, and at a middle weight on the Reference shelf. Read is the strongest signal: it raises the item's key points to full weight, beside the owner's highlights and notes. Archive is a clear "not now". Aging is a weak "interesting at a glance, not enough to read", and the Librarian may resurface such an item when the owner finishes or highlights something closely related.

## Capture

- **Surfaces:** Chrome extension, iOS share sheet, macOS share sheet, and the web app.
- **Flow:** one tap, no questions. A brief confirmation offers optional Collection chips (with suggestions) and a note field, then disappears. Saves made offline queue and sync. In the extension's card a library of eight Collections or fewer shows each as a chip; a larger one shows the page's own, the suggested ones and the three used most recently, and one field finds any other by name or makes a new one (decision 905).
- **Add dialog (web):** one field for links, a drop area and a file picker; on a phone, or a tablet without a mouse, the files are one button, since nothing is dropped there (decision 911). Several links pasted at once are each saved. As links are pasted, Add asks what each one is and lists them with what Save will do (decision 851): a feed's own address is subscribed to in Feeds, and so is a site's front page that names a feed; a repo or tool goes to Reference; anything else goes to Reading. Each link's choice can be changed before Save, between Reading, Reference and, where the link is or names a feed, subscribing to it. A link that cannot be checked (offline, a site that does not answer within eight seconds) is saved as before. After Save the dialog says what went where, with a link to Reference or Feeds. A file chosen again is listed once, and the dialog says it was already listed. A click beside the dialog closes it, unless it holds links or files that would be lost (decision 830).
- **Drag and drop (web):** dragging a link, a list of links or a file over the Library, the Encyclopedia or a Collection shows a full-page drop overlay; releasing saves. Dropping on a Collection also adds the item to it.
- **Page capture:** the client sends the rendered page where it can, so paywalled and script-heavy pages are captured as the owner saw them. The server fetches only as a fallback.
- **Snapshot:** every item gets a permanent snapshot.
- **Tweets:** the whole thread by the author, quoted tweets, images and videos are one item. Read through the X API, a video plays in the text and a GIF repeats silently (decision 1044); saved with the extension, a video is its poster. An article linked from the tweet is saved as its own item and linked to it. A link alone is enough: the server reads the post, its thread and an X Article through the official X API, once for every member (decisions 666 and 667).
- **Video and audio:** every item gets a transcript.
- **Podcast episodes (decision 852):** an episode is saved as audio, as a video is saved as video. A link to an episode on Apple Podcasts is looked up in Apple's public podcast directory for its audio file, title, show and notes, also when the extension sent the page. A link from another podcast app, or an episode's own page, plays what the page names (`og:audio`, a player card that streams audio as on Overcast, an `<audio>` element or its structured data; decision 853), and a link to the audio file is the file. An episode saved from Feeds keeps the audio its feed attaches, with the feed's notes as its text. An episode plays as soon as it is saved, before its transcript.
- **Uploads:** PDF and EPUB files.

The three ways in are the owner's own saves, Feeds, and the Librarian's Acquisitions.

## The Library

- **Views:** Reading has three tabs, each with its count: Unread (the default), Archive and All; Reference is a section of its own, one list with no tabs and no Up next, and its old address (`/?shelf=reference`) leads there (decision 850). All includes items marked as read and names each row's shelf. All has filters: one row of selects for the shelf (Read included), the type and the Collection; they are kept in the address and the All tab returns to them after switching tabs (decisions 309 and 313). The list keeps its place and width whether or not Up next is beside it, and an item's Back button returns to the Library view the owner was last in (with its filters), Reading by default. On the way back the tabs keep their counts and Up next keeps its room while the list is read again, so nothing jumps when it is there (decision 832). An empty Reading shelf, and an All with nothing saved, offer "Add a link or a file".
- **Order:** newest save first.
- **A library that holds nothing**, on its shelves or in Deleted, welcomes its member on Reading with three ways to fill it, each with the one thing to press: Add, the Chrome extension (its page in the Chrome Web Store where the environment has one, the guide to installing it elsewhere) and the connector for an assistant (its address with Copy, and the guide). On a phone, or a tablet without a mouse, the second way is sharing from another app, with the guide to the share sheet, since no Chrome extension is installed there (decision 911). It is gone once anything is saved, and Membership keeps the extension and the connector under Extension and assistants (decision 848).
- **Progress:** a row shows a thin progress bar at the end of its line of metadata once the item is really started, from a tenth of the way through (decision 820): one glance at an item leaves a few per cent, and a sliver on every row says nothing. Reference, which is looked up rather than read through (decision 313), and items marked as read have none. Reaching the end of an item never moves it; the reader then offers Mark as read, and the row shows a full bar and "Finished?", wherever the owner has scrolled back to since. In the reader, a line along the foot of its bar fills as the text is read and stays in sight at any depth; while a phone's bars are away it is drawn across the top of the window. Where the bar has room (not on a phone) it also says how long the rest takes ("12 min left"). Video and audio have their player's line instead, and Reference has none (decision 828).
- **A row has one link**, its title, which opens the reader. The site's name under it is text (decision 820); the reader and the row's More menu open the original.
- **A save that failed:** its row is titled by the page's address (without the scheme), says why the page could not be read, and offers Retry, which saves the address again so the server reads the page once more (decisions 752 and 792). A file that could not be read has no Retry. The item's own page offers the same Retry, with Open original and Delete, and then waits for the page as for any save; its bar has no Mark as read or Archive, since nothing was read (decision 828). When the address turns out to be kept as another item, the page says so and links to that item.
- **Up next:** a block of up to five beside the list on desktop and above it on a phone, with a one-line reason each. It ranks the Reading shelf, may include an archived item worth a second look, and is re-ranked whenever the Library changes. It is a choice, so it never takes more than half of the shelf: a shelf of four gets two, a shelf of one gets none, and the list beside it keeps every item with its moves (decision 821). An item counts as started from a tenth of the way through, as on its row, and a started item's reason says why it is worth going on with ("37% in, and it matches your Topic AI agents"), not only how far the owner is. It is never a Bulletin card.
- **Row actions:** the shelf's main move (Mark as read, Mark as unread or Move to Reading) on the row; the other moves (Archive, Keep as reference), Add to Collection, Open original and Delete in the row's menu, on every shelf (decisions 300 and 467); each move can be undone at once: a notice at the foot of the page says what was done and offers Undo for eight seconds, also by the key `z` (decision 827). The reader offers Add to Collection too.

## Reading

- **Reading view:** clean typography in lines of about 66 characters, with code blocks preserved exactly, syntax highlighted, horizontally scrollable and copyable. The reader sets the text's size (Small, Medium or Large) and may ask for wide lines of about 80 characters, under More in the reader or in Membership (This device, Reading); the choice is kept on the browser and holds for articles in the reader and in Feeds (decision 834).
- **The reader's bar:** the way back, how far along the text is, the shelf's moves (Mark as read and Archive), Details and More. On a phone narrower than 390 px the bar keeps its first move and the others are under More, and a PDF's "Capture a region" is under More on any phone, so the bar never reaches past the window.
- **Highlighting and links (web):** selecting text with a mouse or trackpad highlights it at once, and a small panel next to the highlight offers a note or takes it back. A selection that overlaps an existing highlight is not highlighted by itself, so no second highlight is made by accident; the Highlight button appears. The same goes for a selection on a PDF page. With the setting off (Membership, Reading), a Highlight button appears next to the selection instead. On a touch screen the selection is dragged out with the system's handles, so the Highlight button waits until the selection keeps still and appears at the bottom of the screen, clear of the system's own menu. Clicking a link in the text offers Add to Library or Open in new tab, next to the link. A panel closes on Esc or a press anywhere else, and has no Close button of its own (decision 835).
- **PDF:** original pages displayed with highlights drawn on top. Extracted text is used for search and enrichment.
- **EPUB:** reflowed through the reading view, with its images.
- **Video and audio in the text (decisions 1040 to 1043):** any item may hold videos, recordings and embeds, each where its author put it. Nothing of a player loads until it is pressed: a file shows its poster and the browser's controls, a YouTube or Vimeo video its poster with "Play on YouTube" or "Play on Vimeo". Starting one pauses whatever else plays on the page. A file that does not play gives way to its poster and a link to where it lives. What the app cannot play (a Spotify player, a CodePen) is a card with its name and a link. What is said in one is part of the text (decisions 1049 to 1053): the transcript is folded under the player, is searched, summarised and highlighted like the rest, and a passage or a highlight in it plays that player from its time. The first three in an item on the Reading shelf are transcribed by themselves; under any other, **Get the transcript** asks for it. A Vimeo video has none, and nothing in Feeds has. See [Mixed media in one item](mixed-media.md).
- **Video and audio items:** player with the transcript under it; highlights are made on the transcript and carry timestamps. A video's page is 760 px wide, and on a wide window the player and Capture this moment stay at the top while the transcript scrolls, never taking more than about half of the window's height. What the visual pass saw is a list of rows above the transcript, each with the time it plays from (decision 836). Under an audio or video file's player: Back 15 s, On 30 s and the speed (0.8× to 2×, kept per browser), and the same moves from a phone's lock screen and headphones (decision 852). An episode's file plays from its own host. A transcript whose model answer broke off part way keeps what came before, and the reader says that lines may be missing, with **Make it again** (decision 616). A visual pass whose answer broke keeps the scenes it has and says under them that some may be missing, with **Run it again** (decision 917).
- **Long recordings in the text:** one of ten minutes or more plays with the same moves as an episode, and a video or a recording that long starts where the member stopped, on any of their devices ([Mixed media](mixed-media.md), decisions 1055 and 1056).
- **Diagrams, posts and gists in the text (decisions 1059 to 1063):** a figure drawn in the page is kept as a picture with its caption. Mermaid source is shown as its diagram, with **Source** beside **Copy**; one that cannot be drawn shows its source. Highlights and search are on the source. A quoted post of X, Bluesky or Mastodon is a quotation with its author and link, and a gist is code; one the page held only as a frame or a script is a card with a link.
- **Figures in the text (decisions 1064 to 1066):** the first four figures of an item on the Reading shelf (pictures with a caption, and drawings kept from the page) get a generated description, so that search, the summary and the Librarian know what a chart shows. The reader does not show it: a screen reader hears it for a picture whose page gave no alt text. Any other picture is described when it is captured.
- **Progress:** scroll position in articles and EPUBs, the page in PDFs, playback position in video and audio. A video or an episode opens where it was left, and at its beginning once it was played to its end; a link to a moment opens at that moment. A place in something the text plays is kept beside it and moves no progress.
- **Report a problem:** a page's menu, and a page that could not be read, offer **Report a problem**. It asks what is wrong (optional, 500 characters at most) and shares that one page with the admin for 30 days: its address, the copy that was saved, the text read from it and where reading it went wrong. Nothing else in the library is shared. The page then says "Shared with the admin until" with the day, and whether the admin has opened it yet, with **Stop sharing** beside it. The share is a line of the activity log, by "You", and its Undo stops it too. The admin is not shown a page while it is in Deleted, and the share ends when the page is deleted for good (decision 847).
- **Language:** English interface. Content in any language; summaries, key points and "why this matters to you" are written in English, short and scannable (decision 550); search works across languages.

## Highlights and notes

- One highlight style with an optional note. No colours and no manual tags.
- **In the details** a highlight is its quote and one More menu: pressing the quote shows the passage in the text, and the menu holds Add note or Edit note, Remove note and Delete highlight. An item's own note has the same menu. The Collections there are chips while the library has eight or fewer; beyond that the item's own and the suggested ones are chips, and a field finds any other by name or makes a new one (decision 835).
- A highlight is a text passage, or a capture: an image in an article, a region of a PDF page, or a moment in a video (its time, with the transcript around it). A capture gets a generated description so it can be searched. A moment in a YouTube video has no picture, on any surface: the video model watches the seconds around it and describes what is on screen, and the moment plays from its time (decision 421). A moment in a video file the library serves also keeps the frame on screen, which the page draws without asking anything. A video in the text of any item has moments too, offered under it once it was played: they keep the time and the words around it, never a picture, and opening one plays that video (decision 1054).
- The snapshot is the canonical text. Each highlight stores the quoted text and its surrounding context.
- In Chrome, the extension lets the owner highlight on the live page and shows existing highlights there by re-finding the quoted text: after a click on its button or its shortcut, since it reaches a page only through `activeTab` (decisions 505 and 506). Its Highlight button appears where the pointer let go, under the selection's last line or over its first, on none of the selected words (decision 905).
- Highlights inside code blocks keep line breaks and indentation, and mark the code alone: the room before an indented line is not painted.
- Notes attach to a highlight, an item or a page. There are no standalone notes.
- Highlights and notes feed the Encyclopedia the moment they are made, whatever shelf the item is on.

## Organisation and search

- **Collections** are created, named, filled and emptied only by the owner. The list of Collections says how many items each holds. A Collection's page is its name, what it holds and its items, as rows like the Library's; Rename, Not for publication and Remove Collection are in its More menu (decision 837). The Librarian treats a Collection as a signal of what the owner is working on, and may suggest: Collection chips at save, and Bulletin cards that add items when accepted.
- **Topics and tags** are automatic.
- **Search:** one box combining keyword and meaning-based matching across items, highlights and captures, notes, transcripts and pages, with filters for type, Topic and Collection. A result says why it was found ("Matches your words", "Matches the meaning") only where the results differ in it (decision 833). Asking the Librarian a question is a separate action: under the results, and where nothing was found, a link opens Chat with the searched words in its field, for the owner to finish and send (decision 838).

## Intelligence on every save

Each saved item receives (unless marked "do not process"): extraction, summary, key points, "why this matters to you", tags, Topics, an embedding, a shelf, a triage score for Up next, and a source page in the Encyclopedia.

Each highlight is linked to related highlights, items and pages. Links are typed from an evolving catalogue that starts with: supports, contradicts, extends, example of, implements, part of, made by. Every link carries a one-sentence explanation and the quotes it rests on. The Librarian may add a relation type when a pattern recurs. A page lists a link under how it reads from that page: "Implements" on the page it starts on, "Implemented by" on the other (decision 833).

## The Encyclopedia

The main output of the system: pages the Librarian compiles and keeps current from everything the owner reads, modelled on the "LLM wiki" pattern. Sources stay immutable; pages are the compiled, interlinked layer on top.

- **Only the owner's sources:** no sentence comes from the model's own knowledge or from the web. A gap is filled by suggesting Acquisitions, which count once accepted.
- **Language:** pages are written in English; quotes stay in their original language.
- **Ownership:** the Librarian decides which pages exist, what kind each is, how they link, and when to split, merge or retire them. The owner steers by commenting and through Chat and does not edit pages. The owner's notes on a page sit in their own section and are never rewritten; a note there is its words and one More menu (Edit note, Remove note), as in the reader's details.
- **Page kinds:** a catalogue the Librarian maintains, starting with source (one per item), Topic, concept, technology (a product, service, tool or standard), organisation, person and answer (a saved Chat answer). A page appears only when the material supports it: a person page needs several sources about that person, not an author's byline.
- **Structure:** a graph, not a tree. A page can sit under several others through typed links (a service is part of a platform, made by a company, an example of a concept).
- **Evidence:** highlights and notes first, then the key points, summaries, transcripts and scene descriptions of finished items, then Reference items, then unread items and anything in the Archive. Every source counts, and reading it raises its weight. Every sentence of a generated page cites the highlight, note, capture or item it rests on. A page built only from unread sources is marked as a first sketch above its text, not in it.
- **Writing:** a page reads like a good encyclopedia entry: about its subject, direct and brief, never about the owner, the library or whether a source was read (decision 560).
- **Deleting a source:** its source page is retired, its citations are removed and the Librarian revises the pages that cited it; these changes are listed under the Bulletin's Recent changes. Restore reverses this. On a source page the item's own actions are offered; elsewhere the owner comments, and the Librarian deletes the item if the comment says so, or else offers Delete in its reply.
- **Live pages:** a snapshot is the page as saved. The library does not re-check live pages; it learns of a change from the owner's note, comment or new save.
- **Media:** pages embed captures as figures with their citation. A video moment opens the player at that time.
- **Comments:** the owner comments on a passage, a page or a Topic: a correction, a suggestion, a mark ("key point", "I doubt this") or a question. The Librarian answers with a new revision and a reply, and the thread closes; a reply from the owner reopens it. The page shows the answer as soon as it is written. When the comment asks to archive, drop, mark as read or delete an item, the Librarian makes that move ("this repo is deprecated, drop it" on the page or on a passage, "retire the repo" or "shelve this article" archives; "delete", "remove", "trash" or "get rid of" deletes; "drop the second paragraph", "the second paragraph is wrong, drop it", "the repo link is dead, drop it", or "this repeats the summary, drop it" on a quoted passage, is about the page, not the item), and the thread lists each item it moved with Undo, and Delete for an archived item.
- **Revisions:** every change to a page keeps the previous revision for a year and can be undone (decision 963).
- **Upkeep:** the Librarian checks pages in rotation for contradictions, stale claims, orphans and gaps, and turns gaps into web searches.
- **Dated claims:** each source on a page shows when what it says was true: the day it was published, or the day it was saved when it gives none. A claim that can change says when it held ("As of March 2025"), and when sources from different times disagree, the page keeps both with their dates.
- **Scale:** built to grow from one item to 10,000. The Librarian retrieves the pages a change touches instead of reading an index of everything, and rewrites only those.
- **A page:** the text, with the comment box straight under it. Beside the text (under it on a narrow screen) are, in this order, related pages, the owner's notes, the comment threads, the Sources and the revisions. A source is listed once for each item, with the numbers it is cited under, and its highlights and notes folded behind their count. A Topic page lists five of the Topic's items under the comment box, and all of them on request (decision 822).
- **Home:** the Encyclopedia's first screen is a field, the kinds of page, then what the Librarian wrote lately. The field finds a page by its name as it is typed (decision 902): the pages whose name holds every word typed, among the kind chosen, in place of the rest of the home, with a way into the search of what the pages say, which Enter takes. What is typed is in the address (`?find=`), so the way back from a page found returns to what was found. Without anything typed the home shows what the Librarian wrote lately: up to six pages under Recent changes, each with the sentence that says what it is about and a line on what changed ("Concept · new material added, tidied up · 5 changes this week · 3 h ago"). A page is listed once however often it was revised. The index of Topics follows, without a Topic that has no item and no page yet, and the pages that changed before the six come last as plain rows (decision 829).

## The Librarian

An always-on agent role, one per user.

- **Does:** writes and maintains the Encyclopedia; maintains tags, Topics and links; ranks Up next; moves unread items untouched for 30 days to the Archive; reads the feeds; follows references cited in highlighted passages; searches the web for what takes the owner's own reading further (starting from their items, highlights and pages, never from a Topic name alone); proposes Acquisitions; answers questions about the library.
- **Autonomy:** full over the Encyclopedia, tags, Topics and links. On its own, the most it does to an item is move it to the Archive, and it never changes a Collection. Three conditions always hold: every action is logged with its reason, every action can be undone with one tap (what it deleted, for 30 days), and no item is permanently deleted except by the owner.
- **On instruction:** "never on its own" is the rule, not "never". When the owner tells it to, in Chat or in a comment, the Librarian archives items, marks them as read, changes Collections and deletes items. Delete moves items to Deleted; emptying Deleted stays the owner's own control. An instruction from an outside assistant is treated as a question only.
- **Chat:** a single conversation with 7 days of scrollback. The owner asks, instructs and steers there. Answers fit the question (a quick question gets a few sentences), show only the finished answer (what the Librarian does meanwhile is shown as steps), and list each cited item or page once under Sources, with how many of its highlights were used (decision 314). Answers cite pages, items and highlights, and may add what the Librarian knows or finds on the web, labelled as coming from outside the library. A good answer can be saved as a page, and a standing instruction is kept in the Librarian's notes in Membership.
- **Bulletin:** a board of cards. Kinds: recommendation, Acquisition, insight, contradiction, connection, source suggestion, Collection suggestion, Encyclopedia update, changes, question. A recommendation is posted only when something already in the Library or the Archive has suddenly become more relevant; routine ranking stays in Up next. Nothing the Librarian posts on its own is generic: every card and Acquisition names what in the library it is about and says what in it it means, and primers and overviews are never suggested. Every card has its actions and "Discuss", which opens Chat with the card as the subject. A card that only tells something (an insight, a contradiction, a connection, an Encyclopedia update, a question) has one way off the board, "Noted"; a card that asks for a decision also has "Dismiss", which takes it off the board without one (decision 823). A card leaves the board when acted on or dismissed, and an untouched card fades after 7 days; both stay in a card history. A card is new until the board has shown it for a moment: the sidebar, the phone's tab bar and the installed app's icon count the new cards, so they count what is unread. The board is one list on hairlines, newest first, and only the newest card is framed, while it is new. What the Librarian changed is not a card on the board: the Bulletin's Recent changes tab lists the activity log, newest first, each change with Undo (decision 315). The log reads by day, each change with its time, who made it and why. It can be read for one place (the Library, the Encyclopedia, Feeds or the Writing desk) and for one role, and the choice holds for the whole log, not only for what is loaded. Three or more changes of one kind to one thing on one day are one row, which says how many and between when and opens into each of them with its own reason and Undo (decision 824). The Activity page in the account menu is the same log. A card about an item shows the item, not its highlights again as loose quotes; a card about highlights quotes them as quotations, a long one cut until asked, and the items and pages it names are a quiet line of links, so nothing but the actions looks like a button. A card that left the board looks done: quieted words, and a stamp and coloured edge saying how it ended (Accepted in green, Declined in red, Noted, Dismissed or Faded); in a Chat answer, where it stands alone, it also has a dashed frame. A contradiction or connection is raised once: one about the same highlight, or two of the same items or pages, as a card of the last 180 days is not posted again, and at most two of each kind wait on the board (decisions 512 and 513). At most one push notification a day, off by default; each browser that should receive it is turned on in Membership's "This device" (decision 528). The installed app's icon shows the number of new cards.
- **No duplication:** a card is one record. Automatic work posts only to the Bulletin. A card the owner asks for in Chat is shown in the chat and on the board, and acting on it in one place updates the other. Plain conversation stays in Chat.
- **When cards appear:** every addition updates the Encyclopedia, and a card appears only when that update finds something notable. There is no scheduled briefing. Synthesis and upkeep run once a burst of activity settles, not per item. Housekeeping is not a card: the day's changes are recorded together and listed under the Bulletin's Recent changes.
- **Acquisitions:** suggestions arrive as cards with the reason for each, and the card shows the items, highlights or pages each one builds on. They enter the library only when the owner accepts. A decline is remembered; a card that fades untouched is not a decline.
- **Fair use:** the owner pays for what the Librarian uses, so the admin sets a monthly allowance for each member and a ceiling for everyone together ([Accounts](accounts.md#fair-use), decisions 767 and 840). At 80% of a member's allowance the Librarian stops discovery, upkeep passes and optional insights. At 100% work on request waits too (Chat, page writing), and only the summary of a new save continues. At 200% that waits as well, until the month turns. Saving, reading and search always go on. A member sees no amount, share or setting, only one line when the Librarian is resting: "The Librarian is resting until 1 January. Saving, reading and search go on as always." The admin also sets how much a member may keep in files (decision 870). At that limit an upload, a file behind a link, a recording for a transcript and a capture's picture find no room, with one line that says so; links still save.

## Feeds

- Subscriptions to RSS, Atom and JSON Feed sources.
- Entries live in Feeds and are not items. The Librarian reads all of them and promotes its picks to Acquisition cards. The owner can browse and save directly.
- Entries expire 30 days after they arrive, read or not, unless saved or promoted.
- Sources are built on a connector framework so that other source types can be added later without changing Feeds or the Librarian.
- Feeds is a reader for them, with Feedbin as the model (epic [#152](https://github.com/davidmat/inkandwit/issues/152), `docs/periodicals-reader.md`). On a wide screen it has three panes: sources and folders, the entry list, and the open entry. With less room the sources wait behind the list's title, and on a phone the list and the entry are separate screens.
- An entry is read in the app with the item reader's typography. Its content is kept as blocks, never as the feed's HTML. When a feed sends only an opening, the entry opens as its page, read by the Library's own extractor without a model; when the page cannot be read, the feed's version stays with the reason and "Open original". Each entry has a Feed and Full page toggle, and each source a content setting: Automatic, Feed or Full page.
- The owner's reading is its own state, apart from the Librarian's. Opening an entry marks it read, unlike an item of the Library, which only the owner marks (decision 1183); Mark as unread and Mark all as read (after a confirmation) do what they say. The views are Unread (the default), All and Saved, and every count is the owner's unread entries. There are no stars: Save is how an entry is kept, and it becomes an item.
- Sources can be renamed, filed in one folder each, and imported from or exported to OPML. A video entry plays in the reader; podcast audio and video get a player.
- Feedbin's keys work in Feeds and are listed in Membership: `j` and `k` or the arrows, `m`, `s`, `v`, `c`, `Shift+A`, `r` and `Escape`.
- What is new shows without a reload: the open page looks each minute and offers new entries above the list, and a round arrow checks for more at once. No row moves or leaves while the owner reads, and on a phone Back leads to where the list was (decisions 1680, 1681 and 1686). Unsubscribe asks first (decision 1682).
- Entries cannot be highlighted. Selecting text offers "Save to highlight", which saves the entry and opens the item.
- Subscribe takes any address on a site and finds its feeds (decision 1010): it lists each with its format and newest entries, and the owner ticks the ones to follow. A feed's own address is subscribed to at once.
- When a site has no feed, Subscribe offers to make one from the page: a model works out once how the page lists its articles, and from then on what is new there arrives like from any feed ([Generated feeds](generated-feeds.md), decision 1012).

## The Publicist

A second agent role on the same runtime, with its own instructions and Membership section.

- **Pitches:** an angle, why now, and the highlights and notes that support it. A pitch is headed by its topic in a few words, and each item it rests on is named once, with its passages under its name (decision 838). Volume scales with how much the owner has read and highlighted, and is zero in quiet periods.
- **Drafts:** a starter draft is produced only on request. The owner edits in a simple drafting view on the Writing desk. A claim's source is shown in the text as a number, `[source 2]`, and the Sources list beside the text gives each source under its number; typing a source's number cites it again (decision 838). A draft saves itself: its words when typing stops for a moment, and its page says "Saving…", "Saved" or "Not saved" at its top. What was typed is kept in the browser until the Library has it, so a closed tab, a reload or a lost network costs no word, and what could not be sent goes when the network is back. A draft that was changed or deleted elsewhere meanwhile is left as it is: what was written becomes a draft of its own, and the page says so (decision 1540).
- **Formats:** X post or thread, LinkedIn post, long-form article (outline first).
- **Sources of pitches:** highlights, notes and Encyclopedia pages, such as an insight or a contradiction. Material marked "not for publication" never reaches the Publicist, including page sentences that rest on it.
- **Grounding:** every factual claim links to a highlight or source in the library. Drafts separate what a source says from what the owner thinks. The Librarian checks this before a pitch is shown.
- **Publishing:** the Publicist never posts. Drafts leave through copy or the share sheet.
- **Off-limits:** any Collection or item can be marked "not for publication" and is then never used. An item marked "do not process" is never used either, because everything the Publicist makes comes from a model (decision 701).
- **After publishing:** the owner can mark a draft as published and paste its link, so the topic is not repeated.

## Membership

Membership shows one part at a time, and the address names it, so a reload, a copied link and Back open the same part (decision 826). The parts are the card, The Librarian (its settings, the Notes to the Librarian and the followed sources' account settings), About you (what the Librarian knows about the owner, and the interest profile), The Publicist, The Librarian's runs, Invitations, Extension and assistants (where the Chrome extension is found and the address of the connector for an assistant, decision 848), Account (the e-mail address, the ways to sign in and deleting the account) and This device (installing, notifications, offline copies, appearance, reading and, where the device has a keyboard, the keyboard shortcuts; decision 839). On a wide window the parts are a list beside the part that is shown. On a phone and an upright tablet Membership is the card over that list, each part with a line on what is in it, and a part is a page of its own with a way back.

- The membership card, which is what Membership opens on: the owner's name, the month they joined, their member number and what the library holds (items, highlights and Encyclopedia pages), with a barcode on the back. It catches the light as the pointer or the phone moves, and turns over (decision 390).
- Structured settings: interests, exclusions, how bold the Librarian may be, push notifications, followed sources, Publicist preferences. There is no budget to set: what the Librarian may use is the admin's to decide (fair use, above). Each setting saves by itself: a choice when it is made, words when their field is left or typing stops, and the field says "Saved" after its own words. There is no Save button, and a save that fails says why and keeps what was typed (decision 825).
- A free-text "Notes to the Librarian" box.
- Recall cards on or off: now and then the Librarian asks a question on something the owner highlighted, and the card's answer is that highlight; how well the owner remembers decides when it is asked again.
- What the Librarian knows about the owner: facts, events with their dates and tasks with their due dates, kept when the owner mentions them in Chat or a comment (quoting their words) or written here. The owner can mark a task done, and forget any of them. Standing instructions stay in the Notes to the Librarian.
- A view of the interest profile the system has learned, which the owner can correct. It shows the ten strongest lines, wanted or not, and all of them when asked. A line shows how much of it the Librarian brings as a bar of five steps, from much less to much more, and where that comes from ("learned from 14 signals" or "set by you"). "More of this" and "Less of this" set the owner's correction; the one that is chosen shows as chosen, and choosing it once more goes back to what was learned (decision 825).
- The Librarian's runs: what each did, and how much of what it wrote is found in the sources it cites. What a run cost is shown to the admin only.
- "How the Encyclopedia is organised": the conventions the Librarian keeps for its pages, which the owner can read and comment on.
- Invitations: how many the member has left, a field for the e-mail address of the person they invite, and what became of each invitation they sent. An invitation is e-mailed, says which member it is from, works once and stays open for 14 days; one that expires or is withdrawn comes back. The admin sets each member's supply (decision 808, [Accounts](accounts.md)).
- E-mail address: the account's address and whether it is confirmed. It is changed by a link sent to the new address, and is used only for messages about the account itself (decision 807).
- Ways to sign in: the account's passkeys, each with the day it was made, when it last signed in and whether it is kept in a passkey manager or on one device, and the Google account that opens the account, where it has one. A member adds a passkey or, where the admin turned Google on, a Google account, and removes one while another way in remains, which signs out their other devices. A change asks for the passkey first while the account has one; an account that signs in with Google alone continues with Google instead. It also says what gets them back in if every way is lost: a link sent to the confirmed address, asked for with "Lost your passkey?" on the sign-in card (decisions 813, 814, 816 and 817, [Accounts](accounts.md)).
- This device: whether Ink & Wit is installed on the device in use, with Install where the browser lets a page offer it (Chrome and Edge) and one line on how elsewhere (Safari: Share, then Add to Home Screen; on the Mac, File, then Add to Dock). The app never offers to install by itself (decision 521).
- Download everything, under Your data: the whole library as ZIP archives, with Markdown to read, JSON for the rest and the files as they were saved (decision 965, [Accounts](accounts.md#download-everything)).
- Ask about your data, under Your data: a question, a correction, a deletion, a restriction or an objection, answered by the admin within a month (decision 966, [Accounts](accounts.md#ask-about-your-data)).
- Delete your account, at the end of Account: a member types the account's name, the account closes at once and everything in it is deleted 30 days later. Signing in within those days offers to keep it. An admin's account cannot be deleted there (decision 803, [Accounts](accounts.md)).

## The installed app

The web app installs as an app on the Mac's Dock, the iPhone's Home Screen and in Chrome or Edge (epic #131, decisions 520 to 522). Staging's is named "Ink & Wit staging". The app's icon offers Add, Search, Chat and Feeds as shortcuts, and a shortcut opens in the window that is already open. Every screen can be left with the app's own controls, as an installed app has no browser bar, and the phone layout keeps clear of the notch and the home indicator. A change of screen cross-fades the main pane, except with "reduce motion". The app's own files are kept on the device, so it opens at once and opens without a network. Offline, every list and item the owner has looked at opens as last seen, and the newest 100 items on the Reading shelf can be read with their highlights, PDFs and EPUBs included, even when never opened; Search, Chat, video and audio need the network. The shell shows "Offline", and a screen with nothing kept says "You are offline, and this is not kept on this device". What is kept belongs to the signed-in user: signing out removes it, and so does a session that ended elsewhere. Signing out needs the network; offline it says so and changes nothing. "This device" on Membership shows how much is kept and has "Remove offline copies". Saving a link, highlights and notes, reading progress and shelf moves also work offline: they show at once, a highlight with a dashed outline and a note with "Waiting to be sent", and are sent when the network returns, once each (in Chrome and Edge even with the app closed). A change the Library refuses by then is named in "1 change could not be applied". Signing out with changes still waiting asks first. Anything else says "You are offline. This needs the network." On Android and ChromeOS the installed app is in the share sheet: sharing a link to it opens Add with the link filled in, and nothing is saved until Save. On the iPhone a Shortcut does the same ("Save to Library", steps in [Getting started](getting-started.md)). On the desktop the installed app opens PDF and EPUB files ("Open with"), which are uploaded. An item's More menu and a draft have "Share", which uses the system's share sheet, or copies where there is none. A new version comes in without a word: one found as the app opens, before anything is touched, is used at once, and one found later never changes a screen the owner has started using but is used from the next screen they move to with a link (decision 602).

## External assistants and browser agents

- **MCP server:** lets assistants such as Claude and ChatGPT search, read items and pages, save, tag, highlight, annotate, add to Collections, ask the Librarian, read Bulletin cards, accept an Acquisition, read Feeds, subscribe to a feed, save an entry and comment on a page. They read and add only: they cannot archive, mark done, unsubscribe, dismiss or delete.
- **WebMCP:** where the browser supports it, the web app offers nine tools to the browser's own agent for the page the owner has open (search, save a link, read, highlight and note on the open item, read and comment on the open Encyclopedia page, ask the Librarian, read the Bulletin), under the same read-and-add rule and logged with WebMCP as their origin (decision 323).
- Every change either makes is in the activity log with its origin.
- What an outside assistant says to the Librarian is a question, never an instruction to archive, change a Collection or delete.

## Out of scope for version one

Importers from other services, export, sharing and public pages, Safari and Firefox extensions, Android, X or YouTube API sync, GitHub stars, a newsletter email address, text-to-speech by a model (the iPhone app reads with the phone's own voice, decision 1433) and other new renditions, related-items-while-browsing, learning the owner's writing voice, engagement tracking, billing and open sign-up.

Lay groundwork for these where the data model already allows (renditions, source connectors, behaviour events), and build none of them.
