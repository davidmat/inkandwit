# The feed reader

This is the analysis and specification for the epic "Periodicals as a feed reader" ([#152](https://github.com/davidmat/inkandwit/issues/152)). It is **built**: the feed parser and the feed corpus (decisions 446 to 448), storage and the API (decisions 449 to 452) and the reader in the web app (decisions 453 to 455). Where the build made the specification exact, "As built" below says how. The owner asked on 09/12/2026 for a real feed reader, where the whole article is read in the app, with Feedbin as the model.

The decisions behind it are numbers 430 to 445 in [decisions](decisions.md). The feeds it must handle are in the [feed corpus](feed-corpus.md).

## What Feeds was before this epic

Built in milestone 7 and restyled in milestone 15. This section describes the starting point; the parser, storage and API parts of it no longer hold (see the status above):

- **Feeds are read as plain text.** The parser (`packages/sources/src/feed/parse.ts`) reads RSS 0.9x, 1.0 and 2.0, Atom and JSON Feed, and turns every entry's content into plain text (`htmlToText`). Code blocks, images, links, lists and headings are lost at that point.
- **Entries keep a short summary and 20,000 characters of text.** The text is in `entries.content`; nothing shows it. No route returns an entry's content.
- **The screen is two panes**: sources on the left, entries as rows on the right (`apps/web/src/Periodicals.tsx`). A row is the source, author, date, the title as a link to the original page in a new tab, the summary, and Save.
- **There is no reading state for the owner.** An entry's `state` is the Librarian's: `unread` until the Librarian has read it, then `read`, `promoted`, `saved` or `expired`. The count beside a source is the entries that have not expired, not the entries the owner has not read.
- **Checks are sound.** Hourly, conditional (ETag, Last-Modified, a hash of the body), with back-off on failure, a lease per source and a limit of 200 new entries per check. An entry already seen is never touched again, so a corrected article keeps its first version.
- **Sources have no management** beyond Subscribe, Check now and Unsubscribe: no renaming, no folders, no import.

What already exists and is reused:

- **The canonical content format and the reading view.** Items are stored as blocks (paragraph, heading, code, list, quote, image, table, math) and drawn by `ReaderView` (`packages/reader`), with the reading typography, the code theme and KaTeX.
- **HTML to blocks.** `htmlToBlocks` in `packages/extractor/src/blocks.ts` converts an HTML tree to blocks, resolves relative links and reads code languages and math. It is what turns a feed's HTML into something the reader draws.
- **Page extraction.** `extract` (`@library/extractor/server`) takes a page's HTML and returns blocks with a quality score: site extractors, then Defuddle, then Readability. 163 of 163 corpus pages pass.
- **Saving.** `saveEntry` (`apps/api/src/acquire.ts`) makes an item from an entry through the normal pipeline.

## What Feedbin does, and what the Library takes over

Feedbin is three panes: sources, the list of entries, and the article. What makes it a reader and not a list of links:

| Feedbin | In this epic | How, or why not |
|---|---|---|
| The article is read in the app, in clean typography | Yes | The item reader's view, drawn from blocks (decision 431) |
| Full content: for a feed that sends only excerpts, the page is fetched and extracted (its `extract` service, Mercury Parser); a toggle per article, remembered per feed | Yes | The Library's own extractor; a setting per source and a toggle per entry (decisions 432, 433) |
| Unread and All views, unread counts, mark as read on opening, mark as unread, mark all as read | Yes | A read state for the owner, apart from the Librarian's (decision 434) |
| Starred | As Save | A saved entry is an item in the Library; a second kind of keeping would compete with it (decision 435) |
| Keyboard: next and previous, mark, star, open original, full content, mark all | Yes | Feedbin's keys where they are free (decision 439) |
| Updated articles, with a diff of what changed | Partly | A changed entry replaces its content; no diff view (decision 437) |
| Tags on feeds, renaming a feed | Yes, simpler | One folder per source, and a name of the owner's own (decision 438) |
| OPML import and export | Yes | It is how the owner's Feedbin subscriptions arrive (decision 438) |
| Feed icons | Yes | The icon the feed names, else the site's |
| YouTube channels, podcasts | Read, not managed | A video entry shows the player, an audio or video enclosure the browser's player with the app's Back 15, On 30 and speed under it (decision 915); no playback position, no podcast section |
| Recently read | No | The All view shows read entries for their 30 days |
| Search and saved searches | Search, since 01/01/2027 | The words of titles and sources, in the list on screen (decision 1688); no saved searches, and entries are not in the library's search until saved |
| Actions (rules that star, mark read or notify) | No | The Librarian reads every entry and promotes its picks |
| Newsletters by e-mail, Mastodon, sharing services, image proxy, themes and fonts | No | Out of scope; the reading settings are the item reader's |
| Finding a site's feed with a choice of candidates | Yes, since 22/12/2026 | "Finding a site's feeds" below ([#153](https://github.com/davidmat/inkandwit/issues/153)) |

What stays the Library's own and Feedbin does not have: entries are not items and leave after 30 days (decision 53), the Librarian reads them all and proposes Acquisitions, and Save moves an entry into the library with highlights, enrichment and the Encyclopedia.

## Specification

### Vocabulary

No new names. A **Source** is a subscription and an **Entry** is one incoming piece, as in the product spec. "Read" and "unread" in the web app mean the owner's reading. The Librarian's progress is never shown as read or unread.

### The parser keeps the content

The feed parser returns an entry's content as HTML, not as text.

- `FeedItem` and `EntryDraft` gain `html`: the entry's content as the feed carried it, as an HTML string. The order of preference is the full content (`content:encoded`, Atom `content`, JSON Feed `content_html`), then the summary (`description`, Atom `summary`, JSON Feed `summary` and `content_text`). Plain text becomes paragraphs.
- HTML that was escaped twice (`&amp;lt;p&amp;gt;`) is decoded once more when the first decoding yields no element and the text still holds escaped tags. Atom `type="xhtml"` content is serialised from its elements, without the wrapping `div`.
- Relative addresses resolve against `xml:base`, then the entry's link, then the feed's address.
- `FeedItem` also gains `updated` (the entry's own modification time), `image` (the lead image: `media:thumbnail`, `media:content` with an image type, an image enclosure, JSON Feed `image`), and `enclosures` (address, type, length: RSS `enclosure`, Atom `link rel="enclosure"`, `media:content`, JSON Feed `attachments`).
- Feed level: `icon` (Atom `icon` and `logo`, RSS `image`, JSON Feed `favicon` and `icon`).
- The plain text the Librarian reads (`summary`, `content`) is still produced, from the same HTML, so the Librarian's reading does not change.
- Identity is unchanged: the feed's id, else the link, else a hash of title and date. The feed corpus pins it (see below). An entry without a link is kept all the same, and opens where it can be found: an id that is a web address, its first file, or the feed's site.
- An item's own `itunes:image` is its picture, and a recording carries its `itunes:duration` and the address of the finished transcript its feed names (`podcast:transcript`, WebVTT or SRT).
- Everything the parser tolerates today stays tolerated; the fixtures in `packages/sources/test/fixtures` keep passing.

The parser must pass the [feed corpus](feed-corpus.md): 120 feeds of the technical sphere, saved in the repository. The milestone 7 parser read 108 of them as expected; the other 12 showed five gaps, now closed (all 120 pass):

- Entities in attribute values are not decoded, so a link whose `href` holds `&amp;` gets a wrong address (Daring Fireball, Slashdot).
- Only the first of several authors is kept (several `dc:creator` or Atom `author` elements).
- Authors in `dc:creator` inside Atom (arXiv) and in `itunes:author` (podcasts) are not read.
- An author written as "Name (address)" keeps the address.
- The description and thumbnail in `media:group` (YouTube) are not read.

### Entries are stored as blocks

- The API converts an entry's `html` to canonical blocks when the entry is stored, with a new export of `@library/extractor/server` that parses a fragment and runs `htmlToBlocks` on it with the entry's address as the base. `packages/sources` does not depend on the extractor.
- Raw feed HTML is never sent to a client and never stored: the blocks are the only form. Scripts, styles, forms and frames have no block, so they cannot reach the reader (decision 431).
- Images whose declared width or height is 1 or 0 are dropped (tracking pixels).
- A new table, `entry_contents`, holds the blocks: one row per entry and origin, where the origin is `feed` (what the feed sent) or `page` (what was extracted from the entry's page), with the word count, the extractor's name and version for a page, when it was made, and for a failed page fetch the reason and time. Blocks over 500,000 characters of JSON are cut at a block boundary.
- `entries` gains `read_at` (when the owner read it; empty means unread), `content_kind` (`full`, `excerpt` or `none`, see below), `image`, `enclosures` and `content_hash`.
- When an entry expires, its rows in `entry_contents` are deleted, as its text is cleared today. A saved or promoted entry keeps them for the 30 days it stays visible in Feeds.
- Entries stored before this change have no blocks. Their feed version is made on first opening from the feed's next check when the feed still lists them; otherwise the reader shows their stored text as paragraphs.

### A changed entry is updated

Today `ON CONFLICT DO NOTHING` keeps the first version for ever. From now on, when a check finds an entry it already has (same key) with a different `content_hash`, the title, author, summary, text and feed blocks are replaced, and `updated_at` moves. The read state, the Librarian's state and the expiry do not change, and an expired or removed entry stays as it is. There is no diff view and no "Updated" section (decision 437).

### Full or excerpt

Each entry is classed when its feed is read (decision 440), by the rule in `packages/sources/src/feed/kind.ts` (decision 446), in this order:

- `full`: a post without a title (Mastodon, Bluesky, a micro-blog), however short.
- `none`: no text and no image, or only aggregator links ("Comments", "Article URL: … Comments URL: …"), or four words or fewer that end without a full stop (a category, a version tag).
- `full`: an entry with an audio or video enclosure (a podcast, a YouTube video): the media is the piece.
- `excerpt`: the text ends in a truncation mark: an ellipsis (not one that shortens an address), "Continue reading", "Keep reading", "Read the full story", "Read full article", "best seen on the website", a closing "Source", or a closing "The post … appeared first on …" after at most two paragraphs.
- `excerpt`: every entry of a feed whose entries were cut to one length: at least four entries with titles, a median of 40 to 300 words, the longest at most 1.35 times the shortest.
- `excerpt`: a summary without a full-content element, under 90 words in at most two paragraphs, with no heading, list, code, table, quote or image; or full content under 50 words in one paragraph of text with none of those.
- `full`: everything else, an entry that is one image (a comic) included.

The corpus shows where it is hard: a link blog sends whole posts of 30 words, a news site sends five opening paragraphs as full content, one site ends whole posts with "Read more", and an abstract of 200 words is the whole piece for one site and an opening for another. The rule is measured on the [feed corpus](feed-corpus.md), where every feed is labelled by hand: at least 90% of the corpus entries must be classed like their label, and it classes 94.4%. Changing the rule is fine as long as the corpus test passes; the labels change only when one is wrong.

A wrong class costs little: the toggle in the reader shows the other version, and the source's content setting overrides the rule for good.

### The full article

An entry has up to two versions: what the feed sent, and the page it links to, extracted.

- Each source has a **content setting**: `auto` (the default), `feed` or `page`. With `auto`, an entry classed `full` opens as the feed sent it, and an entry classed `excerpt` or `none` opens as its page. `feed` and `page` always open that version. This is Feedbin's remembered toggle, made explicit.
- The reader has a toggle between "Feed" and "Full page" for the open entry. It changes that entry only; the source's setting is changed from the source's menu.
- The page version is made **when an entry is first opened**, in the request: `GET /entries/{id}/content` with `origin=page` fetches the entry's address, runs `extract` with the stages site, Defuddle and Readability, stores the result and returns it. Later openings read the stored row.
- No model and no Browser Rendering are used for entries: no repair stage, a plain fetch only. Reading Feeds costs nothing against a member's monthly allowance, and nothing of an unsaved entry is sent to a model provider beyond what the Librarian already reads. Saving the entry still runs the whole pipeline ("Saving an entry", below).
- The fetch follows the feed check's rules: the connector's user agent, 5 MB at most, 15 seconds, public hosts only (`isPublicHost`), redirects followed and checked (`publicFetch`, decision 709).
- The page version is accepted when extraction succeeds, is not thin, and has at least as many words as the feed version. Otherwise the reader keeps the feed version and says "The full page could not be read", with "Open original". A failure is remembered for an hour so a reload does not fetch again.
- While the page is being fetched the reader shows the feed version, then replaces it; the scroll position returns to the top only if the owner has not scrolled.
- Entries are not fetched ahead of reading. If opening proves too slow, prefetching the newest entries of `page` sources is a follow-up, not part of this epic (decision 433).

### Saving an entry

A save takes what Feeds already holds (`apps/api/src/from-feed.ts`, decision 1625):

- **An episode**, an entry with an audio enclosure, is saved from its feed and not from its page (decision 852): its notes with their links, headings and lists, its picture, its recording, and the transcript the feed names, which is read before a model is asked for one.
- **An entry without an address of its own** is saved from its feed's text, each as an item of its own.
- **Any other entry** is saved from its page. When that page cannot be read (a bot check, a page that is gone) and the entry is classed `full`, the item keeps the feed's text, and its first line says so.

What is saved from a feed is never shared work (decision 999), because a feed may be the member's own.

### Read state

- Opening an entry in the reader marks it read. Selecting it with the keyboard opens it, so it marks it read too.
- "Mark as unread" and "Mark as read" on the open entry and on a row's menu. An entry marked unread by hand is not marked read again until it is opened anew.
- A row's menu marks the entry, saves it, marks the loaded rows under it as read ("Mark older as read") and opens the original, without opening the entry (decision 1687).
- "Mark all as read" for the current list (everything, a folder or a source), at once and with Undo; more than 500 entries cannot be named for Undo, so those are asked about first, with the count. It marks only entries that arrived before the list was loaded.
- Saving an entry marks it read.
- An entry the keyboard only passes on its way is not marked read: it is once it has been the open one for a fifth of a second (decision 1685).
- Three views: **Unread** (the default), **All** and **Saved**. The view is kept in the address (`?view=`), and the last one chosen is remembered on the device.
- The count beside a source, a folder and "All entries" is the unread entries that have not expired. The count on the Feeds line of the sidebar is the same total.
- Entries still expire 30 days after they arrive, read or not, unless saved or promoted. The empty state says so.
- Read state is written to the change log like every other entry change, and the iPhone app reads and changes it ([The iPhone app](apple-app.md), decision 1108).
- The Librarian's reading is untouched: `state` keeps its five values and the Librarian's queries keep reading `state = 'unread'`.

### Sources

- **Name.** The owner can rename a source; the feed's own title is kept beside it and comes back when the name is cleared.
- **Folder.** A source has at most one folder, a plain name. Folders group the sources list, show a combined unread count, can be collapsed, and can be picked like a source. A folder exists as long as a source names it. A folder's menu: Rename (every source of it moves in one request), Take apart (with Undo), Mark all as read and Check now (decision 1689).
- **Icon.** The icon the feed names, else `/favicon.ico` of the site. The address is stored on the source and the image is loaded by the browser, like the images in articles.
- **Content setting**, as above.
- **Import and export.** "Import OPML" takes an OPML file, subscribes to every feed in it that is not already subscribed, takes the outline's text as the name when it differs from the feed's title and the parent outline as the folder, and reports per feed: added, already subscribed, or refused with the reason. In the report a feed's name keeps its line, and a reason too long to stand beside it goes under it (decision 909). First checks run through the queue as for any new subscription. "Export OPML" downloads the subscriptions with their names and folders.
- OPML belongs to the feed connector: the connector interface gains optional `importList` and `exportList` operations, and the API and the web app stay generic (the boundary test in `packages/sources`).
- The sources and the folders are listed by name, without regard to capitals or accents, as in the iPhone app.
- The source's menu: Rename, Folder, Content, Check now, Unsubscribe. Unsubscribe asks first, naming the source and how many of its entries are unread (decision 1682).

### API

All through `CONTRACT` and the generated client, as for every route.

| Route | What it does |
|---|---|
| `GET /entries` | Gains `view` (`unread`, `all`, `saved`; default `all`, so existing callers do not change), `folder` and `q` (each word is in the title or the source's name, decision 1688). An entry gains `readAt`, `contentKind`, `image`, `sourceTitle` and `sortAt` (the time the list is ordered by, decision 1680); the answer gains `asOf`, the server's time |
| `GET /entries/{id}/content` | The entry's blocks. `origin` is `auto` (the default: the source's setting decides), `feed` or `page`. Answers the blocks, the origin served, the word count, whether the other version exists or can be made, the enclosures, and the reason when the page could not be read |
| `POST /entries/{id}/read` | Body `{ "read": true }` or `false` |
| `POST /entries/read` | Marks all as read: optional `source` or `folder`, and `before`, the `asOf` of the list's first page, so entries that arrive while the owner reads are not marked. Or `ids` (500 at most) with `read`, which marks exactly those, as read or as unread (decision 1443). Answers how many it marked and, for a whole list of 500 or fewer, their `ids` |
| `POST /sources/folder` | Body `{ "folder", "name" }`: every source of the folder gets the new name, or leaves it where `name` is null (decision 1689) |
| `POST /sources/check` | Checks sources now: one (`source`), a folder's (`folder`) or all of them, in one request. Answers the `sources` it asked for, which leaves out those checked in the last five minutes unless one was named (decision 1681) |
| `PATCH /sources/{id}` | `title`, `folder`, `content` |
| `POST /sources/import`, `GET /sources/export` | A connector's import and export, by `kind` |
| `GET /sources` | A source gains `feedTitle`, `folder`, `content`, `iconUrl`; `unreadCount` becomes the owner's unread count |

The MCP server's `list_entries` returns the new fields because it shares the type; no MCP tool is added or changed in this epic. WebMCP tools are unchanged.

### The web app

- **Three panes where there is room**: sources and folders, the entry list, the article. The panes are counted from the width the page has beside the sidebar, not from the window (decision 786): three from 1130 pixels, two from 780 (the entry list and the article, with the sources behind the list's title, which opens them in the list's place), and below that one at a time, as on a phone, where the list and the article are separate screens and the article has previous and next. The article's text keeps a column of 520 pixels or more whenever it shares the page.
- **Routes.** `/periodicals` (all sources), `/periodicals/sources/{id}`, `/periodicals/folders/{name}`, and the open entry as `/periodicals/entries/{id}` with the list it came from kept in the search parameters, so a reload and the back button keep both the list and the article.
- **The entry list.** Rows of source icon and name, title, a one-line summary, and the age. Unread rows are set in the ink colour with a pink dot; read rows are muted. The open row is marked. More rows load on scroll.
- **The article.** The source's name and icon, the title as a link to the original page, author and date, then the content drawn by `ReaderView`, read-only. In a pane the title is `--text-display-s`; where the article is the page (one pane: a phone, an upright tablet) it is the item reader's title, `--text-display-l`, so it stands clear of the headings of its own text (decision 901). A video entry from YouTube shows the player the item page uses; an audio or video enclosure shows the browser's player with the app's moves under it, as a saved episode has them: Back 15 seconds, On 30, the speed (kept per browser, shared with the reader) and the lock screen's controls (decision 915). It keeps no place, which saving the entry does. Videos, recordings and embeds in the entry's text are drawn as in an item's (decision 1041), except one that already plays above it. Other enclosures are listed as links.
- **The article's toolbar.** Save (or "Saved · Open in the library"), Mark as unread, the Feed and Full page toggle, then Open original, previous and next as icons, on one row (decision 786). Previous and next are drawn from the icon set, never as letters, and stand together in fixed places: at an end of the list the one with nowhere to go is drawn and not offered, so a press where next was never lands on previous; an entry opened with no list around it has neither (decision 901). Where the article has no room for that row (under 540 px, or under 630 px once the entry is saved and the row says where; a phone, and for a saved entry an upright tablet), the row keeps Back, Save (or "Saved"), previous and next, and a More menu holds Mark as read or unread, "Show the full page" or "Show the feed's version", "Open in the library" for a saved entry and Open original (decision 790). On a phone the bars step away while the entry scrolls down (decision 789).
- **Highlights stay in the library.** An entry cannot be highlighted. Selecting text in an entry offers "Save to highlight", which saves the entry and opens the item. Carrying the selection over as a highlight is a follow-up, not part of this epic.
- **Keyboard**, on the Feeds screens only, shown in the existing shortcuts help: `j` and `k` or the arrow keys for next and previous, `m` read or unread, `s` save, `v` open original, `c` Feed or Full page, `Shift+A` mark all as read, `r` check for new entries, `Escape` back to the list where the article is its own screen. `/` and `n` keep their meaning from the shell.
- **States.** Loading, empty (nothing unread: "You have read everything", with a link to All), a failing source, a page that could not be read, an entry that has expired while open. The last two are said in the quiet frame, with Open original: neither is a fault (decision 909). When nothing of Feeds could be loaded, the page says so once, under its title, with one Try again for all of it.
- **Nothing subscribed.** The page is its empty state alone (decision 901): what Feeds is, Subscribe, and Import for each kind of list a connector reads. No list title, no tabs, no Mark all as read and no panes stand over nothing, and the header offers nothing, since the empty state does. The header's Subscribe and More are drawn once the page knows that something is subscribed, and on the next visit as they were on the last (`hadNone` in `Periodicals.tsx`, in memory), so they never show and leave. Beside an entry opened by its address the panes and the header's buttons stay.
- **Design.** The screens are laid out from the design system as it stands: the item reader's typography and the two-pane Feeds of milestone 15, extended with a third pane. Every new screen and state has a fixture in `apps/web/screens/`, so it is drawn by `pnpm --filter @library/web screens` and checked by the accessibility test. The pull request shows the before and after pictures; there is no separate design canvas round (decision 439).

## Acceptance criteria

1. An entry opens in the app and shows its article with the item reader's typography: headings, lists, links, images, code blocks with their language and math survive from the feed.
2. Raw feed HTML never reaches a client: a test feed with a script, an inline event handler, a form and a frame yields only blocks.
3. For a source that sends excerpts, opening an entry shows the full article extracted from its page, without a model call; when the page cannot be read the feed's version stays, with the reason and "Open original".
4. The toggle between Feed and Full page works per entry, and the content setting per source (`auto`, `feed`, `page`) decides what opens first.
5. The parser passes the feed corpus: every feed in `feed-corpus/baseline.json` meets its `expected.json`, `feed-corpus/pending.json` is empty or every feed in it has a recorded reason, and every check the corpus describes is made (`words`, `blocks`, `enclosures`), and the full, excerpt or none rule classes at least 90% of the corpus entries like their label.
6. Opening an entry marks it read; mark as unread, mark as read and mark all as read work; the Unread, All and Saved views and every unread count follow, and survive a reload.
7. The Librarian's reading of Feeds is unchanged: its recorded tests pass without a new recording.
8. An entry the feed changes is updated in place and keeps its read state.
9. A source can be renamed, put in a folder and given a content setting; an OPML file exported from Feedbin imports with its folders, and the export imports back to the same subscriptions.
10. The keyboard shortcuts work and are listed in the shortcuts help.
11. Three panes on a wide screen, list then article on a phone; every new screen and state is in the screens harness and passes the accessibility test.
12. Saving an entry still makes an item through the normal pipeline, and entries still expire after 30 days unless saved or promoted, their stored content with them.
13. `docs/product-spec.md`, `docs/architecture.md`, `docs/data-model.md` and this page describe what was built.

## How to build it

Planned as four pull requests, each green on its own. It was built in three: PR 156 (1), PR 157 (2) and PR 158 (3 and 4 together, because the docs had to change with the reader).

1. **Parser and corpus.** The parser keeps HTML and reads media, icons and modification times; the full or excerpt rule; the corpus test passes with an empty pending list (criterion 5).
2. **Storage and API.** The migration, blocks from feed HTML, the content route with page extraction, read state, updates in place, source settings, OPML (criteria 2, 3, 6 to 9 and 12 at the API).
3. **The reader in the web app.** Three panes, the article, the views, the toolbar, the keyboard, the source menu, import and export, the harness screens (criteria 1, 4, 6, 9, 10, 11).
4. **Docs and close.** The product spec, architecture and data model describe the reader as built; the issue's criteria are ticked.

## As built

- **The rule** classes 864 of the 915 labelled corpus entries like their label (94.4%). It looks at the whole feed: entries cut to one length are excerpts (decision 446).
- **Opening as the page.** The reader asks for the feed's version and the page at once, shows the feed's version first and replaces it when the page arrives (decision 454). Both versions are kept while the entry is open, so the Feed and Full page toggle needs no request. The reader waits for the sources, so it knows the source's content setting before it asks for anything. An expired entry answers 410, and the reader says the entry has expired.
- **Updates.** A changed entry keeps its read state. Its stored page, or a remembered failure, is dropped, so the next opening reads the page again.
- **OPML.** An import writes every new source in a few batched statements and sends the first checks together, so a list of hundreds of feeds fits in one request. A feed listed under several folders takes the first (decision 451). The connector names the format (`listFormat`), so the web app's menu says "Import OPML…" without naming OPML itself.
- **The web app.** One page serves every Feeds address, and the child routes only name addresses (decision 453). A row read while the list is shown stays in the list, muted, until the page is loaded again or another list is opened (decision 1680). The arrows scroll the article when there is no entry to move to, and `Escape` goes back to the list only where the article is its own screen (decisions 455 and 786); with fewer than three panes it first closes the sources when they are open. While they are open the list's keys (`j`, `k`, the arrows, `Shift+A`, `r`) wait, because the entries are out of sight, and an entry that opens or a third pane closes them. The page measures itself (`panesFor` and `usePanes` in `apps/web/src/Periodicals.tsx`) and the stylesheet lays the panes out from its `data-panes`, not from the window's width. A source's name wraps to two lines and is never cut; a failing source shows its dot in the row and its reason in its More menu (decision 786). The page's title is set smaller than other pages' and the panes take the window's height (decision 787). Mark all as read sends the server's `asOf` from the list's first page as its cutoff (decision 452). An entry the API does not know says so, with a link back to the list.
- **The list keeps its place** (decision 1680, `apps/web/src/entry-list.ts`). A list that is read again is merged into the one on screen: what is new goes where the API would list it and no row leaves. An entry opened by its address is put in its place in the list too, so next and previous work after a reload in Unread. Where the loaded rows do not reach the entry, next is the list's first row.
- **What is new** (decision 1681). While the page is seen it reads the subscriptions each minute and when its window is looked at again. When the list on screen has more unread than before, "3 new entries" stands over the list and a press puts them in; an empty list fills by itself. The round arrow beside Mark all as read, and `r`, check the list's sources in one request and say what came. The sidebar's count is the page's own total while Feeds is open.
- **A first check** is looked for after 3, 6, 12 seconds and so on up to a minute, for as long as the page is open (decision 1683).
- **Finding in a list** (decision 1688). The magnifier beside the views opens a field that narrows the list on screen to the entries whose title or source holds each word. The address holds the words (`q`), and clearing them brings the list back with its rows and its place.
- **Subscribe** says when an address is followed already and offers to show it; after one new subscription the page goes to that source's list. A folder can be chosen beside what was found.
- **Back on a phone** leads to the list where it was left, with the row that was open in sight and in focus; an entry that opens takes the focus to its title (decision 1686). With more panes `j` and `k` take the focus along the list.
- **Keys** are left to a player that has the focus and to a selection being extended with Shift, and a key held down repeats only the moves.
- **The boundary test** counts `"feed"` only where it is used as a connector's kind, because the word also names an entry's feed version (decision 450).

## What a check takes, keeps and tells

Made exact after the review of 1 January 2027 ([#1074](https://github.com/davidmat/inkandwit/issues/1074), decisions 1620 to 1624).

- **Size.** The first 5 MB of a feed are read and cut after the last whole entry, so a large archive gives its newest entries. A JSON Feed cannot be cut and is read up to 10 MB.
- **Reading.** The parser builds its own tree from `htmlparser2`, in time that grows with the feed's length. The charset is the one the bytes show, then the server's, then the document's. Dates are read with zones and month names in seven languages; one that can be read two ways is left out.
- **The first check** leaves the newest 10 entries unread. An entry dated more than 30 days ago comes in read, whenever it comes.
- **More than 200 new entries** are taken in rounds: the source is checked again at the next run until none are left.
- **Updates.** An entry whose text changed in its numbers alone (a count of comments, of votes) is stored and not told to the member's devices.
- **What is told.** A check that changed nothing a screen shows is told once a day, in place of what was told of such checks before.
- **Failures.** The first two failures in a row of a source that has worked are not shown. What is shown is a sentence of `SOURCE_FAILURES` (`packages/sources/src/failures.ts`), never a status number. A site's `Retry-After` is kept to, and a feed that moved for good is followed at its new address.
- **Expired entries** leave a month after their 30 days, once their feed has stopped listing them.
- **An attached picture** leads an entry whose text shows none, in the web app and on the iPhone, and is never listed as a file (`packages/reader/src/entry.ts`). The entry list shows no pictures; an entry's `image` is sent for the saved item and for the clients.

## Finding a site's feeds

Built after the epic ([#153](https://github.com/davidmat/inkandwit/issues/153), decisions 1010 and 1011). Subscribe takes any address on a site: its home page, an article, a YouTube channel, a GitHub repository, a Mastodon or Bluesky profile, a subreddit, a Substack.

- **The dialog.** "Find feeds" looks, and lists what it found with the title, the format, the address and the three newest entries of each. The first feed not followed yet is ticked; "Subscribe" follows the ticked ones. A feed's own address is subscribed to at once. When nothing is found the dialog says so, with the reason when the address could not be read, and then offers "Subscribe anyway". Feeds that hold nothing come last.
- **The API.** `POST /sources/discover` takes the subscription form (`kind`, `settings`) and answers `sources` (each with the `settings` that subscribe to it, `title`, `detail`, `latest`, `self`, and `sourceId` when it is followed already) and `problem`, one of the app's own sentences. It keeps nothing. The address that is subscribed to is the one asked for, unless the site says it moved for good.
- **The connector.** `discover` and `finds` are optional parts of a connector. The feed connector's are in `packages/sources/src/feed/discover.ts` (the order it looks in, and what it offers) and `hosts.ts` (where known sites keep their feeds). A new known site is a rule in `hosts.ts` and a line in `packages/sources/test/discover.test.ts`.
- **What a page names.** Its title and its links are read from the page as it streams past (`packages/sources/src/feed/links.ts`), from `<base>` where it has one. A link of the type `application/json` counts only when its address or title says that it is a feed, and a feed of comments is offered after the others.
- **Podcasts.** The address of a show or an episode on Apple Podcasts, or of a show on Overcast, gives the show's own feed, asked of Apple's public directory (`podcastFeed` in `apps/api/src/integrations/podcasts.ts`), in Subscribe and in Add. Spotify publishes no feeds, and Subscribe says so. An address on Pocket Casts names no show that the directory knows.

## Not in this epic

Search in the text of entries; stars or tags on entries; rules; a diff of updated entries; newsletters by e-mail; a podcast section or playback positions; WebSub or any push from publishers; an image proxy; fetching pages ahead of reading; highlighting an entry without saving it; a new MCP tool. The iPhone app came later ([#586](https://github.com/davidmat/inkandwit/issues/586), [The iPhone app](apple-app.md)).

When a site has no feed, Subscribe offers to make one from the page ([#154](https://github.com/davidmat/inkandwit/issues/154), [Generated feeds](generated-feeds.md)).
