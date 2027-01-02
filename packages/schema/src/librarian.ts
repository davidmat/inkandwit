/**
 * The Librarian's surfaces (docs/product-spec.md, "The Librarian" and "Membership"): the activity
 * log with undo, the Bulletin, Acquisitions, Membership and the learned interest profile.
 */
import { z } from "zod";
import { ACCOUNT_NAME_MAX } from "./account";
import { boundedRecord } from "./bounded";
import { SourceField } from "./periodicals";
import { PublicistSettings, PublicistSettingsUpdate } from "./publicist";

export const AgentRole = z.enum(["librarian", "publicist"]);
export type AgentRole = z.infer<typeof AgentRole>;

/**
 * Who took an action in the activity log: an agent role, an external assistant acting for the
 * owner over MCP (docs/product-spec.md, "External assistants"), or the owner, for the one thing of
 * theirs the log keeps: a page they shared with the admin (decision 847).
 */
export const ActivityRole = z.enum(["librarian", "publicist", "assistant", "owner"]);
export type ActivityRole = z.infer<typeof ActivityRole>;

/** How an action reached the library, for actions that did not come from an agent run. */
export const McpOrigin = z.object({
  via: z.literal("mcp"),
  /** The OAuth client the owner authorised. */
  clientId: z.string(),
  /** The name the client gave when it registered; self-asserted unless the client ID is a URL. */
  clientName: z.string(),
});
export type McpOrigin = z.infer<typeof McpOrigin>;

/**
 * The browser's own agent, through the web app's WebMCP tools (milestone 17, decision 323). The
 * browser does not say which agent it is, so there is no name to record.
 */
export const WebMcpOrigin = z.object({ via: z.literal("webmcp") });
export type WebMcpOrigin = z.infer<typeof WebMcpOrigin>;

/**
 * How an action arrived when no agent run started it on its own: an outside assistant over MCP
 * (decision 172) or the browser's agent over WebMCP (decision 323), or the owner's comment on an Encyclopedia page that told the Librarian to act
 * (decision 227).
 */
export const ActivityOrigin = z.discriminatedUnion("via", [
  McpOrigin,
  WebMcpOrigin,
  z.object({ via: z.literal("comment"), commentId: z.string(), pageId: z.string() }),
  /** The owner's own message in Chat told the Librarian to act (decision 227). */
  z.object({ via: z.literal("chat"), messageId: z.string() }),
]);
export type ActivityOrigin = z.infer<typeof ActivityOrigin>;

/** One action an agent role or an external assistant took on the library, with its reason. Every one can be undone. */
export const Activity = z.object({
  id: z.string(),
  role: ActivityRole,
  origin: ActivityOrigin.nullable(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  /** One line for the owner, such as "Moved “Queues” to the Archive". */
  summary: z.string(),
  reason: z.string(),
  undoneAt: z.number().nullable(),
  createdAt: z.number(),
  /** In the log: whether the item, page or draft it was made to is still there to be opened. */
  there: z.boolean().optional(),
});
export type Activity = z.infer<typeof Activity>;

/**
 * What a change was made to, as the app's places name it (decision 824): the Encyclopedia (a page,
 * its kinds and comments), Feeds (a source or an entry), the Writing desk (a pitch or a
 * draft), or the Library, which is everything else.
 */
export const ActivityAbout = z.enum(["library", "encyclopedia", "periodicals", "writing"]);
export type ActivityAbout = z.infer<typeof ActivityAbout>;

/** The kinds of thing (`targetType`) each place but the Library holds. */
export const ACTIVITY_TARGETS: Record<Exclude<ActivityAbout, "library">, readonly string[]> = {
  encyclopedia: ["page", "page_kind", "page_comment"],
  periodicals: ["source", "entry"],
  writing: ["pitch", "draft"],
};

/** Query of `GET /activity`: a page of the log, and optionally only one place's or one role's. */
export const ActivityQuery = z.object({
  before: z.string().optional(),
  about: ActivityAbout.optional(),
  role: ActivityRole.optional(),
});
export type ActivityQuery = z.infer<typeof ActivityQuery>;

export const ActivityList = z.object({
  activities: z.array(Activity),
  next: z.string().nullable(),
});
export type ActivityList = z.infer<typeof ActivityList>;

export const AcquisitionOrigin = z.enum(["periodicals", "reference", "web_search"]);
export type AcquisitionOrigin = z.infer<typeof AcquisitionOrigin>;

export const AcquisitionState = z.enum(["pending", "accepted", "declined", "withdrawn"]);
export type AcquisitionState = z.infer<typeof AcquisitionState>;

/** Content the Librarian suggests. It enters the library only when the owner accepts it. */
export const Acquisition = z.object({
  id: z.string(),
  url: z.string(),
  title: z.string().nullable(),
  reason: z.string(),
  origin: AcquisitionOrigin,
  entryId: z.string().nullable(),
  highlightId: z.string().nullable(),
  state: AcquisitionState,
  itemId: z.string().nullable(),
  decidedAt: z.number().nullable(),
  createdAt: z.number(),
});
export type Acquisition = z.infer<typeof Acquisition>;

export const AcquisitionList = z.object({ acquisitions: z.array(Acquisition) });
export type AcquisitionList = z.infer<typeof AcquisitionList>;

/** Answer of `POST /acquisitions/:id/accept`. */
export const AcquisitionAccepted = z.object({ acquisition: Acquisition, itemId: z.string() });
export type AcquisitionAccepted = z.infer<typeof AcquisitionAccepted>;

/** What a card points at: the records it is about. */
export const CardRef = z.object({
  type: z.enum([
    "item",
    "highlight",
    "topic",
    "acquisition",
    "activity",
    "entry",
    "page",
    "collection",
  ]),
  id: z.string(),
  /** A title or quote to show, resolved when the card is read. */
  label: z.string().nullable().optional(),
  /** What the card quotes from it, word for word: both sides of a contradiction or connection. */
  quote: z.string().nullable().optional(),
  /** For a highlight that is quoted: the item it is in. */
  from: z.object({ itemId: z.string(), title: z.string() }).optional(),
});
export type CardRef = z.infer<typeof CardRef>;

/** The kinds of Bulletin card (decision 212). */
export const CardKind = z.enum([
  "recommendation",
  "acquisition",
  "insight",
  "contradiction",
  "connection",
  "source_suggestion",
  "collection_suggestion",
  "encyclopedia_update",
  "changes",
  "question",
  /** A question on something the owner highlighted, to help them keep it (decision 328). */
  "recall",
]);
export type CardKind = z.infer<typeof CardKind>;

/** Automatic work, or a card the owner asked for in Chat (shown in both places, one record). */
export const CardOrigin = z.enum(["automatic", "chat"]);
export type CardOrigin = z.infer<typeof CardOrigin>;

/**
 * `new` and `seen` cards are on the board; `acted`, `dismissed` and `faded` (untouched for 7
 * days) are in the card history (decision 229).
 */
export const CardState = z.enum(["new", "seen", "acted", "dismissed", "faded"]);
export type CardState = z.infer<typeof CardState>;

/** One button on a card. `undo:<activity id>` undoes one line of a changes card. */
export const CardAction = z.object({
  key: z.string(),
  label: z.string(),
});
export type CardAction = z.infer<typeof CardAction>;

/** One action listed on a changes card, with its own undo. */
export const CardLine = z.object({
  activityId: z.string(),
  summary: z.string(),
  undone: z.boolean(),
});
export type CardLine = z.infer<typeof CardLine>;

/** One thing on the Bulletin. */
export const Card = z.object({
  id: z.string(),
  kind: CardKind,
  origin: CardOrigin,
  state: CardState,
  body: z.string(),
  refs: z.array(CardRef),
  /** What the owner can do with it; Discuss and Dismiss are on every card and not listed. */
  actions: z.array(CardAction),
  /** A changes card's actions, each with its undo. */
  lines: z.array(CardLine),
  /** An Acquisition card's suggestion. */
  acquisition: Acquisition.nullable(),
  /** A recall card's answer: the owner's highlight, shown once they ask for it. */
  answer: z.string().nullable(),
  /** The Chat answer that shows the card, when the owner asked for it there. */
  chatMessageId: z.string().nullable(),
  /** The action the owner took, once acted on. */
  actedWith: z.string().nullable(),
  actedAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Card = z.infer<typeof Card>;

export const CardList = z.object({
  cards: z.array(Card),
  next: z.string().nullable(),
});
export type CardList = z.infer<typeof CardList>;

/** Query of `GET /bulletin`: the board, or (`history=true`) the cards that left it. */
export const CardQuery = z.object({
  history: z.enum(["true", "false"]).optional(),
  before: z.string().optional(),
});
export type CardQuery = z.infer<typeof CardQuery>;

/** Body of `POST /cards/seen`: the cards the board had on screen for a moment. */
export const CardsSeen = z.object({ ids: z.array(z.string().min(1).max(100)).min(1).max(50) });
export type CardsSeen = z.infer<typeof CardsSeen>;

/** Answer of `POST /cards/seen`: how many cards were new and are now seen. */
export const CardsMarkedSeen = z.object({ seen: z.number().int() });
export type CardsMarkedSeen = z.infer<typeof CardsMarkedSeen>;

/** Body of `POST /cards/:id/act`: one of the card's action keys. */
export const CardAct = z.object({ action: z.string().min(1).max(100) });
export type CardAct = z.infer<typeof CardAct>;

/** Answer of `POST /cards/:id/act`, with what the action made, if anything. */
export const CardActed = z.object({
  card: Card,
  itemId: z.string().nullable(),
  sourceId: z.string().nullable(),
});
export type CardActed = z.infer<typeof CardActed>;

/** How freely the Librarian acts and suggests. */
export const Boldness = z.enum(["cautious", "balanced", "bold"]);
export type Boldness = z.infer<typeof Boldness>;

/**
 * How much Membership's fields hold: the form keeps to these and says which one was passed, so
 * the API never refuses what a member could type there (#939).
 */
export const SETTINGS_LINE_MAX = 100;
export const SETTINGS_LINES_MAX = 50;
export const LIBRARIAN_NOTES_MAX = 20_000;
export const CONNECTOR_FIELD_MAX = 2_000;

/** The structured Membership settings, each as it is checked. */
const SETTINGS = {
  /** Subjects the owner wants more of, in their words. */
  interests: z.array(z.string().trim().min(1).max(SETTINGS_LINE_MAX)).max(SETTINGS_LINES_MAX),
  /** Subjects, sites or authors never to suggest. */
  exclusions: z.array(z.string().trim().min(1).max(SETTINGS_LINE_MAX)).max(SETTINGS_LINES_MAX),
  boldness: Boldness,
  bulletinFrequency: z.enum(["daily", "weekly"]),
  /** Recall cards: questions on what the owner highlighted, at most two a day (decision 328). */
  recall: z.boolean(),
  /** At most one push notification a day, off by default (decision 39). */
  pushNotifications: z.boolean(),
  /** Account-level settings of source connectors, by connector kind (decision 147). */
  connectors: boundedRecord(boundedRecord(z.string().max(CONNECTOR_FIELD_MAX))),
};

/** Structured Membership settings. Missing values take their defaults. */
export const MembershipSettings = z.object({
  interests: SETTINGS.interests.default([]),
  exclusions: SETTINGS.exclusions.default([]),
  boldness: SETTINGS.boldness.default("balanced"),
  bulletinFrequency: SETTINGS.bulletinFrequency.default("daily"),
  recall: SETTINGS.recall.default(true),
  pushNotifications: SETTINGS.pushNotifications.default(false),
  connectors: SETTINGS.connectors.default({}),
  /** The Publicist's own section (product spec, "The Publicist"). */
  publicist: PublicistSettings.prefault({}),
});
export type MembershipSettings = z.infer<typeof MembershipSettings>;

/**
 * The settings a change carries: any of them, and nothing for one that is absent, so a setting
 * the change does not name keeps its value. (A schema with defaults would fill in every other
 * setting, and the change would put each back to its default.) The Publicist's section and a
 * connector's fields are parts too: only what is sent is changed (decision 825).
 */
export const MembershipSettingsUpdate = z
  .object({ ...SETTINGS, publicist: PublicistSettingsUpdate })
  .partial();
export type MembershipSettingsUpdate = z.infer<typeof MembershipSettingsUpdate>;

/**
 * All a member learns about fair use (decision 840): whether the Librarian is resting, and until
 * when, in milliseconds. Null while it works. No amount, share or setting is ever part of an
 * answer to a member.
 */
export const LibrarianRest = z.object({ until: z.number() }).nullable();
export type LibrarianRest = z.infer<typeof LibrarianRest>;

export const Membership = z.object({
  settings: MembershipSettings,
  /** Whether the Librarian is resting, and until when: all a member learns of fair use. */
  rest: LibrarianRest,
  /** Notes to the Librarian: free text loaded on every run. */
  notes: z.string(),
  /** Connectors with account-level settings, with their forms. */
  connectorSections: z.array(
    z.object({ kind: z.string(), label: z.string(), fields: z.array(SourceField) }),
  ),
  updatedAt: z.number().nullable(),
});
export type Membership = z.infer<typeof Membership>;

/**
 * The membership card on the Membership page (decision 390): who the member is and what their
 * library holds. The member number is the account's place in the order accounts were created.
 */
export const MembershipCard = z.object({
  name: z.string(),
  /** When the account was created, in milliseconds. */
  memberSince: z.number(),
  memberNumber: z.number().int().positive(),
  /** Items in the library, not counting the Deleted ones. */
  items: z.number().int().nonnegative(),
  /** Highlights on those items, captures included. */
  highlights: z.number().int().nonnegative(),
  /** Encyclopedia pages that have been written and are not retired. */
  pages: z.number().int().nonnegative(),
});
export type MembershipCard = z.infer<typeof MembershipCard>;

/** Body of `PATCH /membership`. */
export const MembershipUpdate = z
  .object({
    settings: MembershipSettingsUpdate,
    notes: z.string().max(LIBRARIAN_NOTES_MAX),
  })
  .partial()
  .refine((u) => Object.keys(u).length > 0, "nothing to update");
export type MembershipUpdate = z.infer<typeof MembershipUpdate>;

/**
 * Body of `POST /membership/leave`: the account's own name, typed by the member to confirm that
 * they mean to delete their account.
 */
export const LeaveRequest = z.object({ name: z.string().max(ACCOUNT_NAME_MAX) });
export type LeaveRequest = z.infer<typeof LeaveRequest>;

/** A member who deleted their account: when it is gone for good, until which they can keep it. */
export const Leaving = z.object({ removalAt: z.number() });
export type Leaving = z.infer<typeof Leaving>;

export const InterestKind = z.enum(["topic", "author", "site"]);
export type InterestKind = z.infer<typeof InterestKind>;

/** One line of the learned interest profile. Weights run from -1 (avoid) to 1 (most wanted). */
export const Interest = z.object({
  id: z.string(),
  kind: InterestKind,
  key: z.string(),
  /** Learned from what the owner saves, reads, highlights, accepts, declines and dismisses. */
  learned: z.number(),
  /** How many behaviour events the learned weight rests on. */
  evidence: z.number().int(),
  /** Added by the Librarian when the owner steered it. */
  adjustment: z.number(),
  /** The owner's correction; when set it is the weight. */
  correction: z.number().nullable(),
  /** The weight the Librarian uses. */
  weight: z.number(),
  updatedAt: z.number(),
});
export type Interest = z.infer<typeof Interest>;

export const InterestProfile = z.object({ interests: z.array(Interest) });
export type InterestProfile = z.infer<typeof InterestProfile>;

/** Body of `PUT /interests`: the owner corrects one line, adds one, or (null) clears a correction. */
export const InterestCorrection = z.object({
  kind: InterestKind,
  key: z.string().trim().min(1).max(200),
  correction: z.number().min(-1).max(1).nullable(),
});
export type InterestCorrection = z.infer<typeof InterestCorrection>;

/**
 * What the Librarian knows about the owner (decision 325): a fact about them, an event in their
 * life with its date, or a task they mentioned, with its due date. Kept from the owner's own words
 * in Chat or a comment, or written by the owner in Membership. Standing instructions are not
 * memories: they are kept in the Notes to the Librarian.
 */
export const OwnerMemoryKind = z.enum(["fact", "event", "task"]);
export type OwnerMemoryKind = z.infer<typeof OwnerMemoryKind>;

export const OwnerMemoryState = z.enum(["current", "superseded", "done"]);
export type OwnerMemoryState = z.infer<typeof OwnerMemoryState>;

/** Whether a string is a real calendar day written YYYY-MM-DD (not 2026-02-31). */
export function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}
const Day = z.string().refine(isDay, "a date as YYYY-MM-DD");

export const OwnerMemory = z.object({
  id: z.string(),
  kind: OwnerMemoryKind,
  body: z.string(),
  /** When an event happens or a task is due (YYYY-MM-DD). */
  onDate: z.string().nullable(),
  state: OwnerMemoryState,
  supersededBy: z.string().nullable(),
  /** Where it was kept from: a Chat message, a comment, or the owner writing it here. */
  source: z.enum(["chat", "comment", "owner"]),
  sourceId: z.string().nullable(),
  /** The owner's words it was kept from. */
  quote: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type OwnerMemory = z.infer<typeof OwnerMemory>;

/** Body of `GET /memories`: current memories first, then done and replaced ones. */
export const OwnerMemoryList = z.object({ memories: z.array(OwnerMemory) });
export type OwnerMemoryList = z.infer<typeof OwnerMemoryList>;

/** The fewest characters of a memory; the form says so before it is sent (#946). */
export const OWNER_MEMORY_MIN = 3;

/** Body of `POST /memories`: the owner writes one down. */
export const NewOwnerMemory = z.object({
  kind: OwnerMemoryKind,
  body: z.string().trim().min(OWNER_MEMORY_MIN).max(500),
  onDate: Day.nullable().optional(),
});
export type NewOwnerMemory = z.infer<typeof NewOwnerMemory>;

/** Body of `PATCH /memories/{id}`: the owner corrects one, marks a task done or opens it again. */
export const OwnerMemoryUpdate = z
  .object({
    body: z.string().trim().min(OWNER_MEMORY_MIN).max(500).optional(),
    onDate: Day.nullable().optional(),
    state: z.enum(["current", "done"]).optional(),
  })
  .refine((u) => Object.keys(u).length > 0, "nothing to change");
export type OwnerMemoryUpdate = z.infer<typeof OwnerMemoryUpdate>;

/** Body of `POST /librarian/ask`. */
export const AskLibrarian = z.object({ question: z.string().trim().min(1).max(2000) });
export type AskLibrarian = z.infer<typeof AskLibrarian>;

/** Something an answer rests on: an item, a highlight in one, or an Encyclopedia page. */
export const Citation = z.object({
  type: z.enum(["item", "highlight", "page"]),
  id: z.string(),
  /** The item, for an item or a highlight; null for a page. */
  itemId: z.string().nullable(),
  title: z.string().nullable(),
  /** The highlighted passage, for a highlight. */
  quote: z.string().nullable(),
});
export type Citation = z.infer<typeof Citation>;

export const LibrarianAnswer = z.object({
  answer: z.string(),
  citations: z.array(Citation),
  /**
   * What the Librarian added from its own knowledge or the web, kept apart from the answer and
   * labelled as coming from outside the library; it never reaches an Encyclopedia page.
   */
  outside: z.string().nullable().default(null),
  /**
   * The answer is still being written: ask again with `questionId` for it (decision 1816). Absent
   * from one that is whole.
   */
  pending: z.boolean().optional(),
  questionId: z.string().optional(),
});
export type LibrarianAnswer = z.infer<typeof LibrarianAnswer>;

/**
 * Why an action cannot be undone, as the API says it. The app tells by these words whether Undo is
 * worth offering again.
 */
export const UNDO_REFUSED = {
  already: "This was already undone.",
  restore: "Restore the deleted item from Deleted first: its pages come back with it.",
  gone: "What this would bring back was deleted for good.",
  // A page that was written again since would lose that with it (decision 1591).
  revised: "The page has newer changes, which this would take away too. It was left as it is.",
  unsourced: "What this would bring back rests only on things that were deleted since.",
} as const;

/** Who wrote a Chat message: the owner, the Librarian, or an outside assistant by name. */
export const ChatAuthor = z.enum(["owner", "librarian", "assistant"]);
export type ChatAuthor = z.infer<typeof ChatAuthor>;

/**
 * A Librarian message is `pending` until its run starts answering, `answering` while it works
 * (its steps grow), then `done`, or `failed` when the run could not finish.
 */
export const ChatStatus = z.enum(["pending", "answering", "done", "failed"]);
export type ChatStatus = z.infer<typeof ChatStatus>;

/** A web page the part of an answer from outside the library refers to, as [1], [2] and so on. */
export const OutsideSource = z.object({ title: z.string().nullable(), url: z.string() });
export type OutsideSource = z.infer<typeof OutsideSource>;

/** One message of the owner's single conversation with the Librarian; kept for 7 days. */
export const ChatMessage = z.object({
  id: z.string(),
  author: ChatAuthor,
  /** The outside assistant's name, for its messages. */
  authorName: z.string().nullable(),
  body: z.string(),
  /** For an answer: what came from outside the library, labelled as such (decision 228). */
  outside: z.string().nullable(),
  citations: z.array(Citation),
  /** What the Librarian did while answering, one line each, such as "Searched the library". */
  steps: z.array(z.string()),
  status: ChatStatus,
  /** The message this one answers. */
  replyTo: z.string().nullable(),
  /** The card the owner opened Chat about with Discuss. */
  subject: Card.nullable(),
  /** Cards the owner asked for in this exchange: the same records as on the board. */
  cards: z.array(Card),
  /** The answer page this answer was saved as. */
  pageId: z.string().nullable(),
  /**
   * Why the answer was not written, or not to its end, in a sentence of the app's. `body` holds
   * what was written before it broke off, or the same sentence when nothing was.
   */
  failure: z.string().nullable().optional(),
  /** The answer stopped at its length limit: there is more to ask for. */
  cut: z.boolean().optional(),
  /** The web pages `outside` refers to by number, the first as [1]. */
  outsideSources: z.array(OutsideSource).optional(),
  /** What the Librarian changed while answering, each with its Undo; suggestions are in `cards`. */
  changes: z.array(Activity).optional(),
  createdAt: z.number(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const ChatHistory = z.object({
  messages: z.array(ChatMessage),
  /** How long messages are kept, in days. */
  keepDays: z.number().int(),
});
export type ChatHistory = z.infer<typeof ChatHistory>;

/** The longest message Chat takes, in characters. */
export const CHAT_MOST = 4000;

/** Body of `POST /chat`: a message, optionally about a card (Discuss). */
export const ChatSend = z.object({
  body: z.string().trim().min(1).max(CHAT_MOST),
  cardId: z.string().optional(),
});
export type ChatSend = z.infer<typeof ChatSend>;

/** Answer of `POST /chat`: the owner's message and the answer it started. */
export const ChatSent = z.object({ message: ChatMessage, answer: ChatMessage });
export type ChatSent = z.infer<typeof ChatSent>;

/** Answer of `POST /chat/:id/page`: the answer page made from a Chat answer. */
export const ChatSaved = z.object({ pageId: z.string(), message: ChatMessage });
export type ChatSaved = z.infer<typeof ChatSaved>;

/**
 * One Librarian run's scores (milestone 17, decision 322). What a run cost is the admin's to see,
 * in the portal: no answer to a member holds an amount (decision 840).
 */
export const LibrarianRun = z.object({
  id: z.string(),
  kind: z.string(),
  status: z.string(),
  model: z.string().nullable(),
  startedAt: z.number(),
  finishedAt: z.number(),
  /** Items the run took in (compile runs). */
  items: z.number(),
  revisions: z.number(),
  pages: z.number(),
  sentences: z.number(),
  /** Mean share of a written sentence's words found in the sources it cites (0 to 1). */
  support: z.number().nullable(),
  /** Written sentences whose sources hold less than 60% of their words. */
  unsupported: z.number(),
  /** Mean share rewritten of the pages that already had text (0 to 1). */
  churn: z.number().nullable(),
  contradictions: z.number(),
});
export type LibrarianRun = z.infer<typeof LibrarianRun>;

/** Body of `GET /librarian/runs`: the latest runs and the last 30 days in sum. */
export const LibrarianRunList = z.object({
  runs: z.array(LibrarianRun),
  last30Days: z.object({
    runs: z.number(),
    items: z.number(),
    support: z.number().nullable(),
    unsupported: z.number(),
  }),
});
export type LibrarianRunList = z.infer<typeof LibrarianRunList>;
