# Translations

Ink & Wit is written in English and shown in 25 more languages: the web app, the site, the e-mails and the Chrome extension. The iPhone app follows. This page says how that works and holds the rules for whoever translates, a person or a model (decisions 1915 to 1922, issue [#1229](https://github.com/davidmat/inkandwit/issues/1229)).

## How it works

The source stays plain English. The build of the web app hands each sentence over to `packages/i18n`, where the English sentence is the key. `packages/i18n/messages/<language>.json` holds the translations. A sentence without a translation is shown in English, so a pull request that adds or changes words needs no translation of its own and never waits for one.

- The language is the one chosen in Membership, This device, and otherwise the first language of the browser that Ink & Wit has. It is chosen once for each page, so a choice reads the page again.
- Dates and numbers follow the language.
- Arabic and Hebrew run from right to left. Write styles with `left` and `right` as always: the build turns them into `inline-start` and `inline-end`.
- A sentence with a choice inside it (`{n === 1 ? "item" : "items"}`) is handed over whole, once for each outcome, so a translator never gets a fragment. Keep such choices inside one sentence and it works by itself.
- A sentence that comes from the API (a refusal, a line of the activity log) goes through `heard()` where it is shown, and is listed in `packages/i18n/messages/heard.json`. A new one goes there.
- A string that is not for reading goes in `messages/not-text.json` when the build takes it for a sentence.
- A word that is a noun in one place and a button in another is in `messages/apart.json`. Its button form has the key `Archive@action`.

Beside the web app, with the same catalogues:

- **The site** (`apps/site/languages.ts`): its built English pages are made again under `/<language>/`, and each lists the languages at its foot. The words of an element are one message, with the elements inside it as tags (`packages/i18n/src/page.ts`). The legal pages are in English alone.
  What the build writes into such a page of who runs Ink & Wit is translated with it (decision 1964). The words of a mark (`<!-- controller: runs -->`) are in `apps/site/controller-words.json`, a form for each set of facts a deploy may name, and each form is a message of its own: `missing` lists it with the form beside it, which names each fact. A fact (the name, the country, the address to write to) stands in the sentence as `<1/>`, in an element with `translate="no"`, so the message is the same whoever runs the site. The country's name is shown in the page's language where the build knows the country (`countryIn`), and as the deploy wrote it otherwise; a person's name is never changed. A new mark on one of these pages needs its forms in that file: the site's test fails when a page holds a sentence the translations do not read, because it would stay English.
- **The e-mails** (`apps/api/src/mail-language.ts`): written in English in `mail.ts` and looked up line by line as they are sent, in the language of the request that sends them. After a change to a message or its translation, run `node src/cli.ts mail`, which writes the API's file of words; a test fails until it is done. A line without a translation goes out in English, and the same test fails on one, so a changed message needs its translations in the same pull request.
- **The extension** (`apps/extension/build.ts`, `src/words.ts`): its build writes Chrome's `_locales`, and Chrome picks the browser's language.

Not translated: what the Librarian and the Publicist write, the admin portal, the docs, the terms and the privacy policy, and what a connected assistant reads.

## Commands

| Command, in `packages/i18n` | What it does |
|---|---|
| `node src/cli.ts missing <language>` | Lists what has no translation yet, with its place in the source |
| `node src/cli.ts add <language> <file.json>` | Checks translations (`{"English": "translation"}`) and adds the good ones |
| `node src/cli.ts check` | Shows faults and how much each language has |
| `node src/cli.ts prune` | Takes out what the apps no longer say |
| `node src/cli.ts mail` | Writes the e-mails' words for the API |

In `apps/web`, `node screens/languages.ts <directory> <languages> <screens>` draws screens in a language. The made-up language `xx` puts brackets around every sentence that was handed over, so English without brackets is a sentence the build missed.

## Rules for the translator

Translate the meaning, as a good writer of the language would have written it for this app. Do not follow English word order, and do not make a sentence longer than it has to be: most of them are on buttons, rows and narrow screens.

- **Voice.** A good librarian at a small independent library: calm, exact, dry, on the reader's side. No exclamation marks, no urgency, no cheer, no apologies the English does not make. No em dashes. See the [brand guide](brand.md).
- **Address.** Use the form of address that good reading and writing apps use in the language, and the same one everywhere. It is recorded in the language's terms file.
- **Gender.** Say nothing about the reader's gender, and prefer a wording that avoids it to a doubled form with a slash.
- **Buttons** take the form the language's own software uses (infinitive, imperative or noun), the same one everywhere.
- **Case.** Sentence case, unless the language has its own rule. Section names take a capital where the language would give a proper name one.
- **Punctuation** is the language's own: its quotation marks, its spaces before marks, its full stop.

### What stays as it is

- The name **Ink & Wit**, always, in Latin letters. It takes no case ending and no suffix glued to the ampersand or the name: word the sentence around it, or use the language's usual way to attach an ending to a foreign name.
- "Sapere aude", names of companies and products (Chrome, YouTube, Claude, Google, Apple, Mastodon), file formats (PDF, EPUB, RSS, OPML, CSV, JSON), keys on a keyboard as the language's own keyboards name them, and addresses.
- `{name}` is a value that is put in. Keep it exactly, and put it where the language wants it. The file and line beside a message say what it holds.
- `<1>words</1>` is an element around words, such as a link or bold type: keep the tags around the matching words. `<1/>` is an element by itself, such as an icon or a name. Every tag of the English is in the translation, and no other.

### Numbers

English often gives two messages, such as `1 item` and `{n} items`. Translate each on its own. When a value is a count and the language has more forms than two, write them in the message with the plural rules of the language:

`{n, plural, one {# článek} few {# články} other {# článků}}`

Use exactly the categories the language has (`zero`, `one`, `two`, `few`, `many`, `other`) and always `other`. `#` is the number. A language with one form (Japanese, Chinese, Korean, Vietnamese, Indonesian, and others where the noun does not change after a number) needs no plural at all. `add` refuses a message that lacks a form.

### Terms

These are the fixed names of the app. Each language has one word for each, used everywhere, kept in `packages/i18n/terms/<language>.md` with the form of address and other choices. Read that file before you translate and add to it when you settle something new.

| English | What it is |
|---|---|
| Library | The section with everything that was saved. With a small letter: a member's library as a whole |
| Reading | The shelf of what is to be read, and what is being read. Not the act |
| Reference | The shelf of what is kept to look things up in |
| Archive | The shelf of what was put away. As a button: to put it there |
| Read, Unread | The states of an item |
| Up next | The Librarian's short ranked list of what to read now |
| Item | One thing that was saved: an article, a video, a PDF |
| Collection | A group of items a member makes and names |
| Topic | A subject the Librarian gives items |
| Tag | A label on an item |
| Highlight | A passage a member marked. As a button: to mark it |
| Note | What a member wrote beside something |
| Capture | A picture, a region of a page or a moment of a video that was kept as a highlight |
| Feeds | The section for subscriptions to sites, newsletters and podcasts |
| Entry | One new piece in a feed, before it is saved |
| Encyclopedia | The pages the Librarian compiles from the library |
| Librarian | The agent role that keeps the library: a role, spoken of as a person who works in a library |
| Publicist | The agent role that suggests what a member might write and helps to get it read. Not an advertiser |
| Bulletin | The board of cards on which the Librarian pins what it found |
| Chat | The conversation with the Librarian |
| Writing desk | Where a member's drafts are |
| Draft, Pitch | A text being written; the Publicist's suggestion for one |
| Membership | The section about the member's account and settings. Not a fee |
| Member | A person with an account |
| Activity | The log of what was done in the library, and by whom |
| Deleted | Where things wait before they are gone for good |
| Snapshot, saved copy | The copy of a page as it was when it was saved |
