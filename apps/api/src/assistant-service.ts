/**
 * The API Worker's side of the internal API to the MCP Worker (`AssistantApi` in
 * `@library/schema`; docs/architecture.md, "MCP"; decision 183). The MCP Worker speaks MCP and
 * OAuth to outside assistants; this entrypoint is how it reads and adds to the library. It is a
 * named `WorkerEntrypoint`, reachable only through a Service Binding, never from the internet.
 *
 * Every method is scoped to the user named, who the MCP Worker took from a verified OAuth token,
 * and every change goes through `AssistantActions`, which logs it with its origin and undo steps
 * (decision 172). Nothing here archives, dismisses or deletes (decision 44).
 *
 * The sign-in hand-off lives here too: `GET /assistant-sign-in` on the API host checks the owner's
 * Library session and issues a one-time ticket for one authorisation request, which the MCP Worker
 * redeems with `signIn`.
 */

import { WorkerEntrypoint } from "cloudflare:workers";
import { describedText } from "@library/reader/text";
import {
  type AcquisitionState,
  ASSISTANT_PAGE,
  type AssistantAccepted,
  type AssistantAcquisitions,
  type AssistantAnnotated,
  type AssistantAnswer,
  type AssistantApi,
  type AssistantCaller,
  type AssistantCards,
  type AssistantCollected,
  type AssistantCollections,
  type AssistantCommented,
  type AssistantConnection,
  type AssistantEncyclopediaIndex,
  type AssistantEntries,
  type AssistantEntrySaved,
  type AssistantHighlighted,
  type AssistantHighlights,
  type AssistantItem,
  type AssistantItems,
  type AssistantItemsQuery,
  type AssistantPage,
  type AssistantPages,
  type AssistantPaging,
  type AssistantRefusal,
  type AssistantSaved,
  type AssistantSearchQuery,
  type AssistantSearchResult,
  type AssistantSignIn,
  type AssistantSources,
  type AssistantSubscribed,
  type AssistantTagged,
  type AssistantTags,
} from "@library/schema";
import { connectorList } from "@library/sources";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { contactOf } from "./account-email";
import { noteSeen } from "./agent/idle";
import { AgentBudgetRefused, agentRuntime, NotAnswered, storeFlag } from "./agent/runtime";
import { modelsFor } from "./ai";
import { AssistantActions } from "./assistant";
import { connectionEnded, connectionOpen, shownName } from "./assistant-connections";
import {
  groupId,
  iso,
  itemFacts,
  listCards,
  listItems,
  listTags,
  NO_GROUP,
  pageSummary,
  partOf,
  readPage,
} from "./assistant-reads";
import { type AppEnv, SESSION_COOKIE, sessionUser } from "./auth";
import { Acquisitions } from "./bulletin";
import { cursorParts } from "./cards";
import { Collections } from "./collections";
import { Encyclopedia } from "./encyclopedia/pages";
import { itemEnrichment } from "./enrichment";
import { Highlights } from "./highlights";
import { Library } from "./library";
import { assistantConnectedMail, sendMail } from "./mail";
import { Periodicals } from "./periodicals";
import { dayFull, savingRefused } from "./rate-limits";
import { search } from "./search";
import { isClosed, MOVING } from "./store/moving";
import { libraryOf, memberEnv } from "./store/remote";
import { now, randomToken, sha256Hex } from "./util";

/** How long a sign-in ticket lasts: long enough to read the consent page and answer it. */
export const SIGN_IN_TTL_MS = 10 * 60_000;

/** The query parameter the MCP Worker's `/authorize` receives the ticket in. */
export const SIGN_IN_PARAM = "library_sign_in";

/**
 * The authorisation request a ticket is for: the MCP Worker's `/authorize` URL, without a ticket.
 * Returns null for any other URL, so the hand-off can only send the owner back to the MCP Worker.
 */
export function authorizeRequest(env: Pick<Env, "MCP_ORIGIN">, value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.origin !== new URL(env.MCP_ORIGIN).origin || url.pathname !== "/authorize") return null;
    url.searchParams.delete(SIGN_IN_PARAM);
    return url;
  } catch {
    return null;
  }
}

/**
 * `GET /assistant-sign-in?continue=<the MCP Worker's /authorize URL>`. Signed in: back to the
 * consent page with a one-time ticket for that request. Signed out: to the web app's sign-in,
 * which comes back here.
 */
export async function assistantSignIn(c: Context<AppEnv>): Promise<Response> {
  const request = authorizeRequest(c.env, c.req.query("continue"));
  if (!request) return c.json({ error: "not an assistant's authorisation request" }, 400);
  const user = await sessionUser(c.env.DB, getCookie(c, SESSION_COOKIE));
  if (!user) {
    const signIn = new URL("/", c.env.WEB_ORIGIN);
    signIn.searchParams.set("continue", c.req.url);
    return c.redirect(signIn.href, 302);
  }
  const ticket = randomToken();
  const at = now();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM assistant_sign_ins WHERE expires_at < ?").bind(at),
    c.env.DB.prepare(
      "INSERT INTO assistant_sign_ins (ticket_hash, user_id, request_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(
      await sha256Hex(ticket),
      user.id,
      await sha256Hex(request.href),
      at + SIGN_IN_TTL_MS,
      at,
    ),
  ]);
  request.searchParams.set(SIGN_IN_PARAM, ticket);
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(request.href, 302);
}

/** How much of a list is given, whatever its caller let through. */
const sized = (limit: number | undefined, usual: number = ASSISTANT_PAGE.usual) =>
  Math.min(Math.max(limit ?? usual, 1), ASSISTANT_PAGE.most);

/** A list, or what is wrong with what was asked: a cursor that is none, a kind there is not. */
async function listed<T>(read: () => Promise<T>): Promise<T | AssistantRefusal> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof RangeError) return { error: `${error.message}.` };
    throw error;
  }
}

/**
 * The actions of an assistant that change the library: every one of them, today. While a library
 * is being moved each is answered with the moment's wait before it begins (`actions`). A test
 * fails when `AssistantActions` has a method that is not here, so a new one is a choice.
 */
export const ACTIONS_THAT_CHANGE = [
  "save",
  "tag",
  "highlight",
  "annotate",
  "addToCollection",
  "acceptAcquisition",
  "saveEntry",
  "subscribe",
  "commentOnPage",
] as const satisfies readonly (keyof AssistantActions)[];

export class AssistantService extends WorkerEntrypoint<Env> implements AssistantApi {
  async signIn(
    ticket: string,
    authorizeUrl: string,
    consume: boolean,
    connection?: AssistantConnection,
  ): Promise<AssistantSignIn | null> {
    const request = authorizeRequest(this.env, authorizeUrl);
    if (!ticket || !request) return null;
    const [ticketHash, requestHash, at] = [
      await sha256Hex(ticket),
      await sha256Hex(request.href),
      now(),
    ];
    const user = await this.env.DB.prepare(
      `SELECT u.id, u.name FROM assistant_sign_ins t JOIN users u ON u.id = t.user_id AND u.paused_at IS NULL
       WHERE t.ticket_hash = ? AND t.request_hash = ? AND t.expires_at > ? AND t.used_at IS NULL`,
    )
      .bind(ticketHash, requestHash, at)
      .first<{ id: string; name: string }>();
    if (!user) return null;
    if (consume) {
      const spend = this.env.DB.prepare(
        "UPDATE assistant_sign_ins SET used_at = ? WHERE ticket_hash = ? AND used_at IS NULL",
      ).bind(at, ticketHash);
      // Recorded with the spending and by its own ticket, so that what ends the account's other
      // sessions (`endWhatWasOpened`) comes wholly before it or wholly after.
      const record = connection
        ? [
            this.env.DB.prepare(
              `INSERT INTO assistant_connections (id, user_id, client_name, connected_at, last_used_at)
               SELECT ?1, user_id, ?2, ?3, ?3 FROM assistant_sign_ins
               WHERE ticket_hash = ?4 AND user_id = ?5 AND used_at IS NULL`,
            ).bind(connection.id, shownName(connection.clientName), at, ticketHash, user.id),
          ]
        : [];
      const spent = (await this.env.DB.batch([...record, spend])).at(-1);
      if (spent?.meta.changes !== 1) return null;
      if (connection) this.ctx.waitUntil(this.#tellConnected(user.id));
    }
    return { userId: user.id, name: user.name };
  }

  /** The account's address hears of a new assistant, as it does of a new way to sign in. */
  async #tellConnected(userId: string): Promise<void> {
    const to = await contactOf(this.env.DB, userId);
    if (to) await sendMail(this.env, assistantConnectedMail(to, this.env.SITE_ORIGIN));
  }

  /**
   * Whether the account is open, asked by the connector as it takes a member's token. A member
   * who uses the library through an assistant alone is here too (decision 990), so the call
   * notes them as seen, at most once an hour and never at the cost of the answer. Given the
   * connection the token belongs to, whether that one is open too (decision 1493).
   */
  async userActive(userId: string, connection?: AssistantConnection): Promise<boolean> {
    const user = await this.env.DB.prepare(
      "SELECT id, seen_at FROM users WHERE id = ? AND paused_at IS NULL",
    )
      .bind(userId)
      .first<{ id: string; seen_at: number | null }>();
    if (user) await noteSeen(this.env.DB, user.id, user.seen_at).catch(() => {});
    if (!user) return false;
    return connection ? connectionOpen(this.env.DB, userId, connection, now()) : true;
  }

  /**
   * Never true of a paused account: a grant from before that had not called yet has no connection
   * here, and waits like the others until the account is resumed.
   */
  async connectionEnded(userId: string, id: string): Promise<boolean> {
    const paused = await this.env.DB.prepare(
      "SELECT 1 AS paused FROM users WHERE id = ? AND paused_at IS NOT NULL",
    )
      .bind(userId)
      .first();
    return paused === null && (await connectionEnded(this.env.DB, userId, id));
  }

  async userGone(userId: string): Promise<boolean> {
    const user = await this.env.DB.prepare("SELECT id FROM users WHERE id = ?")
      .bind(userId)
      .first();
    return user === null;
  }

  async search(
    userId: string,
    query: AssistantSearchQuery,
  ): Promise<{ results: AssistantSearchResult[] } | AssistantRefusal> {
    const db = await this.library(userId);
    const groups: { topic?: string; collection?: string } = {};
    for (const kind of ["topic", "collection"] as const) {
      const named = query[kind];
      if (!named) continue;
      const id = await groupId(db, userId, kind, named);
      if (!id) return { error: NO_GROUP[kind] };
      groups[kind] = id;
    }
    const response = await search(
      db,
      this.env.VECTORS,
      await modelsFor(this.env, userId),
      userId,
      query.query,
      // An item marked "do not process" is left out entirely, as WebMCP does: even a result
      // without its words would tell what they contain. It is left out before the limit is
      // counted, from the candidates search ranks (decision 734).
      { type: query.type, kind: query.kind, ...groups, skipWithheld: true },
      query.limit ?? 10,
    );
    const facts = await itemFacts(
      db,
      userId,
      response.results.map((r) => r.itemId),
    );
    return {
      results: response.results.map((r) => ({
        kind: r.kind,
        id: r.id,
        itemId: r.itemId,
        title: r.title,
        url: (r.itemId && facts.get(r.itemId)?.url) || null,
        snippet: r.snippet,
      })),
    };
  }

  async listItems(
    userId: string,
    query: AssistantItemsQuery,
  ): Promise<AssistantItems | AssistantRefusal> {
    const db = await this.library(userId);
    return listed(() => listItems(db, userId, query, sized(query.limit)));
  }

  async listTags(
    userId: string,
    query: AssistantPaging,
  ): Promise<AssistantTags | AssistantRefusal> {
    const db = await this.library(userId);
    return listed(() =>
      listTags(db, userId, query.cursor, sized(query.limit, ASSISTANT_PAGE.most)),
    );
  }

  async readItem(
    userId: string,
    query: { itemId: string; offset?: number; maxLength?: number },
  ): Promise<AssistantItem | AssistantRefusal> {
    const db = await this.library(userId);
    const library = new Library(db, userId);
    const item = await library.getItem(query.itemId);
    if (!item) return { error: "No such item." };
    const collections = new Collections(db, userId);
    // Marked "do not process": the owner's labels, never the text or what models made of it
    // (decision 734).
    const withheld = item.doNotProcess;
    const [enrichment, content, collectionIds, all] = await Promise.all([
      itemEnrichment(db, userId, item.id),
      withheld ? null : library.getContent(item.id),
      collections.ofItem(item.id),
      collections.list(),
    ]);
    const text = content ? describedText(content.blocks) : null;
    const start = Math.min(query.offset ?? 0, text?.length ?? 0);
    const end = Math.min(start + (query.maxLength ?? 20_000), text?.length ?? 0);
    return {
      id: item.id,
      type: item.type,
      title: item.title,
      url: item.url,
      author: item.author,
      site: item.site,
      status: item.status,
      progress: item.progress,
      savedAt: iso(item.createdAt),
      summary: withheld ? null : enrichment.summary,
      keyPoints: withheld ? [] : enrichment.keyPoints,
      // Nothing records whether a tag or Topic came from the owner or from enrichment reading the
      // text, so a withheld item gives none (decision 734).
      tags: withheld ? [] : enrichment.tags.map((t) => t.name),
      topics: withheld ? [] : enrichment.topics.map((t) => t.name),
      collections: all
        .filter((c) => collectionIds.includes(c.id))
        .map((c) => ({ id: c.id, name: c.name })),
      text: text === null ? null : text.slice(start, end),
      textLength: text?.length ?? 0,
      nextOffset: text !== null && end < text.length ? end : null,
      ...(withheld ? { withheld: true as const } : {}),
    };
  }

  async readHighlights(
    userId: string,
    query: AssistantPaging & { itemId?: string | undefined },
  ): Promise<AssistantHighlights | AssistantRefusal> {
    const db = await this.library(userId);
    const { itemId } = query;
    const limit = sized(query.limit);
    if (itemId) {
      const item = await new Library(db, userId).getItem(itemId);
      if (!item) return { error: "No such item." };
      if (item.doNotProcess) return { highlights: [], notes: [], next: null, withheld: true };
      const all = new Highlights(db, userId);
      const [highlights, notes] = await Promise.all([all.list(itemId), all.notes(itemId)]);
      const onHighlight = new Map(
        notes.filter((n) => n.targetType === "highlight").map((n) => [n.targetId, n.body]),
      );
      const onItem = notes.filter((n) => n.targetType === "item");
      // One list to read on in: the highlights as they stand in the text, then the item's notes.
      return listed(async () => {
        const { part, next } = partOf(
          [...highlights.map((highlight) => ({ highlight })), ...onItem.map((note) => ({ note }))],
          query.cursor,
          limit,
        );
        return {
          highlights: part.flatMap((p) =>
            "highlight" in p
              ? {
                  id: p.highlight.id,
                  itemId,
                  itemTitle: item.title ?? item.url,
                  url: item.url,
                  quote: p.highlight.quote,
                  note: onHighlight.get(p.highlight.id) ?? null,
                  createdAt: iso(p.highlight.createdAt),
                }
              : [],
          ),
          notes: part.flatMap((p) =>
            "note" in p
              ? { id: p.note.id, body: p.note.body, createdAt: iso(p.note.createdAt) }
              : [],
          ),
          next,
        };
      });
    }
    return listed(async () => {
      const [at, id] = query.cursor ? cursorParts(query.cursor) : [Number.MAX_SAFE_INTEGER, ""];
      const { results } = await db
        .prepare(
          `SELECT h.id, h.item_id, h.quote, h.created_at, i.title, i.url, n.body AS note
       FROM highlights h JOIN items i ON i.id = h.item_id AND i.user_id = h.user_id AND i.deleted_at IS NULL
       LEFT JOIN notes n ON n.user_id = h.user_id AND n.target_type = 'highlight' AND n.target_id = h.id AND n.deleted_at IS NULL
       WHERE h.user_id = ? AND h.deleted_at IS NULL AND i.do_not_process = 0
         AND (h.created_at < ? OR (h.created_at = ? AND h.id > ?))
       ORDER BY h.created_at DESC, h.id LIMIT ?`,
        )
        .bind(userId, at, at, id, limit + 1)
        .all<{
          id: string;
          item_id: string;
          quote: string;
          created_at: number;
          title: string | null;
          url: string;
          note: string | null;
        }>();
      const page = results.slice(0, limit);
      const last = page.at(-1);
      return {
        highlights: page.map((h) => ({
          id: h.id,
          itemId: h.item_id,
          itemTitle: h.title ?? h.url,
          url: h.url,
          quote: h.quote,
          note: h.note,
          createdAt: iso(h.created_at),
        })),
        notes: [],
        next: results.length > limit && last ? `${last.created_at}.${last.id}` : null,
      };
    });
  }

  async listCollections(
    userId: string,
    query: AssistantPaging,
  ): Promise<AssistantCollections | AssistantRefusal> {
    const db = await this.library(userId);
    const all = await new Collections(db, userId).list();
    return listed(async () => {
      const { part, next } = partOf(all, query.cursor, sized(query.limit, ASSISTANT_PAGE.most));
      return { collections: part.map((c) => ({ id: c.id, name: c.name })), next };
    });
  }

  /**
   * The database a member's library is in: the shared one, or the member's store once the
   * library is their own (`libraryOf`, decision 1006). What a tool reads of a library it reads
   * through this, and what it asks of the register (the ledger, the settings) through `env.DB`.
   */
  private async library(userId: string): Promise<D1Database> {
    return libraryOf(this.env, userId, await storeFlag(this.env.DB, userId));
  }

  /** The actions of one caller, logged with the client the owner authorised. */
  private async actions(caller: AssistantCaller): Promise<AssistantActions> {
    // As a stage of the queue is given it: the library is the database, wherever it lives.
    const env = await memberEnv(this.env, caller.userId);
    const actions = new AssistantActions(env, caller.userId, {
      via: "mcp",
      clientId: caller.clientId,
      clientName: caller.clientName,
    });
    if (!isClosed(env.DB)) return actions;
    // The library is being moved into its store (#560): every change is answered at once, as a
    // refusal the assistant can tell its user, and nothing is begun.
    // Only what is named as a change: anything else of the actions goes on as it is, and a
    // change nobody named here is still refused where its statement is made (`closed`).
    return new Proxy(actions, {
      get: (target, name) =>
        (ACTIONS_THAT_CHANGE as readonly PropertyKey[]).includes(name)
          ? async () => ({ error: MOVING })
          : target[name as keyof AssistantActions],
    });
  }

  async save(
    caller: AssistantCaller,
    input: { url: string; reason?: string },
  ): Promise<AssistantSaved | AssistantRefusal> {
    const refusal = await savingRefused(this.env, caller.userId);
    if (refusal) return { error: refusal.error };
    const saved = await (await this.actions(caller)).save(input.url, input.reason).catch(dayFull);
    if ("error" in saved) return { error: saved.error };
    return { itemId: saved.item.id, status: saved.item.status, alreadySaved: saved.existing };
  }

  async tag(
    caller: AssistantCaller,
    input: { itemId: string; tags: string[]; reason?: string },
  ): Promise<AssistantTagged | AssistantRefusal> {
    const result = await (await this.actions(caller)).tag(input.itemId, input.tags, input.reason);
    return "ok" in result ? { summary: result.summary } : { error: result.error };
  }

  async highlight(
    caller: AssistantCaller,
    input: {
      itemId: string;
      quote: string;
      prefix?: string;
      suffix?: string;
      note?: string;
      reason?: string;
    },
  ): Promise<AssistantHighlighted | AssistantRefusal> {
    const { itemId, quote, prefix, suffix, note, reason } = input;
    const result = await (await this.actions(caller)).highlight(
      itemId,
      { quote, prefix, suffix, note },
      reason,
    );
    if ("error" in result) return { error: result.error };
    return { highlightId: result.highlight.id, noteId: result.note?.id ?? null };
  }

  async annotate(
    caller: AssistantCaller,
    input: { target: "item" | "highlight"; id: string; note: string; reason?: string },
  ): Promise<AssistantAnnotated | AssistantRefusal> {
    const result = await (await this.actions(caller)).annotate(
      { type: input.target, id: input.id },
      input.note,
      input.reason,
    );
    if ("error" in result) return { error: result.error };
    return { noteId: result.note.id };
  }

  async addToCollection(
    caller: AssistantCaller,
    input: { itemId: string; collection: string; reason?: string },
  ): Promise<AssistantCollected | AssistantRefusal> {
    const result = await (await this.actions(caller)).addToCollection(
      input.itemId,
      input.collection,
      input.reason,
    );
    if ("error" in result) return { error: result.error };
    return { collectionId: result.collectionId, createdCollection: result.created };
  }

  async readPage(
    userId: string,
    query: { pageId: string },
  ): Promise<AssistantPage | AssistantRefusal> {
    const db = await this.library(userId);
    return (await readPage(db, userId, query.pageId)) ?? { error: "No such page." };
  }

  async listPages(
    userId: string,
    query: AssistantPaging & { kind?: string; topic?: string },
  ): Promise<AssistantPages | AssistantRefusal> {
    const db = await this.library(userId);
    return listed(async () => {
      const { pages, next } = await new Encyclopedia(db, userId).list({
        kind: query.kind,
        topic: query.topic,
        before: query.cursor,
        limit: sized(query.limit),
      });
      return { pages: pages.map(pageSummary), next };
    });
  }

  async readIndex(userId: string): Promise<AssistantEncyclopediaIndex> {
    const db = await this.library(userId);
    const index = await new Encyclopedia(db, userId).index();
    return {
      kinds: index.kinds,
      topics: index.topics.map((t) => ({
        pageId: t.page.id,
        title: t.page.title,
        items: t.items,
        pages: t.pages.length,
      })),
      recent: index.recent.map((r) => ({
        pageId: r.page.id,
        kind: r.page.kind,
        title: r.page.title,
        cause: r.cause,
        at: iso(r.createdAt),
      })),
      total: index.total,
    };
  }

  async commentOnPage(
    caller: AssistantCaller,
    input: {
      pageId: string;
      kind: "correction" | "suggestion" | "question";
      body: string;
      quote?: string;
      reason?: string;
    },
  ): Promise<AssistantCommented | AssistantRefusal> {
    const { reason, ...comment } = input;
    const result = await (await this.actions(caller)).commentOnPage(comment, reason);
    return "error" in result ? { error: result.error } : { commentId: result.commentId };
  }

  async listAcquisitions(
    userId: string,
    query: AssistantPaging & { state?: AcquisitionState },
  ): Promise<AssistantAcquisitions | AssistantRefusal> {
    const db = await this.library(userId);
    return listed(async () => {
      const { acquisitions, next } = await new Acquisitions(db, userId).page(
        query.state ?? "pending",
        sized(query.limit),
        query.cursor,
      );
      return {
        acquisitions: acquisitions.map((a) => ({
          id: a.id,
          url: a.url,
          title: a.title,
          reason: a.reason,
          origin: a.origin,
          state: a.state,
          itemId: a.itemId,
        })),
        next,
      };
    });
  }

  async acceptAcquisition(
    caller: AssistantCaller,
    input: { acquisitionId: string; reason?: string },
  ): Promise<AssistantAccepted | AssistantRefusal> {
    const refusal = await savingRefused(this.env, caller.userId);
    if (refusal) return { error: refusal.error };
    const result = await (await this.actions(caller))
      .acceptAcquisition(input.acquisitionId, input.reason)
      .catch(dayFull);
    return "error" in result ? { error: result.error } : { itemId: result.itemId };
  }

  /**
   * An outside assistant asks the Librarian (decision 221). The exchange is shown in the owner's
   * Chat under the assistant's name; it is a question only and changes nothing in the library.
   * An answer that takes longer than the wait comes back `pending`, with the `questionId` to ask
   * for it with.
   */
  async ask(
    caller: AssistantCaller,
    input: { question?: string | undefined; questionId?: string | undefined },
  ): Promise<AssistantAnswer | AssistantRefusal> {
    // The member's Librarian works where the library is, so a question waits for nothing.
    const question = input.question?.trim().slice(0, 4000);
    if (!question && !input.questionId) return { error: "ask a question" };
    try {
      const answer = await agentRuntime(this.env).ask(
        caller.userId,
        input.questionId ? { questionId: input.questionId } : { question: question as string },
        { name: caller.clientName, client: caller.clientId },
      );
      const facts = await itemFacts(
        await this.library(caller.userId),
        caller.userId,
        answer.citations.map((c) => c.itemId),
      );
      return {
        ...(answer.pending ? { pending: true, questionId: answer.questionId } : {}),
        answer: answer.answer,
        outside: answer.outside,
        citations: answer.citations.map((c) => ({
          type: c.type,
          id: c.id,
          itemId: c.itemId,
          title: c.title,
          url: (c.itemId && facts.get(c.itemId)?.url) || null,
        })),
      };
    } catch (error) {
      if (error instanceof AgentBudgetRefused || error instanceof NotAnswered)
        return { error: error.message === MOVING ? MOVING : error.message.replace(/\.$/, "") };
      throw error;
    }
  }

  /** The Bulletin's cards: the board, or the card history. */
  async listCards(
    userId: string,
    query: AssistantPaging & { history?: boolean },
  ): Promise<AssistantCards | AssistantRefusal> {
    const db = await this.library(userId);
    return listed(() =>
      listCards(
        db,
        userId,
        query.history ?? false,
        query.cursor,
        Math.min(sized(query.limit, 20), 50),
      ),
    );
  }

  async listSources(
    userId: string,
    query: AssistantPaging,
  ): Promise<AssistantSources | AssistantRefusal> {
    const db = await this.library(userId);
    const all = await new Periodicals(db, userId).listSources();
    return listed(async () => {
      const { part, next } = partOf(all, query.cursor, sized(query.limit, ASSISTANT_PAGE.most));
      return {
        sources: part.map((s) => ({
          id: s.id,
          kind: s.kind,
          address: s.address,
          title: s.title,
          status: s.status,
          unreadCount: s.unreadCount,
        })),
        connectors: connectorList().map((c) => ({
          kind: c.kind,
          label: c.label,
          description: c.description,
          fields: c.fields.map((f) => ({
            name: f.name,
            label: f.label,
            type: f.type,
            required: f.required,
          })),
        })),
        next,
      };
    });
  }

  async listEntries(
    userId: string,
    query: AssistantPaging & { sourceId?: string; unreadOnly?: boolean },
  ): Promise<AssistantEntries | AssistantRefusal> {
    const db = await this.library(userId);
    return listed(async () => {
      const { entries, next } = await new Periodicals(db, userId).listEntries({
        view: "all",
        source: query.sourceId,
        ...(query.unreadOnly ? { state: "unread" as const } : {}),
        before: query.cursor,
        limit: sized(query.limit),
      });
      return {
        entries: entries.map((e) => ({
          id: e.id,
          sourceId: e.sourceId,
          url: e.url,
          title: e.title,
          author: e.author,
          summary: e.summary,
          state: e.state,
          itemId: e.itemId,
          publishedAt: e.publishedAt === null ? null : iso(e.publishedAt),
        })),
        next,
      };
    });
  }

  async subscribe(
    caller: AssistantCaller,
    input: { kind: string; settings: Record<string, string>; reason?: string },
  ): Promise<AssistantSubscribed | AssistantRefusal> {
    const result = await (await this.actions(caller)).subscribe(
      input.kind,
      input.settings,
      input.reason,
    );
    return "error" in result
      ? { error: result.error }
      : { sourceId: result.sourceId, alreadySubscribed: result.existing };
  }

  async saveEntry(
    caller: AssistantCaller,
    input: { entryId: string; reason?: string },
  ): Promise<AssistantEntrySaved | AssistantRefusal> {
    const refusal = await savingRefused(this.env, caller.userId);
    if (refusal) return { error: refusal.error };
    const result = await (await this.actions(caller))
      .saveEntry(input.entryId, input.reason)
      .catch(dayFull);
    return "error" in result
      ? { error: result.error }
      : { itemId: result.itemId, alreadySaved: result.existing };
  }
}
