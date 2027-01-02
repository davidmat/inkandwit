# Mixed media in one item

This is the analysis and specification for the epic "Mixed media in one item" ([#496](https://github.com/davidmat/inkandwit/issues/496)). The owner asked for it on 22/12/2026, after saving an X post that holds an Article with a video in it: "is there a way to extend the reading experience to proper native multimodal support - text, video, images, audio (podcasts...), code snippets, diagrams, etc etc and any combination of these in an item?"

The five steps below are **built**. The decisions behind this page are numbers 1040 to 1069 in [decisions](decisions.md).

## What an item was before this epic

- **The type decided everything.** An item is an article, a video, an episode, a post, a PDF, an EPUB, a repo or a tool. An article was text with pictures. A video or an episode was one player above its transcript. Nothing in between existed.
- **The body had no place for a video or a recording.** The body of an item is a list of blocks: paragraph, heading, code, list, quote, image, table and math. The extractor dropped every `<video>`, `<audio>` and `<iframe>` it met.
- **A video in an X post or an X Article was a picture.** Its poster was kept with the caption "Video", and nothing could be played.
- **What was already right.** Code keeps its text and language and is highlighted, formulas are drawn, tables and pictures stand where the author put them, and a picture, a region of a PDF or a moment of a video item can be captured as a highlight.

## The model

**The type of an item says what it mainly is. It does not limit what its body holds** (decision 1040). An article may hold videos and recordings, an episode's page may hold its show notes with pictures and code, and a post may hold a film. The type still chooses how the page opens: a video or an episode opens with its one player above the text, everything else opens as text.

The body gains three blocks (decision 1041):

| Block | Fields | What it is |
|---|---|---|
| `video` | `src`, `poster`, `caption`, `duration` and `start` (seconds), `width`, `height`, `loop`; since step 2 `captions`, `transcript` | A video in the body. `src` is a file a browser can play, or the page of a video on YouTube or Vimeo, in its canonical form (`https://www.youtube.com/watch?v=<id>`, `https://vimeo.com/<id>`; an unlisted Vimeo video keeps its key, `https://vimeo.com/<id>/<key>`, decision 1047). `loop` marks a silent, repeating clip (what X calls a GIF). |
| `audio` | `src`, `title`, `caption`, `duration`; since step 2 `captions`, `transcript` | A recording in the body: a file a browser can play. |
| `embed` | `url`, `title` | Something a page embedded that the app cannot show itself (a Spotify player, a CodePen, a SoundCloud track). It keeps its place and its name, and links to where it lives. |

Only `src` and `url` are required. In the text model a media block adds its caption, exactly as a picture does, and since step 2 its transcript after that. One without a transcript adds nothing else, so highlights and reading positions in content that exists today do not move.

Diagrams need no new block in this model: a diagram is a picture (an `image` block) or source that is drawn (a `code` block whose language is a diagram language). Step 4 covers both.

## Where the blocks come from

- **A page's own files.** A `<video>` or an `<audio>` with an address a browser can open becomes a block, with its poster, its caption from the `<figcaption>` around it, and the title its element carries. A video whose address is a `blob:` (a player that feeds itself from script) cannot be played elsewhere: it stays a picture of its poster, as before. MediaWiki's player removes its files' addresses once it runs, so on a page saved from a browser the block takes the wiki's `Special:FilePath` address, which leads to the file.
- **Players of the video platforms.** An `<iframe>` of YouTube (also `youtube-nocookie.com` and the `lite-youtube` element many blogs use) or Vimeo becomes a `video` block that names the video's page, and starts where the page starts it. A player of a whole YouTube playlist is a card that leads to the playlist.
- **Other embeds, from a short list.** An `<iframe>` of a podcast or music player (Spotify, SoundCloud, Apple Podcasts, Bandcamp, Simplecast, Libsyn), a chart, a map or slides (Datawrapper, Flourish, Google Maps and Slides, Speaker Deck, SlideShare), code to run (CodePen, CodeSandbox, StackBlitz), a video elsewhere (Dailymotion, TED, Twitch, Loom, Wistia) or a post (Instagram, TikTok, Facebook) becomes an `embed` block, and so does a chart or a post that its site draws by a script. Every other `<iframe>` is still dropped, whatever its title says: most are adverts, comment boxes and trackers (decision 1633). The list is `EMBED_HOSTS` in the extractor.
- **A video's or an episode's own page.** The page's main player is the item's player, so it is not repeated in the body (the existing rule in `ownMedia`).
- **X.** The X API names the files of a post's video (`variants`). A video in a post or in an Article becomes a `video` block that plays the best MP4 under 2.5 Mbit/s, and a GIF becomes a looping one (decision 1044). An item kept from X before this is read again by the `x-compliance` step into the same item, as the Article layout of 19/12/2026 was (decision 672), so nobody saves anything again. That step knows a kept Article by its layout, and a kept post whose video is only a poster by the mark its video lacks (`asked`, decision 1058): both are read again, three a run. A post saved with the extension from x.com keeps posters: there the page plays from a `blob:`. X's video host answers 403 to a request that names a page it does not know, so the app's pages name themselves to no site (decision 1180).

Feeds reads entries into the same blocks with the same code, so an entry's embedded video plays there too.

## Playing

- **The file that plays everywhere is kept** (decision 1895). Of the files a player offers, MP4, MP3 and AAC come first, then one whose kind is not known, then WebM and Ogg, and a playlist last. An item's own player chooses the same way.
- **Nothing is copied** (decision 1042). A video or a recording in a body plays from the address its author published it at, as a picture in a body is shown from its address. The one exception is a picture that has no address, because the page carries it in its own text: that one is kept as a file (decision 1984). The app keeps the address, the poster's address and the caption. If the file does not play (it was removed, or its host refuses other sites), the reader shows the poster with a link to the source, in the app's own words.
- **Nothing loads until it is pressed** (decision 1043). A file is drawn with its poster and `preload="none"`. A YouTube or Vimeo video is drawn as its poster with a play button; pressing it puts the platform's player there (YouTube's without cookies until it plays). No script of a third party runs in the reader, and a page that is only read tells no platform about it beyond asking for a poster, as for any picture: YouTube's comes from `i.ytimg.com`.
- **One thing plays at a time.** Starting a video or a recording pauses whatever else plays on the page, the item's own player included.
- **Controls** are the browser's own. Since step 3 a long recording in an item's body has the app's moves too (back 15, on 30, speed), and its place is kept.

## The test corpus

The owner asked for the corpus to grow with mixed pages (22/12/2026): an interview with its recording and its transcript, a podcast with long show notes, a recipe, an article with code and a video. What it held before: two articles with a YouTube player in them, one page with an `<audio>` (a word spoken aloud), and one transcript of an interview.

Added with step 1 (`corpus/capture.txt`, category `mixed-media`):

| Page | What it mixes |
|---|---|
| `dwarkesh-karpathy-interview` | An interview: a video player, then its whole transcript with time marks |
| `acquired-nvidia-part-1` | An episode: an audio player, show notes with links, and its transcript |
| `changelog-interviews-584` | An episode: notes, a table of chapters and a transcript, with a player that only the site's script feeds |
| `atp-600` | An episode: an audio player and show notes that are one nested list of links |
| `kingarthur-no-knead-bread` | A recipe: ingredients, steps, pictures, tips |
| `simonw-weird-world-of-llms` | A talk written up: a video, a slide for every passage, code |
| `joshwcomeau-flexbox` | A tutorial with code, code playgrounds, live demos and one video |
| `wikipedia-doppler-effect` | An encyclopedia article with formulas, a sound, a video and animated pictures |
| `mermaid-flowchart` | Documentation where every example is source and the diagram drawn from it |
| `redblobgames-hexagons` | An article whose diagrams are drawn in the page, beside code |

A page's media are scored by a measure of their own (decision 1045). `corpus/<slug>/media.json`, written by hand like `expected.md`, lists the videos, recordings and embeds a careful reader would want from the page, in order, each with its kind and address. **Media:** every one of them is in the extractor's output, in order, and the output holds no other. Target: all of them. A page without `media.json` expects none, so the 150 pages that were there before now also show that nothing of theirs is taken for a video. A caption counts as a picture's does (decision 187).

X pages cannot be captured signed out, so an X Article with a video is tested with an answer of the X API written for the test, as the other X cases are.

## Steps

One pull request each.

### 1. Video and audio in the body (built)

The three blocks in `packages/schema`, the extractor rules above, the reader's players, X's videos, the corpus pages and the Media measure.

Acceptance:

1. An article saved from a page with a `<video>` file, a YouTube player and an `<audio>` file shows all three where they stand, and each plays in the reader.
2. An X Article with a video, read through the X API, plays its video in the body; so does a post's own video; a GIF loops silently.
3. An X Article kept before this step gains its video without a new save, in the same item, with its highlights where they were.
4. Opening an item loads nothing from a video platform until play is pressed.
5. A video that fails to load shows its poster and a link to the source.
6. Starting one player pauses the others.
7. An embed from the list keeps its place as a card with its name and a link; an `<iframe>` not on the list leaves nothing.
8. A highlight made before or after a media block opens at the same words after the content is extracted again.
9. Every corpus page passes the Media measure, and no page that passed before fails.
10. The players can be used with a keyboard and on a phone, and the walk over every screen passes with a screen that holds each block.

### 2. The app understands what it plays (built)

A video or a recording in a body was as closed to the summary, search and the Encyclopedia as a picture without a description. Now it can carry what is said in it (decisions 1049 to 1053).

- **The transcript is part of the block.** A `video` or `audio` block gains `transcript`: timed paragraphs, as a video item's transcript is. It counts in the text model after the caption, so it is searched, summarised, cited by the Encyclopedia and highlighted like any other text, and a highlight in it plays from its time. Highlights after it are found again when it arrives, as after any change to an item's content.
- **Where it comes from.** A file: its `<track>` captions when the page gave any (the block's `captions`), otherwise the `transcribe` workload over the file, which is fetched for that, held under a key of its own while it is read and deleted after (decision 1042 stands: nothing of it is kept). A file the speech model cannot hear, because it is too large and not of a kind that can be cut, is refused by its headers and not downloaded (decision 1891); one that does not say its size is read up to that limit. A YouTube video: the `watch` workload, as for a video item. Vimeo has neither, so a Vimeo video has no transcript.
- **When.** By itself for the first three videos and recordings of an item on the Reading shelf, as optional work that waits from 80% of the allowance (decision 840), and never for an item marked "do not process". For any other, the reader offers "Get the transcript" under the player. It is the pipeline stage `media`, one job per block, named by the block's address. What can have no transcript (a Vimeo video, a silent clip) is not counted among the three.
- **It stays.** When an item's content is written again (an X Article read again, a page saved again), a block with the same address keeps its transcript.
- **In the reader** it is folded under the player ("Transcript", closed), opens when a highlight or a search hit inside it is opened, and a passage plays its player from that time. While it is made the player says so, and a transcript that failed says why in a sentence, with a way to try again.

A description for every picture in a body is not part of this step: an article can hold dozens, each a model call, for text that mostly repeats the caption. It is step 5.

Acceptance:

1. An article with an audio file in its body gets that recording's transcript, and its summary and search know words only the recording says.
2. A YouTube video in a body gets a transcript from the `watch` workload; a Vimeo video gets none and offers none.
3. Only the first three are made by themselves, only on the Reading shelf; the fourth offers the button, and pressing it makes it.
4. Nothing is made for an item marked "do not process", and nothing by itself from 80% of the allowance.
5. The file fetched for a transcript is gone from storage when the stage ends, whether it succeeded or not.
6. A highlight made after a player is at the same words once the transcript has arrived; a highlight inside a transcript opens it and plays from its time.
7. An X Article read again keeps the transcript of a video it still holds.
8. Each transcript is a model call booked to its member, and another member cannot ask for or read it. Since decision 999 a transcript of what a public page plays may come from shared work instead ([A library in its member's own store](member-stores.md)): no call is then made or booked, the member's copy is still theirs alone, and nothing tells who else has it.

### 3. Captures and place (built)

Decisions 1054 to 1057.

- **A moment of a video in the body.** Under a video in the body the reader offers "Capture moment" once it has played or been moved, as an item that is a video does. The capture is a video moment that names its video (`src`, the block's address) beside its second: it keeps the words said around it from the block's transcript when there is one, and for a YouTube video the `watch` description of those seconds (decision 421). It keeps no picture: a page may not read the frames of a file from another site, and YouTube shows none (decision 421). Opening the capture scrolls to that video and plays it from there.
- **A passage of a recording** needs no new kind of capture: it is a highlight in the recording's transcript, which plays from its time (step 2).
- **The place is kept.** For a video or a recording in the body that is ten minutes or longer, where the member stopped is kept with the item (`mediaPlaces`: the block's address and the second, at most twenty to an item, the oldest going first) and follows them to their other devices. The player starts there. A shorter one starts at its beginning, and so does one that was played to its end (kept as a place at 0, so that an older place sent late does not undo it; those are the first to go when there is no room). The item's reading progress stays the measure of the item; a place moves no shelf.
- **The app's moves.** A recording in the body that is ten minutes or longer plays with back 15, on 30 and the speed, and with the lock screen's and the headphones' controls (decision 852), as an episode does. A video keeps the browser's own controls. Few pages say how long a recording is: where the block does not, the moves appear once its player knows. An entry in Feeds keeps no place and has no moves for what its text plays, since it is no item.

Acceptance:

1. A moment captured from a video in an article's body is a video moment that names that video and its second, with the transcript's words around it when there is a transcript.
2. A moment of a YouTube video in a body gets its description from the `watch` workload, booked to its member; one of a file gets none.
3. Opening the capture plays that video from its second, and the item's own player, where there is one, stays as it was.
4. The place in a recording of ten minutes or more is kept, comes back on another device, and the player starts there; a shorter one keeps no place.
5. An item holds at most twenty places, and a place for an address its content no longer holds is dropped when the content is written again.
6. A long recording in the body has back 15, on 30 and the speed, by keyboard and on a phone, and the walk over every screen passes.
7. Another member can neither read nor set a place, and the place is in the member's export.

### 4. Diagrams and other embeds (built)

Decisions 1059 to 1063.

- **A drawing made in the page is kept as a picture.** An inline `<svg>` that is a figure becomes an `image` block whose address holds the drawing itself (`data:image/svg+xml`), with its `<title>` or label as the alt text and its `<figcaption>` as the caption. It is a figure when it stands in a `<figure>`, or is at least 200 pixels wide by its `width` or `viewBox` and holds more than one shape or any text. One inside a link, a button, navigation or a menu never is, nor is one without words under 64 pixels wide, even in a `<figure>`; outside a `<figure>`, one the page hides from screen readers or puts in its header or footer is not either. Scripts, event attributes, animations and outside references are taken out of it. A drawing over 300 KB is left out, and so are those past one million characters in one item (half of what an entry in Feeds may hold); one that is left out leaves its caption. It is shown as a picture (an `<img>`), on paper in both themes, so nothing in it can run. A drawing that needs the page's own stylesheet may lose its colours: that is accepted, and its shapes are drawn as outlines, because without the stylesheet they would be filled black. A kept drawing has no "Capture image".
- **Diagram source is drawn.** A `code` block whose language is `mermaid` is drawn as its diagram in the reader, with "Source" one press away, and shows the source alone when it cannot be drawn. The drawing is shown as a picture too, in the page's own colours and on its ground, and is made when it comes near the screen and again when the theme changes (decision 1677); a drawing kept from a page stays on white. A page's undrawn Mermaid box is read as its source, and the page's own drawing of a source it also shows is left out, since the reader draws it. The text model is the source, as for any code, so highlights and search do not change. The drawing library is loaded only when a page holds such a block, and draws in its strict mode; it sends nothing and asks no other site for anything. Its files are kept for offline reading at first use, not ahead.
- **An embedded post is a quote.** A post of X, Bluesky or Mastodon embedded as a `<blockquote>` (the form before the platform's script runs) becomes a `quote` block with its words, its author and a link to the post. One whose words the page never held (Mastodon's present form, a post whose text was left to the script) is a quote with only the link. One that reached the page only as the platform's frame becomes an `embed` card that links to the post.
- **An embedded gist is code.** A gist the page had already drawn becomes a `code` block for each file, with the language of the file's name. One that is still only its `<script>` becomes an `embed` card that links to the gist.

The corpus counts diagrams in the Media measure: `media.json` lists a kept drawing as `{ "type": "diagram" }`, in order with the videos and recordings. `redblobgames-hexagons` and `mermaid-flowchart` list theirs, and so do three pages that were there before: `sqlite-fts5`, `sqlite-with-clause` and `use-the-index-luke-btree`.

Acceptance:

1. A figure drawn as inline SVG is in the body as a picture, with its caption, and an icon, a logo and a drawing inside a link or a button are not.
2. Nothing that can run or fetch is left in a kept drawing, and one over the size limit is left out.
3. A `mermaid` code block is drawn, "Source" shows its text, a source that cannot be drawn shows as code, and a highlight on the source stays on its words.
4. A page without such a block does not load the drawing library.
5. An embedded post that is a `<blockquote>` becomes a quote with author and link; one that is a frame becomes a card.
6. A drawn gist becomes code blocks with their languages; an undrawn one a card.
7. Every corpus page passes the Media measure with its diagrams listed, and no page that passed before fails.
8. The new blocks' controls work by keyboard and on a phone, and the walk over every screen passes.

### 5. What a picture shows (built)

Decisions 1064 to 1069. A picture in a body has only its caption and its alt text, so a chart whose caption is "Figure 3" was closed to search, the summary and the Librarian. A capture already got a description (the `describe` workload); this gives one to the pictures that are worth it ([#518](https://github.com/davidmat/inkandwit/issues/518)).

- **Which pictures.** A picture is worth a description when it is a figure: it has a caption, or it is a drawing kept from the page (step 4). It is not when its author already described it (an alt text of 80 characters or more), when it is a `data:` picture that is no drawing, or when its address is one this item described before. Of those, the first four in an item are described by themselves, in the order of the text.
- **When.** Only for an item on the Reading shelf, as optional work that waits from 80% of the allowance (decision 840), and never for an item marked "do not process". Any other picture gets its description the way it does today: the member captures it.
- **How.** A raster picture is fetched from its host for the call, 8 MB at most, as a capture, and only PNG, JPEG, GIF or WebP, and nothing of it is kept (decision 1042). A drawing is described from its markup, without a fetch. The call is the `describe` workload with the picture's caption, its alt text and the item's title beside it, booked to the member. It is asked about a figure in something saved, not about a capture, so an answer does not speak of capturing (decision 1069).
- **Where it is kept.** In the block: an `image` block gains `description`. It is not part of the text model, so no highlight moves when it arrives. It stays when the content is written again and the picture is still there, as a transcript does.
- **What knows it.** The item's search entry, the text the summary and the Librarian read (`read_item` too), and the export. In the reader it is what a screen reader hears for a picture whose alt text is empty, and the reader shows it to nobody else: a sighted reader has the picture. A search result's excerpt may be a sentence of it, since that sentence is why the item was found (decision 1069).
- **Enrichment waits for it** as it waits for the transcripts that are made by themselves, and no longer than they do.

As built:

- It is the pipeline stage `picture`, one job for each picture, named by a digest of its address: a drawing's address is the drawing itself, too long for a queue message. An item moved to Reading later gets its descriptions then, and its summary is written again with them.
- In the text the app and assistants read, a description stands in square brackets after the picture's caption: `[Picture: …]`. It is not in the text model, so it cannot be highlighted.
- The words the app itself puts under the still of a video ("Watch on YouTube", "Video") are no caption of an author's, so they make no figure of it.
- A figure in an EPUB is read from the book's own pictures in the library, which it is part of, without a fetch.
- A picture that cannot be described (too large, of another type, or refused by its site) is not tried again. When its site or the model does not answer, the stage is tried again as any other is.
- The Publicist, which writes from an author's own words, and a page shared with the admin do not get the descriptions.

Acceptance:

1. A captioned picture in an article gets a description from the `describe` workload, and search finds the item by words only the description holds.
2. Only figures are described: a picture with no caption, one whose alt text is 80 characters or more, and a `data:` picture that is no drawing get none.
3. Only the first four are described, only on the Reading shelf, never for "do not process", and none from 80% of the allowance.
4. A kept drawing is described from its markup without a fetch; a raster picture is fetched, and one over 8 MB or of another type gets none and fails nothing.
5. Nothing of a fetched picture is in storage after the stage, whether it succeeded or not.
6. No highlight moves when a description arrives, and a page read again keeps the description of a picture it still holds.
7. The summary's input and `read_item` carry the description; the reader gives it as the alt text of a picture that had none.
8. Each description is a model call booked to its member, another member cannot read it, and it is in the member's export.

## What this does not do

- It keeps no copy of a video or a recording in a body. If its host removes it, it is gone from the item too; the transcript of step 2 is what stays.
- It does not re-read every article saved before step 1. An item keeps the body it has until its page is read again.
- It does not play what needs a sign-in on another site (a Spotify track is a card, not a player).
