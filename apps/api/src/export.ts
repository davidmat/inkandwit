/**
 * Everything a member keeps here, to take away (milestone 20, criterion 6; decision 965;
 * docs/accounts.md, "Download everything"): ZIP archives with their items, pages and drafts as
 * Markdown, every row kept about them as JSON, and their files as they were saved.
 *
 * Nothing is prepared or stored. `exportPlan` answers the archives the library makes today, and
 * `exportPart` writes one of them while it is being downloaded. A part's id says what is in it
 * (which items, or from which file on) and never whose: every read here takes the member from
 * their session, so an id from another library finds nothing.
 *
 * `EXPORT` has a rule for every table with a member's rows, and a test fails while one is
 * missing: a table is exported, or left out with the reason the archive's README gives.
 */
import { blocksToMarkdown } from "@library/extractor/server";
import type { Block, ExportPart, ExportPlan } from "@library/schema";
import { z } from "zod";
import { FILE_PREFIXES, type MemberTable } from "./account-removal";
import { KEPT } from "./retention";
import { registerOf } from "./store/database";
import { PLACE } from "./store/places";
import { type ZipEntry, zip } from "./zip";

/** Items in one archive of items. */
const ITEMS_A_PART = 500;
/** Items read at a time, with everything that is theirs. */
const ITEMS_A_READ = 10;
/** Rows of a table read at a time. */
const ROWS_A_READ = 200;
/** Files in one archive of files, and their size together (one larger file goes alone). */
const FILES_A_PART = 500;
const BYTES_A_PART = 500 * 1024 * 1024;

type Rule =
  /** In `data/<table>.json`, without the columns named and why they are not there. */
  | { in: "data"; without?: readonly string[] }
  /** With the item it belongs to, in `items/<item>.json`. */
  | { in: "items" }
  /** Not exported, for this reason. */
  | { out: string };

const DATA: Rule = { in: "data" };
const WITH_ITEM: Rule = { in: "items" };
const MOMENT: Rule = { out: "Opens or finishes a sign-in under way, for minutes; a secret" };

/** What of each table is in the export. */
export const EXPORT: Record<MemberTable, Rule> = {
  acquisitions: DATA,
  activities: DATA,
  assistant_connections: DATA,
  assistant_sign_ins: MOMENT,
  auth_challenges: MOMENT,
  bench_sign_ins: MOMENT,
  bulletin_entries: DATA,
  cards: DATA,
  changes: { out: "Repeats the other tables, so that your devices can follow them" },
  chat_messages: DATA,
  collection_items: DATA,
  collections: DATA,
  concept_page_highlights: DATA,
  concept_page_versions: DATA,
  concept_pages: DATA,
  contents: WITH_ITEM,
  credentials: { in: "data", without: ["public_key"] },
  data_requests: DATA,
  dead_letters: { out: "Work on your items that waits to be tried again; the items are here" },
  drafts: DATA,
  email_confirmations: { in: "data", without: ["token_hash"] },
  encyclopedia_pending: DATA,
  entries: DATA,
  entry_contents: DATA,
  events: DATA,
  extension_sign_ins: MOMENT,
  highlights: DATA,
  idempotency_keys: { out: "Answers kept for a day, so that a change sent twice is made once" },
  identities: DATA,
  interests: DATA,
  invites: {
    out: "Links into an account, which are secrets. Whom you invited is in Membership, under Invitations",
  },
  item_tags: DATA,
  item_topics: DATA,
  items: DATA,
  jobs: DATA,
  links: DATA,
  member_storage: DATA,
  memberships: DATA,
  notes: DATA,
  owner_memories: DATA,
  page_citations: DATA,
  page_comment_messages: DATA,
  page_comments: DATA,
  page_kinds: DATA,
  page_links: DATA,
  page_revisions: DATA,
  pages: DATA,
  pitches: DATA,
  push_devices: { in: "data", without: ["endpoint", "p256dh", "auth"] },
  push_sends: DATA,
  recall: DATA,
  reembeds: { out: "How far a change to the search index got; nothing about you" },
  relation_types: DATA,
  renditions: WITH_ITEM,
  report_marks: {
    out: "Where a page you shared with the admin is found; the share itself is in reports",
  },
  reports: DATA,
  run_scores: { in: "data", without: ["cost_micro_eur"] },
  search_entries: { out: "Says where the search by keyword keeps each of your things" },
  search_index: { out: "Repeats the text of your items, highlights, notes and pages" },
  sessions: { in: "data", without: ["token_hash"] },
  sign_in_flows: MOMENT,
  snapshots: WITH_ITEM,
  store_moves: {
    out: "How far the move of your library into a store of its own got; nothing about you",
  },
  sources: DATA,
  tags: DATA,
  topics: DATA,
  usage: { in: "data", without: ["cost_micro_eur"] },
};

/** The account's own row, which has no `user_id`: these columns of it. */
const ACCOUNT_COLUMNS =
  "id, name, email, email_verified_at, admin, created_at, updated_at, seen_at, paused_at, removal_at, librarian_review_at, librarian_feeds_at, publicist_pitch_at, encyclopedia_activity_at, encyclopedia_upkeep_at";

/** Columns that hold JSON as text, written as the JSON they hold. */
const JSON_COLUMNS = new Set([
  "blocks",
  "checks",
  "citations",
  "claims",
  "data",
  "doubts",
  "enclosures",
  "evidence",
  "media_places",
  "moment",
  "outside_sources",
  "passages",
  "rects",
  "refs",
  "settings",
  "steps",
  "support",
  "trace",
  "transports",
  "undo",
  "verdicts",
]);

const PartId = z.discriminatedUnion("k", [
  z.object({ k: z.literal("data") }),
  // The items from one id up to, and not including, another.
  z.object({
    k: z.literal("items"),
    n: z.number().int(),
    from: z.string(),
    to: z.string().nullable(),
  }),
  // The files after one of a folder up to another, that one included, which may be in a later
  // folder. An end and not a number of files: one saved or deleted since the list was made then
  // moves no other file from one archive to the next.
  z.object({
    k: z.literal("files"),
    n: z.number().int(),
    folder: z.number().int().min(0),
    after: z.string().nullable(),
    toFolder: z.number().int().min(0),
    to: z.string(),
  }),
]);
type PartId = z.infer<typeof PartId>;

const encode = (part: PartId): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(part))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

function decode(id: string): PartId | null {
  try {
    const bytes = Uint8Array.from(atob(id.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
      c.charCodeAt(0),
    );
    return PartId.parse(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

/** A member's files from one on, folder by folder, each with its key and size. */
async function* filesOf(
  bucket: R2Bucket,
  userId: string,
  folder = 0,
  after: string | null = null,
): AsyncGenerator<{ folder: number; rest: string; key: string; size: number; at: number }> {
  let startAfter = after;
  for (let f = folder; f < FILE_PREFIXES.length; f++) {
    // Always this member's own folder, whatever the part's id says comes after it.
    const prefix = `${FILE_PREFIXES[f]}/${userId}/`;
    for (;;) {
      const listed: R2Objects = await bucket.list({
        prefix,
        ...(startAfter === null ? {} : { startAfter: prefix + startAfter }),
      });
      for (const object of listed.objects) {
        startAfter = object.key.slice(prefix.length);
        yield {
          folder: f,
          rest: startAfter,
          key: object.key,
          size: object.size,
          at: object.uploaded.getTime(),
        };
      }
      if (!listed.truncated) break;
    }
    startAfter = null;
  }
}

/** The archives this library makes today. */
export async function exportPlan(
  env: Pick<Env, "DB" | "SNAPSHOTS">,
  userId: string,
): Promise<ExportPlan> {
  const parts: ExportPart[] = [{ id: encode({ k: "data" }), kind: "data", count: 0, bytes: null }];

  const { results: starts } = await env.DB.prepare(
    `SELECT id, total FROM (
       SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS place, COUNT(*) OVER () AS total
       FROM items WHERE user_id = ?1)
     WHERE (place - 1) % ${ITEMS_A_PART} = 0 ORDER BY id`,
  )
    .bind(userId)
    .all<{ id: string; total: number }>();
  starts.forEach((start, i) => {
    parts.push({
      id: encode({ k: "items", n: i + 1, from: start.id, to: starts[i + 1]?.id ?? null }),
      kind: "items",
      count: Math.min(ITEMS_A_PART, start.total - i * ITEMS_A_PART),
      bytes: null,
    });
  });

  let n = 0;
  let open: { folder: number; after: string | null; count: number; bytes: number } | null = null;
  let last: { folder: number; rest: string } | null = null;
  const close = () => {
    if (!open || !last) return;
    const { folder, after, count, bytes } = open;
    parts.push({
      id: encode({ k: "files", n: ++n, folder, after, toFolder: last.folder, to: last.rest }),
      kind: "files",
      count,
      bytes,
    });
    open = null;
  };
  for await (const file of filesOf(env.SNAPSHOTS, userId)) {
    if (open && (open.count >= FILES_A_PART || open.bytes + file.size > BYTES_A_PART)) close();
    open ??= {
      folder: file.folder,
      after: last && last.folder === file.folder ? last.rest : null,
      count: 0,
      bytes: 0,
    };
    open.count++;
    open.bytes += file.size;
    last = file;
  }
  close();
  return { parts };
}

/** One archive, and what it is called; null for an id that is not a part's. */
export function exportPart(
  env: Pick<Env, "DB" | "SNAPSHOTS">,
  userId: string,
  id: string,
): { filename: string; body: ReadableStream<Uint8Array> } | null {
  const part = decode(id);
  if (!part) return null;
  if (part.k === "data")
    return { filename: "ink-and-wit-data.zip", body: zip(dataEntries(env.DB, userId)) };
  if (part.k === "items")
    return {
      filename: `ink-and-wit-items-${part.n}.zip`,
      body: zip(itemEntries(env.DB, userId, part.from, part.to)),
    };
  return {
    filename: `ink-and-wit-files-${part.n}.zip`,
    body: zip(fileEntries(env.SNAPSHOTS, userId, part)),
  };
}

const bytesOf = (text: string): Uint8Array[] => [new TextEncoder().encode(text)];

/** How much of a title a file's name holds, in bytes: most systems take 255 for the whole name. */
const TITLE_BYTES = 200;

/**
 * A title as a file's name on any system, with the whole id: two things of one title never share a
 * name, also not when their archives are unpacked into one folder.
 */
function fileName(title: string | null, id: string): string {
  const plain = (title ?? "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: what a file's name cannot hold
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  let short = "";
  let bytes = 0;
  for (const letter of [...plain].slice(0, 80)) {
    bytes += new TextEncoder().encode(letter).length;
    if (bytes > TITLE_BYTES) break;
    short += letter;
  }
  return `${short.replace(/^[. ]+|[. ]+$/g, "") || "Untitled"} (${id})`;
}

type Row = Record<string, unknown>;

/** A row as it is exported: its JSON opened, and the columns that stay behind taken out. */
function shown(row: Row, without: readonly string[] = []): Row {
  const out: Row = {};
  for (const [name, value] of Object.entries(row)) {
    if (without.includes(name)) continue;
    out[name] = value;
    if (typeof value === "string" && JSON_COLUMNS.has(name))
      try {
        out[name] = JSON.parse(value);
      } catch {
        // Not JSON after all: as it is.
      }
  }
  return out;
}

/** A member's rows of one table, a page at a time. */
async function* rowsOf(db: D1Database, table: MemberTable, userId: string): AsyncGenerator<Row> {
  let after = 0;
  for (;;) {
    const { results } = await db
      .prepare(
        `SELECT rowid AS place, * FROM ${table} WHERE user_id = ?1 AND rowid > ?2 ORDER BY rowid LIMIT ${ROWS_A_READ}`,
      )
      .bind(userId, after)
      .all<Row & { place: number }>();
    for (const { place, ...row } of results) {
      after = place;
      yield row;
    }
    if (results.length < ROWS_A_READ) return;
  }
}

async function* jsonList(rows: AsyncIterable<Row>): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder();
  let first = true;
  for await (const row of rows) {
    yield encoder.encode(`${first ? "[\n" : ",\n"}${JSON.stringify(row)}`);
    first = false;
  }
  yield encoder.encode(first ? "[]\n" : "\n]\n");
}

const day = (at: unknown): string => new Date(Number(at)).toISOString().slice(0, 10);

/** The lines at the top of a Markdown file; a value is written as JSON, which YAML reads. */
const frontMatter = (fields: Record<string, unknown>): string =>
  `---\n${Object.entries(fields)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([name, value]) => `${name}: ${JSON.stringify(value)}`)
    .join("\n")}\n---\n\n`;

/**
 * The first archive: what this is, every table as JSON, and pages and drafts to read. A table is
 * read where it lives (`PLACE`): the library's from the library, the account's from the register.
 */
async function* dataEntries(db: D1Database, userId: string): AsyncGenerator<ZipEntry> {
  const at = Date.now();
  // `db` is the library. What the account keeps outside it (its sessions, its devices, what it
  // used) is the register's, which is this database until the library is in a store of its own.
  const register = registerOf(db);
  const whereIs = (table: MemberTable) => (PLACE[table] === "store" ? db : register);
  yield { name: "README.md", at, body: bytesOf(readme(at)) };
  const account = await register
    .prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = ?`)
    .bind(userId)
    .first<Row>();
  yield { name: "data/account.json", at, body: bytesOf(`${JSON.stringify(account, null, 2)}\n`) };

  for (const [table, rule] of Object.entries(EXPORT) as [MemberTable, Rule][]) {
    if (!("in" in rule) || rule.in !== "data") continue;
    const rows = async function* () {
      for await (const row of rowsOf(whereIs(table), table, userId)) yield shown(row, rule.without);
    };
    yield { name: `data/${table}.json`, at, body: jsonList(rows()) };
  }

  for await (const page of rowsOf(db, "pages", userId)) {
    if (page.deleted_at !== null || page.status === "merged") continue;
    const text = `${frontMatter({ title: page.title, kind: page.kind, updated: day(page.updated_at) })}# ${page.title}\n\n${page.body}\n`;
    yield {
      name: `Encyclopedia/${fileName(String(page.title), String(page.id))}.md`,
      at: Number(page.updated_at),
      body: bytesOf(text),
    };
  }
  for await (const draft of rowsOf(db, "drafts", userId)) {
    if (draft.deleted_at !== null) continue;
    const title = String(draft.title || draft.topic || "Draft");
    yield {
      name: `Writing/${fileName(title, String(draft.id))}.md`,
      at: Number(draft.updated_at),
      body: bytesOf(
        `${frontMatter({ title, format: draft.format, updated: day(draft.updated_at) })}${draft.body}\n`,
      ),
    };
  }
}

/** Items, each as Markdown to read and as JSON with everything read from it. */
async function* itemEntries(
  db: D1Database,
  userId: string,
  from: string,
  to: string | null,
): AsyncGenerator<ZipEntry> {
  let after: string | null = null;
  for (;;) {
    const { results: items }: D1Result<Row> = await db
      .prepare(
        `SELECT * FROM items WHERE user_id = ?1 AND id >= ?2 AND (?3 IS NULL OR id < ?3)
           AND (?4 IS NULL OR id > ?4) ORDER BY id LIMIT ${ITEMS_A_READ}`,
      )
      .bind(userId, from, to, after)
      .all<Row>();
    if (!items.length) return;
    const ids = JSON.stringify(items.map((item) => item.id));
    const of = "user_id = ?1 AND item_id IN (SELECT value FROM json_each(?2))";
    const named = (join: string, table: string, key: string) =>
      `SELECT j.item_id, t.name FROM ${join} j JOIN ${table} t ON t.id = j.${key} AND t.user_id = ?1
       WHERE j.user_id = ?1 AND j.item_id IN (SELECT value FROM json_each(?2))
         AND j.deleted_at IS NULL AND t.deleted_at IS NULL ORDER BY t.name`;
    const [contents, renditions, snapshots, highlights, notes, tags, topics] = (
      await db.batch<Row>(
        [
          `SELECT * FROM contents WHERE ${of}`,
          `SELECT * FROM renditions WHERE ${of}`,
          `SELECT * FROM snapshots WHERE ${of} ORDER BY created_at`,
          `SELECT * FROM highlights WHERE ${of} AND deleted_at IS NULL ORDER BY start_offset, time_start, created_at`,
          `SELECT * FROM notes WHERE ${of} AND deleted_at IS NULL ORDER BY created_at`,
          named("item_tags", "tags", "tag_id"),
          named("item_topics", "topics", "topic_id"),
        ].map((sql) => db.prepare(sql).bind(userId, ids)),
      )
    ).map((answer) => answer.results) as [Row[], Row[], Row[], Row[], Row[], Row[], Row[]];

    for (const item of items) {
      const mine = (rows: Row[]) => rows.filter((row) => row.item_id === item.id);
      const name = fileName(item.title as string | null, String(item.id));
      const at = Number(item.updated_at);
      yield {
        name: `items/${name}.md`,
        at,
        body: bytesOf(
          itemMarkdown(item, {
            content: mine(contents)[0],
            renditions: mine(renditions),
            highlights: mine(highlights),
            notes: mine(notes),
            tags: mine(tags).map((row) => row.name),
            topics: mine(topics).map((row) => row.name),
          }),
        ),
      };
      const all = {
        item: shown(item),
        contents: mine(contents).map((row) => shown(row)),
        renditions: mine(renditions).map((row) => shown(row)),
        snapshots: mine(snapshots).map((row) => shown(row)),
      };
      yield { name: `items/${name}.json`, at, body: bytesOf(`${JSON.stringify(all)}\n`) };
    }
    after = String(items.at(-1)?.id);
  }
}

/** An item to read: what it is, its summary, the member's highlights and notes, and its text. */
function itemMarkdown(
  item: Row,
  with_: {
    content: Row | undefined;
    renditions: Row[];
    highlights: Row[];
    notes: Row[];
    tags: unknown[];
    topics: unknown[];
  },
): string {
  const rendition = (kind: string): unknown => {
    const row = with_.renditions.find((r) => r.kind === kind && r.deleted_at === null);
    return row ? shown(row).data : null;
  };
  const summary = rendition("summary");
  const points = rendition("key_points");
  const quoted = (text: unknown) =>
    String(text)
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
  const about = (id: unknown) => with_.notes.filter((note) => note.target_id === id);

  const parts: string[] = [`# ${item.title ?? item.url}`];
  if (typeof summary === "string") parts.push("## Summary", summary);
  if (Array.isArray(points) && points.length)
    parts.push("## Key points", points.map((point) => `- ${point}`).join("\n"));
  if (with_.highlights.length) {
    parts.push("## Highlights");
    for (const highlight of with_.highlights) {
      const shown =
        highlight.kind === "video_moment"
          ? `The video at ${Math.floor(Number(highlight.moment))} seconds`
          : "A picture";
      parts.push(quoted(highlight.quote || highlight.description || shown));
      for (const note of about(highlight.id)) parts.push(`Note: ${note.body}`);
    }
  }
  const onHighlights = new Set(with_.highlights.map((highlight) => highlight.id));
  const own = with_.notes.filter((note) => !onHighlights.has(note.target_id));
  if (own.length) parts.push("## Notes", ...own.map((note) => String(note.body)));
  const blocks = with_.content ? shown(with_.content).blocks : null;
  // A text that cannot be read is in the item's JSON as it is, and holds up no other item.
  if (Array.isArray(blocks))
    parts.push("## Text", blocksToMarkdown(blocks as Block[], { links: true, media: true }).trim());

  return `${frontMatter({
    title: item.title,
    url: item.url,
    author: item.author,
    published: item.published_on,
    site: item.site,
    type: item.type,
    shelf: item.shelf,
    saved: day(item.created_at),
    deleted: item.deleted_at === null ? null : day(item.deleted_at),
    tags: with_.tags.length ? with_.tags : null,
    topics: with_.topics.length ? with_.topics : null,
  })}${parts.join("\n\n")}\n`;
}

/** The endings of the types that are kept, for a file whose name has none. */
const ENDINGS: Record<string, string> = {
  "text/html": ".html",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "application/pdf": ".pdf",
  "application/epub+zip": ".epub",
  "application/json": ".json",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "video/mp4": ".mp4",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

async function* fileEntries(
  bucket: R2Bucket,
  userId: string,
  part: Extract<PartId, { k: "files" }>,
): AsyncGenerator<ZipEntry> {
  for await (const file of filesOf(bucket, userId, part.folder, part.after)) {
    if (file.folder > part.toFolder || (file.folder === part.toFolder && file.rest > part.to))
      return;
    const object = await bucket.get(file.key);
    // Deleted since the list was made.
    if (!object) continue;
    const type = (object.httpMetadata?.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const named = /\.[a-z0-9]{2,5}$/i.test(file.rest);
    yield {
      name: `files/${FILE_PREFIXES[file.folder]}/${file.rest}${named ? "" : (ENDINGS[type] ?? "")}`,
      at: file.at,
      body: object.body as ReadableStream<Uint8Array>,
      packed: !/^(text\/|application\/json)/.test(type),
    };
  }
}

/** What is in the archives and what is not, in the first of them. */
export function readme(at: number): string {
  const rules = Object.entries(EXPORT) as [MemberTable, Rule][];
  const listed = rules.filter(([, rule]) => "in" in rule && rule.in === "data");
  const left = rules.filter(([, rule]) => "out" in rule) as [MemberTable, { out: string }][];
  return `# Your Ink & Wit library

What Ink & Wit keeps for you and about you, as it was on ${day(at)}. What is left out is at the end, with the reason. A larger library comes in more than one archive; unpack them into the same folder.

## What is where

- \`items/\`: each thing you saved, as Markdown to read (its summary, your highlights and notes, and its text) and as JSON with everything that was read from it. One in Deleted says so at the top.
- \`Encyclopedia/\`: your pages, as Markdown. A mark such as \`[item:...]\` names the item, highlight or note a sentence comes from, by its id.
- \`Writing/\`: your drafts, as Markdown.
- \`files/\`: the saved copies of pages, your uploads, recordings and captures. The second name in a path is the item's id.
- \`data/\`: every other thing that is kept about you, a file for each kind, as JSON.

Times are in milliseconds since 1 January 1970, UTC. A row with a \`deleted_at\` was deleted and will be gone 30 days after it, except an item that waits in Deleted.

## The files in \`data/\`

| File | What it is |
|---|---|
| \`account.json\` | ${KEPT.users?.what} |
${listed.map(([table]) => `| \`${table}.json\` | ${KEPT[table]?.what} |`).join("\n")}

## What is not in here

These are left out of the archives. You can still ask about any of them.

| What | Why |
|---|---|
${left.map(([table, rule]) => `| \`${table}\` | ${rule.out} |`).join("\n")}
| Keys of your passkeys, devices and sessions | They are secrets, or of use only to the service |
| What your use of the service cost | It is paid by who runs it, and shown to no member |
| The Librarian's own working memory | It is made from what is in here |
| What an admin did to your account | It is in the admin's log; ask, and you are told |
`;
}
