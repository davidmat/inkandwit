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
 */
import type { ItemType } from "./library";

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

export interface AssistantSearchResult {
  kind: string;
  id: string;
  itemId: string | null;
  title: string | null;
  snippet: string;
}

export interface AssistantItem {
  id: string;
  type: string;
  title: string | null;
  url: string;
  author: string | null;
  site: string | null;
  status: string;
  progress: string;
  savedAt: string;
  summary: string | null;
  keyPoints: string[];
  tags: string[];
  topics: string[];
  collections: { id: string; name: string }[];
  /** The part of the text asked for, or null when the item has no text yet. */
  text: string | null;
  textLength: number;
  nextOffset: number | null;
  /**
   * The item is marked "do not process": only its title, address and the owner's own labels are
   * given, never its text, summary, highlights or notes (decision 734).
   */
  withheld?: true;
}

export interface AssistantItemHighlights {
  itemId: string;
  highlights: { id: string; quote: string; note: string | null; createdAt: string }[];
  notes: { id: string; body: string; createdAt: string }[];
  /** The item is marked "do not process": its highlights and notes are not given (decision 734). */
  withheld?: true;
}

export interface AssistantRecentHighlights {
  highlights: {
    id: string;
    itemId: string;
    itemTitle: string;
    quote: string;
    note: string | null;
    createdAt: string;
  }[];
}

/** An Encyclopedia page in a list. */
export interface AssistantPageSummary {
  id: string;
  kind: string;
  title: string;
  summary: string;
  /** The item a source page stands for. */
  itemId: string | null;
  updatedAt: string;
}

/**
 * One Encyclopedia page: its body cites [item:<id>], [highlight:<id>] and [note:<id>] after each
 * sentence. The owner's own notes on the page are not included: they are never shown to a model.
 */
export interface AssistantPage extends AssistantPageSummary {
  status: string;
  body: string;
  revision: number;
  links: {
    relation: string;
    direction: "out" | "in";
    pageId: string;
    kind: string;
    title: string;
  }[];
  comments: {
    id: string;
    kind: string;
    state: string;
    quote: string | null;
    messages: { author: string; body: string }[];
  }[];
}

export interface AssistantEncyclopediaIndex {
  kinds: { key: string; name: string; pages: number }[];
  topics: { pageId: string; title: string; items: number; pages: number }[];
  recent: { pageId: string; kind: string; title: string; cause: string; at: string }[];
  total: number;
}

export interface AssistantAcquisition {
  id: string;
  url: string;
  title: string | null;
  reason: string;
  origin: string;
  state: string;
  itemId: string | null;
}

export interface AssistantSource {
  id: string;
  kind: string;
  address: string;
  title: string | null;
  status: string;
  unreadCount: number;
}

export interface AssistantEntry {
  id: string;
  sourceId: string;
  url: string;
  title: string | null;
  author: string | null;
  summary: string | null;
  state: string;
  itemId: string | null;
  publishedAt: string | null;
}

/** A kind of source the owner can subscribe to, and the fields its form asks for. */
export interface AssistantConnector {
  kind: string;
  label: string;
  description: string;
  fields: { name: string; label: string; type: string; required: boolean }[];
}

/** The Librarian's answer to an outside assistant's question (milestone 13). */
export interface AssistantAnswer {
  answer: string;
  /** What the Librarian added from outside the library, labelled as such. */
  outside: string | null;
  citations: { type: string; id: string; itemId: string | null; title: string | null }[];
}

/** A Bulletin card as an outside assistant reads it. */
export interface AssistantCard {
  id: string;
  kind: string;
  state: string;
  body: string;
  refs: { type: string; id: string; label: string | null }[];
  /** For an Acquisition card, the suggestion to accept with `accept_acquisition`. */
  acquisitionId: string | null;
  createdAt: string;
}

/** The signed-in Library user a sign-in hand-off names. */
export interface AssistantSignIn {
  userId: string;
  name: string;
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
    query: { query: string; type?: ItemType | undefined; limit?: number | undefined },
  ): Promise<{ results: AssistantSearchResult[] }>;
  readItem(
    userId: string,
    query: { itemId: string; offset?: number | undefined; maxLength?: number | undefined },
  ): Promise<AssistantItem | AssistantRefusal>;
  readHighlights(
    userId: string,
    query: { itemId?: string | undefined; limit?: number | undefined },
  ): Promise<AssistantItemHighlights | AssistantRecentHighlights | AssistantRefusal>;
  listCollections(userId: string): Promise<{ collections: { id: string; name: string }[] }>;

  save(
    caller: AssistantCaller,
    input: { url: string; reason?: string | undefined },
  ): Promise<{ itemId: string; status: string; alreadySaved: boolean } | AssistantRefusal>;
  tag(
    caller: AssistantCaller,
    input: { itemId: string; tags: string[]; reason?: string | undefined },
  ): Promise<{ summary: string } | AssistantRefusal>;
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
  ): Promise<{ highlightId: string; noteId: string | null } | AssistantRefusal>;
  annotate(
    caller: AssistantCaller,
    input: { target: "item" | "highlight"; id: string; note: string; reason?: string | undefined },
  ): Promise<{ noteId: string } | AssistantRefusal>;
  addToCollection(
    caller: AssistantCaller,
    input: { itemId: string; collection: string; reason?: string | undefined },
  ): Promise<{ collectionId: string; createdCollection: boolean } | AssistantRefusal>;

  /** The Encyclopedia (milestone 12). */
  readPage(userId: string, query: { pageId: string }): Promise<AssistantPage | AssistantRefusal>;
  listPages(
    userId: string,
    query: { kind?: string | undefined; topic?: string | undefined; limit?: number | undefined },
  ): Promise<{ pages: AssistantPageSummary[] } | AssistantRefusal>;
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
  ): Promise<{ commentId: string } | AssistantRefusal>;

  /** Acquisitions and Feeds (milestone 12). */
  listAcquisitions(userId: string): Promise<{ acquisitions: AssistantAcquisition[] }>;
  acceptAcquisition(
    caller: AssistantCaller,
    input: { acquisitionId: string; reason?: string | undefined },
  ): Promise<{ itemId: string } | AssistantRefusal>;
  listSources(
    userId: string,
  ): Promise<{ sources: AssistantSource[]; connectors: AssistantConnector[] }>;
  listEntries(
    userId: string,
    query: {
      sourceId?: string | undefined;
      unreadOnly?: boolean | undefined;
      limit?: number | undefined;
    },
  ): Promise<{ entries: AssistantEntry[] } | AssistantRefusal>;
  subscribe(
    caller: AssistantCaller,
    input: { kind: string; settings: Record<string, string>; reason?: string | undefined },
  ): Promise<{ sourceId: string; alreadySubscribed: boolean } | AssistantRefusal>;
  saveEntry(
    caller: AssistantCaller,
    input: { entryId: string; reason?: string | undefined },
  ): Promise<{ itemId: string; alreadySaved: boolean } | AssistantRefusal>;

  /**
   * The Librarian and the Bulletin (milestone 13). A question is shown in the owner's Chat under
   * the assistant's name and is only ever a question: it never moves, files or deletes anything.
   */
  ask(
    caller: AssistantCaller,
    input: { question: string },
  ): Promise<AssistantAnswer | AssistantRefusal>;
  listCards(
    userId: string,
    query: { history?: boolean | undefined; limit?: number | undefined },
  ): Promise<{ cards: AssistantCard[] }>;
}
