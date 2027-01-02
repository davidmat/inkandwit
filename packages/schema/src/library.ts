import { z } from "zod";
import { boundedRecord } from "./bounded";
import { Block, ExtractorInfo, TimeRange } from "./content";
import { MAX_CAPTURE_ALT, MAX_CAPTURE_SOURCE, MAX_PAGE_HTML } from "./inline";
import { Entry, Source } from "./periodicals";

/** Where an item is in the ingestion pipeline. */
export const ItemStatus = z.enum(["queued", "extracting", "ready", "failed"]);
export type ItemStatus = z.infer<typeof ItemStatus>;

/**
 * How far the owner is through an item: a measure only, which never changes its shelf (decision
 * 206). "finished" means the end was reached; the owner still decides whether to mark it as read.
 */
export const Progress = z.enum(["unread", "in_progress", "finished"]);
export type Progress = z.infer<typeof Progress>;

/**
 * Under this share an item counts as not started: one glance at it leaves a few per cent. A
 * Library row draws no bar below it (decision 820) and Up next does not rank the item as started
 * (decision 821).
 */
export const STARTED_FRACTION = 0.1;

/** Where an item sits: every item is on exactly one shelf (decision 205). */
export const Shelf = z.enum(["reading", "reference", "done", "stacks"]);
export type Shelf = z.infer<typeof Shelf>;

/** Who last moved an item between shelves: the owner, the system at save, or the Librarian. */
export const ShelfMover = z.enum(["owner", "system", "librarian"]);
export type ShelfMover = z.infer<typeof ShelfMover>;

/** What kind of thing an item is (docs/product-spec.md, "The item model"). */
export const ItemType = z.enum([
  "article",
  "video",
  "audio",
  "tweet",
  "pdf",
  "epub",
  "repo",
  "tool",
]);
export type ItemType = z.infer<typeof ItemType>;

/** Where an item is in enrichment (summary, tags, Topics, embedding, queue default, triage). */
export const EnrichmentStatus = z.enum(["pending", "running", "done", "skipped", "failed"]);
export type EnrichmentStatus = z.infer<typeof EnrichmentStatus>;

/** Where the member stopped in one video or recording of the body (decision 1055). */
export const MediaPlace = z.object({
  /** The block's address. */
  src: z.string().min(1).max(8192),
  /** The second its player starts at. */
  at: z.number().nonnegative(),
  /** When it was noted, which the API writes. */
  setAt: z.number().optional(),
});
export type MediaPlace = z.infer<typeof MediaPlace>;

export const Item = z.object({
  id: z.string(),
  type: ItemType,
  url: z.string(),
  title: z.string().nullable(),
  author: z.string().nullable(),
  /** The day the item says it was published (YYYY-MM-DD), when it says one (decision 327). */
  publishedOn: z.string().nullable(),
  site: z.string().nullable(),
  language: z.string().nullable(),
  status: ItemStatus,
  /** Why processing failed, when status is "failed". */
  error: z.string().nullable(),
  /**
   * The site did not give our server the page, and may give it to the member's own browser: an app
   * that has one can open the page itself and send it (decision 1971). Only on such an item.
   */
  refused: z.boolean().optional(),
  /** The shelf the item is on, and when and by whom it was put there. */
  shelf: Shelf,
  shelfChangedAt: z.number(),
  shelfChangedBy: ShelfMover,
  /**
   * The last time the owner touched the item: saved, opened, read further, highlighted, noted,
   * added to a Collection or moved it. A Reading item untouched for 30 days ages into the Archive.
   */
  touchedAt: z.number(),
  /** An archived item the Librarian brought back to Up next; opening it returns it to Reading. */
  resurfaced: z.boolean(),
  progress: Progress,
  /** Where the owner stopped reading: an offset in the content's text model (packages/reader). */
  readingOffset: z.number().int().nonnegative().nullable(),
  /** Share of the item read, watched or listened to, from 0 to 1. */
  readingFraction: z.number().min(0).max(1),
  /** In a video or audio item: the playback position, in seconds. */
  mediaPosition: z.number().nonnegative().nullable(),
  /**
   * Where the member stopped in the long videos and recordings of the body, the newest last. An
   * answer a device kept from before there were any has none.
   */
  mediaPlaces: z.array(MediaPlace).default([]),
  /** In a PDF: the page the owner was on, from 0. */
  page: z.number().int().nonnegative().nullable(),
  /** How strongly enrichment suggests reading it soon, from 0 to 1; null until enriched. */
  triageScore: z.number().min(0).max(1).nullable(),
  /** Never used by the Publicist (decision 50). */
  notForPublication: z.boolean(),
  /** No content is sent to model providers (decision 33). */
  doNotProcess: z.boolean(),
  enrichment: EnrichmentStatus,
  createdAt: z.number(),
  updatedAt: z.number(),
  /** When it was deleted: only in the list of what waits in Deleted (#875). */
  deletedAt: z.number().optional(),
});
export type Item = z.infer<typeof Item>;

/** Body of `PATCH /items/:id`: properties the owner sets. */
export const ItemUpdate = z
  .object({
    notForPublication: z.boolean(),
    doNotProcess: z.boolean(),
  })
  .partial()
  .refine((u) => Object.keys(u).length > 0, "nothing to update");
export type ItemUpdate = z.infer<typeof ItemUpdate>;

/** Body of `POST /items`. `html` is the rendered page as the client saw it, when it has one. */
export const SaveRequest = z.object({
  url: z.url({ protocol: /^https?$/ }).max(8_000),
  html: z.string().min(1).max(MAX_PAGE_HTML).optional(),
});
export type SaveRequest = z.infer<typeof SaveRequest>;

/** File types that can be uploaded (docs/product-spec.md, "Capture"), by media type. */
export const UPLOAD_TYPES = {
  "application/pdf": "pdf",
  "application/epub+zip": "epub",
} as const satisfies Record<string, ItemType>;
export type UploadMediaType = keyof typeof UPLOAD_TYPES;
/**
 * Texts that can be uploaded too (decision 1885), by how the file's name ends: an item made of one
 * is an article, whose original is the file.
 */
export const UPLOAD_TEXT_TYPES = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
} as const;
/**
 * What a link is to Feeds: a source to subscribe to (`self`), a page that names one, or
 * neither (`source` null). `settings` subscribe to it as they are; `label` names its kind.
 */
export const LinkCheck = z.object({
  url: z.string(),
  source: z
    .object({
      kind: z.string(),
      label: z.string(),
      title: z.string().nullable(),
      settings: boundedRecord(z.string().max(2000)),
      self: z.boolean(),
    })
    .nullable(),
  /** The member's own item for this page, when it is in their library already (#881). */
  kept: z.object({ id: z.string(), title: z.string().nullable(), shelf: Shelf }).optional(),
});
export type LinkCheck = z.infer<typeof LinkCheck>;

export const LinkChecks = z.object({ links: z.array(LinkCheck) });
export type LinkChecks = z.infer<typeof LinkChecks>;

/** The largest upload the API takes (Workers accept request bodies up to 100 MB). */
export const MAX_UPLOAD_BYTES = 95 * 1024 * 1024;
/** The largest PDF: it is held in memory whole while its text is read (decision 1883). */
export const MAX_PDF_BYTES = 80 * 1024 * 1024;
/** The largest text file. */
export const MAX_TEXT_UPLOAD_BYTES = 10 * 1024 * 1024;

export const SaveResponse = z.object({
  id: z.string(),
  type: ItemType,
  status: ItemStatus,
  /** The shelf the item is on now: where the API filed a new one, or where a kept one is. */
  shelf: Shelf.optional(),
  /**
   * There when the page was in the library already and no new item was made (#779, #881), also
   * when the save has it read again (a failed one, or with the page the browser sent): `status`
   * is then `queued`.
   */
  keptBefore: z.literal(true).optional(),
});
export type SaveResponse = z.infer<typeof SaveResponse>;

/** What plays an item's media, for `GET /items/:id/media`. */
export const MediaPlayer = z.discriminatedUnion("kind", [
  /** A YouTube video, played in YouTube's embedded player. */
  z.object({ kind: z.literal("youtube"), videoId: z.string() }),
  /** An audio or video file, played from `src` (the API's copy, or the original address). */
  z.object({ kind: z.enum(["audio", "video"]), src: z.string() }),
  /** A video on Vimeo, by the address of its page, played in Vimeo's embedded player. */
  z.object({ kind: z.literal("vimeo"), src: z.string() }),
]);
export type MediaPlayer = z.infer<typeof MediaPlayer>;

/** State of a media stage: not asked for, waiting or running, finished, or failed. */
export const MediaStageStatus = z.enum(["none", "pending", "done", "failed"]);
export type MediaStageStatus = z.infer<typeof MediaStageStatus>;

/** One stretch of what the visual pass saw: on-screen text, slides, code, diagrams, demos. */
export const VisualScene = z.object({
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  text: z.string(),
});
export type VisualScene = z.infer<typeof VisualScene>;

/**
 * The transcript of one video or recording in an item's body (decision 1050), named by its
 * block's address. `none` is one nobody asked for: the reader offers it.
 */
export const BlockTranscript = z.object({
  src: z.string(),
  status: MediaStageStatus,
  error: z.string().nullable(),
});
export type BlockTranscript = z.infer<typeof BlockTranscript>;

/** Body of `POST /items/:id/media/transcript`: the address of the block it is for. */
export const RequestBlockTranscript = z.object({ src: z.string().min(1).max(8192) });
export type RequestBlockTranscript = z.infer<typeof RequestBlockTranscript>;

/**
 * Body of `GET /items/:id/media`: the player, the transcript's state and the visual pass of a
 * video or audio item, and the transcripts of what plays in any item's body.
 */
export const ItemMedia = z.object({
  itemId: z.string(),
  player: MediaPlayer.nullable(),
  transcript: z.object({
    status: MediaStageStatus,
    /**
     * Where the transcript came from: the platform's captions, a model, or the page itself (an
     * edited transcript published as the page's text, without timings; decision 470).
     */
    source: z.enum(["captions", "transcribe", "watch", "page"]).nullable(),
    /**
     * Lines may be missing: the video model's answer broke part way and what came before was kept
     * (decision 611). The reader says so and offers to make it again (#215).
     */
    partial: z.boolean(),
    error: z.string().nullable(),
    /**
     * False when nothing of the item can be heard or read for one: no captions, no file, a player
     * of another site's. Then none is tried, and none is offered (decision 1894).
     */
    possible: z.boolean().optional(),
  }),
  visual: z.object({
    status: MediaStageStatus,
    scenes: z.array(VisualScene),
    /** Scenes may be missing: the model's answer broke part way (decision 611, #519). */
    partial: z.boolean(),
    error: z.string().nullable(),
  }),
  /**
   * The videos and recordings of the body that have a transcript or can get one, in order, each
   * address once. One that is not here has none and offers none (a Vimeo video, a silent clip).
   */
  body: z.array(BlockTranscript),
});
export type ItemMedia = z.infer<typeof ItemMedia>;

/**
 * Text positions on a PDF's pages (`GET /items/:id/layout`). Each span is a run of the text model
 * (`o` its start, `l` its length) and its box on the page, as fractions of the page size.
 */
export const PdfSpan = z.object({
  o: z.number().int().nonnegative(),
  l: z.number().int().positive(),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});
export type PdfSpan = z.infer<typeof PdfSpan>;

/** A link drawn on a PDF's page to an address on the web, and its box, as shares of the page. */
export const PdfLink = z.object({
  href: z.string(),
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});
export type PdfLink = z.infer<typeof PdfLink>;

export const PdfLayout = z.object({
  pages: z.array(
    z.object({
      /** Page size in PDF points, for the aspect ratio. */
      width: z.number().positive(),
      height: z.number().positive(),
      spans: z.array(PdfSpan),
      /** Left out of a page that has none. */
      links: z.array(PdfLink).optional(),
    }),
  ),
});
export type PdfLayout = z.infer<typeof PdfLayout>;

/** Body of `GET /items?limit=N&before=CURSOR`, newest first. Pass `next` as `before` for the next page. */
export const ItemList = z.object({ items: z.array(Item), next: z.string().nullable() });
export type ItemList = z.infer<typeof ItemList>;

/** Body of `GET /items/:id/content`: the canonical content. */
export const ItemContent = z.object({
  itemId: z.string(),
  blocks: z.array(Block),
  extractor: ExtractorInfo,
  quality: z.number(),
  /** What the text lacks of its file, as a line to show above it; left out when it is whole. */
  missing: z.string().optional(),
});
export type ItemContent = z.infer<typeof ItemContent>;

/**
 * Body of `PUT /items/:id/progress`: the scroll offset in the text model, the playback position of
 * video and audio, or the page of a PDF, with the share done. Without `progress`, progress follows
 * `fraction` and never goes back. Progress never changes the item's shelf (decision 206).
 */
export const ProgressUpdate = z.object({
  offset: z.number().int().nonnegative().optional(),
  position: z.number().nonnegative().optional(),
  page: z.number().int().nonnegative().optional(),
  fraction: z.number().min(0).max(1),
  progress: Progress.optional(),
});
export type ProgressUpdate = z.infer<typeof ProgressUpdate>;

/**
 * Body of `PUT /items/:id/media/place`: where the member is in a video or a recording of the body
 * that is ten minutes or longer, by its block or by the length its player reports (`duration`). A
 * place at 0 is of one that was played to its end: it starts over. It moves neither the item's progress nor its shelf.
 */
export const PlaceUpdate = MediaPlace.omit({ setAt: true }).extend({
  duration: z.number().nonnegative().optional(),
});
export type PlaceUpdate = z.infer<typeof PlaceUpdate>;

/**
 * Body of `PUT /items/:id/shelf`: the owner moves an item. Mark as read, Archive, Keep as
 * reference and Back to Reading are all this one move; moving back undoes it.
 */
export const ShelfMove = z.object({ shelf: Shelf });
export type ShelfMove = z.infer<typeof ShelfMove>;

/** How long a page stays shared with the admin once its member reported a problem (decision 763). */
export const REPORT_DAYS = 30;

/** The most a member writes about what is wrong. */
export const REPORT_NOTE_MAX = 500;

/** Body of `POST /items/:id/report`: what is wrong with the page, in the member's words, or nothing. */
export const ReportProblem = z.object({
  note: z.string().trim().max(REPORT_NOTE_MAX).default(""),
});
export type ReportProblem = z.infer<typeof ReportProblem>;

/**
 * An item shared with the admin to have a problem looked at (Report a problem, decision 763): the
 * one thing of a library the admin can see, for thirty days or until its member stops sharing it.
 */
export const ItemReport = z.object({
  id: z.string(),
  note: z.string(),
  createdAt: z.number(),
  /** When the share ends by itself. */
  until: z.number(),
  /** When an admin first opened it; null while none has. */
  openedAt: z.number().nullable(),
});
export type ItemReport = z.infer<typeof ItemReport>;

/** What an admin can answer to a page that was shared, each with the words its member reads (#758). */
export const REPORT_ANSWERS = ["looked", "fixed", "site", "working"] as const;
export const ReportAnswer = z.enum(REPORT_ANSWERS);
export type ReportAnswer = z.infer<typeof ReportAnswer>;
export const REPORT_ANSWER_WORDS: Record<ReportAnswer, string> = {
  looked: "The admin looked at this page.",
  fixed: "The admin fixed the problem. Save the page again to read it anew.",
  site: "The problem is the site’s own, and the app cannot do anything about it.",
  working: "The admin found the problem and is working on it.",
};
/** How many days a member can read an answer where they reported the page. */
export const REPORT_ANSWER_DAYS = 30;
/** The most an admin writes with an answer. */
export const REPORT_ANSWER_MAX = 500;

/** The admin's answer to the item's last share, which the answer ended. */
export const ItemReportAnswer = z.object({
  answer: ReportAnswer,
  /** The admin's own words with it; null when there are none. */
  words: z.string().nullable(),
  answeredAt: z.number(),
});
export type ItemReportAnswer = z.infer<typeof ItemReportAnswer>;

/**
 * Answer of the report routes: the item's share while it is open, or null; and then the admin's
 * answer to the last one, for as long as it is kept.
 */
export const ItemReportState = z.object({
  report: ItemReport.nullable(),
  answered: ItemReportAnswer.nullable().default(null),
});
export type ItemReportState = z.infer<typeof ItemReportState>;

/** Which way round a list of items is: by when each was saved. */
export const ItemOrder = z.enum(["newest", "oldest"]);
export type ItemOrder = z.infer<typeof ItemOrder>;

/**
 * Query of `GET /items`: a shelf, Deleted, or every shelf (All) without either; `type` narrows
 * any of them to one kind of item, `collection` to the items in one Collection. `order` is newest
 * save first unless it says otherwise, and a cursor goes on in the order it was given in. Deleted
 * has an order of its own, newest deletion first.
 */
export const ItemQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).optional(),
  before: z.string().optional(),
  shelf: Shelf.optional(),
  type: ItemType.optional(),
  collection: z.string().optional(),
  order: ItemOrder.optional(),
  view: z.literal("deleted").optional(),
});
export type ItemQuery = z.infer<typeof ItemQuery>;

/**
 * Body of `POST /deleted/empty`: what was deleted up to this time goes for good. It is the time
 * of the newest item the member was shown, so nothing deleted since they looked goes with it.
 */
export const EmptyDeleted = z.object({ upTo: z.number().int().nonnegative() });
export type EmptyDeleted = z.infer<typeof EmptyDeleted>;

/** One request deletes as many as it has time for, and says how many are left to ask for. */
export const EmptiedDeleted = z.object({ left: z.number().int().nonnegative() });
export type EmptiedDeleted = z.infer<typeof EmptiedDeleted>;

/**
 * Body of `GET /shelves`: how many items each Library view holds. All includes Read. `deleted` is
 * how many wait in Deleted: they are in no view, and a library is new only while this is 0 too.
 * An answer a device kept from before the field existed reads as 0, so the Library still opens
 * from it offline.
 */
export const ShelfCounts = z.object({
  reading: z.number().int().nonnegative(),
  reference: z.number().int().nonnegative(),
  stacks: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  all: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative().default(0),
});
export type ShelfCounts = z.infer<typeof ShelfCounts>;

/** One place in Up next: the item and a one-line reason (decision 208). */
export const UpNextEntry = z.object({
  rank: z.number().int().positive(),
  reason: z.string(),
  item: Item,
});
export type UpNextEntry = z.infer<typeof UpNextEntry>;

/** Body of `GET /up-next`: the five highest-ranked Reading items, ranked when asked. */
export const UpNext = z.object({ entries: z.array(UpNextEntry) });
export type UpNext = z.infer<typeof UpNext>;

/** A span of the content's text model, end exclusive. */
export const Position = z
  .object({ start: z.number().int().nonnegative(), end: z.number().int().positive() })
  .refine((p) => p.end > p.start, "end must be after start");
export type Position = z.infer<typeof Position>;

/**
 * A rectangle on a PDF page: page index from 0, and position and size as fractions of the page's
 * width and height, measured from its top left corner.
 */
export const PageRect = z.object({
  page: z.number().int().nonnegative(),
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
});
export type PageRect = z.infer<typeof PageRect>;

/**
 * What a highlight is (decision 217): a text passage, or a capture of media, namely an image in the
 * content or on a live page, a region of a PDF page, or a moment in a video.
 */
export const HighlightKind = z.enum(["text", "image", "pdf_region", "video_moment"]);
export type HighlightKind = z.infer<typeof HighlightKind>;

/** Where a capture's generated description is: waiting, written, not allowed, or failed. */
export const DescriptionStatus = z.enum(["pending", "done", "skipped", "failed"]);
export type DescriptionStatus = z.infer<typeof DescriptionStatus>;

/**
 * What a capture adds to a highlight. Its media (the image, the region drawn from the page, the
 * frame) is stored in R2 and served by `GET /highlights/:id/media`.
 */
export const Capture = z.object({
  /**
   * What it was captured from: the image's address on the page (or in the book), or for a moment
   * of a video in the body that block's address. Null for a moment of the item's own video.
   */
  source: z.string().nullable(),
  /** The media type of the stored image; null while a video frame is still being made. */
  mediaType: z.string().nullable(),
  /** For a video moment: the second it was captured at. */
  at: z.number().nonnegative().nullable(),
  /** A model's description of what the capture shows, so it can be searched (decision 217). */
  description: z.string().nullable(),
  descriptionStatus: DescriptionStatus,
});
export type Capture = z.infer<typeof Capture>;

/**
 * A marked passage or a capture. `quote` is the exact text from the canonical content (code keeps
 * its line breaks and indentation); `prefix` and `suffix` are the text around it. `position` is
 * null when regenerated content no longer contains the passage: the highlight is kept and listed.
 * For a capture, `quote` is the text that goes with it (an image's caption or alternative text,
 * the text inside a PDF region, the transcript around a video moment) and may be empty.
 */
export const Highlight = z.object({
  id: z.string(),
  itemId: z.string(),
  kind: HighlightKind,
  quote: z.string(),
  prefix: z.string(),
  suffix: z.string(),
  position: Position.nullable(),
  /**
   * In a video or audio transcript: the part of the media the passage is spoken in. For a video
   * moment: the stretch of transcript kept with it.
   */
  time: TimeRange.nullable(),
  /** In a PDF: where the passage is drawn on the original pages, or the captured region. */
  rects: z.array(PageRect).nullable(),
  /** For a capture: its media and description; null for a text highlight. */
  capture: Capture.nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Highlight = z.infer<typeof Highlight>;

/** Body of `POST /items/:id/highlights`. Without a position, the server finds the quote. */
export const CreateHighlight = z.object({
  quote: z.string().min(1).max(100_000),
  prefix: z.string().max(1000).default(""),
  suffix: z.string().max(1000).default(""),
  position: Position.optional(),
  note: z.string().trim().min(1).max(50_000).optional(),
});
export type CreateHighlight = z.input<typeof CreateHighlight>;

/** The largest captured image the API takes, in bytes (before base64). */
export const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;
/** Image types a capture may be stored as. */
export const CAPTURE_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/svg+xml",
] as const;

/** A captured image sent by the client: base64 bytes and their media type. */
export const CaptureImage = z.object({
  mediaType: z.enum(CAPTURE_MEDIA_TYPES),
  /** Base64 of the image, without a `data:` prefix. */
  data: z
    .string()
    .min(1)
    .max(Math.ceil((MAX_CAPTURE_BYTES * 4) / 3) + 4),
});
export type CaptureImage = z.infer<typeof CaptureImage>;

const captureNote = z.string().trim().min(1).max(50_000).optional();

/**
 * Body of `POST /items/:id/captures` (decision 217). An image is captured by its address in the
 * content or on the live page; the client sends its bytes when it has them, otherwise the server
 * fetches it. A PDF region is a rectangle on one page, drawn by the client. A video moment is a
 * second in the item's video, or in the video of its body that `src` names (the block's address,
 * decision 1054). The client sends the frame when it can draw it; a video in the body has none.
 */
export const CreateCapture = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("image"),
    source: z.string().min(1).max(MAX_CAPTURE_SOURCE),
    alt: z.string().max(MAX_CAPTURE_ALT).default(""),
    image: CaptureImage.optional(),
    note: captureNote,
  }),
  z.object({
    kind: z.literal("pdf_region"),
    rect: PageRect.refine((r) => r.w > 0 && r.h > 0, "the region is empty"),
    image: CaptureImage,
    note: captureNote,
  }),
  z.object({
    kind: z.literal("video_moment"),
    at: z.number().nonnegative(),
    src: z.string().min(1).max(8192).optional(),
    image: CaptureImage.optional(),
    note: captureNote,
  }),
]);
export type CreateCapture = z.input<typeof CreateCapture>;

/** Response of `POST /items/:id/highlights`. */
export const HighlightCreated = z.object({
  highlight: Highlight,
  note: z.lazy(() => Note).nullable(),
});
export type HighlightCreated = z.infer<typeof HighlightCreated>;

/** What a note is attached to (decision 23). */
export const NoteTarget = z.enum(["item", "highlight", "page"]);
export type NoteTarget = z.infer<typeof NoteTarget>;

/**
 * The owner's writing on a highlight (at most one each), an item or an Encyclopedia page. Notes on
 * a page are the owner's own section of it and never reach a model (decision 213).
 */
export const Note = z.object({
  id: z.string(),
  /** The item the note is on or under; null for a note on a page. */
  itemId: z.string().nullable(),
  targetType: NoteTarget,
  targetId: z.string(),
  body: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Note = z.infer<typeof Note>;

/** Body of `POST /notes`. */
export const CreateNote = z.object({
  targetType: NoteTarget,
  targetId: z.string().min(1),
  body: z.string().trim().min(1).max(50_000),
});
export type CreateNote = z.infer<typeof CreateNote>;

/** Body of `PATCH /notes/:id`. */
export const UpdateNote = z.object({ body: z.string().trim().min(1).max(50_000) });
export type UpdateNote = z.infer<typeof UpdateNote>;

/** Body of `GET /items/:id/highlights`: every highlight of an item and every note on it or them. */
export const ItemHighlights = z.object({ highlights: z.array(Highlight), notes: z.array(Note) });
export type ItemHighlights = z.infer<typeof ItemHighlights>;

/** A manual grouping of items, many-to-many (docs/product-spec.md, "Collection"). */
export const Collection = z.object({
  id: z.string(),
  name: z.string(),
  notForPublication: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Collection = z.infer<typeof Collection>;

/** A Collection in the list: with how many items it holds, those in Deleted not counted. */
export const ListedCollection = Collection.extend({ itemCount: z.number().int().min(0) });
export type ListedCollection = z.infer<typeof ListedCollection>;

/**
 * Body of `GET /collections`: most recently used first, so clients can offer them as chips. With
 * `?for=<item>`, `suggested` names up to three that fit the item, best first (decision 200).
 */
export const CollectionList = z.object({
  collections: z.array(ListedCollection),
  suggested: z.array(z.string()).default([]),
});
export type CollectionList = z.infer<typeof CollectionList>;

/** Body of `POST /collections`. */
export const CreateCollection = z.object({ name: z.string().trim().min(1).max(100) });
export type CreateCollection = z.infer<typeof CreateCollection>;

/** Body of `PATCH /collections/:id`. */
export const CollectionUpdate = z
  .object({ name: z.string().trim().min(1).max(100), notForPublication: z.boolean() })
  .partial()
  .refine((u) => Object.keys(u).length > 0, "nothing to update");
export type CollectionUpdate = z.infer<typeof CollectionUpdate>;

/** Body of `GET /collections/:id`: the Collection and its items, most recently added first. */
export const CollectionDetail = z.object({ collection: Collection, items: z.array(Item) });
export type CollectionDetail = z.infer<typeof CollectionDetail>;

/** Body of `POST /collections/:id/items`. */
export const AddToCollection = z.object({ itemId: z.string().min(1) });
export type AddToCollection = z.infer<typeof AddToCollection>;

/** Body of `PUT /items/:id/collections`: the complete set of Collections the item is in. */
export const ItemCollections = z.object({ collectionIds: z.array(z.string()).max(100) });
export type ItemCollections = z.infer<typeof ItemCollections>;

/** Entities whose mutations are recorded in the change log. */
export const SyncedEntity = z.enum([
  "item",
  "snapshot",
  "content",
  "highlight",
  "note",
  "collection",
  "collection_item",
  "rendition",
  "tag",
  "item_tag",
  "topic",
  "item_topic",
  "link",
  "relation_type",
  /** Retired with milestone 12: older change rows name it; pages replaced concept pages. */
  "concept_page",
  "page",
  "page_kind",
  "page_link",
  "page_comment",
  "source",
  "entry",
  "activity",
  "bulletin_entry",
  "card",
  "acquisition",
  "membership",
  "interest",
  "pitch",
  "draft",
  "memory",
]);
export type SyncedEntity = z.infer<typeof SyncedEntity>;

/**
 * One row of the change log. `fields` holds the new value of every field the mutation set
 * (field-level, so clients can resolve conflicts by last write per field).
 */
export const Change = z.object({
  cursor: z.number().int().positive(),
  entity: SyncedEntity,
  id: z.string(),
  op: z.enum(["upsert", "delete"]),
  fields: z.record(z.string(), z.unknown()),
  at: z.number(),
});
export type Change = z.infer<typeof Change>;

/** Body of `GET /changes?cursor=N`. Pull again with `cursor` until `more` is false. */
export const ChangePage = z.object({
  changes: z.array(Change),
  cursor: z.number().int().nonnegative(),
  more: z.boolean(),
});
export type ChangePage = z.infer<typeof ChangePage>;

/** Something that is in the library no more: deleted, or waiting in Deleted. */
export const SyncGone = z.object({
  entity: z.enum(["item", "highlight", "note", "collection", "collection_item", "source", "entry"]),
  id: z.string(),
});
export type SyncGone = z.infer<typeof SyncGone>;

/** When an item's text was last written: a copy read before then is an older one. */
export const SyncText = z.object({ itemId: z.string(), updatedAt: z.number() });
export type SyncText = z.infer<typeof SyncText>;

/** That an item is in a Collection; an item in Deleted still is, and is shown in none. */
export const CollectionItem = z.object({
  id: z.string(),
  collectionId: z.string(),
  itemId: z.string(),
  createdAt: z.number(),
});
export type CollectionItem = z.infer<typeof CollectionItem>;

/** A subscription as a phone keeps it: it counts what is unread itself, from the entries it holds. */
export const SyncSource = Source.omit({ unreadCount: true });
export type SyncSource = z.infer<typeof SyncSource>;

/**
 * Body of `GET /sync?cursor=…` (decision 1105): things as they are now, never the changes that led
 * there. Without a cursor it begins with the whole library: `first` is on the first page of that
 * and `last` on its last, so a client that held a library drops what neither named. Ask again with
 * `cursor`, which only the API reads, until `more` is false.
 */
export const SyncPage = z.object({
  items: z.array(Item),
  texts: z.array(SyncText),
  highlights: z.array(Highlight),
  notes: z.array(Note),
  collections: z.array(Collection).default([]),
  collectionItems: z.array(CollectionItem).default([]),
  sources: z.array(SyncSource),
  /** Those still in Feeds; one leaves it at its `expiresAt`, which nothing says again. */
  entries: z.array(Entry),
  gone: z.array(SyncGone),
  first: z.boolean(),
  last: z.boolean(),
  cursor: z.string(),
  more: z.boolean(),
});
export type SyncPage = z.infer<typeof SyncPage>;

/**
 * The header with how long a change waited to be sent, in milliseconds, on a move, a place in a
 * text, an edited note, an entry marked read or unread, an item's two flags, a Collection's name and
 * flag, and an item put into a Collection or taken out: the last one made wins, not the last to
 * arrive (decisions 1106, 1430 and 1581).
 */
export const CHANGE_AGE = "Change-Age";

export const Me = z.object({
  id: z.string(),
  name: z.string(),
  /** Whether the account is an admin's: the web app then links to the admin portal. */
  admin: z.boolean().default(false),
});
export type Me = z.infer<typeof Me>;

/**
 * Where a member finds the two ways into their library that are not the web app (decision 848):
 * the Chrome extension, and the connector an assistant is given. It is the same for every member
 * of an environment and says nothing of an account.
 */
export const Setup = z.object({
  /** The extension's page in the Chrome Web Store; null where the environment has no item there. */
  extensionStore: z.string().url().nullable(),
  /** The address a connector is added with in an assistant. */
  connector: z.string().url(),
});
export type Setup = z.infer<typeof Setup>;

/**
 * One archive of a member's library to download (decision 965): everything kept about them, some
 * of their items, or some of their files.
 */
export const ExportPart = z.object({
  /** What to ask `GET /membership/export/archive` for. */
  id: z.string(),
  kind: z.enum(["data", "items", "files"]),
  /** How many items or files are in it; 0 for `data`. */
  count: z.number().int(),
  /** The files' size together; null where it is not known before it is written. */
  bytes: z.number().int().nullable(),
});
export type ExportPart = z.infer<typeof ExportPart>;
export const ExportPlan = z.object({ parts: z.array(ExportPart) });
export type ExportPlan = z.infer<typeof ExportPlan>;
export const ExportQuery = z.object({ part: z.string().min(1).max(1000) });
export type ExportQuery = z.infer<typeof ExportQuery>;

/** Why an archive was not downloaded, as the address says it that the browser is sent back to. */
export const DOWNLOAD_REFUSALS = ["busy", "gone"] as const;
export type DownloadRefusal = (typeof DOWNLOAD_REFUSALS)[number];

/**
 * What a member may ask about the data kept about them (decision 966), for what the app does not
 * let them do by themselves.
 */
export const DATA_REQUEST_KINDS = [
  "access",
  "correction",
  "erasure",
  "restriction",
  "objection",
] as const;
export const DataRequestKind = z.enum(DATA_REQUEST_KINDS);
export type DataRequestKind = z.infer<typeof DataRequestKind>;
/** Requests of one member that may wait at once. */
export const DATA_REQUESTS_OPEN_MAX = 5;
export const DATA_WORDS_MAX = 4000;

export const AskDataRequest = z.object({
  kind: DataRequestKind,
  /** What it is about; may be empty only when asking what is kept. */
  words: z.string().trim().max(DATA_WORDS_MAX).default(""),
});
export type AskDataRequest = z.infer<typeof AskDataRequest>;

export const DataRequest = z.object({
  id: z.string(),
  kind: DataRequestKind,
  words: z.string(),
  createdAt: z.number().int(),
  /** The day it is answered by at the latest: a month after it was asked. */
  dueAt: z.number().int(),
  /** The admin's words; null while it waits. */
  answer: z.string().nullable(),
  answeredAt: z.number().int().nullable(),
});
export type DataRequest = z.infer<typeof DataRequest>;
export const DataRequestList = z.object({ requests: z.array(DataRequest) });
export type DataRequestList = z.infer<typeof DataRequestList>;

/** The one-time code the extension's sign-in hand-off gave it (decision 507). */
export const ExtensionSignInCode = z.object({ code: z.string().min(20).max(200) });
export type ExtensionSignInCode = z.infer<typeof ExtensionSignInCode>;

/** The extension's own session: a bearer token, shown once (decision 507). */
export const ExtensionSession = z.object({ token: z.string(), expiresAt: z.number().int() });
export type ExtensionSession = z.infer<typeof ExtensionSession>;

/**
 * The one-time code the iPhone app's sign-in hand-off gave it, with the secret whose SHA-256 the
 * app opened the hand-off with (decision 1102).
 */
export const AppSignInCode = z.object({
  code: z.string().min(20).max(200),
  verifier: z.string().min(43).max(128),
});
export type AppSignInCode = z.infer<typeof AppSignInCode>;

/** The iPhone app's own session: a bearer token, shown once (decision 1102). */
export const AppSession = z.object({ token: z.string(), expiresAt: z.number().int() });
export type AppSession = z.infer<typeof AppSession>;

/**
 * A Chrome extension or an iPhone app connected to the account (#240, decision 1102): its own
 * session, never its token.
 */
export const ExtensionConnection = z.object({
  /** Names the connection to disconnect it; it is not the session's token, nor enough to make one. */
  id: z.string(),
  client: z.enum(["extension", "app"]).default("extension"),
  connectedAt: z.number().int(),
  /** When its session ends by itself, and it asks to be connected again. */
  expiresAt: z.number().int(),
});
export type ExtensionConnection = z.infer<typeof ExtensionConnection>;

/** Body of `GET /membership/extensions`: the connected extensions and iPhone apps, newest first. */
export const ExtensionConnections = z.object({ connections: z.array(ExtensionConnection) });
export type ExtensionConnections = z.infer<typeof ExtensionConnections>;

/** An assistant connected to the account through the connector (decision 1493). */
export const ConnectedAssistant = z.object({
  id: z.string(),
  /** As the assistant registered itself: nobody checked it. */
  name: z.string(),
  connectedAt: z.number().int(),
  /** When it last called, to the hour; null when it has not since it was connected. */
  lastUsedAt: z.number().int().nullable(),
});
export type ConnectedAssistant = z.infer<typeof ConnectedAssistant>;

/** Body of `GET /membership/assistants`: the connected assistants, newest first. */
export const AssistantConnections = z.object({ connections: z.array(ConnectedAssistant) });
export type AssistantConnections = z.infer<typeof AssistantConnections>;

/** How long a message from the admin to every member is shown to one who did not put it away. */
export const ANNOUNCEMENT_DAYS = 90;
export const ANNOUNCEMENT_TITLE_MAX = 80;
export const ANNOUNCEMENT_WORDS_MAX = 1000;
/** A message from the admin to every member, shown in the app (#760). Plain text. */
export const Announcement = z.object({
  id: z.string(),
  title: z.string(),
  words: z.string(),
  createdAt: z.number(),
});
export type Announcement = z.infer<typeof Announcement>;
/** The message the member has not put away yet, the oldest first; null when there is none. */
export const AnnouncementState = z.object({ announcement: Announcement.nullable() });
export type AnnouncementState = z.infer<typeof AnnouncementState>;
/** Body of `PUT /announcement/seen`: the message that is put away. */
export const AnnouncementSeen = z.object({ id: z.string().min(1).max(100) });
export type AnnouncementSeen = z.infer<typeof AnnouncementSeen>;
