/**
 * WebMCP (milestone 17, decisions 222 and 323): the web app offers tools to the browser's own
 * agent. This one module registers them when the browser exposes `document.modelContext` (or the
 * older `navigator.modelContext`) and does nothing when it does not.
 *
 * The tools act on what the owner has open: search, save a link, read the open item and its
 * highlights, highlight or note on it, read and comment on the open Encyclopedia page, ask the
 * Librarian and read the Bulletin. Each calls the generated API client; the ones that change
 * something go through the API's WebMCP routes, which only add and log every change with WebMCP
 * as its origin. No tool archives, marks as read, unsubscribes, dismisses or deletes (decision 172).
 */
import { contentText } from "@library/reader/text";
import { type Api, ApiError } from "./api";

/** The subset of the WebMCP tool definition this module uses (Chrome 149 and later). */
export interface ModelContextTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    untrustedContentHint?: boolean;
    consequentialHint?: boolean;
  };
  execute: (input: Record<string, unknown>) => Promise<unknown>;
}

export interface ModelContext {
  registerTool(tool: ModelContextTool, options?: { signal?: AbortSignal }): unknown;
}

/** The longest open item text a tool returns, in characters. */
export const MAX_TEXT = 20_000;

const string = (description: string, extra: Record<string, unknown> = {}) => ({
  type: "string",
  description,
  ...extra,
});
const reasonField = string("Why, in a few words; shown to the owner in the activity log.");

/** The item or Encyclopedia page the owner has open, from the address. */
export function openTarget(path: string): { item?: string; page?: string } {
  const item = decode(path.match(/^\/items\/([^/?#]+)/)?.[1]);
  if (item) return { item };
  const page = decode(path.match(/^\/encyclopedia\/([^/?#]+)/)?.[1]);
  if (page) return { page };
  return {};
}

/** A path segment decoded, or undefined when it is missing or not valid percent-encoding. */
function decode(segment: string | undefined): string | undefined {
  if (!segment) return undefined;
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

const text = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
};
const optional = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/** The tools, built over an API client and a way to know what is open. */
export function webMcpTools(api: Api, path: () => string): ModelContextTool[] {
  const openItem = () => {
    const id = openTarget(path()).item;
    if (!id) throw new Error("No item is open. Open one in the Library first.");
    return id;
  };
  const openPage = () => {
    const id = openTarget(path()).page;
    if (!id) throw new Error("No Encyclopedia page is open. Open one first.");
    return id;
  };
  return [
    {
      name: "search_library",
      description:
        "Searches the owner's library (saved items, highlights, notes and Encyclopedia pages) by keyword and meaning. Returns the best matches with a snippet.",
      inputSchema: {
        type: "object",
        properties: {
          query: string("What to look for."),
          kind: string("Only this kind of result.", {
            enum: ["item", "highlight", "note", "page"],
          }),
        },
        required: ["query"],
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input) {
        const kind = optional(input.kind) as "item" | "highlight" | "note" | "page" | undefined;
        const { results } = await api.search({
          q: text(input.query, "query"),
          ...(kind ? { kind } : {}),
          limit: 20,
        });
        return {
          results: results
            // The owner's notes on pages are theirs alone and never reach a model (decision 213),
            // and an item marked "do not process" sends nothing to one, not even its title (#244).
            .filter((r) => !(r.kind === "note" && !r.itemId) && !r.withheld)
            .map((r) => ({
              kind: r.kind,
              id: r.id,
              itemId: r.itemId,
              title: r.title,
              snippet: r.snippet,
            })),
        };
      },
    },
    {
      name: "save_link",
      description:
        "Saves a web page to the owner's library by its URL. A page already saved is returned as it is.",
      inputSchema: {
        type: "object",
        properties: { url: string("The page's address (https)."), reason: reasonField },
        required: ["url"],
      },
      async execute(input) {
        const reason = optional(input.reason);
        const { item, existing } = await api.webmcpSave({
          url: text(input.url, "url"),
          ...(reason ? { reason } : {}),
        });
        return { id: item.id, title: item.title, url: item.url, alreadySaved: existing };
      },
    },
    {
      name: "read_open_item",
      description:
        'Reads the item the owner has open in the reader: its title, address, text and the owner\'s highlights and notes on it. For an item the owner marked "do not process" it returns only the title and address, with doNotProcess: true.',
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute() {
        const id = openItem();
        const item = await api.getItem(id);
        // An item marked "do not process" sends none of its content to a model (#244).
        if (item.doNotProcess)
          return {
            id: item.id,
            title: item.title,
            url: item.url,
            doNotProcess: true,
            note: "The owner marked this item “do not process”: its text, highlights and notes are not shared.",
          };
        const [content, marks] = await Promise.all([
          // Only "no content yet" (an item still being read in) is an answer; other errors throw.
          api.getContent(id).catch((error: unknown) => {
            if (error instanceof ApiError && error.status === 404) return null;
            throw error;
          }),
          api.listHighlights(id),
        ]);
        const full = content ? contentText(content.blocks) : "";
        return {
          id: item.id,
          title: item.title,
          url: item.url,
          contentAvailable: content !== null,
          text: full.slice(0, MAX_TEXT),
          truncated: full.length > MAX_TEXT,
          highlights: marks.highlights.map((h) => ({ id: h.id, quote: h.quote })),
          notes: marks.notes.map((n) => ({ id: n.id, body: n.body })),
        };
      },
    },
    {
      name: "highlight_open_item",
      description:
        "Highlights a passage of the item the owner has open, quoted word for word from its text, with an optional note on the highlight.",
      inputSchema: {
        type: "object",
        properties: {
          quote: string("The passage, exactly as it appears in the item's text."),
          note: string("A note on the highlight."),
          reason: reasonField,
        },
        required: ["quote"],
      },
      async execute(input) {
        const note = optional(input.note);
        const reason = optional(input.reason);
        const { highlight } = await api.webmcpHighlight(openItem(), {
          quote: text(input.quote, "quote"),
          ...(note ? { note } : {}),
          ...(reason ? { reason } : {}),
        });
        return { highlightId: highlight.id, quote: highlight.quote };
      },
    },
    {
      name: "add_note_to_open_item",
      description: "Adds a note to the item the owner has open.",
      inputSchema: {
        type: "object",
        properties: { note: string("The note."), reason: reasonField },
        required: ["note"],
      },
      async execute(input) {
        const reason = optional(input.reason);
        const { note } = await api.webmcpNote(openItem(), {
          body: text(input.note, "note"),
          ...(reason ? { reason } : {}),
        });
        return { noteId: note.id };
      },
    },
    {
      name: "read_open_page",
      description:
        "Reads the Encyclopedia page the owner has open: its title, summary and text, where every sentence cites the library as [item:<id>], [highlight:<id>] or [note:<id>].",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute() {
        const page = await api.page(openPage());
        // The owner's notes on a page are never shown to a model (decision 216).
        return {
          id: page.id,
          kind: page.kind,
          title: page.title,
          summary: page.summary,
          text: page.body,
          sources: page.citations.map((c) => ({ type: c.type, id: c.id, title: c.title })),
        };
      },
    },
    {
      name: "comment_on_open_page",
      description:
        "Comments on the Encyclopedia page the owner has open: a correction, a suggestion or a question, optionally on a quoted passage. The Librarian answers it on the page.",
      inputSchema: {
        type: "object",
        properties: {
          kind: string("What the comment is.", {
            enum: ["correction", "suggestion", "question"],
          }),
          comment: string("The comment."),
          quote: string("The passage it is about, word for word from the page."),
          reason: reasonField,
        },
        required: ["kind", "comment"],
      },
      async execute(input) {
        const kind = text(input.kind, "kind");
        if (kind !== "correction" && kind !== "suggestion" && kind !== "question")
          throw new Error("kind is correction, suggestion or question");
        const quote = optional(input.quote);
        const reason = optional(input.reason);
        const { commentId } = await api.webmcpComment(openPage(), {
          kind,
          body: text(input.comment, "comment"),
          ...(quote ? { quote } : {}),
          ...(reason ? { reason } : {}),
        });
        return { commentId };
      },
    },
    {
      name: "ask_librarian",
      description:
        "Asks the owner's Librarian a question about their library. The answer cites the library; the exchange is shown in the owner's Chat. A question only: it changes nothing. An answer that takes long comes back as pending with a questionId: call this again with that questionId and no question.",
      inputSchema: {
        type: "object",
        properties: {
          question: string("The question."),
          questionId: string("In place of a question: the one whose answer was still pending."),
        },
      },
      annotations: { untrustedContentHint: true },
      async execute(input) {
        const answer = await api.webmcpAsk(
          input.questionId
            ? { questionId: text(input.questionId, "questionId") }
            : { question: text(input.question, "question") },
        );
        if (answer.pending) return { pending: true, questionId: answer.questionId };
        return {
          answer: answer.answer,
          outsideTheLibrary: answer.outside,
          citations: answer.citations.map((c) => ({ type: c.type, id: c.id, title: c.title })),
        };
      },
    },
    {
      name: "read_bulletin",
      description:
        "Reads the cards on the owner's Bulletin: what the Librarian noticed, suggested or changed.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute() {
        const { cards } = await api.bulletin();
        return {
          cards: cards.map((c) => ({
            id: c.id,
            kind: c.kind,
            body: c.body,
            refs: c.refs.map((r) => ({ type: r.type, id: r.id, label: r.label ?? null })),
          })),
        };
      },
    },
  ];
}

/** The browser's model context, where it has one. */
export function modelContextOf(
  doc: Document = document,
  nav: Navigator = navigator,
): ModelContext | null {
  const candidate =
    (doc as unknown as { modelContext?: ModelContext }).modelContext ??
    (nav as unknown as { modelContext?: ModelContext }).modelContext;
  return candidate && typeof candidate.registerTool === "function" ? candidate : null;
}

/**
 * Adds the origin-trial token for this environment (build configuration, decision 323), so
 * Chrome enables WebMCP for the app without a flag.
 */
export function enableOriginTrial(token: string | undefined, doc: Document = document): void {
  if (!token || doc.head.querySelector('meta[http-equiv="origin-trial"]')) return;
  const meta = doc.createElement("meta");
  meta.httpEquiv = "origin-trial";
  meta.content = token;
  doc.head.append(meta);
}

/**
 * Registers the tools with the browser's agent. Returns a function that takes them away again;
 * without WebMCP it registers nothing and returns a function that does nothing.
 */
export function registerWebMcp(
  api: Api,
  path: () => string = () => window.location.pathname,
  context: ModelContext | null = modelContextOf(),
): () => void {
  if (!context) return () => {};
  const controller = new AbortController();
  // Chrome 153 and later return a promise; older versions return nothing.
  for (const tool of webMcpTools(api, path))
    Promise.resolve()
      .then(() => context.registerTool(tool, { signal: controller.signal }))
      .catch((error: unknown) => console.warn(`WebMCP: ${tool.name} was not registered`, error));
  return () => controller.abort();
}
