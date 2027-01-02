/**
 * Where each table lives once a library is in its member's own store (decisions 998 and 1004,
 * docs/member-stores.md, "What lives where"). Today they are all in one D1 database; this list is
 * what the move goes by, and `apps/api/test/places.test.ts` fails when a table has no place here,
 * and when a statement reads tables of two places without a line in that test's `ACROSS`.
 *
 * - `store`: the member's library, in the member's own store. Every such table has a `user_id`.
 * - `register`: what the app needs to know about every account at once, or without opening a
 *   library: who may come in, what was spent, what an admin sees. It stays in D1.
 * - `shared`: kept once for everybody and holding nothing of a member. It stays in D1 too, beside
 *   the register, or is in a Worker of its own (shared work, the made feeds: not listed here,
 *   since they are not this database's tables).
 */
export const PLACES = ["store", "register", "shared"] as const;
export type Place = (typeof PLACES)[number];

const store = (...tables: string[]) => tables.map((table) => [table, "store"] as const);
const register = (...tables: string[]) => tables.map((table) => [table, "register"] as const);
const shared = (...tables: string[]) => tables.map((table) => [table, "shared"] as const);

export const PLACE: Record<string, Place> = Object.fromEntries([
  // What was saved, and what was made from it.
  ...store("items", "snapshots", "contents", "renditions", "jobs"),
  ...store("highlights", "notes", "recall"),
  ...store("tags", "item_tags", "topics", "item_topics", "collections", "collection_items"),
  ...store("links", "relation_types", "search_index", "search_entries"),
  // Feeds.
  ...store("sources", "entries", "entry_contents", "acquisitions"),
  // The Encyclopedia.
  ...store("pages", "page_revisions", "page_citations", "page_links", "page_kinds"),
  ...store("page_comments", "page_comment_messages", "encyclopedia_pending"),
  // The Librarian and the Publicist.
  ...store("chat_messages", "cards", "owner_memories", "interests"),
  ...store("pitches", "drafts"),
  // What happened in the library: the change log the phone reads from, the activity log that
  // undoes, what was opened and read.
  ...store("changes", "activities", "events"),
  // A member's own settings and notes for the Librarian (the push step reads which pushes a member
  // wants over every account today, which #557 takes apart), and the requests of theirs that must
  // not be done twice.
  ...store("memberships", "idempotency_keys"),
  // A page a member shared with the admin lives with the page. The register keeps who has an
  // open share (#558), so the portal's list opens no store that has none.
  ...store("reports"),

  // Accounts, and the ways into them.
  ...register("users", "credentials", "identities", "sessions", "invites", "invite_requests"),
  ...register("auth_challenges", "sign_in_flows", "email_confirmations"),
  ...register(
    "assistant_connections",
    "assistant_sign_ins",
    "bench_sign_ins",
    "extension_sign_ins",
  ),
  // The admin.
  ...register("admin_sessions", "admin_sign_ins", "admin_audit", "data_requests", "announcements"),
  ...register("ai_settings", "ai_settings_changes", "portal_settings", "integration_state"),
  // What was spent and used: one ledger for every account, which a limit is counted from.
  ...register("usage", "spend_months", "run_scores", "member_storage"),
  // The schedule, its figures, and what the queue gave up on.
  ...register(
    "job_runs",
    "stat_days",
    "stat_rolls",
    "stat_groups",
    "stat_stores",
    "report_marks",
    "store_moves",
    "dead_letters",
    "reembeds",
  ),
  // Where a push goes: the step that sends them looks at every device at once.
  ...register("push_devices", "push_sends"),
  // The app's own dealings with X: what it read in a day, and X's reports of what changed.
  ...register("x_reads", "x_read_posts", "x_compliance_jobs", "x_edits"),

  // Posts on X, kept once for every member who saved one (decision 667).
  ...shared("x_captures", "x_capture_posts", "x_capture_claims"),
]);

/**
 * Tables that were emptied and that no statement of the app names any more (decision 1910): the
 * Encyclopedia's pages and the Bulletin's entries from before December 2026. The next release
 * drops them, and until then a restore puts nothing back into them. They have no place, no period
 * and no part in an export or a removal, since they hold nothing.
 */
export const LEAVING: readonly string[] = [
  "bulletin_entries",
  "concept_page_highlights",
  "concept_page_versions",
  "concept_pages",
];

/** The tables of one place, by name. */
export const tablesOf = (place: Place): string[] =>
  Object.keys(PLACE)
    .filter((table) => PLACE[table] === place)
    .sort();

/**
 * Tables of a store whose rows may name nobody: the catalogue every account starts with (the
 * kinds of relation and of page, seeded by a migration with no `user_id`). Each store gets these
 * rows with its schema (#555), so a statement that reads `user_id IS NULL OR user_id = ?` reads
 * the same in a store, and the mover copies only the rows that name its member.
 */
export const SEEDED = ["page_kinds", "relation_types"] as const;
