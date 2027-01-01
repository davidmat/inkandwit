# Connect an assistant

Assistants such as Claude and ChatGPT reach the library through its MCP server, the Ink & Wit connector. An Agent Skill teaches them to use it well.

## The connector

Add a custom connector with the address `https://mcp.inkandwit.app/mcp` (staging: `https://mcp.stage.inkandwit.app/mcp`) and sign in with your Ink & Wit account. The connector can search and read the library, its Encyclopedia, the Bulletin and Feeds, and it can save, tag, highlight, annotate, add to Collections, comment on pages, accept Acquisitions, subscribe and save entries. It cannot archive, mark as read, unsubscribe, dismiss or delete anything (decision 172). Reading needs only the read permission; adding anything, and asking the Librarian a question (which writes to your Chat and counts as a question to the Librarian, so it waits while the Librarian is resting), needs the write permission too, and the assistant asks for it when it first needs it. Every change it makes is in the activity log, under the assistant's name, and can be undone.

A question to the Librarian that takes longer than about 40 seconds comes back as still being written, with a handle the assistant asks again with, so a long answer is never asked for twice. The Librarian answers one assistant's question at a time. All your assistants together, the browser's own agent among them, can put 40 questions to it and leave 40 comments on pages a day; past that they are told to read the library themselves until tomorrow. Your own questions and comments are not counted (decision 1816).

An item you marked "do not process" is left out of the connector's search, and reading it gives only its title, address and Collections: never its text, summary, tags, Topics, highlights or notes, and the connector cannot highlight it. Bulletin cards about it are left out too (decision 734). Encyclopedia pages may still quote what the Librarian wrote from it before you marked it, until a revision removes that text; the Librarian draws nothing new from it once marked.

While your account is paused, the connector answers that it is, and works again when the account is resumed, without connecting again. Once an account is deleted, the connector forgets its connections the next time an assistant uses one ([Accounts](accounts.md)).

## The Ink & Wit skill

The skill is the folder [`skills/library`](https://github.com/davidmat/inkandwit/tree/main/skills/library) in the repository: a `SKILL.md` in the [Agent Skills](https://agentskills.io/specification) format (decision 326). It tells an assistant to answer from the Encyclopedia and your highlights before its own summary, to keep what the library holds apart from what it adds, to quote passages exactly when it highlights, to reuse your tags and Collections, and to say plainly what only you can do in the app.

- **Claude (web and desktop):** download [library-skill.zip](https://docs.inkandwit.app/library-skill.zip), which the docs site builds from that folder on every publish, and upload it under Customize > Skills. It works together with the Ink & Wit connector.
- **Claude Code:** copy `skills/library` to `~/.claude/skills/library`.
- **Other assistants that read Agent Skills:** use the same folder, as their documentation describes.

A test in `apps/mcp/test/skill.test.ts` checks the skill against the specification and fails when a connector tool is added, renamed or removed and the skill does not follow.
