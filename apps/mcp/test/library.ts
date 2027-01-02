/**
 * A stand-in for the API Worker's `AssistantService` (the `LIBRARY` binding): an in-memory library
 * and sign-in hand-off, so these tests exercise MCP and OAuth alone. The real service is tested in
 * apps/api (test/assistant-service.test.ts), and both run together in the conformance check.
 */
import type {
  AssistantApi,
  AssistantCaller,
  AssistantConnection,
  AssistantItem,
  AssistantItemsQuery,
  AssistantPage,
  AssistantSignIn,
} from "@library/schema";

export interface Call {
  method: string;
  caller: AssistantCaller | string;
  input?: unknown;
}

export class FakeLibrary implements AssistantApi {
  /** The accounts' assistants, as the API records them. */
  readonly connections = new Map<
    string,
    AssistantConnection & { userId: string; ended: boolean }
  >();
  readonly users = new Map<string, { name: string; active: boolean }>();
  readonly items = new Map<string, { userId: string; title: string }>();
  readonly tickets = new Map<string, AssistantSignIn & { request: string; used: boolean }>();
  readonly calls: Call[] = [];

  addUser(id: string, name = "Owner") {
    this.users.set(id, { name, active: true });
    return id;
  }

  /** What the API's /assistant-sign-in does for a signed-in user: a ticket for this request. */
  issueTicket(userId: string, request: string): string {
    const ticket = crypto.randomUUID();
    const user = this.users.get(userId);
    if (!user) throw new Error("no such user");
    this.tickets.set(ticket, { userId, name: user.name, request, used: false });
    return ticket;
  }

  async signIn(
    ticket: string,
    authorizeUrl: string,
    consume: boolean,
    connection?: AssistantConnection,
  ) {
    const found = this.tickets.get(ticket);
    if (!found || found.used || found.request !== authorizeUrl) return null;
    if (!this.users.get(found.userId)?.active) return null;
    if (consume) found.used = true;
    if (consume && connection)
      this.connections.set(connection.id, { ...connection, userId: found.userId, ended: false });
    return { userId: found.userId, name: found.name };
  }

  async userActive(userId: string, connection?: AssistantConnection) {
    if (!this.users.get(userId)?.active) return false;
    if (!connection) return true;
    if (connection.before && !this.connections.has(connection.id))
      this.connections.set(connection.id, { ...connection, userId, ended: false });
    return !(await this.connectionEnded(userId, connection.id));
  }

  async connectionEnded(userId: string, id: string) {
    if (this.users.get(userId)?.active === false) return false;
    const found = this.connections.get(id);
    return !found || found.userId !== userId || found.ended;
  }

  async userGone(userId: string) {
    return !this.users.has(userId);
  }

  private mine(userId: string, itemId: string) {
    const item = this.items.get(itemId);
    return item && item.userId === userId ? item : null;
  }

  async search(userId: string, query: { query: string }) {
    this.calls.push({ method: "search", caller: userId, input: query });
    return {
      results: [...this.items.entries()]
        .filter(([, item]) => item.userId === userId)
        .map(([id, item]) => ({
          kind: "item" as const,
          id,
          itemId: id,
          title: item.title,
          url: "https://example.com",
          snippet: "",
        })),
    };
  }

  async listItems(userId: string, query: AssistantItemsQuery) {
    this.calls.push({ method: "listItems", caller: userId, input: query });
    const mine = [...this.items.entries()].filter(([, item]) => item.userId === userId);
    const start = Number(query.cursor ?? 0);
    const end = start + (query.limit ?? 50);
    return {
      items: mine.slice(start, end).map(([id, item]) => ({
        id,
        title: item.title,
        url: "https://example.com",
        type: "article" as const,
        shelf: "reading" as const,
        progress: "unread",
        savedAt: new Date(0).toISOString(),
        summary: null,
        // A later API may answer more than this connector knows of.
        later: "not in the schema",
      })),
      next: end < mine.length ? String(end) : null,
    };
  }

  async listTags(userId: string) {
    this.calls.push({ method: "listTags", caller: userId });
    return { tags: [{ name: "winter", items: 2 }], next: null };
  }

  async readItem(userId: string, query: { itemId: string }) {
    const item = this.mine(userId, query.itemId);
    if (!item) return { error: "No such item." };
    return {
      id: query.itemId,
      type: "article",
      title: item.title,
      url: "https://example.com",
      author: null,
      site: null,
      status: "ready",
      progress: "unread",
      savedAt: new Date(0).toISOString(),
      summary: null,
      keyPoints: [],
      tags: [],
      topics: [],
      collections: [],
      text: "",
      textLength: 0,
      nextOffset: null,
    } satisfies AssistantItem;
  }

  async readHighlights(userId: string, query: { itemId?: string | undefined }) {
    if (query.itemId && !this.mine(userId, query.itemId)) return { error: "No such item." };
    return { highlights: [], notes: [], next: null };
  }

  async listCollections(userId: string) {
    this.calls.push({ method: "listCollections", caller: userId });
    return { collections: [], next: null };
  }

  async save(caller: AssistantCaller, input: { url: string }) {
    this.calls.push({ method: "save", caller, input });
    return { itemId: "saved", status: "pending", alreadySaved: false };
  }

  async tag(caller: AssistantCaller, input: { itemId: string; tags: string[] }) {
    this.calls.push({ method: "tag", caller, input });
    if (!this.mine(caller.userId, input.itemId)) return { error: "no such item" };
    return { summary: `Tagged with ${input.tags.join(", ")}` };
  }

  async highlight(caller: AssistantCaller, input: { itemId: string }) {
    this.calls.push({ method: "highlight", caller, input });
    return { highlightId: "h1", noteId: null };
  }

  async annotate(caller: AssistantCaller, input: { id: string }) {
    this.calls.push({ method: "annotate", caller, input });
    return { noteId: "n1" };
  }

  async addToCollection(caller: AssistantCaller, input: { itemId: string }) {
    this.calls.push({ method: "addToCollection", caller, input });
    return { collectionId: "c1", createdCollection: true };
  }

  readonly pages = new Map<string, { userId: string; title: string }>();

  async readPage(userId: string, query: { pageId: string }) {
    this.calls.push({ method: "readPage", caller: userId, input: query });
    const page = this.pages.get(query.pageId);
    if (!page || page.userId !== userId) return { error: "No such page." };
    return {
      id: query.pageId,
      kind: "concept",
      title: page.title,
      summary: "",
      itemId: null,
      updatedAt: new Date(0).toISOString(),
      status: "active",
      body: "",
      revision: 1,
      sources: [],
      items: [],
      links: [],
      comments: [],
    } satisfies AssistantPage;
  }

  async listPages(userId: string) {
    this.calls.push({ method: "listPages", caller: userId });
    return { pages: [], next: null };
  }

  async readIndex(userId: string) {
    this.calls.push({ method: "readIndex", caller: userId });
    return { kinds: [], topics: [], recent: [], total: 0 };
  }

  async commentOnPage(caller: AssistantCaller, input: { pageId: string }) {
    this.calls.push({ method: "commentOnPage", caller, input });
    const page = this.pages.get(input.pageId);
    if (!page || page.userId !== caller.userId) return { error: "no such page" };
    return { commentId: "comment-1" };
  }

  async listAcquisitions(userId: string) {
    this.calls.push({ method: "listAcquisitions", caller: userId });
    return { acquisitions: [], next: null };
  }

  async acceptAcquisition(caller: AssistantCaller, input: { acquisitionId: string }) {
    this.calls.push({ method: "acceptAcquisition", caller, input });
    return { itemId: "accepted" };
  }

  async ask(
    caller: AssistantCaller,
    input: { question?: string | undefined; questionId?: string | undefined },
  ) {
    this.calls.push({ method: "ask", caller, input });
    if (input.question === "What takes long?")
      return { answer: "", outside: null, citations: [], pending: true, questionId: "q1" };
    if (input.questionId) return { answer: "It took a while.", outside: null, citations: [] };
    if (input.question === "What fails?") return { error: "the model gave an error" };
    return { answer: `About “${input.question}”: see [item:i1].`, outside: null, citations: [] };
  }

  async listCards(userId: string, query: { history?: boolean | undefined }) {
    this.calls.push({ method: "listCards", caller: userId, input: query });
    return { cards: [], next: null };
  }

  async listSources(userId: string) {
    this.calls.push({ method: "listSources", caller: userId });
    return { sources: [], connectors: [], next: null };
  }

  async listEntries(userId: string) {
    this.calls.push({ method: "listEntries", caller: userId });
    return { entries: [], next: null };
  }

  async subscribe(caller: AssistantCaller, input: { kind: string }) {
    this.calls.push({ method: "subscribe", caller, input });
    return { sourceId: "source-1", alreadySubscribed: false };
  }

  async saveEntry(caller: AssistantCaller, input: { entryId: string }) {
    this.calls.push({ method: "saveEntry", caller, input });
    return { itemId: "entry-item", alreadySaved: false };
  }
}
