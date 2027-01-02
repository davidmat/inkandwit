/**
 * What an external assistant can do to one user's library over MCP, or the browser's agent over
 * WebMCP (decision 323) (docs/product-spec.md,
 * "External assistants"; decision 44): read, save, tag, highlight, annotate and add to Collections.
 * Nothing here archives, dismisses or deletes, and there is no method that could.
 *
 * Every change is written to the activity log in the same transaction, with the role `assistant`,
 * its origin (the MCP client the owner authorised) and the steps that undo it (decision 172).
 */
import {
  type Highlight,
  type Item,
  type McpOrigin,
  type Note,
  WEBMCP_AGENT_NAME,
  type WebMcpOrigin,
} from "@library/schema";
import { acceptAcquisition, saveEntry } from "./acquire";
import { highlightQuote, type QuoteSelection, startProcessing } from "./actions";
import { Activities, type ActivityDraft } from "./activity";
import { sendOrKeep } from "./again";
import { Acquisitions } from "./bulletin";
import { Collections } from "./collections";
import { askAboutComment } from "./encyclopedia/ask";
import { Comments, EnoughComments } from "./encyclopedia/comments";
import { Highlights } from "./highlights";
import { type ActionResult, itemLabel, LibrarianActions } from "./librarian";
import { Library } from "./library";
import { Periodicals } from "./periodicals";
import { addressQuotes, MAX_ADDRESS_TAIL, tailOf } from "./specific";
import { now } from "./util";

export type AssistantResult<T> = ({ ok: true; activityId: string | null } & T) | { error: string };

/** Keeps a quote short enough for a one-line activity summary. */
function clip(text: string, length = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1)}…` : flat;
}

/** What an assistant is told once the day's comments are taken. */
export const COMMENTS_ENOUGH =
  "the Librarian has taken enough comments from assistants for today; comment again tomorrow";

export class AssistantActions {
  private readonly activities: Activities;
  private readonly library: Library;

  constructor(
    private readonly env: Env,
    readonly userId: string,
    readonly origin: McpOrigin | WebMcpOrigin,
  ) {
    this.activities = new Activities(env.DB, userId);
    this.library = new Library(env.DB, userId);
  }

  /** Where a saved item came from, kept on the item. */
  private itemOrigin(): Record<string, string> {
    return this.origin.via === "mcp"
      ? { from: "mcp", clientId: this.origin.clientId }
      : { from: "webmcp" };
  }

  /** The reason recorded when the assistant gave none. */
  private reasonOf(reason: string | undefined): string {
    return (
      reason?.trim() ||
      `Asked in ${this.origin.via === "mcp" ? this.origin.clientName : `${WEBMCP_AGENT_NAME.toLowerCase()} (WebMCP)`}`
    );
  }

  /**
   * Why an address is refused, or null. The library fetches what an agent names, so an address is
   * also a way to send something out: one that repeats the owner's highlights or notes, or whose
   * path and query are longer than an address needs, is left to the owner to save. A
   * subscription's other settings (a name to look for) go to an outside site too, so they are
   * held to it as well: it takes six words in a row, which no name or keyword shares by chance.
   */
  private async carriesMore(address: string): Promise<string | null> {
    if (
      tailOf(address).length <= MAX_ADDRESS_TAIL &&
      !(await addressQuotes(this.env.DB, this.userId, address))
    )
      return null;
    return "this address carries more than an address; the owner can add it in Ink & Wit";
  }

  private log(draft: Omit<ActivityDraft, "role" | "origin">, at: number) {
    return this.activities.record({ ...draft, role: "assistant", origin: this.origin }, at);
  }

  /**
   * Saves a URL. A URL already in the library returns that item, unchanged and unlogged, so an
   * assistant that saves the same page twice adds no clutter.
   */
  async save(
    url: string,
    reason?: string,
  ): Promise<AssistantResult<{ item: Item; existing: boolean }>> {
    // An assistant saves web pages only, whatever its own schema let through (#250).
    if (!isWebAddress(url)) return { error: "Only http and https addresses can be saved." };
    // The same page under another spelling of its address counts too (#340). An assistant's save
    // never restarts an item, so a failed one is answered as it is as well.
    const found = await this.library.savedPage(url, false);
    if (found) return { ok: true, activityId: null, item: found.item, existing: true };
    const refused = await this.carriesMore(url);
    if (refused) return { error: refused };
    let activityId = "";
    const item = await this.library.createItem(url, {
      origin: this.itemOrigin(),
      extra: (created) => {
        const { id, statements } = this.log(
          {
            action: "save",
            targetType: "item",
            targetId: created.id,
            summary: `Saved “${url}”`,
            reason: this.reasonOf(reason),
            undo: [{ op: "remove", table: "items", id: created.id }],
          },
          created.createdAt,
        );
        activityId = id;
        return statements;
      },
    });
    const failed = await startProcessing(this.env, this.library, item.id);
    if (failed) return { error: failed };
    return { ok: true, activityId, item, existing: false };
  }

  /** Adds tags to an item, creating tags that do not exist yet. Tags are never taken off here. */
  async tag(itemId: string, tags: string[], reason?: string): Promise<ActionResult> {
    return new LibrarianActions(this.env.DB, this.userId, null, {
      role: "assistant",
      origin: this.origin,
    }).setGroups("tag", itemId, tags, [], this.reasonOf(reason));
  }

  /** Highlights a passage, found in the item's text by its quote, with an optional note. */
  async highlight(
    itemId: string,
    selection: QuoteSelection,
    reason?: string,
  ): Promise<AssistantResult<{ highlight: Highlight; note: Note | null }>> {
    const item = await this.library.getItem(itemId);
    if (!item) return { error: "no such item" };
    // An item marked "do not process" is not matched against the agent's text: whether a quote is
    // found would tell, guess by guess, what it says (decision 734).
    if (item.doNotProcess)
      return {
        error: "the owner marked this item “do not process”; it cannot be highlighted here",
      };
    let activityId = "";
    const created = await highlightQuote(this.env, this.library, itemId, selection, (h, note) => {
      const { id, statements } = this.log(
        {
          action: "highlight",
          targetType: "highlight",
          targetId: h.id,
          summary: `Highlighted “${clip(h.quote)}” in “${itemLabel(item)}”`,
          reason: this.reasonOf(reason),
          undo: [
            { op: "remove", table: "highlights", id: h.id },
            ...(note ? [{ op: "remove" as const, table: "notes" as const, id: note.id }] : []),
          ],
        },
        h.createdAt,
      );
      activityId = id;
      return statements;
    });
    if ("error" in created) {
      if (created.error === "missing") return { error: "no such item" };
      if (created.error === "processing")
        return { error: "the item is still being processed; try again in a minute" };
      return { error: "the quote is not in the item's text; quote it exactly" };
    }
    return { ok: true, activityId, ...created };
  }

  /** Adds a note to an item or to a highlight (a highlight has at most one note). */
  async annotate(
    target: { type: "item" | "highlight"; id: string },
    body: string,
    reason?: string,
  ): Promise<AssistantResult<{ note: Note }>> {
    let activityId = "";
    const note = await new Highlights(this.env.DB, this.userId).addNote(
      target.type,
      target.id,
      body,
      async (id) => (await this.library.getItem(id)) !== null,
      (created) => {
        const { id, statements } = this.log(
          {
            action: "annotate",
            targetType: "note",
            targetId: created.id,
            summary: `Added a note to ${target.type === "item" ? "an item" : "a highlight"}: “${clip(body)}”`,
            reason: this.reasonOf(reason),
            undo: [{ op: "remove", table: "notes", id: created.id }],
          },
          created.createdAt,
        );
        activityId = id;
        return statements;
      },
    );
    if (note === "missing") return { error: `no such ${target.type}` };
    if (note === "exists")
      return { error: "this highlight already has a note; add a note to the item instead" };
    await sendOrKeep(this.env, { stage: "index", userId: this.userId, noteId: note.id });
    return { ok: true, activityId, note };
  }

  /**
   * Adds an item to a Collection, named by ID or by name. A name that is no Collection yet
   * creates it. Adding an item that is already there changes nothing.
   */
  async addToCollection(
    itemId: string,
    collection: string,
    reason?: string,
  ): Promise<AssistantResult<{ collectionId: string; created: boolean }>> {
    const item = await this.library.getItem(itemId);
    if (!item) return { error: "no such item" };
    const collections = new Collections(this.env.DB, this.userId);
    const wanted = collection.trim();
    if (!wanted) return { error: "name a Collection" };
    const all = await collections.list();
    const found =
      all.find((c) => c.id === wanted) ??
      all.find((c) => c.name.toLowerCase() === wanted.toLowerCase());
    if (found && (await collections.ofItem(itemId)).includes(found.id))
      return { ok: true, activityId: null, collectionId: found.id, created: false };
    const at = now();
    const create = found ? null : collections.createStatements(wanted.slice(0, 200), at);
    const target = found ?? create?.collection;
    if (!target) return { error: "no such Collection" };
    const added = collections.addStatements(target.id, itemId, at);
    const { id, statements } = this.log(
      {
        action: "add_to_collection",
        targetType: "item",
        targetId: itemId,
        summary: `Added “${itemLabel(item)}” to ${create ? "a new " : ""}Collection “${target.name}”`,
        reason: this.reasonOf(reason),
        undo: [
          { op: "remove", table: "collection_items", id: added.id },
          ...(create
            ? [{ op: "remove" as const, table: "collections" as const, id: target.id }]
            : []),
        ],
      },
      at,
    );
    await this.env.DB.batch([...(create?.statements ?? []), ...added.statements, ...statements]);
    return { ok: true, activityId: id, collectionId: target.id, created: create !== null };
  }

  /** Accepts a pending Acquisition, as the owner's Accept would; undo takes the item out again. */
  async acceptAcquisition(
    acquisitionId: string,
    reason?: string,
  ): Promise<AssistantResult<{ itemId: string }>> {
    const acquisition = await new Acquisitions(this.env.DB, this.userId).get(acquisitionId);
    if (!acquisition) return { error: "no such Acquisition" };
    if (acquisition.state === "accepted" && acquisition.itemId)
      return { ok: true, activityId: null, itemId: acquisition.itemId };
    if (acquisition.state !== "pending") return { error: `it was already ${acquisition.state}` };
    let activityId = "";
    const accepted = await acceptAcquisition(
      this.env,
      this.userId,
      acquisition,
      (item, created) => {
        const { id, statements } = this.log(
          {
            action: "accept_acquisition",
            targetType: "item",
            targetId: item.id,
            summary: `Accepted the suggestion “${clip(acquisition.title ?? acquisition.url)}”`,
            reason: this.reasonOf(reason),
            undo: [
              // An item the owner already kept stays when the accept is undone (decision 752).
              ...(created ? [{ op: "remove" as const, table: "items" as const, id: item.id }] : []),
              {
                op: "set",
                table: "acquisitions",
                id: acquisition.id,
                values: { state: "pending", item_id: null, decided_at: null },
              },
            ],
          },
          created ? item.createdAt : Date.now(),
        );
        activityId = id;
        return statements;
      },
    );
    if (accepted === "taken") return { error: "it is already being accepted" };
    if (accepted === "gone") return { error: "the entry it suggested is gone" };
    if ("error" in accepted) return { error: accepted.error };
    return { ok: true, activityId, itemId: accepted.itemId };
  }

  /** Saves a feed entry as an item; saving it again returns the same item. */
  async saveEntry(
    entryId: string,
    reason?: string,
  ): Promise<AssistantResult<{ itemId: string; existing: boolean }>> {
    const entry = await new Periodicals(this.env.DB, this.userId).getEntry(entryId);
    if (!entry) return { error: "no such entry" };
    let activityId: string | null = null;
    const saved = await saveEntry(
      this.env,
      this.userId,
      entryId,
      this.origin.via === "mcp" ? { clientId: this.origin.clientId } : { from: "webmcp" },
      (item, created) => {
        const { id, statements } = this.log(
          {
            action: "save_entry",
            targetType: "item",
            targetId: item.id,
            summary: `Saved “${clip(entry.title ?? entry.url)}” from Feeds`,
            reason: this.reasonOf(reason),
            undo: [
              // An item the owner already kept stays when the save is undone (decision 752).
              ...(created ? [{ op: "remove" as const, table: "items" as const, id: item.id }] : []),
              {
                op: "set",
                table: "entries",
                id: entry.id,
                values: { state: entry.state, item_id: entry.itemId },
              },
            ],
          },
          created ? item.createdAt : Date.now(),
        );
        activityId = id;
        return statements;
      },
    );
    if (saved === "missing") return { error: "no such entry" };
    if ("error" in saved) return { error: saved.error };
    return { ok: true, activityId, itemId: saved.itemId, existing: !saved.created };
  }

  /**
   * Subscribes to a source through a connector. Undo ends the subscription; unsubscribing
   * otherwise stays the owner's (decision 44).
   */
  async subscribe(
    kind: string,
    settings: Record<string, string>,
    reason?: string,
  ): Promise<AssistantResult<{ sourceId: string; existing: boolean }>> {
    for (const value of Object.values(settings)) {
      const refused = await this.carriesMore(value);
      if (refused) return { error: refused };
    }
    // The subscription and its activity record are written together (#261): a subscription with
    // no record could not be undone.
    let activityId = "";
    const result = await new Periodicals(this.env.DB, this.userId).subscribe(
      kind,
      settings,
      (source) => {
        const { id, statements } = this.log(
          {
            action: "subscribe",
            targetType: "source",
            targetId: source.id,
            summary: `Subscribed to ${clip(source.address)}`,
            reason: this.reasonOf(reason),
            undo: [{ op: "remove", table: "sources", id: source.id }],
          },
          source.createdAt,
        );
        activityId = id;
        return statements;
      },
    );
    if ("error" in result) return { error: result.error };
    if (!result.created)
      return { ok: true, activityId: null, sourceId: result.source.id, existing: true };
    await this.env.INGEST.send({
      stage: "check",
      userId: this.userId,
      sourceId: result.source.id,
    }).catch(() => {});
    return { ok: true, activityId, sourceId: result.source.id, existing: false };
  }

  /**
   * Comments on an Encyclopedia page. The Librarian answers it like the owner's, but treats it as
   * a question or a suggestion only: it never archives, marks as read or deletes for it (decision 227).
   */
  async commentOnPage(
    input: {
      pageId: string;
      kind: "correction" | "suggestion" | "question";
      body: string;
      quote?: string;
    },
    reason?: string,
  ): Promise<AssistantResult<{ commentId: string }>> {
    let activityId = "";
    const comment = await new Comments(this.env.DB, this.userId)
      .create(
        input.pageId,
        {
          kind: input.kind,
          body: input.body,
          ...(input.quote ? { passage: { quote: input.quote, prefix: "", suffix: "" } } : {}),
        },
        "assistant",
        this.origin,
        (commentId, at) => {
          const { id, statements } = this.log(
            {
              action: "comment_on_page",
              targetType: "page_comment",
              targetId: commentId,
              summary: `Commented on a page: “${clip(input.body)}”`,
              reason: this.reasonOf(reason),
              undo: [{ op: "remove", table: "page_comments", id: commentId }],
            },
            at,
          );
          activityId = id;
          return statements;
        },
      )
      .catch((error) => {
        if (error instanceof EnoughComments) return "enough" as const;
        throw error;
      });
    if (comment === "enough") return { error: COMMENTS_ENOUGH };
    if (comment === "missing") return { error: "no such page" };
    await askAboutComment(this.env, this.userId, comment.id);
    return { ok: true, activityId, commentId: comment.id };
  }
}

function isWebAddress(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
