---
name: library
description: Use the owner's Ink & Wit library through its connector (an MCP server named Ink & Wit) to answer from what they saved, read and highlighted, and to save, highlight, annotate or file things for them. Use when the user asks what they saved or read about something, asks about their notes, highlights, Encyclopedia, Bulletin, Feeds or Librarian, or asks to save a link, keep a passage or file something in their library.
metadata:
  author: davidmat
  version: "1.0"
---

# Ink & Wit

Ink & Wit is one person's library: articles, videos, tweets, PDFs, repos and tools they saved to come back to, with their highlights and notes. The Librarian, an agent that keeps it, compiles what it holds into the Encyclopedia: cited pages about sources, Topics, concepts, people and organisations. You reach all of it through the Ink & Wit connector's tools. The connector reads and adds only: you can never archive, mark as read, unsubscribe, dismiss or delete anything, and the user can undo every change you make.

## Answering a question from the library

1. Start with the Encyclopedia, which already joins what many items say. Call `read_encyclopedia_index` for the Topics and pages, or `list_pages` for one kind, then `read_page` for the pages that fit.
2. Then `search` for items, highlights and notes the pages do not cover, and `read_item` to read an item. Read the user's own `read_highlights` on an item before quoting it: what they marked is what mattered to them.
3. For a question that needs reasoning across the library, `ask_librarian` and pass its answer on. The user sees that exchange in their own Chat, under your name. When the answer comes back as `pending`, call `ask_librarian` again with its `questionId` and no question until the answer is there; do not ask the question anew. It answers one assistant's question at a time and a limited number a day: when it says so, answer from what you can read yourself.
4. Answer from what you read, and say where each point comes from: the item's title and link, or the page's title. Keep the library's citations, such as `[item:<id>]`, out of your answer unless the user asks for them.
5. Keep what the library holds apart from what you know: when you add something from outside it, say so. When the library holds nothing on the question, say that plainly before answering from elsewhere.

Prefer the user's highlights and the Encyclopedia over your own summary of a saved article: they are the user's reading, not yours.

An item the user marked "do not process" is never found by `search`, and `read_item` gives it with `withheld: true`: its title and address only, no text, summary, highlights or notes, and `highlight` refuses it. Do not try to read it another way; tell the user it is kept out of assistants if they ask about it.

## Adding to the library

- **Save** a link with `save` when the user asks (web addresses only: http or https), or when they share one and want to keep it. Do not save what they only asked you to read or summarise.
- **Highlight** with `highlight`: quote the passage exactly as `read_item` shows it, with a little text before or after it (`prefix`, `suffix`) when it occurs more than once. A line `[Picture: …]` says what a picture shows in a model's words, not the author's: do not quote it, and quote no passage across it. Add the user's thought as the highlight's note, in their words.
- **Notes** go on an item or a highlight with `annotate`; a highlight holds one note.
- **Tags and Collections**: `tag` with names the user already uses where they fit (`read_item` shows an item's tags), and `add_to_collection` by the Collection's name from `list_collections`. A new name creates a new one, so check the list first.
- **Suggestions**: `list_acquisitions` shows what the Librarian suggests and why; `accept_acquisition` only when the user says yes.
- **Feeds**: `list_sources` shows the subscriptions and the kinds of source with their fields, `subscribe` adds one, `list_entries` shows new posts, and `save_entry` saves one to the library.

Give every change a short `reason` in a sentence: the user reads it in their activity log.

## Pages and the Librarian

You cannot edit an Encyclopedia page. To correct one, add to it or ask about it, `comment_on_page`, quoting the passage exactly; the Librarian answers on the page and revises it from the library's sources. `list_cards` shows the Librarian's Bulletin: what it found and did lately.

Asking the Librarian, or commenting, is only ever a question or a suggestion. It never moves, archives or deletes anything, so do not ask it to.

## When the user asks for something the connector cannot do

Archiving, marking as read, deleting, taking a tag off, unsubscribing or dismissing a card are the user's own steps in the Ink & Wit app. Say so in one line, and offer what you can do instead, such as a note on the item.
