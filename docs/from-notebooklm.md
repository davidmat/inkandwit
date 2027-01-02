# Ink & Wit, NotebookLM and the LLM wiki

For who uses NotebookLM, which Google renamed Gemini Notebook, or keeps a wiki that a model writes, and wants to know what Ink & Wit is beside them. All three have a model work on sources you chose. They differ in what you end up with.

The short answer: a notebook answers when you ask it, and a wiki you keep with an LLM is a project to build and to keep running. Ink & Wit is a library with a Librarian that works without being asked, on what you already read. It is the LLM wiki, without the project.

What this page says about the other two was read on 2 January 2027, in [Google's post of 16 July 2026](https://blog.google/innovation-and-ai/products/gemini-notebook/notebooklm-gemini-notebook/) and in [Andrej Karpathy's note of 4 April 2026](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f). Both change, so look there before you decide.

## NotebookLM, now Gemini Notebook

You make a notebook, put sources into it and ask. The answers rest on those sources, and it makes summaries of them to listen to and to watch.

Ink & Wit has no notebooks. It is one library, which you fill by saving what you read, and one [Encyclopedia](encyclopedia.md) across all of it, which the Librarian writes and keeps up as you read on. Nothing is asked for: a page appears when your library holds enough about a subject, a person or a tool, a card on the [Bulletin](librarian.md#the-bulletin) when two of your sources disagree, and a suggestion when something would take your reading further. And it is a place to read in, with a reader, highlights and notes, and what you highlighted counts for most in what gets written.

| | Gemini Notebook | Ink & Wit |
|---|---|---|
| What you give it | Sources, a notebook at a time | Everything you save to read: articles, videos, podcasts, posts, PDFs, EPUBs and feeds |
| Answers from your sources, with where they come from | Yes | Yes, in [Chat](librarian.md#chat) |
| What is made from them | Summaries to listen to and to watch, and more | Written pages, each sentence with its source, kept up as you read on |
| When it works | When you ask | Without being asked, as you read on |
| What it costs | Free to start, with Google's paid plans for more | Nothing, while it is small |
| Who runs it | Google | One person |

If you want to study a stack of documents for one piece of work, and hear it explained, Gemini Notebook is made for that and Ink & Wit is not. Ink & Wit makes no audio and no video, and its pages are in English whatever language you read in.

## The LLM wiki

Karpathy's note describes "a pattern for building personal knowledge bases using LLMs". It has three layers: your raw sources, which the model never changes; the wiki, a folder of pages the model writes and maintains; and the schema, a document that tells the model how the wiki is built. And it has three things you do with it: ingest a source, query the wiki, and lint it, which is asking the model to look for contradictions, stale claims and pages nothing links to. "You never (or rarely) write the wiki yourself."

The Encyclopedia is such a wiki, kept up for you, from what you already read. There is no folder to lay out, no schema to write and no agent to run.

| In the note | In Ink & Wit |
|---|---|
| Raw sources | The items in your library, each with a saved copy that is never changed |
| The wiki | The pages of the Encyclopedia |
| The schema | The Librarian's rules, which you can read in [The Encyclopedia](encyclopedia.md) and [The Librarian](librarian.md), and your own Notes to the Librarian |
| Ingest | Saving. The Librarian reads each item and brings the pages it touches up to date |
| Query | Chat, and **Save as a page** under a good answer |
| Lint | The Librarian's upkeep. A contradiction between two things you read goes on the Bulletin, with both quoted word for word |

What is different from building it yourself:

- **You do not edit the pages.** You comment on a page, and the Librarian writes the new version. Your own notes on a page are yours alone.
- **Every sentence cites.** It ends in a number that leads to the highlight, the note or the item it rests on, and a page made only from things you have not read says that it is a first sketch.
- **Your highlights come first.** What you marked counts for more than anything a model concluded.
- **You choose no model and run nothing.** That is the convenience, and the limit: the models are chosen for everybody, the Librarian has a monthly allowance, and you cannot run Ink & Wit yourself. Its source is public to read and is not open source.
- **The pages are still yours to take.** You can download them at any time as Markdown, with everything else you keep ([Take everything with you](your-data.md#take-everything-with-you)).
- **Your assistants can read them.** Claude, ChatGPT and any other assistant that speaks MCP can search and read the library and its pages, and add to the library ([Connect an assistant](assistants.md)). It can archive nothing and delete nothing.

If you enjoy building it, build it. If you want the pages, these are the pages.

## Bring your sources

There is no importer. What you read on the web comes along as a list of links: press `n` (or **Add**), paste a list with one address on a line and choose **Save**. PDFs and EPUBs are dropped on Add, or chosen there on a phone. The library takes in a few hundred new items a day, so a large collection takes several days.

Notes and pages you wrote yourself do not come along: the Encyclopedia is written from what you read and marked here.
