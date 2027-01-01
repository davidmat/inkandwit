/**
 * Feeds (docs/product-spec.md, "Feeds"): subscriptions to Sources, whose Entries are
 * not items until saved. A Source belongs to a connector (packages/sources); everything here is
 * the same for every connector kind.
 */
import { z } from "zod";
import { boundedRecord } from "./bounded";
import { Block } from "./content";

/** One field of a connector's subscription form, rendered by clients without knowing the connector. */
export const SourceField = z.object({
  name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/),
  label: z.string(),
  type: z.enum(["url", "text"]),
  required: z.boolean(),
  placeholder: z.string().optional(),
  help: z.string().optional(),
});
export type SourceField = z.infer<typeof SourceField>;

/** A kind of Source the library can subscribe to. */
export const ConnectorInfo = z.object({
  kind: z.string(),
  label: z.string(),
  description: z.string(),
  fields: z.array(SourceField),
  /** Settings that belong to the account, not one subscription; shown in Membership. */
  accountFields: z.array(SourceField).optional(),
  /**
   * The list format the connector imports and exports (OPML for feeds), when it has one: its
   * name for the buttons and the file types a file picker accepts.
   */
  listFormat: z.object({ name: z.string(), accept: z.string() }).optional(),
  /**
   * What the connector can find at an address before subscribing, in the plural ("feeds"), when it
   * can: the form then asks `POST /sources/discover` and offers a choice (decision 1010).
   */
  finds: z.string().optional(),
  /**
   * What can be made of a page where nothing was found, in the singular ("feed"), when it can:
   * the form then offers `POST /sources/make` (decision 1012).
   */
  makes: z.string().optional(),
});
export type ConnectorInfo = z.infer<typeof ConnectorInfo>;

/** Body of `GET /connectors`. */
export const ConnectorList = z.object({ connectors: z.array(ConnectorInfo) });
export type ConnectorList = z.infer<typeof ConnectorList>;

/** Body of `POST /sources`: the connector and its subscription form's values. */
export const Subscribe = z.object({
  kind: z.string().min(1).max(40),
  settings: boundedRecord(z.string().max(2000)),
});
export type Subscribe = z.infer<typeof Subscribe>;

/**
 * Sources an address leads to (decision 1010), best first, each read a moment ago. `settings`
 * subscribe to it as they are; `self` is the address given being the source itself; `sourceId` is
 * the subscription, when there is one already.
 */
export const DiscoveredSource = z.object({
  settings: boundedRecord(z.string().max(2000)),
  title: z.string().nullable(),
  /** What sort of source it is (a feed's format). */
  detail: z.string().nullable(),
  /** Its newest entries, newest first. */
  latest: z.array(z.object({ title: z.string(), publishedAt: z.number().nullable() })),
  self: z.boolean(),
  sourceId: z.string().nullable(),
});
export type DiscoveredSource = z.infer<typeof DiscoveredSource>;

/**
 * Body of `POST /sources/discover`; `problem` says why the address itself could not be read. Also
 * of `POST /sources/make`: the one source that was made of the page, or why none could be.
 */
export const SourceDiscovery = z.object({
  sources: z.array(DiscoveredSource),
  problem: z.string().nullable(),
});
export type SourceDiscovery = z.infer<typeof SourceDiscovery>;

/** Most links one look in the Add dialog checks: a pasted list beyond it is saved as links. */
export const MAX_LINK_CHECKS = 20;

/** Links pasted into Add, to ask what each one is before anything is saved (decision 851). */
export const LinkCheckRequest = z.object({
  urls: z
    .array(z.url({ protocol: /^https?$/ }).max(8_000))
    .min(1)
    .max(MAX_LINK_CHECKS),
});
export type LinkCheckRequest = z.infer<typeof LinkCheckRequest>;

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
});
export type LinkCheck = z.infer<typeof LinkCheck>;

export const LinkChecks = z.object({ links: z.array(LinkCheck) });
export type LinkChecks = z.infer<typeof LinkChecks>;

/**
 * Whether checks work: `pending` until the first check, `failing` after a failed one (the
 * Source is checked again later, less often).
 */
export const SourceStatus = z.enum(["pending", "ok", "failing"]);
export type SourceStatus = z.infer<typeof SourceStatus>;

/** Which version of an Entry opens first (decision 432): the rule decides, or always one. */
export const SourceContent = z.enum(["auto", "feed", "page"]);
export type SourceContent = z.infer<typeof SourceContent>;

export const Source = z.object({
  id: z.string(),
  kind: z.string(),
  address: z.string(),
  /** The owner's name for the Source, else the Source's own title. */
  title: z.string().nullable(),
  /** The Source's own title, as its last check gave it. */
  feedTitle: z.string().nullable(),
  /** The owner's folder for the Source, if any. */
  folder: z.string().nullable(),
  content: SourceContent,
  /** The Source's icon: the one it names, else the site's favicon. */
  iconUrl: z.string().nullable(),
  /** The site the Source belongs to, when it names one. */
  siteUrl: z.string().nullable(),
  settings: z.record(z.string(), z.string()),
  status: SourceStatus,
  /** Why the last check failed. */
  error: z.string().nullable(),
  lastCheckedAt: z.number().nullable(),
  nextCheckAt: z.number(),
  /** Entries the owner has not read, of those still in Feeds. */
  unreadCount: z.number().int().nonnegative(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Source = z.infer<typeof Source>;

/** Body of `GET /sources`. */
export const SourceList = z.object({ sources: z.array(Source) });
export type SourceList = z.infer<typeof SourceList>;

/**
 * Where an Entry is (docs/data-model.md, "Feeds"): `read` means read by the Librarian.
 * Unread and read Entries expire 30 days after they arrive unless saved or promoted.
 */
export const EntryState = z.enum(["unread", "read", "promoted", "saved", "expired"]);
export type EntryState = z.infer<typeof EntryState>;

/** Whether an Entry's feed carries the whole piece, an opening, or nothing to read (decision 440). */
export const ContentKind = z.enum(["full", "excerpt", "none"]);
export type ContentKind = z.infer<typeof ContentKind>;

export const Entry = z.object({
  id: z.string(),
  sourceId: z.string(),
  /** The Source's title as the owner sees it. */
  sourceTitle: z.string().nullable(),
  url: z.string(),
  title: z.string().nullable(),
  author: z.string().nullable(),
  publishedAt: z.number().nullable(),
  /** A short plain-text summary. */
  summary: z.string().nullable(),
  state: EntryState,
  /** The item made when the Entry was saved. */
  itemId: z.string().nullable(),
  /** When the owner read it; null while unread (decision 434). */
  readAt: z.number().nullable(),
  contentKind: ContentKind,
  /** The lead image's address. */
  image: z.string().nullable(),
  expiresAt: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /**
   * Its place in the list, newest first and then by `id`: the day it was published, or its arrival
   * where that is not known (decision 1680). Missing only in answers kept from before it was sent.
   */
  sortAt: z.number().optional(),
});
export type Entry = z.infer<typeof Entry>;

/** Body of `GET /entries`: newest first; `next` is the cursor of the following page. */
export const EntryList = z.object({
  entries: z.array(Entry),
  next: z.string().nullable(),
  /**
   * The server's time of this answer (the API always sends it). Mark all as read sends the first
   * page's `asOf` as `before`, so the cutoff and entries' `createdAt` come from the same clock.
   */
  asOf: z.number().int().optional(),
});
export type EntryList = z.infer<typeof EntryList>;

/**
 * The owner's views of Feeds: `unread` (not read yet), `all` (everything still there) and
 * `saved` (saved as items).
 */
export const EntryView = z.enum(["unread", "all", "saved"]);
export type EntryView = z.infer<typeof EntryView>;

/** Query of `GET /entries`. Without `state`, every Entry that has not expired. */
export const EntryQuery = z.object({
  source: z.string().optional(),
  /** Only the Sources in this folder. */
  folder: z.string().min(1).max(100).optional(),
  /** Only the Entries whose title or Source holds each of these words (decision 1688). */
  q: z.string().max(200).optional(),
  view: EntryView.default("all"),
  state: EntryState.optional(),
  before: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type EntryQuery = z.infer<typeof EntryQuery>;

/** Body of `POST /entries/:id/save`: the Entry and the item it became. */
export const EntrySaved = z.object({ entry: Entry, itemId: z.string() });
export type EntrySaved = z.infer<typeof EntrySaved>;

/** A file an Entry attaches: podcast audio, a video, an image. */
export const Enclosure = z.object({
  url: z.string(),
  type: z.string().nullable(),
  length: z.number().nullable(),
});
export type Enclosure = z.infer<typeof Enclosure>;

/** Which version of an Entry to read: what the feed sent, or its page extracted. */
export const ContentOrigin = z.enum(["feed", "page"]);
export type ContentOrigin = z.infer<typeof ContentOrigin>;

/** Query of `GET /entries/:id/content`: `auto` lets the Source's content setting decide. */
export const EntryContentQuery = z.object({
  origin: z.enum(["auto", "feed", "page"]).default("auto"),
});
export type EntryContentQuery = z.infer<typeof EntryContentQuery>;

/**
 * Body of `GET /entries/:id/content` (decision 431): the Entry's content as canonical blocks,
 * never the feed's HTML. When the page was asked for and could not be read, the feed's version
 * is served with the reason.
 */
export const EntryContent = z.object({
  entryId: z.string(),
  origin: ContentOrigin,
  blocks: z.array(Block),
  words: z.number().int().nonnegative(),
  /** Whether the other version can be shown: it exists, or the page can be fetched. */
  feed: z.boolean(),
  page: z.enum(["ready", "possible", "failed"]),
  /** Why the page could not be read, when it was asked for and failed. */
  pageError: z.string().nullable(),
  enclosures: z.array(Enclosure),
});
export type EntryContent = z.infer<typeof EntryContent>;

/** Body of `POST /entries/:id/read`. */
export const MarkRead = z.object({ read: z.boolean() });
export type MarkRead = z.infer<typeof MarkRead>;

/**
 * Body of `POST /entries/read`: marks as read every unread Entry of a Source, a folder or all of
 * them that arrived at or before `before` (the newest arrival the client had loaded).
 */
export const MarkAllRead = z.object({
  source: z.string().optional(),
  folder: z.string().min(1).max(100).optional(),
  before: z.number().int().nonnegative(),
});
export type MarkAllRead = z.infer<typeof MarkAllRead>;

/** The most entries one request marks by name. */
export const MAX_ENTRIES_READ = 500;

/**
 * The other body of `POST /entries/read`: marks these entries read or unread, as one change. The
 * iPhone app sends the entries on one side of another in its list, and the same ones to undo it.
 */
export const MarkTheseRead = z.object({
  ids: z.array(z.string().min(1).max(100)).min(1).max(MAX_ENTRIES_READ),
  read: z.boolean(),
});
export type MarkTheseRead = z.infer<typeof MarkTheseRead>;

export const EntriesRead = z.union([MarkTheseRead, MarkAllRead]);
export type EntriesRead = z.infer<typeof EntriesRead>;

/** Answer of `POST /entries/read`. */
export const MarkedRead = z.object({
  marked: z.number().int().nonnegative(),
  /**
   * Which ones a whole list's marking took, so that it can be undone; left out past
   * `MAX_ENTRIES_READ` of them (decision 1687).
   */
  ids: z.array(z.string()).optional(),
});
export type MarkedRead = z.infer<typeof MarkedRead>;

/** Body of `PATCH /sources/:id`: a null or empty title or folder clears it. */
export const SourceUpdate = z
  .object({
    title: z.string().max(200).nullable(),
    folder: z.string().max(100).nullable(),
    content: SourceContent,
  })
  .partial();
export type SourceUpdate = z.infer<typeof SourceUpdate>;

/**
 * Body of `POST /sources/folder`: every Source of a folder gets the folder's new name, or leaves it
 * where the name is null or empty (decision 1689). A folder is only the name its Sources carry.
 */
export const FolderUpdate = z.object({
  folder: z.string().min(1).max(100),
  name: z.string().max(100).nullable(),
});
export type FolderUpdate = z.infer<typeof FolderUpdate>;

/** Answer of `POST /sources/folder`: how many Sources were in it. */
export const FolderUpdated = z.object({ sources: z.number().int().nonnegative() });
export type FolderUpdated = z.infer<typeof FolderUpdated>;

/**
 * Body of `POST /sources/check`: one Source, the Sources of a folder, or all of them (decision
 * 1681).
 */
export const CheckSources = z.object({
  source: z.string().min(1).max(100).optional(),
  folder: z.string().min(1).max(100).optional(),
});
export type CheckSources = z.infer<typeof CheckSources>;

/**
 * Answer of `POST /sources/check`: the Sources whose check was asked for. One checked a few
 * minutes ago is left out, unless it was asked for by name.
 */
export const SourcesChecked = z.object({ sources: z.array(z.string()) });
export type SourcesChecked = z.infer<typeof SourcesChecked>;

/** Query of `POST /sources/import` and `GET /sources/export`: the connector whose list it is. */
export const SourceListQuery = z.object({ kind: z.string().min(1).max(40) });
export type SourceListQuery = z.infer<typeof SourceListQuery>;

/** One line of an import's report. */
export const ImportedSource = z.object({
  /** The address the list named. */
  address: z.string(),
  title: z.string().nullable(),
  outcome: z.enum(["added", "subscribed", "refused"]),
  /** Why it was refused. */
  reason: z.string().nullable(),
  sourceId: z.string().nullable(),
});
export type ImportedSource = z.infer<typeof ImportedSource>;

/** Answer of `POST /sources/import`. */
export const SourceImport = z.object({ sources: z.array(ImportedSource) });
export type SourceImport = z.infer<typeof SourceImport>;
