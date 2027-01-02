# Link or extension: what to save how

A guide to the two ways a page gets into the library, and which one to use for what. Most pages are fine saved as a link, X included. A few, the ones behind a paywall or a sign-in, come out whole only when you save them with the Chrome extension.

## The two ways in

**A link.** You give the library an address and its server fetches the page: the Add dialog (`n`), dropping a link, the share sheet on Android and ChromeOS, the iPhone Shortcut, the connector in Claude or ChatGPT, and the Librarian's Acquisitions. The server reads the page the way a visitor who is not signed in would. When the plain page is nearly empty or a script shell, it opens it again in a real browser (Cloudflare Browser Rendering) and reads what that shows. That browser is never signed in to anything. A link to an X post is different: the server reads it through X's official API, with its thread and an X Article's text, and keeps what it read for everyone, so the same post is never paid for twice (decisions 666 and 667).

**The Chrome extension.** You press its button on the page you are looking at, and it sends the page exactly as Chrome shows it to you: signed in, past the cookie banner, after the page's scripts have run. On X it does more than that: it scrolls through the conversation to read the whole thread, and reads an X Article's text (decision 116 and decision 316). The server still makes the item, but from what you saw instead of what it can fetch.

## Which to use

| Kind of page | As a link | With the extension |
|---|---|---|
| Articles and blog posts on the open web | Whole | Whole |
| Documentation, Wikipedia, MDN, Stack Overflow, Hacker News, arXiv | Whole (each has its own reader) | Whole |
| PDF and EPUB files, uploaded or behind a link, whatever the address looks like (`arxiv.org/pdf/1706.03762`) | Whole | Not needed: on a PDF the extension hands the address to the server |
| Text and Markdown files | Whole, as an article | Not needed |
| Pictures, Word files, data (JSON) and feeds | Refused, with a note saying what the address is | Not needed: save a picture from the page it is on |
| Pages that are not there any more | Refused, with a note saying so | Only if your browser can still open it |
| YouTube videos | Whole: title, channel, description and transcript | Whole |
| Podcasts and audio files | Whole, with a transcript | Not needed |
| GitHub repositories | Whole | Whole |
| An X post | Whole, through the X API, a long one too. The post it answers, when that is somebody else's, stands above it as a quote, and a poll is a list with each option's share (decision 1905) | The post |
| A post on Mastodon or Bluesky | Whole, with the rest of its author's thread, its pictures and the post it quotes. A Bluesky account can ask to be shown only to people who are signed in: its posts are refused, with a note saying so | The same; a post that is refused as a link is kept as you see it |
| An X thread | Whole thread by the author, up to its first 200 posts, with quoted posts, pictures and videos that play | Whole thread, as you see it; a video is its poster |
| An X Article (X's long-form posts) | Title, cover, text, pictures and videos that play. X's API gives the text without its layout, so headings are guessed and lists, quotes and embedded posts stay plain paragraphs (decision 672). When X gives only the title, the reader says so and links to the Article (decision 670) | Whole Article, with its headings and the pictures inside it; a video is its poster |
| **Paywalled pages** you subscribe to (news, Substack, Medium) | The teaser, or nothing | **Whole**, as you can read it |
| **Pages behind a sign-in** (your accounts, intranets, LinkedIn) | The sign-in page, or nothing | **Whole** |
| **Sites that check for bots** (Cloudflare, DataDome) | Refused, with a note saying so | **Whole**, once you have passed the check yourself |

The rows in bold are where the extension matters. In short: use the extension for anything you pay for and anything you have to sign in to see. On X, a link is enough; the extension still keeps an Article's exact layout (lists, quotes, embedded posts), which X's API does not give, but a video plays only in a thread or an Article saved from a link: x.com does not tell the page where its video files are. For everything else, a link is as good.

## What the extension adds

Beyond sending the page as you see it:

- **X as you see it.** A link already gets the whole thread and an Article's text, cover and pictures through X's API, with headings guessed from the text (decision 672). The extension reads the page instead: it keeps an Article's exact layout, with its lists, quotes and pictures where the author put them, and it works without the X API. X keeps only the posts near the screen in the page, so the extension scrolls the conversation from the top and stops where someone else replies, so the item holds the author's whole thread. Web links in the author's posts (at most three) are saved as items of their own and linked to the thread (decision 198), at the address they lead to and never at X's short `t.co` one (decision 1901). What an Article cites in its text is not saved: those links stay in the text (decision 1904). Both hold for a link to X too.
- **Highlights on the live page.** Select text on the page to highlight it, and see the highlights you already have when you come back to it. The extension reads a page only when you act on it (save, capture, shortcut), so a saved page shows its highlights after a click on the toolbar button or the shortcut (decisions 505 and 506).
- **Image captures.** Save an image on the page as a highlight. An image is sent as your browser sees it, signed-in images included, when it comes from the page's own site; otherwise Ink & Wit fetches it by its address. (PDF regions and video moments are captured in the app's reader, whichever way the item was saved.)

The page is still kept as a permanent snapshot either way (decision 12), so you can read it in the app after the original changes or disappears.

## What each looks like saved

**An article, from a link or the extension:** the same. The reader shows its title, author, date and text, with its pictures, and the original page is kept as the snapshot.

**An X thread, from the extension:** one item titled with the author's name and the start of the first post. The reader shows every post of the thread in order, each with its own pictures and video posters, a quoted post set apart under the post that quotes it, and the articles it links to listed as "links to".

**The same thread, from a link:** the same item, read through X's API: every post by the author in order, with pictures, videos and quoted posts. A video plays in the text, and a GIF repeats silently (decision 1044). If X is rate limiting or down when you save, the save is tried again a few times over the next minutes, and then for a day; no part of a thread is taken for the whole of it meanwhile (decision 1900). If X refuses only the rest of a thread, the item holds the post and says that there may be more: save its link again and it is read again. When X answers that it has no such post (it was deleted, its account is protected, or X withholds it), the save fails and says so: X's page would show only an error (decision 673). Only when X refuses the read itself (the key is rejected) does the server fall back to the page X shows signed-out visitors, which is usually only the first post.

**A thread of more than 200 posts, from a link:** saved from its first post, the item holds the first 200 and ends with a line that the thread goes on, with a link to it on X. Saved from a later post, it holds the posts around that one and says where earlier ones are missing (decision 1903).

**An X Article, from the extension:** one item under the Article's own title, with the post's words once, then the cover, the text with its headings and quotes, and its pictures and video posters.

**The same Article, from a link:** one item under the Article's title, with its cover, its whole text and links one paragraph to a line, short title-like lines as headings, and its pictures and videos in the gaps X leaves in the text, in X's order (decision 672). X's API gives an Article as plain text, so lists, quotes and embedded posts stay plain paragraphs, and a picture is in the right place only when X's gaps and its list of pictures match.

**A paywalled page, from a link:** the teaser paragraph and the subscribe box, or, when the site answered with a bot check or refused the server, the article from the site's public feed when that holds all of it. Without one, the iPhone app opens the page on your phone by itself the next time it is open. Until then the item says which site it was and asks you to save it from your own browser: with the extension, or from Safari on an iPhone.

## Saving from a phone

The iPhone app saves a page shared from Safari as Safari shows it, signed in, as the extension does (decision 1104). When you share the same page again from Safari, it replaces what the server fetched, in the same item. Shared from any other app, it is a link.

There is no extension on a phone, so everything saved from the iPhone Shortcut or the Android share sheet is saved as a link. That is fine for X: posts, threads and Articles come out whole from a link ([#226](https://github.com/davidmat/inkandwit/issues/226)). Paywalled pages and pages behind a sign-in are the ones to share from Safari to the iPhone app, or to save again from Chrome on a computer (below).

A post is read from X once and kept for every member, so the save of a post somebody already saved asks X nothing. The admin sets how many posts X is asked for in a day for one member (200 unless changed, [Accounts](accounts.md#fair-use)); past that number, the save of a post that is not kept yet fails with a line that says so, and is tried again by itself within a day, when it is read whole (decision 1907). The extension is not affected: it saves the page as you see it.

## When X removes a post

X's terms ask that posts read through its API be removed once they are deleted, made private, or its account deactivated or suspended on X. Every six hours the library asks X about every post it read that way, and an item saved from a link to such a post is emptied to a short note saying so (decision 668). An item saved with the extension keeps the page as you saw it. The passages you highlighted in it go too, since they are the post's words, but your notes stay, because they are your own writing.

Only what was removed goes (decision 1906). When one post of a thread is deleted, or a post that it quotes or answers, the rest is read again without it into the same item, and your highlights in the posts that remain stay where they are. When X cannot give the rest just then, the item is emptied with a note that says which of the two happened, and is filled again when X can; a highlight's passage does not come back then. After a library was put back from a backup, the next check asks about the posts its items hold, so what was removed meanwhile is removed again (decision 1909).

## When a post is edited

A post can be edited on X for a short while after it is written. The same check tells the library which of the posts it keeps have a newer version. Such a post is read again, once, and an item saved from a link to it then shows the newest version, whichever version's address you saved (decision 845). A post quoted inside another keeps the version that was quoted, as it does on X. An item saved with the extension keeps the page as you saw it.

## Saving again

One page is one item, however often and from wherever you save it: a second save of a page you already keep gives you the item you have, never a copy (decision 752).

If an item came out thin from a link, open the original in Chrome (Open original is in the item's menu in the Library) and save it with the extension. The page as your browser shows it replaces the thin one in the same item, and your highlights and notes stay (decision 466). An item that failed is tried again when you save it again, from a link or with the extension. So is an X Article that came out with only its title: save its link again later and the same item is read again.

A thread its author went on with after you saved it is read again too when you save its link again, at most once a day, as long as the copy was made less than a week after the thread's newest post (decision 1908).
