/**
 * Feeds (docs/product-spec.md, "Feeds"): subscriptions to Sources and their Entries,
 * which are not items until saved. Everything here goes through the connector framework in
 * `@library/sources`; no code in this file knows one kind of source from another.
 *
 * Owner-facing reads and writes filter on the user and write change-log rows in the same batch.
 * The scheduler's two jobs (queueing due checks, expiring entries) run across users, as system
 * jobs, and still write each user's change-log rows.
 */
import { blockWords, feedBlocks, withRoomForDrawings } from "@library/extractor/server";
import type {
  Block,
  CheckSources,
  ContentKind,
  Enclosure,
  Entry,
  EntryList,
  EntryQuery,
  EntryState,
  FolderUpdate,
  ImportedSource,
  MarkAllRead,
  Source,
  SourceContent,
  SourceDiscovery,
  SourceStatus,
  SourceUpdate,
} from "@library/schema";
import { MAX_ENTRIES_READ } from "@library/schema";
import {
  type Checked,
  type Connector,
  connectorFor,
  type Discovered,
  type EntryDraft,
  hashText,
  type ListFile,
  readFields,
  SOURCE_FAILURES,
  SourceError,
  type SourceIo,
} from "@library/sources";
import { changeRow } from "./changes";
import { discoverSources } from "./link-check";
import { accountOpenIn } from "./members";
import { connectorAccount } from "./membership";
import { stageFault } from "./reasons";
import { LibraryMoving } from "./store/moving";
import { newId, now } from "./util";

/** Unread entries expire this long after they arrive (decision 53). */
export const ENTRY_LIFETIME_MS = 30 * 24 * 3600_000;
/** How often a working source is checked. */
export const CHECK_INTERVAL_MS = 3600_000;
/** The longest wait between checks of a failing source. */
const MAX_BACKOFF_MS = 24 * 3600_000;
/** A source that cannot recover (gone, or no feed at the address) is tried again this rarely. */
const GIVE_UP_BACKOFF_MS = 7 * 24 * 3600_000;
/** A check in progress holds its source for this long (Queue consumers stop after 15 minutes). */
const CHECK_LEASE_MS = 16 * 60_000;
/** A source that has worked is shown as not working after this many failed checks in a row. */
const QUIET_FAILURES = 3;
/** At most this many new entries are taken from one check; the next one follows at once for more. */
const MAX_NEW_ENTRIES = 200;
/** Of a feed that lists more entries than this, the newest are looked at. */
const MAX_LISTED_ENTRIES = 5_000;
/** The entries a new subscription starts with unread: the newest (decision 1623). */
const FIRST_UNREAD = 10;
/** Of the entries that are there already, this many of the newest are held against the feed. */
const MAX_KNOWN = 200;
/** A device is told that a source was checked at most this often, when nothing else changed. */
const TELL_CHECKED_MS = 24 * 3600_000;
/** An entry that left Feeds is forgotten this long after, once its source no longer lists it. */
const FORGET_EXPIRED_MS = 30 * 24 * 3600_000;
const FORGET_LIMIT = 1000;
/** Entries are written in JSON chunks under D1's limit on a value, which is 2 MB. */
const CHUNK_BYTES = 800_000;
/** What an entry's short fields may hold; no real one comes near. */
const MAX_ADDRESS_CHARS = 4_000;
const TITLE_CHARS = 500;
const AUTHOR_CHARS = 300;
/** Plain-text content kept per entry. */
const CONTENT_CHARS = 20_000;
/** An entry's blocks are cut at a block boundary past this many characters of JSON. */
export const MAX_BLOCKS_CHARS = 500_000;
/** The same in bytes, which is what the database counts: most letters of the world take three. */
const MAX_BLOCKS_BYTES = 1_200_000;
/** Due sources queued per scheduler run, and entries expired per run. */
const SCHEDULE_LIMIT = 500;
/** A forced run leaves alone a source checked this recently. */
export const FORCED_CHECK_GAP_MS = 5 * 60_000;
const EXPIRE_LIMIT = 2000;

/** The queue message that checks one source. */
export interface CheckMessage {
  stage: "check";
  userId: string;
  sourceId: string;
  /** The member asked for it and waits to see that it was done. */
  asked?: boolean;
}

export interface SourceRow {
  id: string;
  kind: string;
  address: string;
  title: string | null;
  site_url: string | null;
  settings: string;
  cursor: string | null;
  status: SourceStatus;
  error: string | null;
  failures: number;
  last_checked_at: number | null;
  next_check_at: number;
  created_at: number;
  updated_at: number;
  name: string | null;
  folder: string | null;
  content: SourceContent;
  icon_url: string | null;
  unread_count?: number;
}

export interface EntryRow {
  id: string;
  source_id: string;
  url: string;
  title: string | null;
  author: string | null;
  published_at: number | null;
  summary: string | null;
  state: EntryState;
  item_id: string | null;
  sort_at: number;
  expires_at: number;
  created_at: number;
  updated_at: number;
  read_at: number | null;
  content_kind: ContentKind;
  image: string | null;
  source_title: string | null;
}

export const SOURCE_COLUMNS =
  "id, kind, address, title, site_url, settings, cursor, status, error, failures, last_checked_at, next_check_at, created_at, updated_at, name, folder, content, icon_url";
export const ENTRY_COLUMNS =
  "e.id, e.source_id, e.url, e.title, e.author, e.published_at, e.summary, e.state, e.item_id, e.sort_at, e.expires_at, e.created_at, e.updated_at, e.read_at, e.content_kind, e.image, COALESCE(s.name, s.title) AS source_title";

/** States in which an entry still waits for the owner or the Librarian, and expires. */
const OPEN_STATES = "('unread', 'read')";

/**
 * Entries still shown in Feeds (as `e`, at `?`): open ones, and saved or promoted ones for
 * the 30 days they would have lived.
 */
const VISIBLE = `(e.state IN ${OPEN_STATES} OR (e.state != 'expired' AND e.expires_at > ?))`;

/** A source's unread entries still in Feeds (in a query on `sources`, at `?`). */
const UNREAD_COUNT = `(SELECT COUNT(*) FROM entries e WHERE e.user_id = sources.user_id
  AND e.source_id = sources.id AND e.deleted_at IS NULL AND e.read_at IS NULL AND ${VISIBLE})`;

export function toSource(row: SourceRow): Source {
  return {
    id: row.id,
    kind: row.kind,
    address: row.address,
    title: row.name ?? row.title,
    feedTitle: row.title,
    folder: row.folder,
    content: row.content,
    iconUrl: row.icon_url,
    siteUrl: row.site_url,
    settings: JSON.parse(row.settings) as Record<string, string>,
    status: row.status,
    error: row.error,
    lastCheckedAt: row.last_checked_at,
    nextCheckAt: row.next_check_at,
    unreadCount: row.unread_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toEntry(row: EntryRow): Entry {
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceTitle: row.source_title,
    url: row.url,
    title: row.title,
    author: row.author,
    publishedAt: row.published_at,
    summary: row.summary,
    state: row.state,
    itemId: row.item_id,
    readAt: row.read_at,
    contentKind: row.content_kind,
    image: row.image,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    sortAt: row.sort_at,
  };
}

/** Source fields as written to the change log (the API's names). */
function sourceFields(source: Omit<Source, "id" | "unreadCount">): Record<string, unknown> {
  return { ...source };
}

/** A name the owner gave, on one line; an empty one is none. */
const cleanName = (value: string | null | undefined) => value?.replace(/\s+/g, " ").trim() || null;

/** Statements per D1 batch when an import writes its new subscriptions. */
const IMPORT_BATCH = 100;

/** A subscription form's values checked and turned into the source's address and settings. */
function prepareSubscription(
  connector: Connector,
  values: Record<string, string>,
): { address: string; settings: Record<string, string> } | { error: string } {
  const fields = readFields(connector, values);
  if (typeof fields === "string") return { error: fields };
  try {
    return connector.prepare(fields);
  } catch (error) {
    if (error instanceof SourceError) return { error: error.message };
    throw error;
  }
}

/** The address a form's values are subscribed to under, or null when they make no source. */
export function sourceAddress(kind: string, values: Record<string, string>): string | null {
  const connector = connectorFor(kind);
  const prepared = connector ? prepareSubscription(connector, values) : { error: "" };
  return "error" in prepared ? null : prepared.address;
}

/** The most words of a search in Feeds that are looked at. */
const MAX_WORDS = 8;

/**
 * A word as titles may write it. SQLite's `lower` knows only the letters of English, so a word
 * with others is also looked for in small letters and with a capital.
 */
function writings(word: string): string[] {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: what is outside ASCII.
  if (/^[\x00-\x7f]*$/.test(word)) return [word];
  const small = word.toLowerCase();
  const [first = ""] = small;
  return [...new Set([word, small, first.toUpperCase() + small.slice(first.length)])];
}

export class Periodicals {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  /** Subscriptions, newest first, with how many of their entries the owner has not read. */
  async listSources(at = now()): Promise<Source[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${SOURCE_COLUMNS}, ${UNREAD_COUNT} AS unread_count
         FROM sources WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id`,
      )
      .bind(at, this.userId)
      .all<SourceRow>();
    return results.map(toSource);
  }

  async getSource(id: string, at = now()): Promise<Source | null> {
    const row = await this.db
      .prepare(
        `SELECT ${SOURCE_COLUMNS}, ${UNREAD_COUNT} AS unread_count
         FROM sources WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(at, this.userId, id)
      .first<SourceRow>();
    return row ? toSource(row) : null;
  }

  /**
   * The sources a check is asked for now: the one named, or those of a folder or all of them
   * without the ones checked in the last `FORCED_CHECK_GAP_MS`, the longest unchecked first.
   */
  async sourcesToCheck(scope: CheckSources, at = now()): Promise<string[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id FROM sources WHERE user_id = ?1 AND deleted_at IS NULL
           AND (?2 IS NULL OR id = ?2) AND (?3 IS NULL OR folder = ?3)
           AND (?2 IS NOT NULL OR COALESCE(last_checked_at, 0) <= ?4)
         ORDER BY COALESCE(last_checked_at, 0), id`,
      )
      .bind(this.userId, scope.source ?? null, scope.folder ?? null, at - FORCED_CHECK_GAP_MS)
      .all<{ id: string }>();
    return results.map((row) => row.id);
  }

  /**
   * Gives every source of a folder the folder's new name, or takes them out of it, in one
   * statement: all of them move or none does (decision 1689). Answers how many were in it.
   */
  async updateFolder({ folder, name }: FolderUpdate): Promise<number> {
    const at = now();
    const to = cleanName(name);
    const [, updated] = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT user_id, 'source', id, 'upsert', json_object('folder', ?1, 'updatedAt', ?2), ?2
           FROM sources WHERE user_id = ?3 AND folder = ?4 AND deleted_at IS NULL ORDER BY id`,
        )
        .bind(to, at, this.userId, folder),
      this.db
        .prepare(
          `UPDATE sources SET folder = ?1, updated_at = ?2
           WHERE user_id = ?3 AND folder = ?4 AND deleted_at IS NULL`,
        )
        .bind(to, at, this.userId, folder),
    ]);
    return updated?.meta.changes ?? 0;
  }

  /**
   * Changes the owner's settings of a source (decision 438): its name (empty or null gives back
   * the source's own title), its folder (empty or null takes it out of any) and which version of
   * an entry opens first.
   */
  async updateSource(id: string, update: SourceUpdate): Promise<Source | null> {
    const current = await this.getSource(id);
    if (!current) return null;
    const at = now();
    const sets: string[] = [];
    const values: unknown[] = [];
    const fields: Record<string, unknown> = {};
    if (update.title !== undefined) {
      const name = cleanName(update.title);
      sets.push("name = ?");
      values.push(name);
      fields.title = name ?? current.feedTitle;
    }
    if (update.folder !== undefined) {
      sets.push("folder = ?");
      values.push(cleanName(update.folder));
      fields.folder = cleanName(update.folder);
    }
    if (update.content !== undefined) {
      sets.push("content = ?");
      values.push(update.content);
      fields.content = update.content;
    }
    if (!sets.length) return current;
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE sources SET ${sets.join(", ")}, updated_at = ? WHERE user_id = ? AND id = ?`,
        )
        .bind(...values, at, this.userId, id),
      changeRow(this.db, this.userId, "source", id, { ...fields, updatedAt: at }),
    ]);
    return this.getSource(id);
  }

  /**
   * Imports a connector's list of subscriptions (OPML for feeds): subscribes to each one not
   * already followed, with the list's name and folder, and reports on each. First checks go
   * through the queue like any new subscription; `created` names the new sources.
   */
  async importList(
    kind: string,
    text: string,
  ): Promise<{ sources: ImportedSource[]; created: string[] } | { error: string }> {
    const connector = connectorFor(kind);
    if (!connector?.importList) return { error: `this kind of source has no list to import` };
    let listed: ReturnType<NonNullable<Connector["importList"]>>;
    try {
      listed = connector.importList(text);
    } catch (error) {
      if (error instanceof SourceError) return { error: error.message };
      throw error;
    }
    // The whole list in a few statements, not a subscription at a time: a Feedbin export can
    // hold hundreds of feeds, more than one request may query one by one (PR 157 review).
    const { results: known } = await this.db
      .prepare(
        "SELECT id, address FROM sources WHERE user_id = ? AND kind = ? AND deleted_at IS NULL",
      )
      .bind(this.userId, connector.kind)
      .all<{ id: string; address: string }>();
    const existing = new Map(known.map((row) => [row.address, row.id]));
    const report: ImportedSource[] = [];
    const created: string[] = [];
    const writes: D1PreparedStatement[] = [];
    const at = now();
    for (const entry of listed) {
      const address = Object.values(entry.settings)[0] ?? "";
      const prepared = prepareSubscription(connector, entry.settings);
      if ("error" in prepared) {
        report.push({
          address,
          title: entry.title,
          outcome: "refused",
          reason: prepared.error,
          sourceId: null,
        });
        continue;
      }
      const subscribed = existing.get(prepared.address);
      if (subscribed) {
        report.push({
          address,
          title: entry.title,
          outcome: "subscribed",
          reason: null,
          sourceId: subscribed,
        });
        continue;
      }
      const id = newId();
      existing.set(prepared.address, id);
      created.push(id);
      const title = entry.title?.trim().slice(0, 200) || null;
      const folder = entry.folder?.trim().slice(0, 100) || null;
      writes.push(
        this.db
          .prepare(
            "INSERT INTO sources (id, user_id, kind, address, settings, name, folder, next_check_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            id,
            this.userId,
            kind,
            prepared.address,
            JSON.stringify(prepared.settings),
            title,
            folder,
            at,
            at,
            at,
          ),
        changeRow(
          this.db,
          this.userId,
          "source",
          id,
          sourceFields({
            kind,
            address: prepared.address,
            title,
            feedTitle: null,
            folder,
            content: "auto",
            iconUrl: null,
            siteUrl: null,
            settings: prepared.settings,
            status: "pending",
            error: null,
            lastCheckedAt: null,
            nextCheckAt: at,
            createdAt: at,
            updatedAt: at,
          }),
        ),
      );
      report.push({ address, title: entry.title, outcome: "added", reason: null, sourceId: id });
    }
    for (let i = 0; i < writes.length; i += IMPORT_BATCH) {
      await this.db.batch(writes.slice(i, i + IMPORT_BATCH));
    }
    return { sources: report, created };
  }

  /** The owner's subscriptions of one kind as the connector's list file, or null without one. */
  async exportList(kind: string): Promise<ListFile | null> {
    const connector = connectorFor(kind);
    if (!connector?.exportList) return null;
    const sources = (await this.listSources()).filter((s) => s.kind === kind).reverse();
    return connector.exportList(
      sources.map((s) => ({
        address: s.address,
        settings: s.settings,
        title: s.title,
        siteUrl: s.siteUrl,
        folder: s.folder,
      })),
      now(),
    );
  }

  /**
   * The sources a form's values lead to (decision 1010), with the subscription of each one already
   * followed. Reads the web and changes nothing.
   */
  async discover(
    kind: string,
    values: Record<string, string>,
  ): Promise<SourceDiscovery | { error: string }> {
    const connector = connectorFor(kind);
    if (!connector?.discover) return { error: "this kind of source has nothing to look for" };
    const fields = readFields(connector, values);
    if (typeof fields === "string") return { error: fields };
    const { found, problem } = await discoverSources(this.db, connector, fields);
    return { sources: await this.withSubscriptions(connector, found), problem };
  }

  /** Found sources, each with the member's own subscription to it when there is one. */
  async withSubscriptions(
    connector: Connector,
    found: Discovered[],
  ): Promise<SourceDiscovery["sources"]> {
    const { results: known } = await this.db
      .prepare(
        "SELECT id, address FROM sources WHERE user_id = ? AND kind = ? AND deleted_at IS NULL",
      )
      .bind(this.userId, connector.kind)
      .all<{ id: string; address: string }>();
    const followed = new Map(known.map((row) => [row.address, row.id]));
    return found.map((source) => {
      const prepared = prepareSubscription(connector, source.settings);
      return {
        ...source,
        sourceId: "error" in prepared ? null : (followed.get(prepared.address) ?? null),
      };
    });
  }

  /**
   * Subscribes through a connector. The form's values are checked against the connector's fields
   * and prepared by it; nothing is fetched here, the first check follows in the queue. Subscribing
   * twice to the same address returns the existing source.
   */
  async subscribe(
    kind: string,
    values: Record<string, string>,
    /** Statements written in the same batch as a new subscription (an agent's activity record). */
    alongside: (source: Source) => D1PreparedStatement[] = () => [],
  ): Promise<{ source: Source; created: boolean } | { error: string }> {
    const connector = connectorFor(kind);
    if (!connector) return { error: `unknown kind of source: ${kind}` };
    const prepared = prepareSubscription(connector, values);
    if ("error" in prepared) return prepared;
    const existing = await this.db
      .prepare(
        `SELECT ${SOURCE_COLUMNS} FROM sources WHERE user_id = ? AND kind = ? AND address = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, kind, prepared.address)
      .first<SourceRow>();
    if (existing) return { source: toSource(existing), created: false };
    const at = now();
    const source: Source = {
      id: newId(),
      kind,
      address: prepared.address,
      title: null,
      feedTitle: null,
      folder: null,
      content: "auto",
      iconUrl: null,
      siteUrl: null,
      settings: prepared.settings,
      status: "pending",
      error: null,
      lastCheckedAt: null,
      nextCheckAt: at,
      unreadCount: 0,
      createdAt: at,
      updatedAt: at,
    };
    const { id, unreadCount: _count, ...stored } = source;
    await this.db.batch([
      this.db
        .prepare(
          "INSERT INTO sources (id, user_id, kind, address, settings, next_check_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id, this.userId, kind, source.address, JSON.stringify(source.settings), at, at, at),
      changeRow(this.db, this.userId, "source", id, sourceFields(stored)),
      ...alongside(source),
    ]);
    return { source, created: true };
  }

  /**
   * Unsubscribes. Entries that were saved or promoted stay where they went; the others are
   * removed with the subscription.
   */
  async unsubscribe(id: string): Promise<boolean> {
    if (!(await this.getSource(id))) return false;
    const at = now();
    const open = `FROM entries WHERE user_id = ? AND source_id = ? AND deleted_at IS NULL AND state IN ${OPEN_STATES}`;
    await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT user_id, 'entry', id, 'delete', '{}', ? ${open} ORDER BY sort_at, id`,
        )
        .bind(at, this.userId, id),
      this.db
        .prepare(`DELETE FROM entry_contents WHERE entry_id IN (SELECT id ${open})`)
        .bind(this.userId, id),
      this.db
        .prepare(
          `UPDATE entries SET deleted_at = ?, updated_at = ? WHERE id IN (SELECT id ${open})`,
        )
        .bind(at, at, this.userId, id),
      this.db
        .prepare("UPDATE sources SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, at, this.userId, id),
      changeRow(this.db, this.userId, "source", id, {}, "delete"),
    ]);
    return true;
  }

  /**
   * Entries, newest first. Without a state: every entry still in Feeds, which is an open
   * one, or a saved or promoted one for the 30 days it would have lived. The view narrows that to
   * the owner's unread entries, or to the ones the owner saved.
   */
  async listEntries(query: EntryQuery, at = now()): Promise<EntryList> {
    const [beforeAt, beforeId] = parseCursor(query.before);
    const conditions = ["e.user_id = ?", "e.deleted_at IS NULL", "s.deleted_at IS NULL"];
    const values: unknown[] = [this.userId];
    if (query.source) {
      conditions.push("e.source_id = ?");
      values.push(query.source);
    }
    if (query.folder) {
      conditions.push("s.folder = ?");
      values.push(query.folder);
    }
    if (query.state) {
      conditions.push("e.state = ?");
      values.push(query.state);
    } else {
      conditions.push(VISIBLE);
      values.push(at);
    }
    if (query.view === "unread") conditions.push("e.read_at IS NULL");
    for (const word of (query.q ?? "").split(/\s+/).filter(Boolean).slice(0, MAX_WORDS)) {
      const ways = writings(word);
      conditions.push(
        `(${ways.map(() => "instr(lower(COALESCE(e.title, '') || ' ' || COALESCE(s.name, s.title, '')), lower(?)) > 0").join(" OR ")})`,
      );
      values.push(...ways);
    }
    if (query.view === "saved") conditions.push("e.state = 'saved'");
    conditions.push("(e.sort_at < ? OR (e.sort_at = ? AND e.id > ?))");
    values.push(beforeAt, beforeAt, beforeId);
    const { results } = await this.db
      .prepare(
        `SELECT ${ENTRY_COLUMNS} FROM entries e JOIN sources s ON s.id = e.source_id
         WHERE ${conditions.join(" AND ")} ORDER BY e.sort_at DESC, e.id LIMIT ?`,
      )
      .bind(...values, query.limit + 1)
      .all<EntryRow>();
    const page = results.slice(0, query.limit);
    const last = page.at(-1);
    return {
      entries: page.map(toEntry),
      next: results.length > query.limit && last ? `${last.sort_at}.${last.id}` : null,
      // Taken before the query: an entry inserted while it ran is not in the page, so it must
      // not fall under a Mark all as read that sends this back as its cutoff.
      asOf: at,
    };
  }

  async getEntry(id: string): Promise<Entry | null> {
    const row = await this.db
      .prepare(
        `SELECT ${ENTRY_COLUMNS} FROM entries e JOIN sources s ON s.id = e.source_id
         WHERE e.user_id = ? AND e.id = ? AND e.deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<EntryRow>();
    return row ? toEntry(row) : null;
  }

  /**
   * Marks an entry read or unread for the owner (decision 434). `made` is when they did it: one
   * that was sent late does not undo what they said later (decision 1106).
   */
  async markRead(id: string, read: boolean, made = now()): Promise<Entry | null> {
    const at = now();
    const readAt = read ? made : null;
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE entries SET read_at = CASE WHEN ?1 IS NULL THEN NULL ELSE COALESCE(read_at, ?1) END,
             read_set_at = ?5, updated_at = ?2
           WHERE user_id = ?3 AND id = ?4 AND deleted_at IS NULL AND COALESCE(read_set_at, 0) <= ?5`,
        )
        .bind(readAt, at, this.userId, id, made),
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT user_id, 'entry', id, 'upsert', json_object('readAt', read_at, 'updatedAt', updated_at), ?
           FROM entries WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
        )
        .bind(at, this.userId, id),
    ]);
    return this.getEntry(id);
  }

  /**
   * Marks as read every unread entry still in Feeds, of one source, one folder or all, that
   * arrived at or before `before`: what the owner had in the list when they asked. One marked
   * unread after `made`, when they asked, stays so. Names what it marked, for Undo.
   */
  async markAllRead(scope: MarkAllRead, made = now()): Promise<{ marked: number; ids?: string[] }> {
    const at = now();
    const conditions = [
      "e.user_id = ?",
      "e.deleted_at IS NULL",
      "e.read_at IS NULL",
      "e.created_at <= ?",
      "COALESCE(e.read_set_at, 0) <= ?",
      VISIBLE,
    ];
    const values: unknown[] = [this.userId, scope.before, made, at];
    if (scope.source) {
      conditions.push("e.source_id = ?");
      values.push(scope.source);
    }
    if (scope.folder) {
      conditions.push("e.source_id IN (SELECT id FROM sources WHERE user_id = ? AND folder = ?)");
      values.push(this.userId, scope.folder);
    }
    const due = `SELECT e.id FROM entries e WHERE ${conditions.join(" AND ")}`;
    const [, updated] = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT user_id, 'entry', id, 'upsert', json_object('readAt', ?, 'updatedAt', ?), ?
           FROM entries WHERE id IN (${due}) ORDER BY sort_at, id`,
        )
        .bind(made, at, at, ...values),
      this.db
        .prepare(
          `UPDATE entries SET read_at = ?, read_set_at = ?, updated_at = ? WHERE id IN (${due})
           RETURNING id`,
        )
        .bind(made, made, at, ...values),
    ]);
    const ids = ((updated?.results ?? []) as { id: string }[]).map((row) => row.id);
    return { marked: ids.length, ...(ids.length <= MAX_ENTRIES_READ ? { ids } : {}) };
  }

  /**
   * Marks the entries it names read or unread, each as `markRead` does one: what was said of an
   * entry later than `made` stays.
   */
  async markTheseRead(ids: string[], read: boolean, made = now()): Promise<number> {
    const at = now();
    const list = JSON.stringify([...new Set(ids)]);
    // From the ids to the rows: the other way round every entry of the library would be read.
    const named = `SELECT e.id FROM json_each(?1) j CROSS JOIN entries e ON e.id = j.value
      WHERE e.user_id = ?2 AND e.deleted_at IS NULL`;
    const [updated] = await this.db.batch([
      this.db
        .prepare(
          `UPDATE entries SET read_at = CASE WHEN ?5 = 1 THEN COALESCE(read_at, ?3) END,
             read_set_at = ?3, updated_at = ?4
           WHERE id IN (${named} AND COALESCE(e.read_set_at, 0) <= ?3)`,
        )
        .bind(list, this.userId, made, at, read ? 1 : 0),
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT user_id, 'entry', id, 'upsert', json_object('readAt', read_at, 'updatedAt', updated_at), ?4
           FROM entries WHERE id IN (${named} AND e.read_set_at = ?3 AND e.updated_at = ?4)
           ORDER BY sort_at, id`,
        )
        .bind(list, this.userId, made, at),
    ]);
    return updated?.meta.changes ?? 0;
  }

  /**
   * Statements that take an entry for the item made from it, in the item's own batch (issue
   * #260): the entry is taken only when it has no item, or its item is gone (deleted), and when
   * another save took it first the last statement fails ("malformed JSON"), so the batch, and
   * the item, are not written.
   */
  saveClaimStatements(entryId: string, itemId: string): D1PreparedStatement[] {
    return [
      this.db
        .prepare(
          `UPDATE entries SET item_id = ? WHERE user_id = ? AND id = ?
             AND (item_id IS NULL OR NOT EXISTS (
               SELECT 1 FROM items i WHERE i.user_id = entries.user_id AND i.id = entries.item_id AND i.deleted_at IS NULL))`,
        )
        .bind(itemId, this.userId, entryId),
      // json() refuses text that is not JSON, which ends the batch: SQLite has no other way to
      // fail a statement on a condition outside a trigger.
      this.db
        .prepare(
          `SELECT json(CASE WHEN (SELECT item_id FROM entries WHERE user_id = ? AND id = ?) = ?
             THEN '0' ELSE 'taken' END)`,
        )
        .bind(this.userId, entryId, itemId),
    ];
  }

  /**
   * Records that the owner saved an entry as an item, which also marks it read. `made` is when
   * they saved it: what they said later about read or unread stays (decision 1106).
   */
  async markSaved(entryId: string, itemId: string, made = now()): Promise<Entry | null> {
    const at = now();
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE entries SET state = 'saved', item_id = ?1,
             read_at = CASE WHEN COALESCE(read_set_at, 0) <= ?2 THEN COALESCE(read_at, ?2) ELSE read_at END,
             read_set_at = MAX(COALESCE(read_set_at, 0), ?2), updated_at = ?3
           WHERE user_id = ?4 AND id = ?5`,
        )
        .bind(itemId, made, at, this.userId, entryId),
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT user_id, 'entry', id, 'upsert',
             json_object('state', 'saved', 'itemId', item_id, 'readAt', read_at, 'updatedAt', updated_at), ?
           FROM entries WHERE user_id = ? AND id = ?`,
        )
        .bind(at, this.userId, entryId),
    ]);
    return this.getEntry(entryId);
  }

  /**
   * Runs one check of a source: asks its connector, maps what it found, stores the entries that
   * are new and moves the cursor on. A failing source records why and is checked again later,
   * less often each time; a malformed feed never loses the entries that could be read.
   */
  async check(
    sourceId: string,
    io: SourceIo,
    asked = false,
  ): Promise<"checked" | "unchanged" | "failed" | "busy"> {
    const at = io.now;
    const started = now();
    // A check that never came back left its lease, and nobody wrote down that it failed: taking
    // the lease counts that failure, so such a source is read less and less often (#1150).
    const lost = "check_started_at IS NOT NULL AND check_started_at < ?1";
    const [, , taken] = await this.db.batch<SourceRow>([
      this.db
        .prepare(
          `UPDATE sources SET failures = failures + 1,
             next_check_at = ?2 + MIN(?3 * (1 << MIN(failures, 10)), ?4),
             status = CASE WHEN failures + 1 >= ?5 THEN 'failing' ELSE status END,
             error = CASE WHEN failures + 1 >= ?5 THEN ?6 ELSE error END, updated_at = ?2
           WHERE user_id = ?7 AND id = ?8 AND deleted_at IS NULL AND ${lost}`,
        )
        .bind(
          at - CHECK_LEASE_MS,
          at,
          CHECK_INTERVAL_MS,
          MAX_BACKOFF_MS,
          QUIET_FAILURES,
          SOURCE_FAILURES.lost,
          this.userId,
          sourceId,
        ),
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT user_id, 'source', id, 'upsert',
             json_object('status', status, 'error', error, 'nextCheckAt', next_check_at, 'updatedAt', updated_at), ?2
           FROM sources WHERE user_id = ?3 AND id = ?4 AND deleted_at IS NULL AND ${lost}`,
        )
        .bind(at - CHECK_LEASE_MS, at, this.userId, sourceId),
      this.db
        .prepare(
          `UPDATE sources SET check_started_at = ?2
           WHERE user_id = ?3 AND id = ?4 AND deleted_at IS NULL
             AND (check_started_at IS NULL OR check_started_at < ?1)
           RETURNING ${SOURCE_COLUMNS}`,
        )
        .bind(at - CHECK_LEASE_MS, at, this.userId, sourceId),
    ]);
    const row = taken?.results[0];
    if (!row) return "busy";
    try {
      const connector = connectorFor(row.kind);
      if (!connector)
        return await this.recordFailure(
          row,
          at,
          new SourceError(SOURCE_FAILURES.unsupported, false),
          asked,
        );
      const state = {
        address: row.address,
        settings: JSON.parse(row.settings) as Record<string, string>,
        cursor: row.cursor === null ? null : (JSON.parse(row.cursor) as unknown),
        account: await connectorAccount(this.db, this.userId, row.kind),
      };
      let checked: Checked<unknown>;
      let drafts: EntryDraft[];
      try {
        checked = await connector.check(state, io);
        drafts = checked.unchanged ? [] : mapAll(connector, checked.raw, state);
      } catch (error) {
        return await this.recordFailure(row, at, error, asked);
      }
      try {
        // Entries are as old as their writing, not as the check: a list read while the check ran
        // did not show them, and "Mark all as read" on it must leave them unread (#1158).
        const written = () => at + Math.max(0, now() - started);
        const { statements, more } = await this.storeEntries(row, drafts, at, written);
        // With entries left over, the next check has to be given the whole source again.
        const cursor = more ? state.cursor : connector.cursor(state.cursor, checked, drafts);
        await this.db.batch([
          ...statements,
          ...this.forgetExpired(row, checked, drafts, at),
          ...this.recordSuccess(row, checked, cursor, at, asked, more),
        ]);
      } catch (error) {
        // A library that is moving is no fault of the source: the check is made again after it.
        if (error instanceof LibraryMoving) throw error;
        // One that cannot be written fails like any other, and is not tried every hour (#1161).
        stageFault("check");
        return await this.recordFailure(row, at, new SourceError(SOURCE_FAILURES.ours), asked);
      }
      return checked.unchanged ? "unchanged" : "checked";
    } catch (error) {
      // Let the queue retry: the lease must not hold the source until it runs out.
      await this.db
        .prepare("UPDATE sources SET check_started_at = NULL WHERE user_id = ? AND id = ?")
        .bind(this.userId, sourceId)
        .run();
      throw error;
    }
  }

  /**
   * Statements that store what a check found: new entries are inserted, and an entry the feed
   * changed (another content hash) is updated in place, keeping its read state, the Librarian's
   * state and its expiry (decision 437). Expired and removed entries are left alone, so a feed
   * that still lists them does not bring them back. Each new or changed entry's content is turned
   * into blocks here, once (decision 431). Every entry the source lists is looked up; the newest
   * 200 of the new ones are taken, and `more` says that others are left.
   */
  private async storeEntries(
    source: SourceRow,
    drafts: EntryDraft[],
    at: number,
    written: () => number,
  ): Promise<{ statements: D1PreparedStatement[]; more: boolean }> {
    if (drafts.length === 0) return { statements: [], more: false };
    const first = source.cursor === null;
    const listed = newestFirst(drafts, first ? Math.min(source.created_at, at) : at);
    const byKey = await this.knownEntries(source.id, listed);
    const unknown = listed.filter(({ draft }) => !byKey.has(draft.key));
    const taken = unknown.slice(0, MAX_NEW_ENTRIES);
    const newest = new Set(listed.slice(0, FIRST_UNREAD).map(({ draft }) => draft.key));
    const rows = taken.map((entry) => {
      const blocks = draftBlocks(entry.draft);
      // What was there before the member subscribed is no news, and neither is an entry older
      // than an entry's life in Feeds (decision 1623).
      const old =
        entry.draft.publishedAt !== null && entry.draft.publishedAt < at - ENTRY_LIFETIME_MS;
      const read = first ? !newest.has(entry.draft.key) : old;
      return stored(newId(), entry, blocks, contentHash(entry.draft, blocks), read ? at : null);
    });
    const changed: StoredEntry[] = [];
    // These take what the feed sends now and tell nobody: entries stored before content hashes
    // existed (PR 157 review), and ones of which only the numbers in the text changed, as a count
    // of comments does at every check. Their page stays, and no device reads them again.
    const quiet: StoredEntry[] = [];
    for (const entry of listed.filter(({ draft }) => byKey.has(draft.key)).slice(0, MAX_KNOWN)) {
      const existing = byKey.get(entry.draft.key);
      if (!existing || existing.deleted_at || existing.state === "expired") continue;
      const blocks = draftBlocks(entry.draft);
      const hash = contentHash(entry.draft, blocks);
      const [before, beforeWithoutNumbers] = (existing.content_hash ?? "").split(".");
      const [whole, withoutNumbers] = hash.split(".");
      if (before === whole) continue;
      const counted = !before || beforeWithoutNumbers === withoutNumbers;
      (counted ? quiet : changed).push(stored(existing.id, entry, blocks, hash, null));
    }
    const made = written();
    const statements: D1PreparedStatement[] = [];
    for (const chunk of chunks(rows.map(withoutBlocks)))
      statements.push(
        this.db
          .prepare(
            `INSERT INTO entries (id, user_id, source_id, key, url, title, author, published_at, summary, content,
               content_kind, image, enclosures, content_hash, sort_at, state, read_at, expires_at, created_at, updated_at)
             SELECT json_extract(value, '$.id'), ?, ?, json_extract(value, '$.key'), json_extract(value, '$.url'),
               json_extract(value, '$.title'), json_extract(value, '$.author'), json_extract(value, '$.published_at'),
               json_extract(value, '$.summary'), json_extract(value, '$.content'), json_extract(value, '$.content_kind'),
               json_extract(value, '$.image'), json_extract(value, '$.enclosures'), json_extract(value, '$.content_hash'),
               json_extract(value, '$.sort_at'), CASE WHEN json_extract(value, '$.read_at') IS NULL THEN 'unread' ELSE 'read' END,
               json_extract(value, '$.read_at'), ?, ?, ?
             FROM json_each(?) WHERE true
             ON CONFLICT (source_id, key) DO NOTHING`,
          )
          .bind(
            this.userId,
            source.id,
            made + ENTRY_LIFETIME_MS,
            made,
            made,
            JSON.stringify(chunk),
          ),
      );
    // Rows this check inserted are the ones created at its time: the lease keeps checks of one
    // source apart. Bodies download on demand, so the change carries everything but the content.
    if (rows.length)
      statements.push(
        this.db
          .prepare(
            `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
             SELECT user_id, 'entry', id, 'upsert', ${ENTRY_CHANGE}, ?
             FROM entries WHERE user_id = ? AND source_id = ? AND created_at = ? ORDER BY sort_at, id`,
          )
          .bind(made, this.userId, source.id, made),
      );
    const update = (chunk: unknown[], touch: boolean) =>
      this.db
        .prepare(
          `UPDATE entries SET
             url = json_extract(c.value, '$.url'), title = json_extract(c.value, '$.title'),
             author = json_extract(c.value, '$.author'), summary = json_extract(c.value, '$.summary'),
             content = json_extract(c.value, '$.content'), content_kind = json_extract(c.value, '$.content_kind'),
             image = json_extract(c.value, '$.image'), enclosures = json_extract(c.value, '$.enclosures'),
             content_hash = json_extract(c.value, '$.content_hash')${touch ? ", updated_at = ?3" : ""}
           FROM json_each(?1) AS c
           WHERE entries.user_id = ?2 AND entries.id = json_extract(c.value, '$.id')`,
        )
        .bind(JSON.stringify(chunk), this.userId, ...(touch ? [at] : []));
    for (const chunk of chunks(quiet.map(withoutBlocks))) statements.push(update(chunk, false));
    for (const chunk of chunks(changed.map(withoutBlocks)))
      statements.push(
        update(chunk, true),
        this.db
          .prepare(
            `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
             SELECT user_id, 'entry', id, 'upsert', ${ENTRY_CHANGE}, ?
             FROM entries WHERE user_id = ? AND id IN (SELECT json_extract(value, '$.id') FROM json_each(?))
             ORDER BY sort_at, id`,
          )
          .bind(at, this.userId, JSON.stringify(chunk)),
        // The page read for the old version (or its failure) is read again at the next opening:
        // the feed may have changed the address or the article (PR 157 review).
        this.db
          .prepare(
            `DELETE FROM entry_contents WHERE user_id = ? AND origin = 'page'
               AND entry_id IN (SELECT json_extract(value, '$.id') FROM json_each(?))`,
          )
          .bind(this.userId, JSON.stringify(chunk.map((r) => ({ id: r.id })))),
      );
    // The feed's version of each new or changed entry, as blocks. A new row that lost to a
    // concurrent insert has no entry of this user under its id, so its content is not written.
    const contents = [...rows, ...changed, ...quiet].map((r) => ({
      id: r.id,
      blocks: JSON.stringify(r.blocks),
      words: r.words,
    }));
    for (const chunk of chunks(contents))
      statements.push(
        this.db
          .prepare(
            `INSERT INTO entry_contents (entry_id, user_id, origin, blocks, words, created_at)
             SELECT json_extract(value, '$.id'), ?1, 'feed', json_extract(value, '$.blocks'),
               json_extract(value, '$.words'), ?2
             FROM json_each(?3)
             WHERE json_extract(value, '$.id') IN (SELECT id FROM entries WHERE user_id = ?1)
             ON CONFLICT (entry_id, origin) DO UPDATE SET blocks = excluded.blocks,
               words = excluded.words, created_at = excluded.created_at`,
          )
          .bind(this.userId, at, JSON.stringify(chunk)),
      );
    return { statements, more: unknown.length > taken.length };
  }

  /** The entries of a source that are there already, by key. */
  private async knownEntries(sourceId: string, listed: Listed[]): Promise<Map<string, KnownEntry>> {
    const known = new Map<string, KnownEntry>();
    for (const chunk of chunks(listed.map(({ draft }) => draft.key))) {
      const { results } = await this.db
        .prepare(
          `SELECT id, key, content_hash, state, deleted_at FROM entries
           WHERE source_id = ? AND key IN (SELECT value FROM json_each(?))`,
        )
        .bind(sourceId, JSON.stringify(chunk))
        .all<KnownEntry>();
      for (const row of results) known.set(row.key, row);
    }
    return known;
  }

  /**
   * An expired entry's row stays so that the source does not bring the entry again. Once the
   * source has stopped listing it, it goes, a month after it left Feeds; looked at once a day.
   */
  private forgetExpired(
    source: SourceRow,
    checked: Checked<unknown>,
    drafts: EntryDraft[],
    at: number,
  ): D1PreparedStatement[] {
    const day = (time: number) => Math.floor(time / (24 * 3600_000));
    if (checked.unchanged || !drafts.length || day(source.last_checked_at ?? 0) === day(at))
      return [];
    const [keys, ...rest] = chunks(drafts.map((d) => d.key));
    if (!keys || rest.length || drafts.length >= MAX_LISTED_ENTRIES) return [];
    const gone = `SELECT id FROM entries WHERE user_id = ?1 AND source_id = ?2 AND state = 'expired'
      AND deleted_at IS NULL AND expires_at <= ?3 AND key NOT IN (SELECT value FROM json_each(?4))
      ORDER BY id LIMIT ${FORGET_LIMIT}`;
    const values = [this.userId, source.id, at - FORGET_EXPIRED_MS, JSON.stringify(keys), at];
    return [
      this.db
        .prepare(
          `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
           SELECT ?1, 'entry', id, 'delete', '{}', ?5 FROM (${gone})`,
        )
        .bind(...values),
      this.db
        .prepare(
          `UPDATE entries SET deleted_at = ?5, updated_at = ?5 WHERE user_id = ?1 AND id IN (${gone})`,
        )
        .bind(...values),
    ];
  }

  /**
   * Statements that tell a member's devices what became of a source's check. A check that changed
   * nothing they show is told at most once a day, so that they can say when it was, and takes the
   * place of what was told of such checks before: the log does not grow with time (#1156).
   */
  private tellChecked(
    row: SourceRow,
    at: number,
    next: number,
    state: { status: SourceStatus; error: string | null },
    others: Record<string, unknown>,
    asked: boolean,
  ): D1PreparedStatement[] {
    const changed =
      Object.keys(others).length > 0 || state.status !== row.status || state.error !== row.error;
    if (!changed && !asked && at - row.updated_at <= TELL_CHECKED_MS) return [];
    return [
      this.db
        .prepare(
          `DELETE FROM changes WHERE user_id = ? AND entity = 'source' AND entity_id = ?
             AND op = 'upsert' AND fields LIKE '{"status":%"lastCheckedAt":%"updatedAt":%}'
             AND fields NOT LIKE '%"updatedAt":%,%'`,
        )
        .bind(this.userId, row.id),
      this.db
        .prepare("UPDATE sources SET updated_at = ? WHERE user_id = ? AND id = ?")
        .bind(at, this.userId, row.id),
      changeRow(this.db, this.userId, "source", row.id, {
        ...state,
        lastCheckedAt: at,
        nextCheckAt: next,
        updatedAt: at,
        ...others,
      }),
    ];
  }

  private recordSuccess(
    row: SourceRow,
    checked: Checked<unknown>,
    cursor: unknown,
    at: number,
    asked: boolean,
    /** Entries are left over: the next check takes them, and comes at once. */
    more: boolean,
  ): D1PreparedStatement[] {
    const next = more ? at : at + CHECK_INTERVAL_MS;
    const others: Record<string, unknown> = {};
    if (!checked.unchanged) {
      const feedTitle = checked.title ?? row.title;
      // A name from an imported list that is the feed's own title is no name of the owner's.
      const title = row.name && row.name !== feedTitle ? row.name : feedTitle;
      if (title !== (row.name ?? row.title)) others.title = title;
      if (feedTitle !== row.title) others.feedTitle = feedTitle;
      if (checked.siteUrl && checked.siteUrl !== row.site_url) others.siteUrl = checked.siteUrl;
      if (checked.icon && checked.icon !== row.icon_url) others.iconUrl = checked.icon;
    }
    // A source found at a new address moves there, unless the owner already follows that one.
    const moved = checked.address && checked.address !== row.address ? checked.address : null;
    return [
      this.db
        .prepare(
          `UPDATE sources SET status = 'ok', error = NULL, failures = 0, cursor = ?, last_checked_at = ?,
             next_check_at = ?, check_started_at = NULL,
             title = COALESCE(?, title), site_url = COALESCE(?, site_url), icon_url = COALESCE(?, icon_url),
             name = CASE WHEN name = COALESCE(?, title) THEN NULL ELSE name END,
             address = CASE WHEN ? IS NOT NULL AND NOT EXISTS (
               SELECT 1 FROM sources o WHERE o.user_id = sources.user_id AND o.kind = sources.kind
                 AND o.address = ? AND o.deleted_at IS NULL AND o.id != sources.id) THEN ? ELSE address END
           WHERE user_id = ? AND id = ?`,
        )
        .bind(
          cursor === null ? null : JSON.stringify(cursor),
          at,
          next,
          checked.unchanged ? null : checked.title,
          checked.unchanged ? null : checked.siteUrl,
          checked.unchanged ? null : (checked.icon ?? null),
          checked.unchanged ? null : checked.title,
          moved,
          moved,
          moved,
          this.userId,
          row.id,
        ),
      ...this.tellChecked(row, at, next, { status: "ok", error: null }, others, asked),
      ...(moved
        ? [
            this.db
              .prepare(
                `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
                 SELECT user_id, 'source', id, 'upsert', json_object('address', address), ?
                 FROM sources WHERE user_id = ? AND id = ? AND address = ?`,
              )
              .bind(at, this.userId, row.id, moved),
          ]
        : []),
    ];
  }

  /**
   * A check that failed: the source is asked again later, each time later than before. One that
   * never worked is shown as not working at once, and left for a week when asking again cannot
   * help. One that has worked may have had a bad hour (a page in place of its feed, an outage):
   * it is asked again within hours, and shown as not working after a few failures in a row
   * (decision 1624).
   */
  private async recordFailure(
    row: SourceRow,
    at: number,
    error: unknown,
    asked: boolean,
  ): Promise<"failed"> {
    const failures = row.failures + 1;
    const worked = row.cursor !== null;
    const recoverable = worked || !(error instanceof SourceError) || error.retry;
    const wait = Math.max(
      recoverable
        ? Math.min(CHECK_INTERVAL_MS * 2 ** (failures - 1), MAX_BACKOFF_MS)
        : GIVE_UP_BACKOFF_MS,
      (error instanceof SourceError && error.waitMs) || 0,
    );
    const quiet = worked && row.status === "ok" && failures < QUIET_FAILURES;
    const state = quiet
      ? { status: row.status, error: row.error }
      : {
          status: "failing" as const,
          error: error instanceof SourceError ? error.message : SOURCE_FAILURES.ours,
        };
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE sources SET status = ?, error = ?, failures = ?, last_checked_at = ?,
             next_check_at = ?, check_started_at = NULL WHERE user_id = ? AND id = ?`,
        )
        .bind(state.status, state.error, failures, at, at + wait, this.userId, row.id),
      ...this.tellChecked(row, at, at + wait, state, {}, asked),
    ]);
    return "failed";
  }
}

/** Maps raw results to entries: ones that map to nothing are skipped, repeated keys kept once. */
function mapAll<C>(
  connector: Connector<unknown, C>,
  raw: unknown[],
  state: {
    address: string;
    settings: Record<string, string>;
    cursor: C | null;
  },
): EntryDraft[] {
  const seen = new Set<string>();
  const drafts: EntryDraft[] = [];
  for (const item of raw) {
    let draft: EntryDraft | null;
    try {
      draft = connector.map(item, state);
    } catch {
      continue; // one entry that cannot be read never loses the others
    }
    if (!draft || seen.has(draft.key) || !isAddress(draft.url)) continue;
    seen.add(draft.key);
    drafts.push(draft);
  }
  return drafts;
}

const isAddress = (url: string) => url.length <= MAX_ADDRESS_CHARS && /^https?:\/\//i.test(url);

/** An entry of a source with its place in the lists of Feeds. */
interface Listed {
  draft: EntryDraft;
  sortAt: number;
}

/** What is asked of an entry that is there already. */
interface KnownEntry {
  id: string;
  key: string;
  content_hash: string | null;
  state: EntryState;
  deleted_at: number | null;
}

/**
 * A source's entries, newest first, each with its place. An entry without a date, or with one to
 * come, is as new as the check, less its place in the feed; and of those that share a date, as in
 * a feed that dates by the day, the one the feed lists first is the newest (#1159).
 */
function newestFirst(drafts: EntryDraft[], at: number): Listed[] {
  const sameDate = new Map<number, number>();
  const listed: Listed[] = [];
  for (let i = drafts.length - 1; i >= 0; i--) {
    const draft = drafts[i] as EntryDraft;
    const date = draft.publishedAt;
    if (date === null || date > at) {
      listed.push({ draft, sortAt: at - i });
      continue;
    }
    const after = sameDate.get(date) ?? 0;
    sameDate.set(date, after + 1);
    listed.push({ draft, sortAt: Math.min(date + after, at) });
  }
  return listed
    .reverse()
    .sort((a, b) => b.sortAt - a.sortAt)
    .slice(0, MAX_LISTED_ENTRIES);
}

/** An entry as a check stores it. */
interface StoredEntry {
  id: string;
  key: string;
  url: string;
  title: string | null;
  author: string | null;
  published_at: number | null;
  summary: string | null;
  content: string | null;
  content_kind: ContentKind;
  image: string | null;
  enclosures: string;
  content_hash: string;
  sort_at: number;
  /** Set on an entry that comes in as read. */
  read_at: number | null;
  blocks: Block[];
  words: number;
}

/** The fields an entry's change row carries: everything but its content. */
const ENTRY_CHANGE = `json_object('sourceId', source_id, 'url', url, 'title', title, 'author', author,
  'publishedAt', published_at, 'summary', summary, 'state', state, 'itemId', item_id,
  'readAt', read_at, 'contentKind', content_kind, 'image', image, 'expiresAt', expires_at,
  'createdAt', created_at, 'updatedAt', updated_at)`;

function stored(
  id: string,
  { draft, sortAt }: Listed,
  blocks: Block[],
  hash: string,
  readAt: number | null,
): StoredEntry {
  return {
    id,
    key: draft.key,
    url: draft.url,
    title: cut(draft.title, TITLE_CHARS),
    author: cut(draft.author, AUTHOR_CHARS),
    published_at: draft.publishedAt,
    summary: draft.summary,
    content: draft.content ? draft.content.slice(0, CONTENT_CHARS) : null,
    content_kind: draft.contentKind ?? "full",
    image: draft.image && isAddress(draft.image) ? draft.image : null,
    enclosures: JSON.stringify(
      (draft.enclosures ?? []).filter((e) => isAddress(e.url)) satisfies Enclosure[],
    ),
    content_hash: hash,
    sort_at: sortAt,
    read_at: readAt,
    blocks,
    words: blockWords(blocks),
  };
}

function cut(text: string | null, max: number): string | null {
  return text && text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The row as written to `entries`: blocks go to `entry_contents`. */
function withoutBlocks({ blocks: _blocks, words: _words, ...row }: StoredEntry) {
  return row;
}

/**
 * What makes an entry changed: its address, title, author, summary, the blocks the reader shows,
 * image and attachments. Blocks rather than the HTML, so markup that differs on every fetch
 * without changing what is shown (attributes, scripts, tracking pixels) is not a change, and a
 * corrected link, image or code block is (PR 157 review). A second hash follows the first, of the
 * same without the numbers in the text: with that one alike, an entry only counts something anew.
 */
function contentHash(draft: EntryDraft, blocks: Block[]): string {
  const hash = (summary: string | null, text: Block[]) =>
    hashText(
      JSON.stringify([
        draft.url,
        draft.title,
        draft.author,
        summary,
        text,
        draft.image ?? null,
        draft.enclosures ?? [],
      ]),
    );
  const withoutNumbers = blocks.map((block) =>
    block.type === "code" ? block : wordsWithoutNumbers(block),
  );
  return `${hash(draft.summary, blocks)}.${hash(draft.summary && unnumbered(draft.summary), withoutNumbers)}`;
}

const unnumbered = (text: string) => text.replace(/\d+/g, "0");

/** A block with the numbers taken out of its words, and its addresses as they are. */
function wordsWithoutNumbers<T>(value: T, key = ""): T {
  if (typeof value === "string") return (key === "text" ? unnumbered(value) : value) as T;
  if (Array.isArray(value)) return value.map((v) => wordsWithoutNumbers(v, key)) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, inner]) => [name, wordsWithoutNumbers(inner, name)]),
  ) as T;
}

/**
 * An entry's feed version as blocks: its HTML through the extractor's conversion, or its text as
 * paragraphs for a connector without markup. Cut at a block boundary when very long.
 */
export function draftBlocks(
  draft: Pick<EntryDraft, "html" | "content" | "summary" | "url">,
): Block[] {
  let blocks: Block[] = [];
  if (draft.html) {
    try {
      blocks = feedBlocks(draft.html, draft.url);
    } catch {
      blocks = [];
    }
  }
  if (!blocks.length) blocks = textBlocks(draft.content ?? draft.summary);
  return capBlocks(blocks);
}

/** Plain text as paragraphs. */
export function textBlocks(text: string | null): Block[] {
  return (text ?? "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p): Block => ({ type: "paragraph", content: [{ text: p }] }));
}

/**
 * Blocks up to `MAX_BLOCKS_CHARS` of JSON, whole blocks only. Drawings kept in the text take at
 * most half of it, so a large one does not cost an entry the words after it.
 */
export function capBlocks(blocks: Block[]): Block[] {
  let size = 2;
  let bytes = 2;
  const kept: Block[] = [];
  for (const block of withRoomForDrawings(blocks, MAX_BLOCKS_CHARS / 2)) {
    const json = JSON.stringify(block);
    size += json.length + 1;
    bytes += bytesOf(json) + 1;
    if (size > MAX_BLOCKS_CHARS || bytes > MAX_BLOCKS_BYTES) break;
    kept.push(block);
  }
  return kept;
}

const encoder = new TextEncoder();
const bytesOf = (text: string) => encoder.encode(text).byteLength;

/** Rows in groups that each fit one statement: one larger than a group goes alone. */
function chunks<T>(rows: T[]): T[][] {
  const result: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const row of rows) {
    const length = bytesOf(JSON.stringify(row)) + 1;
    if (current.length && size + length > CHUNK_BYTES) {
      result.push(current);
      current = [];
      size = 0;
    }
    current.push(row);
    size += length;
  }
  if (current.length) result.push(current);
  return result;
}

function parseCursor(cursor: string | undefined): [number, string] {
  if (!cursor) return [Number.MAX_SAFE_INTEGER, ""];
  const dot = cursor.indexOf(".");
  const at = Number(cursor.slice(0, dot));
  if (dot < 1 || !Number.isSafeInteger(at)) throw new RangeError("invalid cursor");
  return [at, cursor.slice(dot + 1)];
}

/**
 * The scheduled run (every 15 minutes): queues a check for each source that is due, and expires
 * entries whose 30 days have passed. Checks are spread through the queue, so one slow or broken
 * source never holds up the others. `force` (the portal's "Run now", decision 370) also checks
 * sources that are not due yet, except those checked in the last `FORCED_CHECK_GAP_MS` and
 * failing ones, whose back-off it would otherwise undo.
 */
export async function runSchedule(
  env: Pick<Env, "DB" | "INGEST">,
  at = now(),
  { force = false }: { force?: boolean } = {},
): Promise<{ queued: number; expired: number }> {
  const { results } = await env.DB.prepare(
    `SELECT id, user_id FROM sources WHERE deleted_at IS NULL AND ${accountOpenIn(env.DB, "sources.user_id")}
       AND (next_check_at <= ?1 OR (?2 = 1 AND failures = 0 AND COALESCE(last_checked_at, 0) <= ?1 - ?3))
     ORDER BY next_check_at LIMIT ?4`,
  )
    .bind(at, force ? 1 : 0, FORCED_CHECK_GAP_MS, SCHEDULE_LIMIT)
    .all<{ id: string; user_id: string }>();
  if (results.length) {
    // Queued sources are not queued again by the next run while they wait their turn.
    await env.DB.prepare(
      "UPDATE sources SET next_check_at = ? WHERE id IN (SELECT value FROM json_each(?))",
    )
      .bind(at + CHECK_INTERVAL_MS, JSON.stringify(results.map((r) => r.id)))
      .run();
    for (let i = 0; i < results.length; i += 100)
      await env.INGEST.sendBatch(
        results.slice(i, i + 100).map((r) => ({
          body: { stage: "check", userId: r.user_id, sourceId: r.id } satisfies CheckMessage,
        })),
      );
  }
  return { queued: results.length, expired: await expireEntries(env.DB, at) };
}

/**
 * Expires unread and read entries whose 30 days are over; saved and promoted ones stay. The
 * row stays (without its content) so the source does not deliver the entry again.
 */
export async function expireEntries(db: D1Database, at = now()): Promise<number> {
  const due = `SELECT id FROM entries WHERE state IN ${OPEN_STATES} AND expires_at <= ? AND deleted_at IS NULL ORDER BY expires_at LIMIT ${EXPIRE_LIMIT}`;
  const [, , updated] = await db.batch([
    db
      .prepare(
        `INSERT INTO changes (user_id, entity, entity_id, op, fields, created_at)
         SELECT user_id, 'entry', id, 'upsert', json_object('state', 'expired', 'updatedAt', ?), ?
         FROM entries WHERE id IN (${due}) ORDER BY expires_at, id`,
      )
      .bind(at, at, at),
    // Stored content goes with the entry: an expired one's now, a saved or promoted one's when
    // its 30 days in Feeds are over.
    db
      .prepare(
        `DELETE FROM entry_contents WHERE entry_id IN (${due}) OR entry_id IN (
           SELECT c.entry_id FROM entry_contents c JOIN entries e ON e.id = c.entry_id
           WHERE e.state IN ('saved', 'promoted') AND e.expires_at <= ? LIMIT ${EXPIRE_LIMIT})`,
      )
      .bind(at, at),
    db
      .prepare(
        `UPDATE entries SET state = 'expired', content = NULL, updated_at = ? WHERE id IN (${due})`,
      )
      .bind(at, at),
  ]);
  return updated?.meta.changes ?? 0;
}

/** The connectors' access to the internet. */
export function sourceIo(
  fetchImpl: SourceIo["fetch"] = (input, init) => fetch(input, init),
): SourceIo {
  return { fetch: fetchImpl, now: now() };
}
