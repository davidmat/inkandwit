/**
 * Fills a member's library with rows in bulk (issue #438), with no model call and no pipeline:
 * each table is written by one statement that makes its rows from a counter, so a library of
 * 10,000 items takes seconds. The rows are shaped like real ones where a query looks (owner,
 * shelf, dates, the search index's text) and are short where none does: an item's text is about
 * 2 KB, a tenth of a real one, which the report says.
 */
const WORDS =
  "library reading notes margin archive garden river window lantern harbour compass ledger orchard signal thread paper copper meadow winter engine pattern memory letter bridge shadow method answer question margin system network history science printing reader writer editor chapter volume index catalogue shelf binding ink wit".split(
    " ",
  );

/** Twenty texts of about `words` words, the same on every run. */
function texts(words: number): string[] {
  let state = 438;
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state;
  };
  return Array.from({ length: 20 }, () =>
    Array.from({ length: words }, () => WORDS[next() % WORDS.length]).join(" "),
  );
}
const TITLES = JSON.stringify(texts(6));
const BODIES = JSON.stringify(texts(330));
const SHORT = JSON.stringify(texts(40));

/** Rows from a counter: `n.i` runs from 0 to one under the bound count `?3`. */
const COUNT = "WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i + 1 < ?3)";
const pick = (param: string, by = "n.i") => `json_extract(${param}, '$[' || ((${by}) % 20) || ']')`;

export interface Filled {
  items: number;
  rows: number;
}

/**
 * Adds `items` items to the member's library, and what a library of that size holds beside them.
 * `key` makes the ids, so it is unique to the member. For each item: its text, its saved copy, a
 * search entry, two tags, four pipeline jobs, ten changes, three events, an activity and two
 * ledger rows; a highlight for every fifth, an Encyclopedia page with four revisions for every
 * tenth, and an entry of Feeds for every second, over twenty sources.
 */
export async function fill(
  db: D1Database,
  userId: string,
  key: string,
  items: number,
  at = Date.now(),
): Promise<Filled> {
  const MIN = 60_000;
  // The ledger is read a month at a time, so its rows stay in the month of `at`: dated further
  // back, most of them would be last month's in the first hours of a new one, and a read that
  // sums the month would look as if it had stopped growing.
  const MONTH_START = "unixepoch(?4 / 1000, 'unixepoch', 'start of month') * 1000";
  // ?1 key, ?2 user, ?3 count, ?4 now, then the texts.
  const made = (sql: string, count: number, ...texts: string[]) =>
    db.prepare(`${COUNT} ${sql}`).bind(key, userId, count, at, ...texts);
  const statements: [name: string, statement: D1PreparedStatement][] = [
    [
      "items",
      made(
        `INSERT INTO items (id, user_id, url, title, site, status, shelf, progress, created_at, updated_at)
         SELECT ?1 || '-i' || i, ?2, 'https://load.example/' || ?1 || '/' || i,
           ${pick("?5")} || ' ' || i, 'load.example', 'ready',
           CASE i % 4 WHEN 0 THEN 'reading' WHEN 1 THEN 'reference' WHEN 2 THEN 'stacks' ELSE 'done' END,
           CASE i % 4 WHEN 3 THEN 'done' ELSE 'unread' END,
           ?4 - i * ${MIN}, ?4 - i * ${MIN} FROM n`,
        items,
        TITLES,
      ),
    ],
    [
      "contents",
      made(
        `INSERT INTO contents (id, user_id, item_id, blocks, extractor_name, extractor_version, quality, created_at, updated_at)
         SELECT ?1 || '-c' || i, ?2, ?1 || '-i' || i,
           json_array(json_object('type', 'paragraph', 'text', ${pick("?5")})), 'load', '1', 1,
           ?4 - i * ${MIN}, ?4 - i * ${MIN} FROM n`,
        items,
        BODIES,
      ),
    ],
    [
      "snapshots",
      made(
        `INSERT INTO snapshots (id, user_id, item_id, r2_key, capture_method, content_hash, content_type, size, created_at, updated_at)
         SELECT ?1 || '-f' || i, ?2, ?1 || '-i' || i, 'snapshots/' || ?2 || '/' || ?1 || '-f' || i, 'server',
           ?1 || '-h' || i, 'text/html', 20000, ?4 - i * ${MIN}, ?4 - i * ${MIN} FROM n`,
        items,
      ),
    ],
    [
      "search",
      made(
        `INSERT INTO search_index (title, body, user_id, kind, target_id, item_id)
         SELECT ${pick("?5")} || ' ' || i, ${pick("?6")}, ?2, 'item', ?1 || '-i' || i, ?1 || '-i' || i FROM n`,
        items,
        TITLES,
        BODIES,
      ),
    ],
    [
      "search entries",
      db
        .prepare(
          `INSERT INTO search_entries (entry, user_id, kind, target_id, item_id)
         SELECT rowid, user_id, kind, target_id, item_id FROM search_index
         WHERE user_id = ?2 AND target_id >= ?1 || '-i' AND target_id < ?1 || '-j'`,
        )
        .bind(key, userId),
    ],
    [
      "tags",
      made(
        `INSERT INTO tags (id, user_id, name, created_at, updated_at)
         SELECT ?1 || '-t' || i, ?2, 'load ' || ?1 || ' ' || i, ?4, ?4 FROM n`,
        30,
      ),
    ],
    [
      "item_tags",
      made(
        `INSERT INTO item_tags (id, user_id, item_id, tag_id, created_at, updated_at)
         SELECT ?1 || '-it' || i, ?2, ?1 || '-i' || (i / 2), ?1 || '-t' || ((i / 2 + (i % 2) * 7) % 30), ?4, ?4 FROM n`,
        items * 2,
      ),
    ],
    [
      "jobs",
      made(
        `INSERT INTO jobs (id, user_id, item_id, stage, status, created_at, updated_at)
         SELECT ?1 || '-j' || i, ?2, ?1 || '-i' || (i / 4),
           CASE i % 4 WHEN 0 THEN 'snapshot' WHEN 1 THEN 'extract' WHEN 2 THEN 'enrich' ELSE 'connect' END,
           'done', ?4 - (i / 4) * ${MIN}, ?4 - (i / 4) * ${MIN} + 5000 FROM n`,
        items * 4,
      ),
    ],
    [
      "changes",
      made(
        `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
         SELECT ?2, 'item', ?1 || '-i' || (i / 10), 'upsert', '{"title":"' || ${pick("?5")} || '"}',
           ?4 - (i / 10) * ${MIN} FROM n`,
        items * 10,
        TITLES,
      ),
    ],
    [
      "events",
      made(
        `INSERT INTO events (id, user_id, kind, target_type, target_id, created_at)
         SELECT ?1 || '-e' || i, ?2, CASE i % 3 WHEN 0 THEN 'saved' WHEN 1 THEN 'opened' ELSE 'progress' END,
           'item', ?1 || '-i' || (i / 3), ?4 - (i / 3) * ${MIN} FROM n`,
        items * 3,
      ),
    ],
    [
      "activities",
      made(
        `INSERT INTO activities (id, user_id, role, action, target_type, target_id, summary, reason, undo, created_at, updated_at)
         SELECT ?1 || '-a' || i, ?2, 'librarian', 'tag', 'item', ?1 || '-i' || i, ${pick("?5")},
           ${pick("?5", "n.i + 3")}, '[]', ?4 - i * ${MIN}, ?4 - i * ${MIN} FROM n`,
        items,
        TITLES,
      ),
    ],
    [
      "usage",
      made(
        `INSERT INTO usage (id, user_id, workload, priority, input_units, output_units, cost_micro_eur, created_at)
         SELECT ?1 || '-u' || i, ?2, CASE i % 2 WHEN 0 THEN 'summarize' ELSE 'embed' END, 'standard',
           4000, 300, 9000, MAX(?4 - (i / 2) * ${MIN}, ${MONTH_START}) FROM n`,
        items * 2,
      ),
    ],
    [
      "highlights",
      made(
        `INSERT INTO highlights (id, user_id, item_id, quote, prefix, suffix, created_at, updated_at)
         SELECT ?1 || '-h' || i, ?2, ?1 || '-i' || (i * 5), ${pick("?5")}, '', '',
           ?4 - i * 5 * ${MIN}, ?4 - i * 5 * ${MIN} FROM n`,
        Math.ceil(items / 5),
        SHORT,
      ),
    ],
    [
      "pages",
      made(
        `INSERT INTO pages (id, user_id, kind, title, summary, body, revision, created_at, updated_at)
         SELECT ?1 || '-p' || i, ?2, 'topic', ${pick("?5")} || ' ' || ?1 || ' ' || i, ${pick("?6")},
           ${pick("?7")}, 4, ?4 - i * 10 * ${MIN}, ?4 - i * 10 * ${MIN} FROM n`,
        Math.ceil(items / 10),
        TITLES,
        SHORT,
        BODIES,
      ),
    ],
    [
      "page_revisions",
      made(
        `INSERT INTO page_revisions (id, user_id, page_id, revision, title, summary, body, cause, created_at)
         SELECT ?1 || '-r' || i, ?2, ?1 || '-p' || (i / 4), i % 4 + 1, ${pick("?5")}, ${pick("?6")},
           ${pick("?7")}, 'compile', ?4 - (i / 4) * 10 * ${MIN} FROM n`,
        Math.ceil(items / 10) * 4,
        TITLES,
        SHORT,
        BODIES,
      ),
    ],
    [
      // A comment with its answer on every page: a read of one page must not read the others'.
      "page_comments",
      made(
        // Answered, as all but a few are: the schedule asks again about the ones that wait.
        `INSERT INTO page_comments (id, user_id, page_id, kind, body, author, state, created_at, updated_at)
         SELECT ?1 || '-pc' || i, ?2, ?1 || '-p' || i, 'question', ${pick("?5")}, 'owner', 'answered', ?4, ?4 FROM n`,
        Math.ceil(items / 10),
        SHORT,
      ),
    ],
    [
      "page_comment_messages",
      made(
        `INSERT INTO page_comment_messages (id, user_id, comment_id, author, body, created_at)
         SELECT ?1 || '-pm' || i, ?2, ?1 || '-pc' || (i / 2), 'librarian', ${pick("?5")}, ?4 FROM n`,
        Math.ceil(items / 10) * 2,
        SHORT,
      ),
    ],
    [
      "sources",
      made(
        `INSERT INTO sources (id, user_id, kind, address, title, status, next_check_at, last_checked_at, created_at, updated_at)
         SELECT ?1 || '-s' || i, ?2, 'feed', 'https://load.example/' || ?1 || '/feed/' || i,
           ${pick("?5")}, 'ok', ?4 + 365 * 86400000, ?4, ?4, ?4 FROM n`,
        20,
        TITLES,
      ),
    ],
    // Their time runs out a month later than a real entry's: the API's test files share one
    // database, and a test that runs the schedule a month ahead would find these thousands due
    // before its own entry, past what one run of the expiry takes.
    [
      "entries",
      made(
        `INSERT INTO entries (id, user_id, source_id, key, url, title, summary, state, sort_at, expires_at, created_at, updated_at)
         SELECT ?1 || '-n' || i, ?2, ?1 || '-s' || (i % 20), 'k' || i,
           'https://load.example/' || ?1 || '/entry/' || i, ${pick("?5")} || ' ' || i, ${pick("?6")},
           CASE i % 3 WHEN 0 THEN 'unread' ELSE 'read' END,
           ?4 - i * ${MIN}, ?4 + 60 * 86400000, ?4 - i * ${MIN}, ?4 - i * ${MIN} FROM n`,
        Math.ceil(items / 2),
        TITLES,
        SHORT,
      ),
    ],
  ];
  let rows = 0;
  for (const [name, statement] of statements) {
    try {
      rows += (await statement.run()).meta.changes ?? 0;
    } catch (error) {
      throw new Error(`filling ${name}: ${error instanceof Error ? error.message : error}`);
    }
  }
  return { items, rows };
}
