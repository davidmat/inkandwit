# Mixed media in one item

This is the analysis and specification for the epic "Mixed media in one item" ([#496](https://github.com/davidmat/inkandwit/issues/496)). The owner asked for it on 22/12/2026, after saving an X post that holds an Article with a video in it: "is there a way to extend the reading experience to proper native multimodal support - text, video, images, audio (podcasts...), code snippets, diagrams, etc etc and any combination of these in an item?"

Step 1 below is **built**. Steps 2 to 4 are **planned**, and each says so. The decisions behind this page are numbers 1040 to 1046 in [decisions](decisions.md).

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
| `video` | `src`, `poster`, `caption`, `duration` (seconds), `loop` | A video in the body. `src` is a file a browser can play, or the page of a video on YouTube or Vimeo, in its canonical form (`https://www.youtube.com/watch?v=<id>`, `https://vimeo.com/<id>`; an unlisted Vimeo video keeps its key, `https://vimeo.com/<id>/<key>`, decision 1047). `loop` marks a silent, repeating clip (what X calls a GIF). |
| `audio` | `src`, `title`, `caption`, `duration` | A recording in the body: a file a browser can play. |
| `embed` | `url`, `title` | Something a page embedded that the app cannot show itself (a Spotify player, a CodePen, a SoundCloud track). It keeps its place and its name, and links to where it lives. |

Only `src` and `url` are required. In the text model a media block adds its caption and nothing else, exactly as a picture does, so highlights and reading positions in content that exists today do not move.

Diagrams need no new block in this model: a diagram is a picture (an `image` block) or source that is drawn (a `code` block whose language is a diagram language). Step 4 covers both.

## Where the blocks come from

- **A page's own files.** A `<video>` or an `<audio>` with an address a browser can open becomes a block, with its poster, its caption from the `<figcaption>` around it, and the title its element carries. A video whose address is a `blob:` (a player that feeds itself from script) cannot be played elsewhere: it stays a picture of its poster, as before. MediaWiki's player removes its files' addresses once it runs, so on a page saved from a browser the block takes the wiki's `Special:FilePath` address, which leads to the file.
- **Players of the video platforms.** An `<iframe>` of YouTube (also `youtube-nocookie.com` and the `lite-youtube` element many blogs use) or Vimeo becomes a `video` block that names the video's page.
- **Other embeds, from a short list.** An `<iframe>` of Spotify, SoundCloud, Apple Podcasts, Bandcamp or CodePen becomes an `embed` block. Every other `<iframe>` is still dropped: most are adverts, comment boxes and trackers. The list is `EMBED_HOSTS` in the extractor, and it grows from pages in the corpus.
- **A video's or an episode's own page.** The page's main player is the item's player, so it is not repeated in the body (the existing rule in `ownMedia`).
- **X.** The X API names the files of a post's video (`variants`). A video in a post or in an Article becomes a `video` block that plays the best MP4 under 2.5 Mbit/s, and a GIF becomes a looping one (decision 1044). An item kept from X before this is read again by the `x-compliance` step into the same item, as the Article layout of 19/12/2026 was (decision 672), so nobody saves anything again. That step knows Articles by their layout and has no mark for other posts: a post with a video but no Article that was kept before this keeps its poster, also for a member who saves it now. A post saved with the extension from x.com keeps posters: there the page plays from a `blob:`.

Periodicals reads entries into the same blocks with the same code, so an entry's embedded video plays there too.

## Playing

- **Nothing is copied** (decision 1042). A video or a recording in a body plays from the address its author published it at, as a picture in a body is shown from its address. The app keeps the address, the poster's address and the caption. If the file does not play (it was removed, or its host refuses other sites), the reader shows the poster with a link to the source, in the app's own words.
- **Nothing loads until it is pressed** (decision 1043). A file is drawn with its poster and `preload="none"`. A YouTube or Vimeo video is drawn as its poster with a play button; pressing it puts the platform's player there (YouTube's without cookies until it plays). No script of a third party runs in the reader, and a page that is only read tells no platform about it beyond asking for a poster, as for any picture: YouTube's comes from `i.ytimg.com`.
- **One thing plays at a time.** Starting a video or a recording pauses whatever else plays on the page, the item's own player included.
- **Controls** are the browser's own in step 1. A long recording in a body gets the app's moves (back 15, on 30, speed) with step 3, when its place is kept.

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

### 2. The app understands what it plays (planned)

A video or a recording in a body is as closed to the summary, search and the Encyclopedia as a picture without a description. Each gets a transcript the way a video item does (the platform's captions first, then the `transcribe` workload), kept as a Rendition of the item that names its block. The reader shows it folded under the player, and a passage plays from its time. The summary, search, Topics and the Librarian read it with the text. The cost is a model call like any other and is booked and held by fair use. A picture in a body gets a description the same way captures do (`describe`), for search and for the Librarian.

### 3. Captures and place (planned)

A moment of a video in the body can be captured as a video moment (today only an item that is a video offers it), and a passage of a recording as an audio moment. The place in a recording longer than ten minutes is kept with the item, and the recording gets the app's moves and the lock screen's controls.

### 4. Diagrams and other embeds (planned)

- A drawing made in the page (an inline `<svg>` that is a figure, not an icon) is kept as a picture.
- A code block in a diagram language (Mermaid first) is drawn in the reader, with its source one press away.
- An embedded post (X, Mastodon, Bluesky) is a quote with its author and a link.
- An embedded gist is a code block.

## What this does not do

- It keeps no copy of a video or a recording in a body. If its host removes it, it is gone from the item too; the transcript of step 2 is what stays.
- It does not re-read every article saved before step 1. An item keeps the body it has until its page is read again.
- It does not play what needs a sign-in on another site (a Spotify track is a card, not a player).
