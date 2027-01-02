# Generated feeds

Feeds for pages that have none (issue [#154](https://github.com/davidmat/inkandwit/issues/154), decisions 1012 to 1019 and 1626 to 1629). When Subscribe finds no feed at an address, it offers to make one from the page. A model writes a recipe for the page once; from then on the page is read on a schedule without a model, and what is new on it goes into a feed that the feed reader follows like any other. The idea is taken from [Olshansk/rss-feeds](https://github.com/Olshansk/rss-feeds), which keeps a small scraper for each site and runs them all every hour.

## In Subscribe

1. A member pastes an address and presses **Find feeds**. When the site was read and names no feed, the dialog says so and offers **Make a feed from this page**.
2. The page is read, a model writes its recipe, and the recipe is tried on the page. The dialog shows the feed with its newest entries before anything is subscribed to.
3. **Subscribe** follows it. Its entries carry a title, a link, a date and at most a short summary; the reader fetches the whole article, as for any feed of excerpts.

A page somebody already made a feed of gives that same feed, at no cost, however its address is written (with or without `www.`, a last slash or `https`). When that feed has found nothing for three days, it is mended: a new recipe is written, and the feed keeps its address and its entries. A member who has had the day's recipes is told so before the page is read. A site that could not be read is not offered a feed, and a page on which no list of articles is found says so. The model call is booked to the member who asked, like any other.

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

`runRecipe` in `packages/sources/src/recipe/` runs it on a page. A page must give at least two entries, and the first fifty are taken.

- **Selectors** are plain CSS, run by the app's own engine in time that grows with the page (`select.ts`, decision 1626); one it does not know is refused. A part may be the entry's own element, and one that begins with `+` or `~` looks in the elements after the entry, for lists made of pairs: with `dt` as the entry, `+ dd a` is the link in its description.
- **A title** is an element's words, or else the `alt`, `aria-label` or `title` of what is in it, for cards that are a picture.
- **A date** comes from `<time datetime>`, from the words shown, or from an attribute of the element. Month names are read in nine languages, and dates as Chinese, Japanese and Korean write them. One that can be read two ways (`03/04/2026`) or that moves ("2 days ago") is no date. An entry without one gets the moment it was first seen. It never changes afterwards.
- **An entry is known by its address**, without the fragment and what only says where a link was clicked (`utm_source`, `ref`), and keeps the address it was first seen under (decision 1627).

The `recipe` workload writes one from the page's outline: its elements with their classes and a little of their text, long lists cut to their first rows, up to 40,000 characters (`pageOutline`). A page too long for that loses its menus and more of its rows first, so its list is still seen. The answer is checked and run on the page, and a model whose recipe finds nothing gets one more try, with what went wrong.

## The feeds Worker

`apps/feeds` runs at `feeds.inkandwit.app` (staging `feeds.stage.inkandwit.app`, locally port 8793), with a D1 database of its own. It holds pages, recipes and entries. It knows no member, and is never told who asked for a feed.

- **Its public side** serves `/<id>.atom` and `/<id>.json` and nothing else but `/health`. The id is long and random, answers are marked `noindex`, and a feed's answer carries an `ETag`, so a reader that has it gets a 304.
- **Its internal side** is the entrypoint `FeedsService`, which only the API Worker calls, through the Service Binding `FEEDS` (contract `FeedsApi`). The model call is the API's, so the feeds Worker needs no model.

### The schedule

A Cron Trigger every 15 minutes reads the feeds that are due: sixty a run at most, and after them twenty of those that failed the last time, so broken feeds never keep others waiting.

| When | The page is read next |
|---|---|
| A new feed | After three hours |
| The last read found something new | After half the time, an hour at least |
| The last read found nothing new | After a quarter more time, a day at most |
| The last read failed | After twice the time for each failure, a day at most |
| Nobody has read the feed for 30 days | Not at all, until somebody reads it: it rests |

A feed that nobody ever read, because the member closed the dialog, is deleted after two days. About 200 such previews are kept, the newest ones (one less than half an hour old always stays, because somebody may be looking at it), and there can be at most 1,000 feeds that somebody has read in the last 30 days. Once there are, a new page is refused before a model is asked for its recipe. So that one member cannot use them up, at most 20 recipes are written for a member in a day; a feed that was already made can always be had. A feed nobody has read for a year is deleted.

A feed serves the fifty entries it saw last, ordered by their dates. A hundred are kept.

### When a page changes

A site that is laid out anew leaves a recipe that finds nothing. After three days of that the feed counts as broken, and the API's step `made-feeds` (`tendFeeds` in `apps/api/src/made-feeds.ts`) has a model write a new recipe: for one feed a run, five in a day at most, and for the same feed once in a week. The recipe is saved when it finds a piece the feed already holds. Anything else may be another list of the same page, and is left to the admin. The call is booked to no member (**Recipes of made feeds**, under the app's own upkeep in [Statistics](admin-portal.md#statistics)).

When somebody reads a feed that has failed for a week, an [alert](operations.md#alerts) says that made feeds need a look.

### Politeness

Every request names `LibraryBot` and the page [inkandwit.app/bot](https://inkandwit.app/bot), which tells a site's owner what is read, how often and how to turn it away (`packages/schema/src/robot.ts`, `apps/site/bot.html`). The site's `robots.txt` is read at most once a day and honoured, under that name. Only the rules for that name are kept, for a day, and of at most 2,000 sites (decision 1514). A site whose rules for it come to more than 16 KB is taken to allow nothing. A page is asked for conditionally where the site allows it, goes through the same guard as every other fetch (public hosts only, 20 seconds, 3 MB), and is never opened in a browser to get around a refusal.

## In the admin portal

The page **Feeds** lists every made feed with its state: when its page was last read, how many entries were found, and since when and why it fails. A feed's page has **Read the page now**, **Pause** and **Resume**, the recipe with **Preview** and **Save**, **Repair with a model** and **Delete**. A repair is booked to the admin's own allowance and shows what the new recipe finds; it changes nothing until it is saved. After a new recipe is saved, entries the feed holds that are links of the page and that the recipe does not find are taken out: a wrong recipe had put them there. When the page has begun to name a feed of its own, the feed says so.

The admin sees the addresses of the pages feeds were made from, and not who asked for one or who reads it; the dialog says this before a feed is made. The [audit log](admin-portal.md#the-audit-log) names a feed by its id.

## The listing corpus

`listing-corpus/` holds saved listing pages of sites that also have a feed, each with that feed as it was at the same moment, so the right entries are known. The bench's `recipe` dataset is built from it ([Model test bench](test-bench.md)).

```
listing-corpus/
  capture.txt        <slug> <page> <feed>, one site a line
  <slug>/page.html   the page, without scripts, styles, drawings and comments
  <slug>/feed.xml    its feed (or feed.json), at most 30 entries
  <slug>/meta.json   both addresses and when they were fetched
  by-hand/<slug>/    page.html and expected.json, written for this project
```

To add a site, add its line to `capture.txt` and put the label `capture` on the pull request: the workflow fetches what is missing and commits it (`scripts/capture-listings.ts`). E-mail addresses and tokens are taken out as for the [feed corpus](feed-corpus.md), whose note on rights holds here too. A page that shows fewer than three of its feed's entries is kept out of the dataset.

The captured sites are blogs, because only a site with a feed gives its own answers. `by-hand/` holds twelve pages of other kinds, written for this project and not taken from any site (decision 1629): a town's news, a club's definition list, a table of jobs, a newsroom with a featured box above its list, cards whose titles are pictures, a library's notices, a program's releases, reports without dates, and four pages with no list at all (an article, a product's first page, opening hours, a shop's departments). They are in seven languages. `expected.json` has the page's address, the recipe a person would write, and every entry with the date the page shows, or `null` for no list; `packages/sources/test/listings.test.ts` holds the two together. To add one, write both files.
