# Generated feeds

Feeds for pages that have none (issue [#154](https://github.com/davidmat/inkandwit/issues/154), decisions 1012 to 1016). When Subscribe finds no feed at an address, it offers to make one from the page. A model writes a recipe for the page once; from then on the page is read on a schedule without a model, and what is new on it goes into a feed that the feed reader follows like any other. The idea is taken from [Olshansk/rss-feeds](https://github.com/Olshansk/rss-feeds), which keeps a small scraper for each site and runs them all every hour.

## In Subscribe

1. A member pastes an address and presses **Find feeds**. When the site was read and names no feed, the dialog says so and offers **Make a feed from this page**.
2. The page is read, a model writes its recipe, and the recipe is tried on the page. The dialog shows the feed with its newest entries before anything is subscribed to.
3. **Subscribe** follows it. Its entries carry a title, a link, a date and at most a short summary; the reader fetches the whole article, as for any feed of excerpts.

A page somebody already made a feed of gives that same feed, at no cost. A site that could not be read is not offered a feed, and a page on which no list of articles is found says so. The model call is booked to the member who asked, like any other.

The page to give is the one where the site lists its articles, such as a blog's front page. A page that only fills itself in with a script shows nothing to a plain fetch, so no feed can be made of it (decision 1016).

## The recipe

A recipe is data: a CSS selector for each part of an entry (`FeedRecipe` in `packages/schema/src/feeds.ts`).

| Part | What it finds |
|---|---|
| `entry` | The element of one entry, repeated for each |
| `link` | In it, the link to the entry; empty when the entry is itself the link |
| `title` | In it, the title; empty when the link's own text is the title |
| `date` | In it, the date; empty when the page shows none |
| `summary` | In it, a short text; empty when there is none |

`runRecipe` in `packages/sources/src/recipe/` runs it on a page. A page must give at least two entries, and the first fifty are taken. An entry's identity is its address without the fragment. Its date is the page's, or else the moment it was first seen, and never changes afterwards.

The `recipe` workload writes one from the page's outline: its elements with their classes and a little of their text, long lists cut to their first rows, up to 40,000 characters (`pageOutline`). A page too long for that loses its menus and more of its rows first, so its list is still seen. The answer is checked and run on the page, and a model whose recipe finds nothing gets one more try, with what went wrong.

## The feeds Worker

`apps/feeds` runs at `feeds.inkandwit.app` (staging `feeds.stage.inkandwit.app`, locally port 8793), with a D1 database of its own. It holds pages, recipes and entries. It knows no member, and is never told who asked for a feed.

- **Its public side** serves `/<id>.atom` and `/<id>.json` and nothing else but `/health`. The id is long and random, answers are marked `noindex`, and a feed's answer carries an `ETag`, so a reader that has it gets a 304.
- **Its internal side** is the entrypoint `FeedsService`, which only the API Worker calls, through the Service Binding `FEEDS` (contract `FeedsApi`). The model call is the API's, so the feeds Worker needs no model.

### The schedule

A Cron Trigger every 15 minutes reads the feeds that are due, sixty a run at most.

| When | The page is read next |
|---|---|
| A new feed | After three hours |
| The last read found something new | After half the time, an hour at least |
| The last read found nothing new | After a quarter more time, a day at most |
| The last read failed | After twice the time for each failure, a day at most |
| Nobody has read the feed for 30 days | Not at all, until somebody reads it: it rests |

A feed that nobody ever read, because the member closed the dialog, is deleted after two days. About 200 such previews are kept, the newest ones (one less than half an hour old always stays, because somebody may be looking at it), and there can be at most 1,000 feeds that somebody reads. Once there are, a new page is refused before a model is asked for its recipe. So that one member cannot use them up, at most 20 recipes are written for a member in a day; a feed that was already made can always be had.

### Politeness

The site's `robots.txt` is read at most once a day and honoured, under the name `LibraryBot`. Only the rules for that name are kept, for a day, and of at most 2,000 sites (decision 1514). A site whose rules for it come to more than 16 KB is taken to allow nothing. A page is asked for conditionally where the site allows it, goes through the same guard as every other fetch (public hosts only, 20 seconds, 3 MB), and is never opened in a browser to get around a refusal.

## In the admin portal

The page **Feeds** lists every made feed with its state: when its page was last read, how many entries were found, and since when and why it fails. A feed's page has **Read the page now**, **Pause** and **Resume**, the recipe with **Preview** and **Save**, **Repair with a model** and **Delete**. A repair is booked to the admin's own allowance and shows what the new recipe finds; it changes nothing until it is saved. When the page has begun to name a feed of its own, the feed says so.

The admin sees the addresses of the pages feeds were made from, and not who asked for one or who reads it; the dialog says this before a feed is made. The [audit log](admin-portal.md#the-audit-log) names a feed by its id.

## The listing corpus

`listing-corpus/` holds saved listing pages of sites that also have a feed, each with that feed as it was at the same moment, so the right entries are known. The bench's `recipe` dataset is built from it ([Model test bench](test-bench.md)).

```
listing-corpus/
  capture.txt        <slug> <page> <feed>, one site a line
  <slug>/page.html   the page, without scripts, styles, drawings and comments
  <slug>/feed.xml    its feed (or feed.json), at most 30 entries
  <slug>/meta.json   both addresses and when they were fetched
```

To add a site, add its line to `capture.txt` and put the label `capture` on the pull request: the workflow fetches what is missing and commits it (`scripts/capture-listings.ts`). E-mail addresses and tokens are taken out as for the [feed corpus](feed-corpus.md), whose note on rights holds here too. A page that shows fewer than three of its feed's entries is kept out of the dataset.
