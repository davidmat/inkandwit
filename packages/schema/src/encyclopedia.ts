/**
 * The Encyclopedia (milestone 12; decisions 213 to 216, 224 to 227, 230 and 231): pages the
 * Librarian compiles from the library, their kinds, revisions, citations, typed links between
 * them, and the owner's comments.
 */
import { z } from "zod";
import { ActivityOrigin } from "./librarian";
import { Item, Note, Shelf } from "./library";

/** The page kinds the catalogue is seeded with. The Librarian may add more (decision 213). */
export const SEED_PAGE_KINDS = [
  "source",
  "topic",
  "concept",
  "technology",
  "organisation",
  "person",
  "answer",
] as const;

/** An entry in the catalogue of page kinds. */
export const PageKind = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  definition: z.string(),
  addedBy: z.enum(["seed", "librarian"]),
  status: z.enum(["active", "retired"]),
});
export type PageKind = z.infer<typeof PageKind>;

/** Body of `GET /page-kinds`. */
export const PageKindList = z.object({ kinds: z.array(PageKind) });
export type PageKindList = z.infer<typeof PageKindList>;

export const PageStatus = z.enum(["active", "retired"]);
export type PageStatus = z.infer<typeof PageStatus>;

/** What a sentence of a page may cite: the owner's highlight or note, or an item. */
export const CitationType = z.enum(["item", "highlight", "note"]);
export type CitationType = z.infer<typeof CitationType>;

/**
 * When what a source says was true (decision 327): the day its item says it was published, the
 * day it was saved when it gives none, or the day the owner wrote a note.
 */
export const CitationAsOf = z.object({
  day: z.string(),
  basis: z.enum(["published", "saved", "written"]),
});
export type CitationAsOf = z.infer<typeof CitationAsOf>;

/** One source a page cites, with what to show for it. */
export const PageCitation = z.object({
  type: CitationType,
  id: z.string(),
  /** The item the source is or is in. */
  itemId: z.string().nullable(),
  /** The item's title. */
  title: z.string().nullable(),
  /** A highlight's quote or a note's text. */
  quote: z.string().nullable(),
  /** Where the cited item sits: what its weight as evidence follows from. */
  shelf: Shelf.nullable(),
  asOf: CitationAsOf.nullable(),
  /**
   * For a highlight that is a capture, what a figure of it shows (decision 281): its kind, the
   * second a video moment opens the player at, whether it has an image to show
   * (`GET /highlights/:id/media`), and its description.
   */
  capture: z
    .object({
      kind: z.enum(["image", "pdf_region", "video_moment"]),
      at: z.number().nullable(),
      hasMedia: z.boolean(),
      description: z.string().nullable(),
    })
    .nullable(),
});
export type PageCitation = z.infer<typeof PageCitation>;

/** A page as listed. */
export const PageSummary = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  /** One sentence on what the page is about. */
  summary: z.string(),
  status: PageStatus,
  /** The item a source page stands for. */
  itemId: z.string().nullable(),
  /** The Topic a Topic page stands for. */
  topicId: z.string().nullable(),
  revision: z.number().int().nonnegative(),
  /** True when every source the page cites is unread or in the Archive (decision 214). */
  unreadOnly: z.boolean(),
  updatedAt: z.number(),
});
export type PageSummary = z.infer<typeof PageSummary>;

/** A typed link from or to another page (decision 213: pages form a graph). */
export const PageLink = z.object({
  id: z.string(),
  relation: z.object({ key: z.string(), name: z.string() }),
  /** `out`: this page relates to the other one ("part of" it); `in`: the other relates to this. */
  direction: z.enum(["out", "in"]),
  page: z.object({ id: z.string(), kind: z.string(), title: z.string() }),
  explanation: z.string(),
});
export type PageLink = z.infer<typeof PageLink>;

export const PageRevisionCause = z.enum([
  "migration",
  "source",
  "compile",
  "upkeep",
  "comment",
  "chat",
  "deletion",
  "restore",
  "split",
  "merge",
]);
export type PageRevisionCause = z.infer<typeof PageRevisionCause>;

/** One kept version of a page's body. */
export const PageRevision = z.object({
  revision: z.number().int().positive(),
  cause: PageRevisionCause,
  /** The activity record that made it, which undoes it; null for source pages and migration. */
  activityId: z.string().nullable(),
  /**
   * Why it was made, as that record says it; null where there is none, or none any more. The default
   * is for an answer a browser kept from before the field was there.
   */
  reason: z.string().nullable().default(null),
  /** That record was undone since. */
  undone: z.boolean().optional(),
  createdAt: z.number(),
});
export type PageRevision = z.infer<typeof PageRevision>;

export const CommentKind = z.enum(["correction", "suggestion", "mark", "question"]);
export type CommentKind = z.infer<typeof CommentKind>;

/** What a mark says about a passage (decision 216). */
export const CommentMark = z.enum(["key", "doubt"]);
export type CommentMark = z.infer<typeof CommentMark>;

export const CommentState = z.enum(["open", "answered", "reopened"]);
export type CommentState = z.infer<typeof CommentState>;

export const CommentMessage = z.object({
  id: z.string(),
  author: z.enum(["owner", "librarian", "assistant"]),
  body: z.string(),
  /** For the Librarian's answer: the page's revision when it answered. */
  revision: z.number().int().nullable(),
  createdAt: z.number(),
});
export type CommentMessage = z.infer<typeof CommentMessage>;

/**
 * A move the Librarian made on an item because of a comment (archive, mark as read or Deleted), shown in
 * the comment's thread with the item as it is now, so the owner can undo it or take the next step.
 */
export const CommentMove = z.object({
  activityId: z.string(),
  action: z.enum(["archive_item", "mark_done", "move_to_deleted"]),
  itemId: z.string(),
  title: z.string(),
  /** Where the item is now; null once it is in Deleted. */
  shelf: Shelf.nullable(),
  undone: z.boolean(),
});
export type CommentMove = z.infer<typeof CommentMove>;

/** The owner's comment on a passage, a page or a Topic, with its thread. */
export const PageComment = z.object({
  id: z.string(),
  pageId: z.string(),
  kind: CommentKind,
  mark: CommentMark.nullable(),
  /** The passage commented on; null for the whole page. */
  quote: z.string().nullable(),
  /**
   * Where the passage is in the current body, re-found by its quote and context after every
   * revision; false when it is no longer there, and the comment then stands for the whole page.
   */
  anchored: z.boolean(),
  start: z.number().int().nullable(),
  end: z.number().int().nullable(),
  author: z.enum(["owner", "assistant"]),
  origin: ActivityOrigin.nullable(),
  state: CommentState,
  messages: z.array(CommentMessage),
  /** The moves the Librarian made on items for this comment, oldest first. */
  moves: z.array(CommentMove),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type PageComment = z.infer<typeof PageComment>;

/** Body of `GET /pages/:id`. */
export const Page = PageSummary.extend({
  /**
   * Markdown with a citation such as [highlight:<id>] after every sentence, and figures as
   * [figure:<highlight id>] alone on a line.
   */
  body: z.string(),
  citations: z.array(PageCitation),
  links: z.array(PageLink),
  /** The owner's notes on the page: kept apart, never rewritten and never shown to a model. */
  notes: z.array(Note),
  comments: z.array(PageComment),
  revisions: z.array(PageRevision),
  /** For a source page, the item, so the page can offer its actions. */
  item: Item.nullable(),
  /** For a Topic page, the items filed under the Topic, newest first. */
  topicItems: z.array(Item),
  /** The page another was merged into, for a retired page. */
  mergedInto: z.string().nullable(),
  /** That page's title; absent or null where there is none to open. */
  mergedIntoTitle: z.string().nullable().optional(),
  generatedAt: z.number().nullable(),
  createdAt: z.number(),
});
export type Page = z.infer<typeof Page>;

/** Query of `GET /pages`. */
export const PageListQuery = z.object({
  kind: z.string().optional(),
  /** A Topic page's id: pages linked to it. */
  topic: z.string().optional(),
  /** A Topic's own id, as an item and a card name it: its page alone. */
  topicId: z.string().optional(),
  /**
   * Words of a page's name, each from its start: the names that begin with them come first, then
   * the latest changed. Such a list has no next page; more of the name narrows it.
   */
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().optional(),
});
export type PageListQuery = z.input<typeof PageListQuery>;

/** Body of `GET /pages`: active pages, most recently changed first. */
export const PageList = z.object({ pages: z.array(PageSummary), next: z.string().nullable() });
export type PageList = z.infer<typeof PageList>;

/** Body of `GET /encyclopedia`: the Encyclopedia's index (its home). */
export const EncyclopediaIndex = z.object({
  /** Active pages by kind, every kind in the catalogue. */
  kinds: z.array(z.object({ key: z.string(), name: z.string(), pages: z.number().int() })),
  /**
   * Topic pages, largest first, with how many pages are filed under each. A Topic with no item
   * and no page is left out: its tile would only say "0 items · 0 pages".
   */
  topics: z.array(
    z.object({
      page: PageSummary,
      items: z.number().int(),
      pages: z.array(PageSummary),
    }),
  ),
  /**
   * The pages changed latest, each once, newest first (decision 829): a page revised five times
   * in a day is one entry. `changes` counts its revisions of the last seven days and `causes`
   * says what they were, the newest first; `cause` and `createdAt` are its latest revision's.
   */
  recent: z.array(
    z.object({
      page: PageSummary,
      cause: PageRevisionCause,
      causes: z.array(PageRevisionCause),
      changes: z.number().int().nonnegative(),
      createdAt: z.number(),
    }),
  ),
  total: z.number().int(),
});
export type EncyclopediaIndex = z.infer<typeof EncyclopediaIndex>;

/** Body of `POST /pages/:id/comments`. */
export const CreateComment = z.object({
  kind: CommentKind,
  /** For a mark: key point or doubted. */
  mark: CommentMark.optional(),
  body: z.string().trim().min(1).max(4000),
  /** The passage, with the text around it, as for a highlight; leave out for the whole page. */
  passage: z
    .object({
      quote: z.string().min(1).max(2000),
      prefix: z.string().max(200).default(""),
      suffix: z.string().max(200).default(""),
    })
    .optional(),
});
export type CreateComment = z.input<typeof CreateComment>;

/** Body of `POST /comments/:id/replies`: the owner's reply, which reopens the thread. */
export const CommentReply = z.object({ body: z.string().trim().min(1).max(4000) });
export type CommentReply = z.infer<typeof CommentReply>;
