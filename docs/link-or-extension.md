# Link or extension: what to save how

A guide to the two ways a page gets into the library, and which one to use for what. Most pages are fine saved as a link. A few, X above all, come out whole only when you save them with the Chrome extension.

## The two ways in

**A link.** You give the library an address and its server fetches the page: the Add dialog (`n`), dropping a link, the share sheet on Android and ChromeOS, the iPhone Shortcut, the connector in Claude or ChatGPT, and the Librarian's Acquisitions. The server reads the page the way a visitor who is not signed in would. When the plain page is nearly empty or a script shell, it opens it again in a real browser (Cloudflare Browser Rendering) and reads what that shows. That browser is never signed in to anything.

**The Chrome extension.** You press its button on the page you are looking at, and it sends the page exactly as Chrome shows it to you: signed in, past the cookie banner, after the page's scripts have run. On X it does more than that: it scrolls through the conversation to read the whole thread, and reads an X Article's text (decision 116 and decision 316). The server still makes the item, but from what you saw instead of what it can fetch.

## Which to use

| Kind of page | As a link | With the extension |
|---|---|---|
| Articles and blog posts on the open web | Whole | Whole |
| Documentation, Wikipedia, MDN, Stack Overflow, Hacker News, arXiv | Whole (each has its own reader) | Whole |
| PDF and EPUB addresses, uploaded files | Whole | Not needed: on a PDF the extension hands the address to the server |
| YouTube videos | Whole: title, channel, description and transcript | Whole |
| Podcasts and audio files | Whole, with a transcript | Not needed |
| GitHub repositories | Whole | Whole |
| **An X post** | Often only the one post, and sometimes nothing | **Whole** |
| **An X thread** | **Only the first post** | **Whole thread** by the author, with quoted posts and pictures |
| **An X Article** (X's long-form posts) | **Title and cover at most, no text** | **Whole Article** with its pictures |
| **Paywalled pages** you subscribe to (news, Substack, Medium) | The teaser, or nothing | **Whole**, as you can read it |
| **Pages behind a sign-in** (your accounts, intranets, LinkedIn) | The sign-in page, or nothing | **Whole** |
| **Sites that check for bots** (Cloudflare, DataDome) | Refused, with a note saying so | **Whole**, once you have passed the check yourself |

The rows in bold are where the extension matters. In short: use the extension for anything on X, anything you pay for, and anything you have to sign in to see. For everything else, a link is as good.

## What the extension adds

Beyond sending the page as you see it:

- **Whole X threads and Articles.** X shows signed-out visitors one post at a time and no Article text, and it keeps only the posts near the screen in the page. The extension scrolls the conversation from the top and stops where someone else replies, so the item holds the author's whole thread. Web links in the author's posts (at most three) are saved as items of their own and linked to the thread (decision 198).
- **Highlights on the live page.** Select text on the page to highlight it, and see the highlights you already have when you come back to it. The extension reads a page only when you act on it (save, capture, shortcut), so a saved page shows its highlights after a click on the toolbar button; turn on "Show my highlights on every page I saved" in the extension's options to see them as soon as the page opens (decision 505).
- **Image captures.** Save an image on the page as a highlight. An image is sent as your browser sees it, signed-in images included, when it comes from the page's own site or every site is allowed in the options; otherwise Ink & Wit fetches it by its address. (PDF regions and video moments are captured in the app's reader, whichever way the item was saved.)

The page is still kept as a permanent snapshot either way (decision 12), so you can read it in the app after the original changes or disappears.

## What each looks like saved

**An article, from a link or the extension:** the same. The reader shows its title, author, date and text, with its pictures, and the original page is kept as the snapshot.

**An X thread, from the extension:** one item titled with the author's name and the start of the first post. The reader shows every post of the thread in order, each with its own pictures and video posters, a quoted post set apart under the post that quotes it, and the articles it links to listed as "links to".

**The same thread, from a link:** one item holding only the first post, or a nearly empty item when X answered with its sign-in page. Nothing in the item says the rest is missing.

**An X Article, from the extension:** one item under the Article's own title, with the post's words once, then the cover, the text with its headings and quotes, and its pictures and video posters.

**The same Article, from a link:** the title and perhaps the cover, without the text.

**A paywalled page, from a link:** the teaser paragraph and the subscribe box, or, when the site answered with a bot check, an item that says which site blocked the server and asks you to save it with the extension.

## Saving from a phone

There is no extension on a phone, so everything saved from the iPhone Shortcut or the Android share sheet is saved as a link. An X post shared from a phone therefore comes out thin today. Until the library can read X from a link ([#226](https://github.com/davidmat/library/issues/226)), save X threads and Articles from Chrome on a computer, or save them again there later (below).

## Saving again

If an item came out thin from a link, open the original in Chrome (Open original is in the item's menu in the Library) and save it with the extension. That makes a second, whole item beside the thin one: delete the thin one, which moves it to Deleted.
