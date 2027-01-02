/**
 * The internal API between the MCP Worker and the API Worker (docs/architecture.md, "MCP";
 * decision 183). The API Worker implements it as the `AssistantService` entrypoint; the MCP Worker
 * reaches it through a Service Binding, so it is never on the public internet.
 *
 * The MCP Worker speaks MCP and OAuth to outside assistants and holds no library data. The API
 * Worker owns the data and its rules: every method is scoped to the user named, and every change
 * is logged with its origin and undo steps (decision 172). There is no method that archives,
 * marks as read, unsubscribes, dismisses or deletes (decision 44), and a comment an assistant leaves
 * on an Encyclopedia page is a question or a suggestion only (decision 227).
 *
 * What a tool answers is a schema here, because the MCP Worker gives it to assistants as the
 * tool's `outputSchema` and holds its answer to it (decision 1861).
 */
import { z } from "zod";
import { SearchKind } from "./knowledge";
import { AcquisitionState } from "./librarian";
import { ItemType } from "./library";

/** Who is asking: the user a token was issued to and the client it was issued for. */
export interface AssistantCaller {
  userId: string;
  clientId: string;
  clientName: string;
}

/** A refusal the assistant is shown, such as "no such item". */
export interface AssistantRefusal {
  error: string;
}

const time = z.string().describe("ISO 8601");
/** Where the next part of a list starts; null at its end. */
const next = z
  .string()
  .nullable()
  .describe("Pass it as `cursor` for the next part; null at the end");
/**
 * The item is marked "do not process": its title, address and where it is kept are given, never
 * its text or what was made of it (decision 734).
 */
const withheld = z.literal(true).optional().describe("The user keeps this item from assistants");

/** How many of a list an assistant is given when it names no number, and at most. */
export const ASSISTANT_PAGE = { usual: 50, most: 200 } as const;
/** What every list takes. */
export interface AssistantPaging {
  limit?: number | undefined;
  cursor?: string | undefined;
}

/** The shelves by the names the owner sees (decisions 1182 and 1183). */
export const AssistantShelf = z.enum(["reading", "reference", "read", "archive"]);
export type AssistantShelf = z.infer<typeof AssistantShelf>;

export const AssistantSearchResult = z.object({
  kind: SearchKind,
  id: z.string(),
  itemId: z.string().nullable(),
  title: z.string().nullable(),
  url: z.string().nullable().describe("The address of the item it is in"),
  snippet: z.string(),
});
export type AssistantSearchResult = z.infer<typeof AssistantSearchResult>;
export const AssistantSearchResults = z.object({ results: z.array(AssistantSearchResult) });

export const AssistantItem = z.object({
  id: z.string(),
  type: z.string(),
  title: z.string().nullable(),
  url: z.string(),
  author: z.string().nullable(),
  site: z.string().nullable(),
  status: z.string(),
  progress: z.string(),
  savedAt: time,
  summary: z.string().nullable(),
  keyPoints: z.array(z.string()),
  tags: z.array(z.string()),
  topics: z.array(z.string()),
  collections: z.array(z.object({ id: z.string(), name: z.string() })),
  text: z
    .string()
    .nullable()
    .describe("The part of the text asked for; null while the item has no text"),
  textLength: z.number().int(),
  nextOffset: z.number().int().nullable().describe("Where the next part of the text starts"),
  withheld,
});
export type AssistantItem = z.infer<typeof AssistantItem>;

/** An item in a list. */
export const AssistantItemSummary = z.object({
  id: z.string(),
  title: z.string().nullable(),
  url: z.string(),
  type: ItemType,
  shelf: AssistantShelf,
  progress: z.string(),
  savedAt: time,
  summary: z.string().nullable(),
  withheld,
});
export type AssistantItemSummary = z.infer<typeof AssistantItemSummary>;
export const AssistantItems = z.object({ items: z.array(AssistantItemSummary), next });
export type AssistantItems = z.infer<typeof AssistantItems>;

export const AssistantTags = z.object({
  tags: z.array(z.object({ name: z.string(), items: z.number().int() })),
  next,
});
export type AssistantTags = z.infer<typeof AssistantTags>;

export const AssistantCollections = z.object({
  collections: z.array(z.object({ id: z.string(), name: z.string() })),
  next,
});
export type AssistantCollections = z.infer<typeof AssistantCollections>;

/** The highlights and notes of one item, or the newest highlights of the library. */
export const AssistantHighlights = z.object({
  highlights: z.array(
    z.object({
      id: z.string(),
      itemId: z.string(),
      itemTitle: z.string(),
      url: z.string(),
      quote: z.string(),
      note: z.string().nullable(),
      createdAt: time,
    }),
  ),
  notes: z
    .array(z.object({ id: z.string(), body: z.string(), createdAt: time }))
    .describe("The notes on the item itself; none when no item was named"),
  next,
  withheld,
});
export type AssistantHighlights = z.infer<typeof AssistantHighlights>;

/** An Encyclopedia page in a list. */
export const AssistantPageSummary = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  summary: z.string(),
  itemId: z.string().nullable().describe("The item a source page stands for"),
  updatedAt: time,
});
export type AssistantPageSummary = z.infer<typeof AssistantPageSummary>;
export const AssistantPages = z.object({ pages: z.array(AssistantPageSummary), next });
export type AssistantPages = z.infer<typeof AssistantPages>;

/** What one mark in a page's body points at. */
export const AssistantPageSource = z.object({
  type: z.enum(["item", "highlight", "note"]),
  id: z.string(),
  itemId: z.string().nullable(),
  title: z.string().nullable(),
  url: z.string().nullable(),
  quote: z
    .string()
    .nullable()
    .describe("The highlighted passage or the note's words; null for an item"),
  withheld,
});
export type AssistantPageSource = z.infer<typeof AssistantPageSource>;

/**
 * One Encyclopedia page: its body cites [item:<id>], [highlight:<id>] and [note:<id>] after each
 * sentence, and `sources` says what each mark points at. The owner's own notes on the page are not
 * included: they are never shown to a model.
 */
export const AssistantPage = AssistantPageSummary.extend({
  status: z.string(),
  body: z.string(),
  revision: z.number().int(),
  sources: z.array(AssistantPageSource),
  items: z.array(AssistantItemSummary).describe("On a Topic page: the newest items on the Topic"),
  links: z.array(
    z.object({
      relation: z.string(),
      direction: z.enum(["out", "in"]),
      pageId: z.string(),
      kind: z.string(),
      title: z.string(),
    }),
  ),
  comments: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      state: z.string(),
      quote: z.string().nullable(),
      messages: z.array(z.object({ author: z.string(), body: z.string() })),
    }),
  ),
});
export type AssistantPage = z.infer<typeof AssistantPage>;

export const AssistantEncyclopediaIndex = z.object({
  kinds: z.array(z.object({ key: z.string(), name: z.string(), pages: z.number().int() })),
  topics: z.array(
    z.object({
      pageId: z.string(),
      title: z.string(),
      items: z.number().int(),
      pages: z.number().int(),
    }),
  ),
  recent: z.array(
    z.object({
      pageId: z.string(),
      kind: z.string(),
      title: z.string(),
      cause: z.string(),
      at: time,
    }),
  ),
  total: z.number().int(),
});
export type AssistantEncyclopediaIndex = z.infer<typeof AssistantEncyclopediaIndex>;

export const AssistantAcquisition = z.object({
  id: z.string(),
  url: z.string(),
  title: z.string().nullable(),
  reason: z.string(),
  origin: z.string(),
  state: AcquisitionState,
  itemId: z.string().nullable(),
});
export type AssistantAcquisition = z.infer<typeof AssistantAcquisition>;
export const AssistantAcquisitions = z.object({
  acquisitions: z.array(AssistantAcquisition),
  next,
});
export type AssistantAcquisitions = z.infer<typeof AssistantAcquisitions>;

export const AssistantSource = z.object({
  id: z.string(),
  kind: z.string(),
  address: z.string(),
  title: z.string().nullable(),
  status: z.string(),
  unreadCount: z.number().int(),
});
export type AssistantSource = z.infer<typeof AssistantSource>;

/** A kind of source the owner can subscribe to, and the fields its form asks for. */
export const AssistantConnector = z.object({
  kind: z.string(),
  label: z.string(),
  description: z.string(),
  fields: z.array(
    z.object({ name: z.string(), label: z.string(), type: z.string(), required: z.boolean() }),
  ),
});
export type AssistantConnector = z.infer<typeof AssistantConnector>;
export const AssistantSources = z.object({
  sources: z.array(AssistantSource),
  connectors: z.array(AssistantConnector).describe("The kinds of source there are"),
  next,
});
export type AssistantSources = z.infer<typeof AssistantSources>;

export const AssistantEntry = z.object({
  id: z.string(),
  sourceId: z.string(),
  url: z.string(),
  title: z.string().nullable(),
  author: z.string().nullable(),
  summary: z.string().nullable(),
  state: z.string(),
  itemId: z.string().nullable(),
  publishedAt: time.nullable(),
});
export type AssistantEntry = z.infer<typeof AssistantEntry>;
export const AssistantEntries = z.object({ entries: z.array(AssistantEntry), next });
export type AssistantEntries = z.infer<typeof AssistantEntries>;

/** The Librarian's answer to an outside assistant's question (milestone 13). */
export const AssistantAnswer = z.object({
  pending: z
    .boolean()
    .optional()
    .describe(
      "Still being written: ask again with `questionId` alone. `answer` is empty until then",
    ),
  questionId: z.string().optional(),
  answer: z.string(),
  outside: z
    .string()
    .nullable()
    .describe("What the Librarian added from outside the library, kept apart"),
  citations: z.array(
    z.object({
      type: z.string(),
      id: z.string(),
      itemId: z.string().nullable(),
      title: z.string().nullable(),
      url: z.string().nullable().describe("The address of the item it cites"),
    }),
  ),
});
export type AssistantAnswer = z.infer<typeof AssistantAnswer>;

/** A Bulletin card as an outside assistant reads it. */
export const AssistantCard = z.object({
  id: z.string(),
  kind: z.string(),
  state: z.string(),
  body: z.string(),
  refs: z.array(z.object({ type: z.string(), id: z.string(), label: z.string().nullable() })),
  acquisitionId: z
    .string()
    .nullable()
    .describe("On an Acquisition card: the suggestion, for accept_acquisition"),
  createdAt: time,
});
export type AssistantCard = z.infer<typeof AssistantCard>;
export const AssistantCards = z.object({ cards: z.array(AssistantCard), next });
export type AssistantCards = z.infer<typeof AssistantCards>;

/** What each change answers. */
export const AssistantSaved = z.object({
  itemId: z.string(),
  status: z.string(),
  alreadySaved: z.boolean(),
});
export type AssistantSaved = z.infer<typeof AssistantSaved>;
export const AssistantTagged = z.object({ summary: z.string() });
export type AssistantTagged = z.infer<typeof AssistantTagged>;
export const AssistantHighlighted = z.object({
  highlightId: z.string(),
  noteId: z.string().nullable(),
});
export type AssistantHighlighted = z.infer<typeof AssistantHighlighted>;
export const AssistantAnnotated = z.object({ noteId: z.string() });
export type AssistantAnnotated = z.infer<typeof AssistantAnnotated>;
export const AssistantCollected = z.object({
  collectionId: z.string(),
  createdCollection: z.boolean(),
});
export type AssistantCollected = z.infer<typeof AssistantCollected>;
export const AssistantCommented = z.object({ commentId: z.string() });
export type AssistantCommented = z.infer<typeof AssistantCommented>;
export const AssistantAccepted = z.object({ itemId: z.string() });
export type AssistantAccepted = z.infer<typeof AssistantAccepted>;
export const AssistantSubscribed = z.object({
  sourceId: z.string(),
  alreadySubscribed: z.boolean(),
});
export type AssistantSubscribed = z.infer<typeof AssistantSubscribed>;
export const AssistantEntrySaved = z.object({ itemId: z.string(), alreadySaved: z.boolean() });
export type AssistantEntrySaved = z.infer<typeof AssistantEntrySaved>;

/** The signed-in Library user a sign-in hand-off names. */
export interface AssistantSignIn {
  userId: string;
  name: string;
}

/** What a search is narrowed to. A Topic and a Collection go by name or by ID. */
export interface AssistantSearchQuery {
  query: string;
  type?: ItemType | undefined;
  kind?: SearchKind | undefined;
  topic?: string | undefined;
  collection?: string | undefined;
  limit?: number | undefined;
}

/** Which items a list holds. A tag goes by name; a Topic and a Collection by name or by ID. */
export interface AssistantItemsQuery extends AssistantPaging {
  shelf?: AssistantShelf | undefined;
  type?: ItemType | undefined;
  tag?: string | undefined;
  topic?: string | undefined;
  collection?: string | undefined;
  /** ISO 8601: only what was saved at or after it. */
  savedSince?: string | undefined;
}

/**
 * A grant the connector's Worker holds, as the account knows it (decision 1493). The id is made
 * with the grant and is no part of a token.
 */
export interface AssistantConnection {
  id: string;
  /** The name the assistant registered itself under. */
  clientName: string;
  /** A grant made before connections were recorded: taken up at its first call, for a while. */
  before?: true;
}

/** The methods the API Worker's `AssistantService` entrypoint offers the MCP Worker. */
export interface AssistantApi {
  /**
   * The user a sign-in hand-off names (`GET /assistant-sign-in` on the API), when the ticket was
   * issued for this authorisation request and has not expired or been used. `consume` spends it.
   */
  signIn(
    ticket: string,
    authorizeUrl: string,
    consume: boolean,
    /** Given when the owner approved: recorded as the account's, as the ticket is spent. */
    connection?: AssistantConnection,
  ): Promise<AssistantSignIn | null>;
  /**
   * Whether the account is open: a paused or removed member's tokens stop working at once. Asked
   * before every call, with the connection the token belongs to, which must be open as well.
   */
  userActive(userId: string, connection?: AssistantConnection): Promise<boolean>;
  /**
   * Whether a connection was disconnected, or was never recorded. The connector then revokes its
   * grant. Never true while the account is paused: its grants wait for it to be resumed.
   */
  connectionEnded(userId: string, id: string): Promise<boolean>;
  /**
   * Whether the account was deleted for good. The connector then revokes the grants it holds for
   * it. False for a paused account, whose grants wait for it to be resumed.
   */
  userGone(userId: string): Promise<boolean>;

  search(
    userId: string,
    query: AssistantSearchQuery,
  ): Promise<{ results: AssistantSearchResult[] } | AssistantRefusal>;
  listItems(userId: string, query: AssistantItemsQuery): Promise<AssistantItems | AssistantRefusal>;
  listTags(userId: string, query: AssistantPaging): Promise<AssistantTags | AssistantRefusal>;
  readItem(
    userId: string,
    query: { itemId: string; offset?: number | undefined; maxLength?: number | undefined },
  ): Promise<AssistantItem | AssistantRefusal>;
  readHighlights(
    userId: string,
    query: AssistantPaging & { itemId?: string | undefined },
  ): Promise<AssistantHighlights | AssistantRefusal>;
  listCollections(
    userId: string,
    query: AssistantPaging,
  ): Promise<AssistantCollections | AssistantRefusal>;

  save(
    caller: AssistantCaller,
    input: { url: string; reason?: string | undefined },
  ): Promise<AssistantSaved | AssistantRefusal>;
  tag(
    caller: AssistantCaller,
    input: { itemId: string; tags: string[]; reason?: string | undefined },
  ): Promise<AssistantTagged | AssistantRefusal>;
  highlight(
    caller: AssistantCaller,
    input: {
      itemId: string;
      quote: string;
      prefix?: string | undefined;
      suffix?: string | undefined;
      note?: string | undefined;
      reason?: string | undefined;
    },
  ): Promise<AssistantHighlighted | AssistantRefusal>;
  annotate(
    caller: AssistantCaller,
    input: { target: "item" | "highlight"; id: string; note: string; reason?: string | undefined },
  ): Promise<AssistantAnnotated | AssistantRefusal>;
  addToCollection(
    caller: AssistantCaller,
    input: { itemId: string; collection: string; reason?: string | undefined },
  ): Promise<AssistantCollected | AssistantRefusal>;

  /** The Encyclopedia (milestone 12). */
  readPage(userId: string, query: { pageId: string }): Promise<AssistantPage | AssistantRefusal>;
  listPages(
    userId: string,
    query: AssistantPaging & { kind?: string | undefined; topic?: string | undefined },
  ): Promise<AssistantPages | AssistantRefusal>;
  readIndex(userId: string): Promise<AssistantEncyclopediaIndex>;
  commentOnPage(
    caller: AssistantCaller,
    input: {
      pageId: string;
      kind: "correction" | "suggestion" | "question";
      body: string;
      quote?: string | undefined;
      reason?: string | undefined;
    },
  ): Promise<AssistantCommented | AssistantRefusal>;

  /** Acquisitions and Feeds (milestone 12). */
  listAcquisitions(
    userId: string,
    query: AssistantPaging & { state?: AcquisitionState | undefined },
  ): Promise<AssistantAcquisitions | AssistantRefusal>;
  acceptAcquisition(
    caller: AssistantCaller,
    input: { acquisitionId: string; reason?: string | undefined },
  ): Promise<AssistantAccepted | AssistantRefusal>;
  listSources(userId: string, query: AssistantPaging): Promise<AssistantSources | AssistantRefusal>;
  listEntries(
    userId: string,
    query: AssistantPaging & { sourceId?: string | undefined; unreadOnly?: boolean | undefined },
  ): Promise<AssistantEntries | AssistantRefusal>;
  subscribe(
    caller: AssistantCaller,
    input: { kind: string; settings: Record<string, string>; reason?: string | undefined },
  ): Promise<AssistantSubscribed | AssistantRefusal>;
  saveEntry(
    caller: AssistantCaller,
    input: { entryId: string; reason?: string | undefined },
  ): Promise<AssistantEntrySaved | AssistantRefusal>;

  /**
   * The Librarian and the Bulletin (milestone 13). A question is shown in the owner's Chat under
   * the assistant's name and is only ever a question: it never moves, files or deletes anything.
   * With a `questionId` it is the answer to a question asked before through the same connection.
   */
  ask(
    caller: AssistantCaller,
    input: { question?: string | undefined; questionId?: string | undefined },
  ): Promise<AssistantAnswer | AssistantRefusal>;
  listCards(
    userId: string,
    query: AssistantPaging & { history?: boolean | undefined },
  ): Promise<AssistantCards | AssistantRefusal>;
}
