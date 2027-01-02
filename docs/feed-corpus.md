# Feed corpus

The feed reader is only as good as its reading of real feeds, and real feeds bend every rule of RSS, Atom and JSON Feed. So the parser is tested against 120 real feeds from the technical sphere, saved in the repository in `feed-corpus/`, the way extraction is tested against the pages in `corpus/` ([test corpus](test-corpus.md)). The owner asked for it on 09/12/2026 with the feed reader ([#152](https://github.com/davidmat/inkandwit/issues/152), [specification](periodicals-reader.md)); decision 436.

The synthetic fixtures in `packages/sources/test/fixtures` stay: they hold the malformed cases (a truncated file, undeclared entities, Latin-1) that no live feed can be relied on to show.

## Why feeds are saved

A live feed changes every hour. A test against it can fail with no code change, and the fix then damages working code. Feeds are fetched from the internet only when they are added; tests run against the saved copies.

## Rights to the saved feeds

The repository is public. Each feed belongs to its publisher and is kept only as a test fixture, cut to its first entries, with e-mail addresses replaced. A feed is removed on request: contact the repository owner. A licence for this project's code never covers `feed-corpus/`.

## Layout

```
feed-corpus/
  capture.txt        The feeds to capture: <slug> <category> <url>
  baseline.json      Feeds the parser reads as expected: they must keep passing
  pending.json       Feeds it does not read correctly yet, each with what is wrong
  <slug>/
    source.xml       The feed as the server sent it (source.json for JSON Feed)
    meta.json        Address, capture date, category, response headers, entries sent and kept
    expected.json    What a reader must get from this feed
```

## What is in it

120 feeds in ten categories, chosen for what the owner reads and for the variety of software that writes feeds:

| Category | Feeds | Examples | What they bring |
|---|---|---|---|
| `blog` | 35 | Julia Evans, Simon Willison, Dan Luu, Martin Fowler, Daring Fireball, xkcd | Hugo, Jekyll, Pelican, WordPress, Ghost and hand-written feeds; whole articles in `description`; link blogs; image-only entries |
| `engineering` | 26 | Cloudflare, GitHub, Netflix, Stripe, Go, Rust, Kubernetes, WebKit | Several authors per entry, Medium, Blogger, whole pages as content |
| `ai` | 8 | OpenAI, DeepMind, Hugging Face, BAIR, arXiv (RSS and Atom) | Entries with a title and nothing else; abstracts; Dublin Core authors in Atom |
| `newsletter` | 6 | The Pragmatic Engineer, One Useful Thing, Buttondown, TLDR | Substack on its own domain, paid posts cut short |
| `aggregator` | 11 | Hacker News, Lobsters, LWN, Slashdot, Planet Python, Discourse, DEV | RSS 1.0 (RDF), entries with no content, comment links, many sites in one feed |
| `news` | 11 | Ars Technica, The Verge, heise (German), Tweakers (Dutch), Korben (French) | Excerpts that look like content, FeedBurner, other languages |
| `releases` | 7 | GitHub releases, commits and tags, Cloudflare and Claude Code changelogs, PEPs | Code in entries, very short entries |
| `media` and `social` | 7 | YouTube channel and playlist, three podcasts, Mastodon, Bluesky | Media RSS, enclosures, iTunes fields, posts without titles |
| `jsonfeed` | 6 | jsonfeed.org, Daring Fireball, Manton Reece, hnrss | JSON Feed 1.0 and 1.1 |
| `generated` | 3 | Feeds made by `Olshansk/rss-feeds` | Feeds for sites that have none, served as `text/plain` ([#154](https://github.com/davidmat/inkandwit/issues/154)) |

Eight feeds from the first list could not be captured from GitHub Actions and are left out: three Substack feeds refuse it, and five addresses failed or no longer exist. One more, a feed of package updates, was dropped because it is mostly private people's addresses.

## How a feed is saved

`scripts/capture-feeds.ts` fetches each feed once, as the feed connector does (same `Accept` and `User-Agent`, no cookies), and writes the bytes as they arrived: no decoding, no reformatting. Two things are replaced first, because the repository is public (decision 445): a signed token (a JWT) in a link, such as a subscriber's gift link that a publisher printed in a post, becomes the word "scrubbed", and every e-mail address becomes `address@example.com`, which keeps the shape of author fields such as "address (Name)". A test in `scripts/capture-feeds.test.ts` fails when a saved feed still holds either. `meta.json` keeps the response headers a reader depends on (`content-type`, `etag`, `last-modified`, `cache-control`), since the character set often comes from there.

A feed is cut to its first 8 entries, or to 3 when those are still over 400 KB. The cut is made in the bytes, after an entry's closing tag, and everything after the last entry is kept, so what remains is exactly what the server sent. Only a JSON Feed that is cut is written again, as JSON. `meta.json` records how many entries were sent and kept.

## What `expected.json` holds

```json
{
  "format": "atom",
  "title": "Julia Evans",
  "siteUrl": "https://jvns.ca",
  "content": "full",
  "notes": "Optional: what makes this feed hard",
  "entries": [
    {
      "key": "https://jvns.ca/blog/...",
      "url": "https://jvns.ca/blog/...",
      "title": "...",
      "author": "Julia Evans",
      "published": "2026-11-28T00:00:00Z",
      "words": 1326,
      "start": "The first 80 characters of the entry's text",
      "blocks": ["code", "heading", "image", "list"],
      "enclosures": 1
    }
  ]
}
```

- `format`: `rss`, `rdf` (RSS 1.0), `atom` or `json`.
- `siteUrl`: the site the feed names, or `null` when it names only itself.
- `content`: the hand-given label for what the feed carries: `full` (the whole piece), `excerpt` (an opening or a teaser), `none` (nothing to read: the piece is at the link), or `mixed`, in which case each entry has its own `content`.
- `key`: the feed's own id for the entry, as written; `null` when it gives none and the entry's address is its identity.
- `author`: names only, without addresses; several authors joined with a comma; an Atom entry without an author takes the feed's.
- `published`: the entry's date in UTC, to the second (its modification date when it has no other).
- `words` and `start`: the size and the opening of the entry's text, from its full content when there is one, else its summary.
- `blocks`: the kinds of block the content holds (`code`, `heading`, `image`, `list`, `quote`, `table`), which the reader must show.
- `enclosures`: how many files the entry attaches (podcast audio, media).

The expected values were not made with this project's parser. For the XML feeds they come from a reference parser (Universal Feed Parser, Python `feedparser` 6.0), for JSON Feeds from the JSON itself, and both were then corrected by hand where the reference was wrong or disagreed with the rules above (an address kept in an author's name, an Atom id resolved like a link, a self link taken as the site). The `content` labels and the notes are by hand.

## What is tested

`packages/sources/test/feed-corpus.test.ts` reads every feed with the feed connector's own decoding and parser and compares the format, title, site, number of entries, and for every entry its address, title, author, date, key and how its text starts. It then turns the entry's HTML into blocks, as the API does (`feedBlocks` from `@library/extractor/server`), and checks:

- `words`: the words in the blocks, captions of images, videos and recordings included, within 5 words or 10% of the expected count. The reference parser splits words a little differently (alt text, punctuation between tags), so an exact match would test the reference, not the reader.
- `blocks`: the kinds of block among code, heading, image, list, quote and table, exactly.
- `enclosures`: the number of files, each address once, from RSS `enclosure`, Atom `link rel="enclosure"`, Media RSS `media:content` (also inside `media:group`) and JSON Feed `attachments`.
- The `content` label against the full, excerpt or none rule ([specification](periodicals-reader.md)): at least 90% of the labelled entries must be classed like their label. The rule is in `packages/sources/src/feed/kind.ts`.

- The size and the number of entries its site sent (`meta.json`) against what a check reads: a feed that is over either is on a list in the test with the reason, since the saved copy is cut and cannot show it.
- An entry without an address: it must still have a key and a place to open.

- A feed in `baseline.json` must pass. A change that breaks one fails CI.
- A feed in `pending.json` is one the parser does not read correctly yet, with what is wrong. CI fails when a listed feed passes, so the list only shrinks.
- `FEED_CORPUS=report pnpm --filter @library/sources test feed-corpus --silent=false` prints every mismatch and every entry the rule classes unlike its label; `FEED_CORPUS=write` rewrites both lists (write the reasons in `pending.json` by hand afterwards).

On 09/12/2026 the parser reads all 120 feeds as expected and `pending.json` is empty; the rule classes 864 of the 915 labelled entries like their label (94.4%). The entries it gets wrong are the cases the specification names: abstracts and summaries of the same length that one site means as the whole piece and another as an opening (arXiv against Lilian Weng), whole posts with a "Read more" link, and a few one-line descriptions labelled `none`.

Two expected values were corrected by hand where the reference parser was wrong, each checked against the saved feed (decision 447): the `blocks` of entries 2 to 8 of `podcast-syntax`, whose show notes hold headings and lists the reference did not record, and the `words` of entry 8 of `fasterthanlime`, where the reference counted the fallback text of three video elements.

## Adding a feed

1. Add a line to `feed-corpus/capture.txt` and the `capture` label to the pull request. The "Capture corpus pages" workflow fetches every listed feed that has no source file yet and commits it. Feeds that refuse the request are skipped, not worked around.
2. Write `expected.json` from the feed itself or with a reference parser, never from this project's parser, and check it by hand. Give the `content` label by reading the entries against their pages.
3. Run the test and add the feed to `baseline.json`, or to `pending.json` with what is wrong.
