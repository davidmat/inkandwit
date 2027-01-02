# Extraction test corpus

Extraction quality decides whether the reader is usable, so it is tested against real pages saved in the repository.

Feeds have their own corpus: see [feed corpus](feed-corpus.md).

## Why pages are saved

Live pages change. A test against a live page can fail with no code change, and the fix then damages working code. Fetch from the internet when adding to the corpus; run tests only against the saved copies.

## Rights to the saved pages

The repository is public, so the saved pages are visible to anyone. Each page belongs to its author or publisher, not to this project, and is kept only as a test fixture, the way extraction libraries such as Mozilla Readability keep theirs. A page is removed on request: contact the repository owner. A licence for this project's code never covers `corpus/`.

## Layout

```
corpus/
  <slug>/
    source.html      The page as captured
    meta.json        URL, capture date, capture method, page category
    expected.md      The content a careful human would want from this page
    media.json       Only for a page with media: its videos, recordings, embeds and drawings, in order
    notes.md         Optional: what makes this page hard
```

## What belongs in it

Aim for 150 pages by the end of milestone 5, weighted towards technical content.

- Long-form articles and engineering blogs with code blocks in several languages
- Documentation pages with sidebars, tabs and callouts
- GitHub READMEs and repository pages
- Pages with math, tables, footnotes and diagrams
- X threads, Hacker News and Reddit discussions
- Newsletters on the web, paywalled articles as captured by a signed-in browser
- Pages in Dutch, French and other non-English languages
- The owner's list of pages that other tools parse badly

## Scoring

For each page compare the extractor's output with `expected.md`. The targets are starting values; change them only with a decision record.

- **Content recall:** share of expected text blocks present. Target 0.98 or higher.
- **Boilerplate leakage:** share of output blocks that are not in the expected content. Target 0.03 or lower. Image captions count towards recall but not towards leakage (decision 187).
- **Code fidelity:** every expected code block present with identical text, line breaks and indentation, and a language label where the source had one. Target: all of them. Spaces at the end of a code line are not compared (decision 188).
- **Structure:** headings, lists and tables preserved in order. Target 0.95 or higher (decision 93).
- **Media:** the videos, recordings, embeds and drawings (inline SVG kept as a picture) of the page, exactly those in `media.json` and in that order. A page without the file expects none. Target: every page (decisions 1045 and 1062).

CI fails when the corpus-wide average for any measure falls below its target, when a page fails the Media measure, or when any page that previously passed now fails. Pages listed in `corpus/pending.json` are scored and reported but left out of the averages until the extractor passes them; CI fails if a listed page passes, so the list only shrinks (decision 136).

The suite is `packages/extractor/test/corpus.test.ts`. Pages that pass on every measure are listed in `corpus/baseline.json`. To see every page's scores, run `pnpm --filter @library/extractor corpus:report`; add `CORPUS_ARGS="--verbose <slug>"` to list what was missed or leaked, or `CORPUS_ARGS=--write-baseline` to record the pages that pass now. Write the baseline only when the list grows.

## Adding a page

1. Capture the page the way a client would (rendered content from a browser): in the owner's Chrome, or by listing it in `corpus/capture.txt` and adding the `capture` label to the pull request, which captures it with headless Chromium in GitHub Actions (decision 135). Pages that block automated browsers are skipped, not worked around. The workflow removes the per-visit tokens GitHub embeds in signed-out pages (`csrf_tokens`, `uploadToken`, the empty `user-login` meta) so that no page carries session data. The workflow's commit has no checks, because GitHub starts none for a push a workflow makes (decision 1602): pull it, and the push with your `expected.md` starts them.
2. Write `expected.md` by hand from the page, not from extractor output. For a discussion of hundreds of posts, where the work is in the names and the depths, a draft may be made by a script when a test reads the same from the page's source without the extractor (`sites-threads.test.ts`).
3. If a careful reader would want a video, a recording, an embed or a drawing made in the page (inline SVG) from the page, list them in `media.json`, by hand from the source: `[{ "type": "video", "src": "https://www.youtube.com/watch?v=<id>" }]`. `type` is `video`, `audio` or `embed`; `src` is the whole address of the file or the embed's frame, and for YouTube and Vimeo the video's page (`https://vimeo.com/<id>`), for a post in a platform's frame or an undrawn gist its own page. A drawing is `{ "type": "diagram" }`, with no address; a picture file is not listed. Leave out the main player of a page that is itself a video or an episode: it is the item's own.
4. Run the suite. If the page fails, fix the extractor or add a site-specific extractor; keep the page either way.

## What `expected.md` holds

These conventions settle the cases that came up while fixing the milestone 5 pages (decision 189). Write the page as a reader sees it on screen:

- Keep everything the author wrote in the article, including epigraphs, date lines, pull quotes, footnotes, reference lists, revision notes, collapsed `<details>` boxes and code-block file names.
- Leave out navigation and promotion: tables of contents, links to the previous or next post, related-post cards, link cards to other pages, rendered previews of an example beside its code (decision 192), subscribe and sponsor boxes, "Edit this page" links, an article's bylines and "last updated" lines.
- A discussion is written as who answered whom (decision 1634): each post begins with its author's name in bold, and a reply is a quote inside the post it answers, at most six deep. An answer on a site of Stack Exchange has a heading of the second level with its author and votes, and "Accepted answer" where it was.
- A repository on GitHub begins with `owner/name`, its description, one line of its language, licence, stars and site, and its topics, then the README (decision 1635). A Wikipedia article with an infobox has its caption and its plain facts, as a table under the first paragraph (decision 1636).
- Leave out what the page hides: code lines mdBook folds away, live-sample sources MDN marks `hidden`, screen-reader-only text.
- Copy code blocks from the page's `<pre>` text, keeping blank lines as they are; nest a block that sits in a list item inside that item.
- Escape characters Markdown would read as markup when the page shows them as text: `*` and `_` in signatures, a line that starts with `- `, `1.` or `[1]:` in a plain paragraph.
- Join a paragraph's lines, or keep them under 80 characters with no line that starts like a list item.

`corpus/pending.json` lists the pages that still fail and why they cannot pass yet; it is empty since decision 193.
