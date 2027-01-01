/**
 * The remote MCP server (docs/architecture.md, "MCP"; decisions 172 and 179). Assistants such as
 * Claude and ChatGPT search, read, save, tag, highlight, annotate and add to Collections in the
 * library of the person who authorised them. There is no tool that archives, dismisses or deletes
 * (decision 44); a test enumerates the tools to prove it.
 *
 * This Worker speaks MCP; the library is the API Worker's, reached through the `LIBRARY` Service
 * Binding (`AssistantApi` in `@library/schema`), which scopes every call to the user and logs every
 * change. The server is stateless (MCP 2026-07-28): `createMcpHandler` builds a fresh `McpServer`
 * for every request, and the user comes from the OAuth token the resource server verified
 * (`oauth.ts`).
 */

import { type AssistantApi, type AssistantCaller, boundedRecord, ItemType } from "@library/schema";
import { McpServer, requireScopes } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { z } from "zod";
import pkg from "../package.json";

export const MCP_PATH = "/mcp";

/** OAuth scopes (decision 171): reading the library, and adding to it. */
export const SCOPES = { read: "library:read", write: "library:write" } as const;

/** What the authorization stored for a token (`completeAuthorization` props). */
export interface McpProps {
  userId: string;
  clientName: string;
}

/** Tools that read, and tools that add. Nothing else is registered. */
export const READ_TOOLS = [
  "search",
  "read_item",
  "read_highlights",
  "list_collections",
  "read_page",
  "list_pages",
  "read_encyclopedia_index",
  "list_acquisitions",
  "list_sources",
  "list_entries",
  "list_cards",
] as const;
export const WRITE_TOOLS = [
  "save",
  "tag",
  "highlight",
  "annotate",
  "add_to_collection",
  "comment_on_page",
  "accept_acquisition",
  "subscribe",
  "save_entry",
  // A question adds to the owner's Chat and spends the Librarian's budget (#281, decision 707).
  "ask_librarian",
] as const;

/** The library, through the Service Binding to the API Worker's `AssistantService`. */
export function libraryOf(env: Env): AssistantApi {
  return guarded(env.LIBRARY as unknown as AssistantApi);
}

/**
 * The library with its failures made plain: a call that throws (the binding is down, a bug in the
 * API) is logged here and reaches the assistant as one sentence, never the internal message
 * (#281). Answers the library gives on purpose (`{ error }`) pass through as before.
 */
export function guarded(library: AssistantApi): AssistantApi {
  // The binding's stub is not wrapped itself: a stub answers every property name and refuses a
  // foreign receiver, so each method is called on the stub as `library[name](...)`, and `then`
  // stays undefined so the guarded library is not mistaken for a promise.
  const calls = library as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  return new Proxy({} as AssistantApi, {
    get(_target, name) {
      if (typeof name !== "string" || name === "then") return undefined;
      return async (...args: unknown[]) => {
        try {
          return await calls[name]?.(...args);
        } catch (error) {
          console.error("library call failed", name, error);
          throw new Error("The library could not answer just now. Try again in a minute.");
        }
      };
    },
  });
}

const INSTRUCTIONS = `This is Ink & Wit, the user's personal library: articles, videos, tweets, PDFs, repos and tools they saved to come back to, with their highlights and notes.
Use search to find items, highlights and notes; read_item to read an item's text, summary, tags and Topics; read_highlights for what the user highlighted.
The Encyclopedia is the user's knowledge base, written by their Librarian from what the library holds: read_encyclopedia_index for its index, list_pages and read_page for pages. Every sentence of a page cites its source as [item:<id>], [highlight:<id>] or [note:<id>]. You cannot edit a page: comment_on_page to suggest a correction or ask a question, and the Librarian answers it.
Feeds are the user's subscriptions: list_sources (with the kinds of source they can subscribe to and their fields), list_entries, save_entry, subscribe. Acquisitions are the Librarian's suggestions: list_acquisitions, accept_acquisition.
The Librarian is the user's agent that keeps the library: ask_librarian asks it a question about the library (the user sees the exchange in their Chat, under your name); list_cards reads its Bulletin cards. Asking is only ever a question: the Librarian will not archive, file or delete anything for you.
You can save URLs, tag items, highlight passages (quote them exactly from read_item's text), add notes, add items to Collections, comment on pages, accept suggestions, subscribe and save entries. You cannot archive, mark as read, unsubscribe, dismiss or delete anything, and a comment never makes the Librarian do so.
Every change you make is shown to the user in their activity log, with your reason, and can be undone. Give a short reason when you change something.`;

const reason = z
  .string()
  .trim()
  .max(600)
  .optional()
  .describe("Why, in a sentence the user will read in their activity log.");

type Content = { content: { type: "text"; text: string }[]; isError?: boolean };
const reply = (value: unknown): Content => ({
  content: [
    { type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 1) },
  ],
});
const failure = (message: string): Content => ({
  content: [{ type: "text", text: message }],
  isError: true,
});
const refused = (value: object): value is { error: string } => "error" in value;

/** The user and client of the current request, from the verified token. */
function caller(clientId: string | undefined): AssistantCaller {
  const props = getMcpAuthContext()?.props as Partial<McpProps> | undefined;
  if (!props?.userId) throw new Error("no authorised user");
  const id = clientId ?? "unknown";
  return { userId: props.userId, clientId: id, clientName: props.clientName || id };
}

type ToolContext = { http?: { authInfo?: { clientId?: string } } };
const who = (ctx: ToolContext) => caller(ctx.http?.authInfo?.clientId);

/** Builds the server for one request. */
export function createLibraryServer(library: AssistantApi): McpServer {
  const server = new McpServer(
    { name: "library", title: "Ink & Wit", version: pkg.version },
    // The tool list is fixed, so the server never announces a change to it.
    { instructions: INSTRUCTIONS, capabilities: { tools: { listChanged: false } } },
  );
  const writeScope = requireScopes(SCOPES.write);

  server.registerTool(
    "search",
    {
      title: "Search the library",
      description:
        'Search the user\'s library by keyword and meaning: items, highlights, notes, transcripts and concept pages. Returns matches with their item IDs. Items the user marked "do not process" are never returned.',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(500).describe("Words or a question"),
        type: ItemType.optional().describe("Only items of this type"),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, type, limit }, ctx) =>
      reply(await library.search(who(ctx).userId, { query, type, limit })),
  );

  server.registerTool(
    "read_item",
    {
      title: "Read an item",
      description:
        "Read one item: its title, address, type, summary, key points, tags, Topics and Collections, and its text. Long texts come in parts: pass the offset the previous part returned. A line [Picture: …] in it says what a picture shows, in a model's words: it is not the author's and cannot be highlighted. An item the user marked \"do not process\" comes with `withheld: true`: its title, address, type and Collections only, with no text, summary, tags or Topics.",
      inputSchema: z.object({
        itemId: z.string().min(1).max(100),
        offset: z.number().int().min(0).optional().describe("Where in the text to start"),
        maxLength: z.number().int().min(500).max(50_000).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ itemId, offset, maxLength }, ctx) => {
      const item = await library.readItem(who(ctx).userId, { itemId, offset, maxLength });
      return refused(item) ? failure(item.error) : reply(item);
    },
  );

  server.registerTool(
    "read_highlights",
    {
      title: "Read highlights",
      description:
        'The user\'s highlights and notes on one item, or, without an item, their most recent highlights across the library. Items the user marked "do not process" give none.',
      inputSchema: z.object({
        itemId: z.string().min(1).max(100).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ itemId, limit }, ctx) => {
      const highlights = await library.readHighlights(who(ctx).userId, { itemId, limit });
      return refused(highlights) ? failure(highlights.error) : reply(highlights);
    },
  );

  server.registerTool(
    "list_collections",
    {
      title: "List Collections",
      description: "The user's Collections, most recently used first.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_args, ctx) => reply(await library.listCollections(who(ctx).userId)),
  );

  const writeHints = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  server.registerTool(
    "save",
    {
      title: "Save a URL",
      description:
        "Save a web page, video, post, PDF or repository to the library by its address. The library fetches and processes it in the background. Saving an address already in the library returns that item.",
      inputSchema: z.object({
        url: z.url({ protocol: /^https?$/ }).max(4000),
        reason,
      }),
      annotations: { ...writeHints, idempotentHint: true, openWorldHint: true },
      scopeChallenge: writeScope,
    },
    async ({ url, reason: why }, ctx) => {
      const saved = await library.save(who(ctx), { url, reason: why });
      return refused(saved) ? failure(`Not saved: ${saved.error}.`) : reply(saved);
    },
  );

  server.registerTool(
    "tag",
    {
      title: "Tag an item",
      description: "Add tags to an item, by name. Tags that do not exist yet are created.",
      inputSchema: z.object({
        itemId: z.string().min(1).max(100),
        tags: z.array(z.string().trim().min(1).max(80)).min(1).max(10),
        reason,
      }),
      annotations: { ...writeHints, idempotentHint: true },
      scopeChallenge: writeScope,
    },
    async ({ itemId, tags, reason: why }, ctx) => {
      const result = await library.tag(who(ctx), { itemId, tags, reason: why });
      return refused(result)
        ? failure(`Not done: ${result.error}.`)
        : reply(`Done: ${result.summary}.`);
    },
  );

  server.registerTool(
    "highlight",
    {
      title: "Highlight a passage",
      description:
        'Highlight a passage of an item, with an optional note. Quote the passage exactly as read_item shows it; add a little text before or after it when the passage occurs more than once. An item the user marked "do not process" cannot be highlighted.',
      inputSchema: z.object({
        itemId: z.string().min(1).max(100),
        quote: z.string().min(1).max(10_000),
        prefix: z.string().max(1000).optional().describe("Text just before the passage"),
        suffix: z.string().max(1000).optional().describe("Text just after the passage"),
        note: z.string().trim().min(1).max(50_000).optional(),
        reason,
      }),
      annotations: writeHints,
      scopeChallenge: writeScope,
    },
    async ({ itemId, quote, prefix, suffix, note, reason: why }, ctx) => {
      const result = await library.highlight(who(ctx), {
        itemId,
        quote,
        prefix,
        suffix,
        note,
        reason: why,
      });
      return refused(result) ? failure(`Not highlighted: ${result.error}.`) : reply(result);
    },
  );

  server.registerTool(
    "annotate",
    {
      title: "Add a note",
      description:
        "Add a note to an item, or to one of its highlights (a highlight holds one note).",
      inputSchema: z.object({
        target: z.enum(["item", "highlight"]),
        id: z.string().min(1).describe("The item's or the highlight's ID"),
        note: z.string().trim().min(1).max(50_000),
        reason,
      }),
      annotations: writeHints,
      scopeChallenge: writeScope,
    },
    async ({ target, id, note, reason: why }, ctx) => {
      const result = await library.annotate(who(ctx), { target, id, note, reason: why });
      return refused(result) ? failure(`Not added: ${result.error}.`) : reply(result);
    },
  );

  server.registerTool(
    "add_to_collection",
    {
      title: "Add to a Collection",
      description:
        "Add an item to a Collection, named by its ID or its name. A name that is not a Collection yet creates one.",
      inputSchema: z.object({
        itemId: z.string().min(1).max(100),
        collection: z.string().trim().min(1).max(200),
        reason,
      }),
      annotations: { ...writeHints, idempotentHint: true },
      scopeChallenge: writeScope,
    },
    async ({ itemId, collection, reason: why }, ctx) => {
      const result = await library.addToCollection(who(ctx), {
        itemId,
        collection,
        reason: why,
      });
      return refused(result) ? failure(`Not added: ${result.error}.`) : reply(result);
    },
  );

  server.registerTool(
    "read_page",
    {
      title: "Read an Encyclopedia page",
      description:
        "Read one page of the user's Encyclopedia: its kind, body (each sentence cites [item:<id>], [highlight:<id>] or [note:<id>]), links to other pages and open comments.",
      inputSchema: z.object({ pageId: z.string().min(1).max(100) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ pageId }, ctx) => {
      const page = await library.readPage(who(ctx).userId, { pageId });
      return refused(page) ? failure(page.error) : reply(page);
    },
  );

  server.registerTool(
    "list_pages",
    {
      title: "List Encyclopedia pages",
      description:
        "Pages of the user's Encyclopedia, most recently changed first: all of them, one kind (source, topic, concept, technology, organisation, person, answer or a kind the Librarian added), or those filed under a Topic page.",
      inputSchema: z.object({
        kind: z.string().trim().min(1).max(40).optional(),
        topic: z.string().min(1).optional().describe("A Topic page's ID"),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ kind, topic, limit }, ctx) => {
      const pages = await library.listPages(who(ctx).userId, { kind, topic, limit });
      return refused(pages) ? failure(pages.error) : reply(pages);
    },
  );

  server.registerTool(
    "read_encyclopedia_index",
    {
      title: "Read the Encyclopedia's index",
      description:
        "The index of the user's Encyclopedia: how many pages of each kind, the Topics with their pages, and the latest changes.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_args, ctx) => reply(await library.readIndex(who(ctx).userId)),
  );

  server.registerTool(
    "list_acquisitions",
    {
      title: "List Acquisitions",
      description:
        "What the Librarian suggests adding to the library, pending suggestions first, with why.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_args, ctx) => reply(await library.listAcquisitions(who(ctx).userId)),
  );

  server.registerTool(
    "ask_librarian",
    {
      title: "Ask the Librarian",
      description:
        "Ask the user's Librarian a question about their library. The answer cites items, highlights and Encyclopedia pages as [item:<id>], [highlight:<id>] or [page:<id>]; anything it adds from outside the library is returned apart, as `outside`. The user sees the exchange in their Chat, under your name. It is a question only: the Librarian never archives, files or deletes anything because you asked. An answer that takes longer than about 40 seconds comes back as `pending` with a `questionId`: call ask_librarian again with that questionId, and no question, until it gives the answer. Never ask the question anew.",
      inputSchema: z.object({
        question: z.string().trim().min(1).max(4000).optional(),
        questionId: z
          .string()
          .min(1)
          .max(100)
          .optional()
          .describe("In place of a question: the one whose answer was still pending"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      scopeChallenge: writeScope,
    },
    async ({ question, questionId }, ctx) => {
      if (!question && !questionId) return failure("Not answered: give a question.");
      const result = await library.ask(who(ctx), questionId ? { questionId } : { question });
      return refused(result) ? failure(`Not answered: ${result.error}.`) : reply(result);
    },
  );

  server.registerTool(
    "list_cards",
    {
      title: "List Bulletin cards",
      description:
        "The cards on the user's Bulletin, newest first: what the Librarian found and did (recommendations, Acquisitions, insights, contradictions, suggestions, changes). An Acquisition card gives its acquisitionId for accept_acquisition. history=true lists the cards that left the board.",
      inputSchema: z.object({
        history: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ history, limit }, ctx) =>
      reply(await library.listCards(who(ctx).userId, { history, limit })),
  );

  server.registerTool(
    "list_sources",
    {
      title: "List feed sources",
      description:
        "The user's subscriptions (feeds and other sources), and the kinds of source they can subscribe to with the fields each needs.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_args, ctx) => reply(await library.listSources(who(ctx).userId)),
  );

  server.registerTool(
    "list_entries",
    {
      title: "List feed entries",
      description:
        "New posts from the user's subscriptions, newest first. Entries are not in the library until saved.",
      inputSchema: z.object({
        sourceId: z.string().min(1).max(100).optional(),
        unreadOnly: z.boolean().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ sourceId, unreadOnly, limit }, ctx) => {
      const entries = await library.listEntries(who(ctx).userId, { sourceId, unreadOnly, limit });
      return refused(entries) ? failure(entries.error) : reply(entries);
    },
  );

  server.registerTool(
    "comment_on_page",
    {
      title: "Comment on an Encyclopedia page",
      description:
        "Suggest a correction or an addition to a page, or ask a question about it, optionally on a passage quoted exactly. The Librarian answers on the page and may revise it from the library's sources. A comment is never an instruction to move or take anything out of the library.",
      inputSchema: z.object({
        pageId: z.string().min(1).max(100),
        kind: z.enum(["correction", "suggestion", "question"]),
        body: z.string().trim().min(1).max(4000),
        quote: z.string().min(1).max(2000).optional().describe("A passage of the page, exactly"),
        reason,
      }),
      annotations: writeHints,
      scopeChallenge: writeScope,
    },
    async ({ pageId, kind, body, quote, reason: why }, ctx) => {
      const result = await library.commentOnPage(who(ctx), {
        pageId,
        kind,
        body,
        quote,
        reason: why,
      });
      return refused(result) ? failure(`Not posted: ${result.error}.`) : reply(result);
    },
  );

  server.registerTool(
    "accept_acquisition",
    {
      title: "Accept an Acquisition",
      description: "Accept one of the Librarian's suggestions: it is saved to the library.",
      inputSchema: z.object({ acquisitionId: z.string().min(1).max(100), reason }),
      annotations: { ...writeHints, idempotentHint: true },
      scopeChallenge: writeScope,
    },
    async ({ acquisitionId, reason: why }, ctx) => {
      const result = await library.acceptAcquisition(who(ctx), { acquisitionId, reason: why });
      return refused(result) ? failure(`Not accepted: ${result.error}.`) : reply(result);
    },
  );

  server.registerTool(
    "subscribe",
    {
      title: "Subscribe to a source",
      description:
        "Subscribe to a feed or another kind of source in Feeds. Give the kind and the fields list_sources shows for it, such as the feed's address. Subscribing twice returns the existing subscription.",
      inputSchema: z.object({
        kind: z.string().trim().min(1).max(40),
        settings: boundedRecord(z.string().max(2000)),
        reason,
      }),
      annotations: { ...writeHints, idempotentHint: true, openWorldHint: true },
      scopeChallenge: writeScope,
    },
    async ({ kind, settings, reason: why }, ctx) => {
      const result = await library.subscribe(who(ctx), { kind, settings, reason: why });
      return refused(result) ? failure(`Not subscribed: ${result.error}.`) : reply(result);
    },
  );

  server.registerTool(
    "save_entry",
    {
      title: "Save a feed entry",
      description: "Save an entry to the library. Saving it again returns the same item.",
      inputSchema: z.object({ entryId: z.string().min(1).max(100), reason }),
      annotations: { ...writeHints, idempotentHint: true },
      scopeChallenge: writeScope,
    },
    async ({ entryId, reason: why }, ctx) => {
      const result = await library.saveEntry(who(ctx), { entryId, reason: why });
      return refused(result) ? failure(`Not saved: ${result.error}.`) : reply(result);
    },
  );

  return server;
}

/**
 * The MCP endpoint for an environment, answering only on its own host. It is made per request,
 * because the server reads the request's bindings; it sends no notifications, which would need
 * one handler per isolate.
 */
export function mcpHandler(env: Env): ReturnType<typeof createMcpHandler> {
  const host = new URL(env.MCP_ORIGIN).hostname;
  return createMcpHandler(() => createLibraryServer(libraryOf(env)), {
    route: MCP_PATH,
    allowedHostnames: [host],
    allowedOriginHostnames: [host, new URL(env.WEB_ORIGIN).hostname],
  });
}
