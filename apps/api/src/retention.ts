/**
 * How long everything is kept, and the step that enforces it (milestone 20, criteria 1 to 5;
 * decisions 961 to 964; docs/retention.md).
 *
 * `KEPT` has a line for every table of the database and `STORES` one for every place outside it.
 * A test fails while a table is missing from the list, and while docs/retention.md does not hold
 * the two lists as `retentionPage()` writes them, so the page members are pointed to is the code.
 *
 * The cron step `retention` deletes what no other step does:
 *
 * - what is over by its age: leftovers of signing in, kept answers, behaviour events, the ledger,
 *   and the history of a library (activity, closed cards, earlier versions of a page);
 * - what a member deleted, or the Librarian took away, thirty days ago: the rows until then only
 *   carry a mark, so that Undo and Restore can bring them back. What went to Deleted together
 *   with an item waits for the item, which stays there until its member decides;
 * - kept X posts that no library holds any more.
 *
 * With a thing go its words in the change log, the activity log's lines about it, its search
 * entry, its vector and its file. The step works within a number of calls and goes on in the next
 * run; it deletes what it finds, so running it twice does nothing the second time.
 */
import { ANNOUNCEMENT_DAYS, type SyncedEntity } from "@library/schema";
import { xPost } from "@library/schema/urls";
import { CONNECTION_KEPT_DAYS } from "./assistant-connections";
import { erased, wordsAbout } from "./forget";
import { unindexSql } from "./search-entries";
import { addStored } from "./storage";
import { registerOf } from "./store/database";
import { PLACE } from "./store/places";
import { libraryOf } from "./store/remote";
import { errorText, now } from "./util";
import { deleteVectors, type VectorKind } from "./vectors";

const DAY_MS = 86_400_000;

/** Days a thing deleted in the app can still be brought back. */
export const DELETED_DAYS = 30;
/** Days the history of a library is kept: activity, closed cards, earlier versions of a page. */
export const HISTORY_DAYS = 365;
/** Days a behaviour event is kept: as far back as the interest profile looks (`membership.ts`). */
export const EVENT_DAYS = 180;
/** Days the ledger is kept: a full year, and the month it is compared with. */
export const LEDGER_DAYS = 400;
/** Days an X post is kept at least, so that saving it again soon costs no second read. */
export const X_UNHELD_DAYS = 30;
/** Days between two looks at whether a kept X post is still held. */
const X_LOOK_DAYS = 7;

/** How long a kind of data is kept, in the words docs/retention.md uses. */
const WITH_ACCOUNT = "As long as the account";
const WITH_LIBRARY = `Until its member deletes it, then ${DELETED_DAYS} days; at most as long as the account`;
const WITH_ITEM = "As long as the item it belongs to";
const SERVICE = "As long as the service runs";
const EXPIRY = "Until it expires or is used, then a day at most";
const HISTORY = "A year";

interface Kept {
  /** How long, in words. */
  how: string;
  /** What it is, and why that long. */
  what: string;
}

/** Every table of the database. */
export const KEPT: Record<string, Kept> = {
  // The account.
  users: {
    how: WITH_ACCOUNT,
    what: "The account: name, e-mail address, state, when it was last used (to the hour)",
  },
  credentials: { how: WITH_ACCOUNT, what: "Passkeys, their public half. Removing one deletes it" },
  identities: {
    how: WITH_ACCOUNT,
    what: "The Google account that signs in. Removing it deletes it",
  },
  memberships: { how: WITH_ACCOUNT, what: "Settings and the Notes to the Librarian" },
  member_storage: { how: WITH_ACCOUNT, what: "How much the account's files take" },
  push_devices: {
    how: "Until notifications are turned off on it, or its browser no longer takes them",
    what: "A device that receives notifications",
  },
  push_sends: { how: WITH_ACCOUNT, what: "When the last notification went out" },
  reembeds: { how: WITH_ACCOUNT, what: "How far a change of the embedding model got" },
  sessions: {
    how: "30 days in the web app and 180 days in the extension and the iPhone app, or until signing out",
    what: "A signed-in browser or app",
  },
  auth_challenges: { how: EXPIRY, what: "A sign-in under way (5 minutes)" },
  sign_in_flows: { how: EXPIRY, what: "A round trip to Google under way (10 minutes)" },
  assistant_sign_ins: { how: EXPIRY, what: "Connecting an assistant, under way (10 minutes)" },
  assistant_connections: {
    how: `Until ${CONNECTION_KEPT_DAYS} days after its last use, or after it was disconnected; at most as long as the account`,
    what: "An assistant connected to the account: the name it gave, and when it connected and was last used",
  },
  extension_sign_ins: {
    how: EXPIRY,
    what: "Connecting the extension or the iPhone app, under way (2 minutes)",
  },
  bench_sign_ins: {
    how: EXPIRY,
    what: "The admin's way into the test bench (2 minutes), then the 12 hours it is open",
  },
  admin_sign_ins: { how: EXPIRY, what: "The admin's way into the portal (2 minutes)" },
  admin_sessions: { how: "12 hours", what: "The admin's session in the portal" },
  email_confirmations: { how: "A day", what: "A link that confirms an e-mail address" },
  invites: {
    how: "Used: as long as the account it made. Unused: 30 days after it closed. A link back into an account, and a link to sign up with that nobody used: a day",
    what: "Invitations, with the address each is for",
  },
  invite_requests: {
    how: "Until answered, 90 days at most",
    what: "A request for an invitation from the landing page",
  },

  // The library.
  items: {
    how: "Until its member deletes it for good; at most as long as the account",
    what: "What was saved. An item in Deleted waits there until its member restores it or deletes it for good",
  },
  snapshots: { how: WITH_ITEM, what: "Where the saved copy of a page is" },
  contents: { how: WITH_ITEM, what: "The text read from it" },
  renditions: { how: WITH_ITEM, what: "Summary, key points, transcript" },
  jobs: { how: WITH_ITEM, what: "How reading it went" },
  item_tags: { how: WITH_LIBRARY, what: "Tags on an item" },
  item_topics: { how: WITH_LIBRARY, what: "Topics of an item" },
  tags: { how: WITH_LIBRARY, what: "Tags" },
  topics: { how: WITH_LIBRARY, what: "Topics" },
  collections: { how: WITH_LIBRARY, what: "Collections" },
  collection_items: { how: WITH_LIBRARY, what: "What is in a Collection" },
  highlights: { how: WITH_LIBRARY, what: "Highlights and captures" },
  notes: { how: WITH_LIBRARY, what: "Notes" },
  recall: { how: "As long as the highlight", what: "When a highlight is next asked about" },
  links: { how: WITH_LIBRARY, what: "Links between highlights, items and pages" },
  relation_types: { how: WITH_ACCOUNT, what: "The kinds of link" },
  search_index: { how: "As long as what it finds", what: "Search by keyword" },
  search_entries: { how: "As long as what it finds", what: "Where each entry of that search is" },
  data_requests: {
    how: "Until a year after its answer; at most as long as the account",
    what: "What a member asked about the data kept about them, and the answer",
  },
  announcements: {
    how: `${ANNOUNCEMENT_DAYS} days; its words go at once when the admin takes it back`,
    what: "A message from the admin to every member",
  },
  reports: {
    how: "30 days, or until its member stops sharing; the admin's answer 30 days after it was given",
    what: "A page shared with the admin with Report a problem, and the admin's answer",
  },

  store_moves: {
    how: WITH_ACCOUNT,
    what: "How the move of a library into its member's own store went: how far, and how it ended",
  },

  report_marks: {
    how: "As long as the share it points to",
    what: "Where a page shared with the admin is: whose, and until when",
  },

  // The Encyclopedia.
  pages: { how: WITH_LIBRARY, what: "Encyclopedia pages" },
  page_revisions: {
    how: "The current one as long as the page; an earlier one a year after it was replaced",
    what: "Versions of a page",
  },
  page_citations: { how: "As long as the version of the page", what: "What a page cites" },
  page_links: { how: WITH_LIBRARY, what: "Links between pages" },
  page_kinds: { how: WITH_LIBRARY, what: "The kinds of page" },
  page_comments: { how: WITH_LIBRARY, what: "Comments on a page" },
  page_comment_messages: { how: "As long as the comment", what: "The answers to it" },
  encyclopedia_pending: { how: "Until it is written up", what: "What waits to go into a page" },

  // Feeds.
  sources: { how: WITH_LIBRARY, what: "Subscriptions" },
  entries: {
    how: `Content 30 days unless saved; title, address and short description until the feed has not listed it for a month or the subscription ends, then ${DELETED_DAYS} days`,
    what: "What a subscription brought. Its title, address and short description stay while the feed may bring it again",
  },
  entry_contents: { how: "30 days", what: "The text of an entry" },

  // The Librarian and the Publicist.
  owner_memories: {
    how: "The words until its member deletes it, and not a day longer; at most as long as the account",
    what: "What the Librarian remembers about its member",
  },
  interests: {
    how: WITH_ACCOUNT,
    what: "The interest profile: Topics, authors and sites by weight",
  },
  acquisitions: {
    how: WITH_ACCOUNT,
    what: "Suggestions and what became of them, so that a declined one is not made again",
  },
  cards: { how: `${HISTORY}, once closed`, what: "Bulletin cards" },
  chat_messages: { how: "7 days", what: "Chat" },
  pitches: { how: WITH_LIBRARY, what: "The Publicist's pitches" },
  drafts: { how: WITH_LIBRARY, what: "Drafts on the Writing desk" },
  activities: {
    how: HISTORY,
    what: "The activity log, with what undoes each change. A line about a thing goes with it when that is deleted for good",
  },
  run_scores: { how: `${LEDGER_DAYS} days`, what: "What a run of the Librarian cost and wrote" },

  // How the library is used, and what keeps it in step.
  events: {
    how: `${EVENT_DAYS} days`,
    what: "What was opened, read on, finished: the interest profile is learned from it",
  },
  usage: {
    how: `${LEDGER_DAYS} days`,
    what: "The ledger: model calls, posts read from X and saves",
  },
  changes: {
    how: "As long as the thing it is about. Of a thing that was deleted only its number stays; of history that aged out, nothing",
    what: "The change log that keeps devices in step",
  },
  idempotency_keys: {
    how: "7 days",
    what: "The answer to a change made offline, so it is made once",
  },

  // Kept from before, and used by nothing.
  bulletin_entries: { how: HISTORY, what: "The Bulletin before it had cards; nothing writes it" },
  concept_pages: { how: WITH_ACCOUNT, what: "Pages before the Encyclopedia; nothing writes them" },
  concept_page_versions: { how: WITH_ACCOUNT, what: "Their versions" },
  concept_page_highlights: { how: WITH_ACCOUNT, what: "Their highlights" },

  // X, for every member together.
  x_captures: {
    how: `As long as a library holds the post, then ${X_LOOK_DAYS} days or so, and at least ${X_UNHELD_DAYS} days in all; at once when X reports it deleted`,
    what: "Posts read from X, kept once for every member",
  },
  x_capture_posts: { how: "As long as the kept post", what: "Which posts it holds" },
  x_capture_claims: { how: "A minute", what: "A read of X under way" },
  x_edits: { how: "As long as the kept post", what: "Posts X reported as edited" },
  x_compliance_jobs: { how: "30 days", what: "Checks with X for deleted posts" },
  x_read_posts: {
    how: "Until X is read on a later day",
    what: "Which posts X returned today, everyone together, so that each is counted once",
  },
  x_reads: { how: SERVICE, what: "How many posts were read in a day, everyone together" },

  // The service. None of it names a member, unless said.
  admin_audit: {
    how: SERVICE,
    what: "What an admin did. It holds a member's number and no name or words, and cannot be changed: it is the evidence that the rules were kept",
  },
  ai_settings: { how: SERVICE, what: "Which model does what" },
  ai_settings_changes: { how: SERVICE, what: "What an admin changed about it" },
  portal_settings: { how: SERVICE, what: "The service's settings" },
  integration_state: { how: SERVICE, what: "Whether an outside service answers" },
  job_runs: { how: "14 days", what: "Runs of the background jobs" },
  dead_letters: {
    how: "30 days",
    what: "Work that failed and is tried again: the item's number, or the address of a recording in it",
  },
  stat_days: { how: SERVICE, what: "Sums over every account together" },
  stat_rolls: { how: SERVICE, what: "Which days were counted" },
  stat_groups: {
    how: SERVICE,
    what: "Of those who joined in a month, how many came back each week and reached a first save, highlight, page and question; sums that name nobody",
  },
  stat_stores: { how: SERVICE, what: "Sums of what the libraries in stores of their own counted" },
  spend_months: { how: SERVICE, what: "What everyone spent in a month, in sum" },
};

/** Everything that is kept outside the database. */
export const STORES: Record<string, Kept> = {
  "Files (R2)": {
    how: "As long as the item or the highlight; at most as long as the account",
    what: "Saved copies, uploads, recordings, captures and a book's pictures",
  },
  "Search by meaning (Vectorize)": {
    how: "As long as what it finds",
    what: "Numbers made from the text of items and their passages, highlights, notes and pages",
  },
  "The Librarian's own memory (Durable Object)": {
    how: "Notes on a run 90 days; its conversations as long as the account",
    what: "What the Librarian needs to go on where it stopped",
  },
  "A member's own store (Durable Object, in the European Union)": {
    how: "As long as the account",
    what: "The library of a member whose library has moved there. Nobody's has yet: it holds no row of a library",
  },
  "The connector's grants (Workers KV)": {
    how: "Until the assistant is disconnected, or 30 days without use",
    what: "Which assistant may read the library",
  },
  "History of the database (D1 Time Travel)": {
    how: "30 days",
    what: "Cloudflare's copy of every change, to undo a mistake. A deleted row is in it until it ages out",
  },
  "Backups (R2, a bucket of its own)": {
    how: "A day's rows 28 days; a file as long as the library holds it, then 28 days",
    what: "A copy of the database made every night, without sign-ins and kept X posts, and of every file. Read only to put back what was lost",
  },
  "The keeper's database": {
    how: "Counts of errors 30 days; the list of backups and restores as long as the service runs",
    what: "How often what failed, without any words of the error, and each backup and restore. Of a member's restore the account's id",
  },
  "The Workers' logs": {
    how: "7 days",
    what: "One line a request, with the internet address and without what follows the question mark; the words of an error, without the addresses and the quoted words in them where the app wrote the line",
  },
  "Cloudflare's Issues": {
    how: "What led to each error 7 days; the title until Cloudflare drops it, for which it names no time",
    what: "Errors that are alike, grouped by Cloudflare: a title made of the error's words as the log has them, the Worker, how often and when",
  },
  "The AI Gateway's log": {
    how: "Until the owner deletes it, or its room is full",
    what: "Its logs are off since 25/12/2026. A call paid from the gateway's credits, as a web search is, still leaves its provider, time and cost, and never its text. Of calls before that day: which model, when, how much text and what it cost",
  },
  "The mail service's log": {
    how: "31 days; an address that mail could not reach, or whose holder reported a message as unwanted, a day, seven days or until the owner removes it, by the reason",
    what: "For each message the address it went to, its subject, which is the app's own words, and what became of it. Never its text, which holds a link",
  },
  "The model test bench's database": {
    how: SERVICE,
    what: "Runs on the project's own test pages. Nothing of a library",
  },
  "The database of the feeds made from pages": {
    how: "Until the owner deletes the feed, two days when nobody ever read it, or a year after it was last read; each feed's newest 100 entries",
    what: "Feeds made from public pages, shared by everyone, and when each was last read. Never who asked for one or reads it",
  },
  "The shared work Worker's database and bucket": {
    how: "A page as our servers read it one day; what was made from it 30 days after it was last asked for",
    what: "Work on public pages, done once for everybody, under a hash of the address or of the text. Never the address, who asked for it or who holds a copy",
  },
  "The member's own devices": {
    how: "Until signing out, or removing the offline copies; in the browser the oldest also go at the ceilings in [Web standards](web-standards.md), and what was deleted goes once the app finds it gone; when a session ends by itself, the iPhone keeps only the unsent changes, until the same member signs in or another does",
    what: "Copies for reading offline and changes that wait to be sent: in the browser of the web app, and in the iPhone app, with the PDFs that were opened, the titles its widgets show, and the Librarian's places, the Collections, drafts, Deleted and Membership's settings as they were last read",
  },
};

/** Both lists as docs/retention.md holds them, between its two marks. */
export function retentionPage(): string {
  const table = (head: string, rows: Record<string, Kept>, code: boolean) =>
    [
      `| ${head} | What it is | How long it is kept |`,
      "|---|---|---|",
      ...Object.entries(rows).map(
        ([name, { how, what }]) => `| ${code ? `\`${name}\`` : name} | ${what} | ${how} |`,
      ),
    ].join("\n");
  return `### In the database\n\n${table("Table", KEPT, true)}\n\n### Outside the database\n\n${table("Place", STORES, false)}`;
}

/** Rows deleted by one statement. */
const ROWS = 500;
/** Things erased with all that goes with them in one batch. */
const THINGS = 100;
/** Calls that delete something in one run; the next run, 15 minutes later, goes on. */
export const RETENTION_CALLS = 200;

type Counts = { leftovers: number; history: number; erased: number; files: number; posts: number };

/**
 * Rows that are over by a date of their own and take nothing with them: the table, the column and
 * how many days after it.
 */
const BY_AGE: { table: string; column: string; days: number; count: "leftovers" | "history" }[] = [
  ...[
    "sessions",
    "auth_challenges",
    "sign_in_flows",
    "assistant_sign_ins",
    "extension_sign_ins",
    "bench_sign_ins",
    "admin_sign_ins",
    "admin_sessions",
  ].map((table) => ({ table, column: "expires_at", days: 0, count: "leftovers" as const })),
  { table: "email_confirmations", column: "created_at", days: 1, count: "leftovers" },
  {
    table: "assistant_connections",
    column: "last_used_at",
    days: CONNECTION_KEPT_DAYS,
    count: "leftovers",
  },
  { table: "idempotency_keys", column: "created_at", days: 7, count: "leftovers" },
  { table: "x_compliance_jobs", column: "created_at", days: 30, count: "leftovers" },
  { table: "dead_letters", column: "created_at", days: 30, count: "leftovers" },
  { table: "data_requests", column: "answered_at", days: HISTORY_DAYS, count: "history" },
  { table: "announcements", column: "created_at", days: ANNOUNCEMENT_DAYS, count: "history" },
  { table: "events", column: "created_at", days: EVENT_DAYS, count: "history" },
  { table: "usage", column: "created_at", days: LEDGER_DAYS, count: "history" },
  { table: "run_scores", column: "finished_at", days: LEDGER_DAYS, count: "history" },
];

/** What the step deletes one thing at a time, with everything that goes with it. */
interface Erasable {
  table: string;
  entity: SyncedEntity | null;
  /** SQL on the row `t`: when it is due, given the time before which it must lie as `?1`. */
  due: string;
  /** Days before now that `?1` lies. */
  days: number;
  count: "erased" | "history";
  /**
   * SQL deleting or changing what points at the rows; `DUE` stands for the ids being deleted. A
   * `+` before `user_id` has SQLite look these ids up, where the index it would take by itself
   * holds all the member has (#831): only where an index begins with the other column.
   */
  first?: string[];
  vectors?: VectorKind;
  /** The column that names the row's file in R2. */
  file?: string;
}

/**
 * Deleted in the app before `?1`, and not together with an item that is still in Deleted: what
 * went there with an item carries the item's own time (`deletion.ts`), and comes back with it.
 */
const DELETED = "t.deleted_at IS NOT NULL AND t.deleted_at <= ?1";
const NOT_WITH_ITEM = `${DELETED} AND NOT EXISTS (
  SELECT 1 FROM items i WHERE i.user_id = t.user_id AND i.deleted_at = t.deleted_at)`;
const without = (table: string, column: string) =>
  `${DELETED} AND NOT EXISTS (SELECT 1 FROM ${table} r WHERE r.${column} = t.id)`;

/** In this order: a row goes before the rows it points at. */
export const ERASABLE: Erasable[] = [
  ...(
    [
      ["page_links", "page_link"],
      ["item_tags", "item_tag"],
      ["item_topics", "item_topic"],
      ["collection_items", "collection_item"],
      ["drafts", "draft"],
      ["cards", "card"],
      ["bulletin_entries", "bulletin_entry"],
      ["owner_memories", "memory"],
      ["acquisitions", "acquisition"],
    ] as const
  ).map(
    ([table, entity]): Erasable => ({
      table,
      entity,
      due: DELETED,
      days: DELETED_DAYS,
      count: "erased",
    }),
  ),
  { table: "links", entity: "link", due: NOT_WITH_ITEM, days: DELETED_DAYS, count: "erased" },
  {
    table: "concept_page_highlights",
    entity: null,
    due: NOT_WITH_ITEM,
    days: DELETED_DAYS,
    count: "erased",
  },
  {
    table: "page_comments",
    entity: "page_comment",
    due: DELETED,
    days: DELETED_DAYS,
    count: "erased",
    first: ["DELETE FROM page_comment_messages WHERE +user_id = ?1 AND comment_id IN (DUE)"],
  },
  {
    table: "pitches",
    entity: "pitch",
    due: without("drafts", "pitch_id"),
    days: DELETED_DAYS,
    count: "erased",
  },
  {
    table: "notes",
    entity: "note",
    due: NOT_WITH_ITEM,
    days: DELETED_DAYS,
    count: "erased",
    first: [...unindexSql("user_id = ?1 AND kind = 'note' AND target_id IN (DUE)")],
    vectors: "note",
  },
  {
    table: "highlights",
    entity: "highlight",
    due: NOT_WITH_ITEM,
    days: DELETED_DAYS,
    count: "erased",
    first: [
      ...unindexSql("user_id = ?1 AND kind = 'highlight' AND target_id IN (DUE)"),
      "DELETE FROM recall WHERE +user_id = ?1 AND highlight_id IN (DUE)",
      "DELETE FROM concept_page_highlights WHERE user_id = ?1 AND highlight_id IN (DUE)",
      `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
         SELECT ?1, 'acquisition', id, 'upsert', json_object('highlightId', NULL), ?4
         FROM acquisitions WHERE user_id = ?1 AND highlight_id IN (DUE)`,
      "UPDATE acquisitions SET highlight_id = NULL WHERE user_id = ?1 AND highlight_id IN (DUE)",
    ],
    vectors: "highlight",
    file: "media_key",
  },
  {
    table: "entries",
    entity: "entry",
    // Not while its subscription is there: the feed may still list it and would bring it back.
    due: `${without("acquisitions", "entry_id")}
      AND EXISTS (SELECT 1 FROM sources s WHERE s.id = t.source_id AND s.deleted_at IS NOT NULL)`,
    days: DELETED_DAYS,
    count: "erased",
    first: ["DELETE FROM entry_contents WHERE +user_id = ?1 AND entry_id IN (DUE)"],
  },
  {
    table: "sources",
    entity: "source",
    // A subscription whose entries were saved stays with them, marked as ended.
    due: without("entries", "source_id"),
    days: DELETED_DAYS,
    count: "erased",
  },
  {
    table: "pages",
    entity: "page",
    due: `${without("page_links", "source_page_id")}
      AND NOT EXISTS (SELECT 1 FROM page_links r WHERE r.target_page_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM page_comments r WHERE r.page_id = t.id)
      AND NOT EXISTS (SELECT 1 FROM notes r WHERE r.user_id = t.user_id AND r.target_id = t.id)`,
    days: DELETED_DAYS,
    count: "erased",
    first: [
      ...unindexSql("user_id = ?1 AND kind = 'page' AND target_id IN (DUE)"),
      "DELETE FROM page_citations WHERE +user_id = ?1 AND page_id IN (DUE)",
      "DELETE FROM page_revisions WHERE +user_id = ?1 AND page_id IN (DUE)",
      "DELETE FROM encyclopedia_pending WHERE user_id = ?1 AND target_type = 'page' AND target_id IN (DUE)",
    ],
    vectors: "page",
  },
  {
    table: "page_kinds",
    entity: "page_kind",
    due: DELETED,
    days: DELETED_DAYS,
    count: "erased",
  },
  {
    table: "collections",
    entity: "collection",
    due: without("collection_items", "collection_id"),
    days: DELETED_DAYS,
    count: "erased",
  },
  {
    table: "tags",
    entity: "tag",
    due: without("item_tags", "tag_id"),
    days: DELETED_DAYS,
    count: "erased",
  },
  {
    table: "topics",
    entity: "topic",
    due: `${without("item_topics", "topic_id")}
      AND NOT EXISTS (SELECT 1 FROM pages r WHERE r.user_id = t.user_id AND r.topic_id = t.id)`,
    days: DELETED_DAYS,
    count: "erased",
  },
  // The history of a library, a year old.
  {
    table: "cards",
    entity: "card",
    // From when it was answered or faded: every way to close a card sets `updated_at`.
    due: "t.updated_at <= ?1 AND t.state NOT IN ('new', 'seen')",
    days: HISTORY_DAYS,
    count: "history",
  },
  {
    table: "bulletin_entries",
    entity: "bulletin_entry",
    due: "t.created_at <= ?1",
    days: HISTORY_DAYS,
    count: "history",
  },
  {
    table: "activities",
    entity: "activity",
    // Not the line that puts the pages back once an item is restored from Deleted (decision 224):
    // it is needed for as long as the item waits there.
    due: `t.created_at <= ?1 AND NOT (t.action = 'withdraw_sources' AND EXISTS (
      SELECT 1 FROM items i WHERE i.user_id = t.user_id AND i.id = t.target_id AND i.deleted_at IS NOT NULL))`,
    days: HISTORY_DAYS,
    count: "history",
  },
  {
    table: "page_revisions",
    entity: null,
    // From when it was replaced: a page left alone for years keeps the version before its next one.
    due: `t.created_at <= ?1 AND EXISTS (
      SELECT 1 FROM pages p WHERE p.user_id = t.user_id AND p.id = t.page_id AND p.revision > t.revision)
      AND EXISTS (SELECT 1 FROM page_revisions n WHERE n.page_id = t.page_id
        AND n.revision > t.revision AND n.created_at <= ?1)`,
    days: HISTORY_DAYS,
    count: "history",
    first: [
      `DELETE FROM page_citations WHERE user_id = ?1 AND EXISTS (
         SELECT 1 FROM page_revisions v WHERE v.id IN (DUE)
           AND v.page_id = page_citations.page_id AND v.revision = page_citations.revision)`,
    ],
  },
];

/** The `retention` step. Safe to run twice; `calls` bounds what one run deletes. */
export async function runRetention(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "VECTORS" | "MEMBER_STORE" | "ENVIRONMENT">,
  at = now(),
  calls = RETENTION_CALLS,
): Promise<Counts> {
  const counts: Counts = { leftovers: 0, history: 0, erased: 0, files: 0, posts: 0 };
  const budget = { left: calls };
  // A member's store runs this for its one library (decision 1150): it holds the library's
  // tables alone, and the posts kept from X are everybody's.
  const inStore = registerOf(env.DB) !== env.DB;
  for (const { table, column, days, count } of BY_AGE) {
    if (inStore && PLACE[table] !== "store") continue;
    for (;;) {
      if (budget.left <= 0) return counts;
      const gone = await env.DB.prepare(
        `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column} <= ? LIMIT ${ROWS})`,
      )
        .bind(at - days * DAY_MS)
        .run();
      if (!gone.meta.changes) break;
      budget.left--;
      counts[count] += gone.meta.changes;
      if (gone.meta.changes < ROWS) break;
    }
  }
  // One kind that fails keeps no other waiting; the run still ends as failed, with every reason.
  const failures: unknown[] = [];
  for (const kind of ERASABLE) {
    try {
      while (budget.left > 0 && (await erase(env, kind, at, budget, counts)));
    } catch (error) {
      failures.push(error);
    }
  }
  if (budget.left > 0 && !inStore) {
    // Whether a post is held takes a reading of every library's addresses, so it is asked once a day.
    try {
      const looked = await env.DB.prepare("SELECT 1 FROM x_captures WHERE looked_at > ? LIMIT 1")
        .bind(at - DAY_MS)
        .first();
      if (!looked) counts.posts = await forgetXPosts(env, at);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, failures.map(errorText).join("; "));
  return counts;
}

/** No time is after this one: what is due "before" it is all that will ever be due as it stands. */
const EVER = Number.MAX_SAFE_INTEGER;

/** The column of a kind's row that its time is counted from, read from its `due`. */
export const ageColumn = (kind: Pick<Erasable, "due">) => /t\.(\w+) <= \?1/.exec(kind.due)?.[1];

/**
 * When the library in `db` next has something past its period, as it stands now, or null when
 * it holds nothing that will be: the oldest row of each kind that nothing holds back, and its
 * days. A store sets its alarm by this (`memberUpkeep`), so that what a member deleted leaves
 * after its thirty days although nobody is there. A row held back by another (a card nobody
 * answered, a page's newest version) is not counted until that changes, which is a change
 * somebody makes; the time can still lie before the row is really due (a version of a page waits
 * for the one after it to be a year old), so whoever asks must not ask again at once.
 */
export async function retentionDue(db: D1Database): Promise<number | null> {
  const inStore = registerOf(db) !== db;
  const statements: { days: number; statement: D1PreparedStatement }[] = [];
  for (const { table, column, days } of BY_AGE) {
    if (inStore && PLACE[table] !== "store") continue;
    statements.push({
      days,
      statement: db.prepare(`SELECT ${column} AS at FROM ${table} ORDER BY ${column} LIMIT 1`),
    });
  }
  for (const kind of ERASABLE) {
    const column = ageColumn(kind);
    if (!column) throw new Error(`${kind.table} has no time its rows are due by`);
    statements.push({
      days: kind.days,
      statement: db
        .prepare(
          `SELECT t.${column} AS at FROM ${kind.table} t WHERE ${kind.due}
           ORDER BY t.${column} LIMIT 1`,
        )
        .bind(EVER),
    });
  }
  const answers = await db.batch<{ at: number | null }>(statements.map((each) => each.statement));
  let next: number | null = null;
  answers.forEach((answer, index) => {
    const at = answer.results[0]?.at;
    if (at === null || at === undefined) return;
    const due = at + (statements[index]?.days ?? 0) * DAY_MS;
    if (next === null || due < next) next = due;
  });
  return next;
}

/** Erases some things of one kind. False when none was due. */
async function erase(
  env: Pick<Env, "DB" | "SNAPSHOTS" | "VECTORS">,
  kind: Erasable,
  at: number,
  budget: { left: number },
  counts: Counts,
): Promise<boolean> {
  const { table, entity } = kind;
  const before = at - kind.days * DAY_MS;
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.user_id${kind.file ? `, t.${kind.file} AS file` : ""} FROM ${table} t
     WHERE ${kind.due} LIMIT ${THINGS}`,
  )
    .bind(before)
    .all<{ id: string; user_id: string; file?: string | null }>();
  if (!results.length) return false;
  const byMember = new Map<string, typeof results>();
  for (const row of results) byMember.set(row.user_id, [...(byMember.get(row.user_id) ?? []), row]);
  for (const [userId, found] of byMember) {
    // Asked again by each statement below, and here, just before anything outside the database is
    // touched: a thing brought back since it was found is left alone, with its file and vector.
    const due = `SELECT t.id FROM ${table} t WHERE +t.user_id = ?1
      AND t.id IN (SELECT value FROM json_each(?2)) AND ${kind.due.replaceAll("?1", "?3")}`;
    let rows = found;
    if (kind.vectors || kind.file) {
      const still = await env.DB.prepare(due)
        .bind(userId, JSON.stringify(found.map((row) => row.id)), before)
        .all<{ id: string }>();
      const ids = new Set(still.results.map((row) => row.id));
      rows = found.filter((row) => ids.has(row.id));
      if (!rows.length) continue;
    }
    // What is outside the database goes first: a row is never gone while its copy stays, because
    // nothing would find that copy again.
    if (kind.vectors) {
      const name = kind.vectors;
      await deleteVectors(
        env.VECTORS,
        rows.map((row) => ({ kind: name, id: row.id })),
      );
      budget.left--;
    }
    for (const { file } of rows) {
      if (!file) continue;
      const size = (await env.SNAPSHOTS.head(file))?.size ?? 0;
      await env.SNAPSHOTS.delete(file);
      await addStored(env.DB, userId, -size).catch(() => {});
      budget.left -= 2;
      counts.files++;
    }
    const ids = JSON.stringify(rows.map((row) => row.id));
    const run = (sql: string) => {
      const statement = env.DB.prepare(sql.replaceAll("DUE", due));
      // SQLite counts the values a statement names, up to the highest.
      return sql.includes("?4")
        ? statement.bind(userId, ids, before, at)
        : statement.bind(userId, ids, before);
    };
    const statements = (kind.first ?? []).map(run);
    // History goes by its own age, with its rows in the change log and without a new one: a line
    // for each old line would grow for ever. The web app keeps no synced
    // copy; a client that will has to drop it by the same age (docs/data-model.md).
    const remove = `DELETE FROM ${table} WHERE +user_id = ?1 AND id IN (DUE)`;
    const last = !entity
      ? [remove]
      : kind.count === "history"
        ? [
            `DELETE FROM changes WHERE user_id = ?1 AND entity = '${entity}' AND entity_id IN (DUE)`,
            remove,
          ]
        : erased(entity, table, "DUE", "?4");
    if (kind.count === "erased") statements.push(...wordsAbout("DUE", "?4").map(run));
    statements.push(...last.map(run));
    const done = await env.DB.batch(statements);
    budget.left--;
    counts[kind.count] += done.at(-1)?.meta.changes ?? 0;
  }
  return results.length === THINGS;
}

/** Kept posts looked at together, and how many times that in a run, which is once a day. */
const POSTS = 2000;
const POST_PAGES = 10;
/** How many libraries in a store of their own are asked side by side for the posts they hold. */
const STORES_AT_ONCE = 6;

/**
 * Deletes the kept X posts that no library holds: none of the thread's posts is the address of
 * an item, one in Deleted included. A post is looked at once it was kept thirty days, and again
 * every seven days. The members' own copies are their items' and go with those.
 *
 * A library in its member's own store is asked there (decision 1611, #1138). When one of them
 * cannot be asked nothing is deleted: a post it holds cannot be told from one that nobody holds,
 * so the whole look waits for the next run.
 */
export async function forgetXPosts(
  env: Pick<Env, "DB" | "MEMBER_STORE" | "ENVIRONMENT">,
  at = now(),
  page = POSTS,
  pages = POST_PAGES,
): Promise<number> {
  const db = env.DB;
  const due = async () =>
    (
      await db
        .prepare(
          `SELECT post_id, post_ids FROM x_captures
           WHERE fetched_at <= ?1 AND (looked_at IS NULL OR looked_at <= ?2)
           ORDER BY looked_at, fetched_at LIMIT ?3`,
        )
        .bind(at - X_UNHELD_DAYS * DAY_MS, at - X_LOOK_DAYS * DAY_MS, page)
        .all<{ post_id: string; post_ids: string }>()
    ).results;
  let found = await due();
  if (!found.length) return 0;
  // Every post that is some item's address, in one reading of the items.
  const held = new Set<string>();
  const hold = async (library: D1Database) => {
    const { results: items } = await library
      .prepare("SELECT DISTINCT url FROM items WHERE url LIKE '%/status/%'")
      .all<{ url: string }>();
    for (const { url } of items) {
      try {
        const post = xPost(new URL(url));
        if (post) held.add(post.id);
      } catch {
        // Not an address: not a post's item.
      }
    }
  };
  await hold(db);
  // Asked for after the database was read: a library that moves meanwhile is then in one of the two.
  const { results: stores } = await db
    .prepare("SELECT id FROM users WHERE store = 'own'")
    .all<{ id: string }>();
  for (let from = 0; from < stores.length; from += STORES_AT_ONCE)
    await Promise.all(
      stores.slice(from, from + STORES_AT_ONCE).map(({ id }) => hold(libraryOf(env, id, "own"))),
    );
  const chosen = "(SELECT value FROM json_each(?))";
  let forgotten = 0;
  for (let read = 1; found.length; read++) {
    const gone = found.filter(
      (row) => ![row.post_id, ...(JSON.parse(row.post_ids) as string[])].some((id) => held.has(id)),
    );
    const all = JSON.stringify(found.map((row) => row.post_id));
    const ids = JSON.stringify(gone.map((row) => row.post_id));
    await db.batch([
      db.prepare(`DELETE FROM x_capture_posts WHERE capture_id IN ${chosen}`).bind(ids),
      db.prepare(`DELETE FROM x_captures WHERE post_id IN ${chosen}`).bind(ids),
      db.prepare(`UPDATE x_captures SET looked_at = ? WHERE post_id IN ${chosen}`).bind(at, all),
    ]);
    forgotten += gone.length;
    if (found.length < page || read === pages) break;
    found = await due();
  }
  // A report of an edit is kept for as long as a kept post holds what it is about.
  await db
    .prepare(
      `DELETE FROM x_edits WHERE read_at IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM x_captures c WHERE c.all_ids LIKE '%"' || x_edits.post_id || '"%')`,
    )
    .run();
  return forgotten;
}
