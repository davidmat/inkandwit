/**
 * Data access for one user's library. Every query filters on the user, so a caller holding one
 * user's Library cannot reach another user's rows (docs/data-model.md, "Scoping").
 */

import { anchor, contentText, describe } from "@library/reader/text";
import {
  type Block,
  type EnrichmentStatus,
  type ExtractorInfo,
  type Item,
  type ItemContent,
  type ItemOrder,
  type ItemStatus,
  type ItemType,
  type ItemUpdate,
  itemTypeForUrl,
  LONG_MEDIA_SECONDS,
  type MediaPlace,
  type Origin,
  type PdfLayout,
  type PlaceUpdate,
  type Progress,
  type ProgressUpdate,
  pageKey,
  pageSites,
  type Shelf,
  type ShelfCounts,
  type ShelfMover,
  savedAddress,
  withPlace,
} from "@library/schema";
import {
  keepDescriptions,
  keepTranscripts,
  mediaOf,
  picturesOf,
  withDescription,
  withTranscript,
} from "./body-media";
import { CHANGED_ROW, changeRow } from "./changes";
import { pendingStatements, sourcePageInsert } from "./encyclopedia/pending";
import { DayFull, holdSave, releaseSave } from "./fair-use";
import { Highlights } from "./highlights";
import { itemEntry } from "./item-entry";
import { isForMember, plainReason, shown, stageFault } from "./reasons";
import { appendToItemIndex, indexStatements } from "./search";
import { registerOf } from "./store/database";
import { fitBlocks, MAX_CONTENT_BYTES, storedBytes, whatIsMissing } from "./stored-content";
import { touchStatements } from "./touch";
import { newId, now } from "./util";

export interface ItemRow {
  id: string;
  type: ItemType;
  url: string;
  title: string | null;
  author: string | null;
  /** The day the item says it was published (decision 327); older rows may lack the column. */
  published_on?: string | null;
  site: string | null;
  language: string | null;
  status: ItemStatus;
  error: string | null;
  shelf: Shelf;
  shelf_changed_at: number;
  shelf_changed_by: ShelfMover;
  touched_at: number;
  resurfaced_at: number | null;
  /** Stored as 'done' for an item read to the end (the column predates shelves). */
  progress: "unread" | "in_progress" | "done";
  reading_offset: number | null;
  reading_fraction: number;
  media_position: number | null;
  /** JSON: the places kept in the videos and recordings of the body, the newest last. */
  media_places: string;
  page: number | null;
  triage_score: number | null;
  not_for_publication: number;
  do_not_process: number;
  enrichment: EnrichmentStatus;
  created_at: number;
  updated_at: number;
}

/**
 * Pipeline stages with a job row (docs/architecture.md, "Capture and ingestion flow"). The stage
 * `media` has none of its own: its job is a `transcribe` job whose target is the address of the
 * video or recording in the body (decision 1053). Nor has the stage `picture`: its job is a `visual`
 * job whose target is the picture (`pictureTarget` in body-pictures.ts).
 */
export type Stage = "snapshot" | "extract" | "transcribe" | "enrich" | "connect" | "visual";

/** A running stage older than this is presumed dead (Queue consumers stop after 15 minutes). */
export const STAGE_LEASE_MS = 16 * 60 * 1000;

export const ITEM_COLUMNS =
  "id, type, url, title, author, published_on, site, language, status, error, shelf, shelf_changed_at, shelf_changed_by, touched_at, resurfaced_at, progress, reading_offset, reading_fraction, media_position, media_places, page, triage_score, not_for_publication, do_not_process, enrichment, created_at, updated_at";

/** Reading this share of an item or more counts as reaching its end ("Finished?"). */
export const FINISHED_FRACTION = 0.97;
const PROGRESS_ORDER: Progress[] = ["unread", "in_progress", "finished"];

/** Progress as stored: the column predates shelves and calls the end of an item 'done'. */
export function progressColumn(progress: Progress): ItemRow["progress"] {
  return progress === "finished" ? "done" : progress;
}

/**
 * An item as a member is answered it. A row from before a fault of ours was kept as a sentence
 * (decision 1167) still holds the error's words, and the answer says the sentence.
 */
export function toItem(row: ItemRow): Item {
  const item = shown(rowItem(row));
  return item.status === "failed" && isForMember(item.error) ? { ...item, refused: true } : item;
}

/** An item as its row holds it: what a change's record and an undo keep. */
export function rowItem(row: ItemRow): Item {
  return {
    id: row.id,
    type: row.type,
    url: row.url,
    title: row.title,
    author: row.author,
    publishedOn: row.published_on ?? null,
    site: row.site,
    language: row.language,
    status: row.status,
    error: row.error,
    shelf: row.shelf,
    shelfChangedAt: row.shelf_changed_at,
    shelfChangedBy: row.shelf_changed_by,
    touchedAt: row.touched_at,
    resurfaced: row.shelf === "stacks" && row.resurfaced_at !== null,
    progress: row.progress === "done" ? "finished" : row.progress,
    readingOffset: row.reading_offset,
    readingFraction: row.reading_fraction,
    mediaPosition: row.media_position,
    mediaPlaces: JSON.parse(row.media_places) as MediaPlace[],
    page: row.page,
    triageScore: row.triage_score,
    notForPublication: row.not_for_publication === 1,
    doNotProcess: row.do_not_process === 1,
    enrichment: row.enrichment,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Item fields as written to the change log (the same names as the API's Item). */
function itemFields(item: Item): Record<string, unknown> {
  const { id: _id, ...fields } = item;
  return fields;
}

export interface SnapshotRecord {
  id: string;
  key: string;
  captureMethod: "client" | "server";
  /** Where the content came from: what is derived from it keeps this (decision 999). */
  origin: Origin;
  contentHash: string;
  contentType: string;
  size: number;
}

/** What an item's content row holds, and the moment it was written: the mark of its version. */
interface StoredContent {
  blocks: Block[];
  extractor: ExtractorInfo;
  quality: number;
  trace: string | null;
  updatedAt: number;
}

/** Writes of an item's content that found it changed since they read it, before one gives up. */
const CONTENT_TRIES = 5;

/** Where a reading position is once the text around it changed; as it was when that is gone. */
function movedOffset(before: string, after: string, offset: number): number {
  const passage = { start: offset, end: Math.min(before.length, offset + 80) };
  return anchor(after, describe(before, passage))?.start ?? offset;
}

const HOUR_MS = 60 * 60 * 1000;
/** Waits before the first, second and third time: one, six and twenty-four hours in all. */
const WAITS_MS = [HOUR_MS, 5 * HOUR_MS, 18 * HOUR_MS];

/** When something that was tried again `times` times is next; null when it was enough. */
export function nextTry(times: number, at: number): number | null {
  const wait = WAITS_MS[times];
  return wait === undefined ? null : at + wait;
}

/** A content's trace, with the line that its end was left out. */
const cutTrace = (trace: string | null) =>
  JSON.stringify({ ...(JSON.parse(trace ?? "null") as object | null), cut: true });

export class Library {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  /**
   * Newest save first, or oldest (`order`), on one shelf or on all of them (the All view, Read included). `before` is
   * the `next` cursor of the previous page.
   */
  async listItems(
    limit = 100,
    before?: string,
    filter: {
      shelf?: Shelf | undefined;
      type?: ItemType | undefined;
      collection?: string | undefined;
      tag?: string | undefined;
      topic?: string | undefined;
      /** Only what was saved at this moment or later. */
      since?: number | undefined;
      /** Leaves out items marked "do not process" (decision 734). */
      skipWithheld?: boolean | undefined;
      /** Oldest is newest turned round, ties too, so both are read along the same index. */
      order?: ItemOrder | undefined;
    } = {},
  ): Promise<{ items: Item[]; next: string | null }> {
    const { shelf, type, collection, tag, topic, since, skipWithheld, order } = filter;
    const oldest = order === "oldest";
    // Without a cursor the list starts at its own end of time.
    const [beforeAt, beforeId] = before || !oldest ? parseCursor(before) : [-1, ""];
    const { results } = await this.db
      .prepare(
        `SELECT ${ITEM_COLUMNS} FROM items WHERE user_id = ? AND deleted_at IS NULL
         ${shelf ? "AND shelf = ?" : ""} ${type ? "AND type = ?" : ""}
         ${collection ? "AND id IN (SELECT ci.item_id FROM collection_items ci JOIN collections c ON c.id = ci.collection_id AND c.user_id = ci.user_id WHERE ci.user_id = ? AND ci.collection_id = ? AND ci.deleted_at IS NULL AND c.deleted_at IS NULL)" : ""}
         ${tag ? "AND id IN (SELECT item_id FROM item_tags WHERE user_id = ? AND tag_id = ? AND deleted_at IS NULL)" : ""}
         ${topic ? "AND id IN (SELECT item_id FROM item_topics WHERE user_id = ? AND topic_id = ? AND deleted_at IS NULL)" : ""}
         ${since === undefined ? "" : "AND created_at >= ?"} ${skipWithheld ? "AND do_not_process = 0" : ""}
         ${
           oldest
             ? "AND (created_at > ? OR (created_at = ? AND id < ?)) ORDER BY created_at, id DESC"
             : "AND (created_at < ? OR (created_at = ? AND id > ?)) ORDER BY created_at DESC, id"
         } LIMIT ?`,
      )
      .bind(
        this.userId,
        ...(shelf ? [shelf] : []),
        ...(type ? [type] : []),
        ...(collection ? [this.userId, collection] : []),
        ...(tag ? [this.userId, tag] : []),
        ...(topic ? [this.userId, topic] : []),
        ...(since === undefined ? [] : [since]),
        beforeAt,
        beforeAt,
        beforeId,
        limit + 1,
      )
      .all<ItemRow>();
    const items = results.slice(0, limit).map(toItem);
    const last = items.at(-1);
    return { items, next: results.length > limit && last ? `${last.createdAt}.${last.id}` : null };
  }

  /**
   * How many items each Library view holds, and how many wait in Deleted. Those are in no view,
   * but a library whose items are all there is not one that holds nothing (decision 848). One
   * statement, answered from the index `items_shelf_counts` in its own order: grouped by anything
   * the index does not sort by, every row is read a second time to be sorted (issue #505). What is being deleted for
   * good is in Deleted no more (decision 1516): those few are counted through their own index.
   */
  async shelfCounts(): Promise<ShelfCounts> {
    const { results } = await this.db
      .prepare(
        `SELECT shelf, COUNT(*) AS n, COUNT(deleted_at) AS gone,
           (SELECT COUNT(*) FROM items INDEXED BY items_purging
            WHERE user_id = ?1 AND purging_at IS NOT NULL) AS going
         FROM items WHERE user_id = ?1 GROUP BY shelf`,
      )
      .bind(this.userId)
      .all<{ shelf: Shelf; n: number; gone: number; going: number }>();
    const counts: ShelfCounts = {
      reading: 0,
      reference: 0,
      stacks: 0,
      done: 0,
      all: 0,
      deleted: 0,
    };
    for (const row of results) {
      counts.deleted += row.gone;
      counts[row.shelf] = row.n - row.gone;
      counts.all += row.n - row.gone;
    }
    counts.deleted -= results[0]?.going ?? 0;
    return counts;
  }

  /**
   * The owner moves an item to a shelf: Read, Archive, Keep as reference or Back to
   * Reading. It counts as touching the item, and is recorded as a behaviour event for the
   * interest profile. Moving it back undoes it. `made` is when the owner did it: one sent late
   * leaves a move the owner made since then, and not one the app made (decision 1106).
   */
  async moveToShelf(itemId: string, shelf: Shelf, made?: number): Promise<Item | null> {
    const item = await this.getItem(itemId);
    if (!item) return null;
    const at = now();
    const movedAt = made ?? at;
    if (item.shelfChangedBy === "owner" && item.shelfChangedAt > movedAt) return item;
    if (item.shelf === shelf) return item;
    await this.db.batch([
      ...this.shelfStatements(itemId, shelf, "owner", at, movedAt),
      this.event(SHELF_EVENT[shelf], itemId, at, { from: item.shelf }),
      // Read and Reference raise an item's weight as evidence: its pages take it in again.
      ...(shelf === "done" || shelf === "reference"
        ? pendingStatements(this.db, this.userId, "item", itemId, `moved to ${shelf}`, at)
        : []),
    ]);
    return {
      ...item,
      shelf,
      shelfChangedAt: movedAt,
      shelfChangedBy: "owner",
      touchedAt: at,
      resurfaced: false,
      updatedAt: at,
    };
  }

  /**
   * Statements that put an item on a shelf. A move by the owner touches the item; any move clears
   * a resurfacing mark.
   */
  shelfStatements(
    itemId: string,
    shelf: Shelf,
    by: ShelfMover,
    at: number,
    movedAt = at,
  ): D1PreparedStatement[] {
    const touched = by === "owner";
    return [
      this.db
        .prepare(
          `UPDATE items SET shelf = ?, shelf_changed_at = ?, shelf_changed_by = ?, resurfaced_at = NULL,
           ${touched ? "touched_at = ?," : ""} updated_at = ? WHERE user_id = ? AND id = ?`,
        )
        .bind(shelf, movedAt, by, ...(touched ? [at] : []), at, this.userId, itemId),
      changeRow(this.db, this.userId, "item", itemId, {
        shelf,
        shelfChangedAt: movedAt,
        shelfChangedBy: by,
        resurfaced: false,
        ...(touched ? { touchedAt: at } : {}),
        updatedAt: at,
      }),
    ];
  }

  /** Statements that record the owner touching an item (the 30-day aging rule). */
  touchStatements(itemId: string, at: number): D1PreparedStatement[] {
    return touchStatements(this.db, this.userId, itemId, at);
  }

  async getItem(id: string): Promise<Item | null> {
    const row = await this.db
      .prepare(
        `SELECT ${ITEM_COLUMNS} FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL`,
      )
      .bind(this.userId, id)
      .first<ItemRow>();
    return row ? toItem(row) : null;
  }

  /**
   * Creates an item, its first pipeline job, its change-log row and the "saved" event in one
   * transaction. An upload passes its type and a title (the file's name); a save from elsewhere
   * in the library (a feed entry) names where it came from, kept on the "saved" event.
   *
   * Past the member's saves for the day it makes nothing and throws `DayFull` (fair use, decision
   * 841). The day is asked here because only here is a save known to be new: every door finds the
   * page the member already keeps first, and answers with that item on any day. The save is held
   * in the register's ledger first (`holdSave`), which is not where a library in a store is, and
   * the hold is given back when the item was not made.
   */
  async createItem(
    given: string,
    options: {
      type?: ItemType;
      title?: string;
      origin?: Record<string, string>;
      /** More statements for the same transaction, such as an activity record (decision 172). */
      extra?: (item: Item) => D1PreparedStatement[];
      /** The new item's id, when the caller has claimed something for it first. */
      id?: string;
    } = {},
  ): Promise<Item> {
    const at = now();
    const url = savedAddress(given);
    const type = options.type ?? itemTypeForUrl(url);
    const item: Item = {
      id: options.id ?? newId(),
      type,
      url,
      title: options.title ?? null,
      author: null,
      publishedOn: null,
      site: siteOf(url) || null,
      language: null,
      status: "queued",
      error: null,
      shelf: shelfForType(type),
      shelfChangedAt: at,
      shelfChangedBy: "system",
      touchedAt: at,
      resurfaced: false,
      progress: "unread",
      readingOffset: null,
      readingFraction: 0,
      mediaPosition: null,
      mediaPlaces: [],
      page: null,
      triageScore: null,
      notForPublication: false,
      doNotProcess: false,
      enrichment: "pending",
      createdAt: at,
      updatedAt: at,
    };
    // Held last, once the item is worked out, so nothing between the hold and the batch can
    // throw outside the block that gives it back.
    const register = registerOf(this.db);
    const held = await holdSave(register, this.userId, at);
    if (held === null) throw new DayFull();
    // The statements are made inside as well: one that throws while it is made gives the hold back.
    try {
      await this.db.batch([
        this.db
          .prepare(
            "INSERT INTO items (id, user_id, type, url, title, site, status, shelf, shelf_changed_at, shelf_changed_by, touched_at, type_settled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'system', ?, ?, ?, ?)",
          )
          .bind(
            item.id,
            this.userId,
            item.type,
            url,
            item.title,
            item.site,
            item.status,
            item.shelf,
            at,
            at,
            type === "article" ? 0 : 1,
            at,
            at,
          ),
        ...indexStatements(this.db, this.userId, "item", item.id, item.id, item.title ?? "", url),
        // Every item has its source page from the moment it is saved (decision 214).
        ...sourcePageInsert(this.db, this.userId, item.id, item.title?.trim() || url, at),
        changeRow(this.db, this.userId, "item", item.id, itemFields(item)),
        this.jobRow(item.id, "snapshot", "queued", at),
        this.db
          .prepare(
            "INSERT INTO events (id, user_id, kind, target_type, target_id, data, created_at) VALUES (?, ?, 'saved', 'item', ?, ?, ?)",
          )
          .bind(
            newId(),
            this.userId,
            item.id,
            options.origin ? JSON.stringify(options.origin) : null,
            at,
          ),
        ...(options.extra?.(item) ?? []),
      ]);
    } catch (error) {
      // A failure can be of the answer alone (a call to a store that was lost on its way back),
      // with the item made. So the hold is given back only once the library says the item is
      // not there: when it cannot say, the hold stays, which errs on the side of the limit.
      const made = await this.db
        .prepare("SELECT 1 AS made FROM items WHERE user_id = ? AND id = ?")
        .bind(this.userId, item.id)
        .first<{ made: number }>()
        .then((row) => row !== null)
        .catch(() => true);
      if (!made) await releaseSave(register, this.userId, held).catch(() => {});
      throw error;
    }
    return item;
  }

  /**
   * What a save does with an address the owner already keeps, so one page is one item (decisions
   * 466, 706 and 752): `recapture` an item to capture again, `same` an item answered as it is, or
   * null when the page is not kept and the save makes a new item. `carriesPage` says the save
   * brought the page itself (the extension). `exceptId` is an item that does not count: the one
   * the save is made for, when it may be at the same address.
   */
  async savedPage(
    url: string,
    carriesPage: boolean,
    exceptId?: string,
  ): Promise<{ action: "recapture" | "same"; item: Item; fetched: boolean } | null> {
    const sites = pageSites(url);
    if (!sites.length) return null;
    const key = pageKey(url);
    // A video and a post have addresses on several sites, and a page one for phones (`pageSites`).
    // Every item of the site is looked at, not only the newest: a page kept long ago on a site
    // with many items (X, YouTube) is still the one item for its address.
    const rows = await this.db
      .prepare(
        `SELECT id, url, status FROM items
         WHERE user_id = ? AND site IN (${sites.map(() => "?").join(", ")}) AND deleted_at IS NULL
         ORDER BY created_at DESC`,
      )
      .bind(this.userId, ...sites)
      .all<{ id: string; url: string; status: ItemStatus }>();
    const row = rows.results.find((r) => r.id !== exceptId && pageKey(r.url) === key);
    if (!row) return null;
    const capture = await this.db
      .prepare(
        `SELECT capture_method || ' ' || content_type AS capture FROM snapshots
         WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL
         ORDER BY created_at DESC LIMIT 1`,
      )
      .bind(this.userId, row.id)
      .first<{ capture: string }>();
    const [method, type] = (capture?.capture ?? "").split(" ");
    // A failed item is tried again, with the browser's page or by the server (a page saved while
    // a bot check showed, a site that was down). A ready one whose page the server fetched takes
    // the browser's page (decision 466).
    const recapture =
      row.status === "failed" ||
      (carriesPage && row.status === "ready" && method === "server" && type === "text/html");
    // Anything else is answered as it is. A ready item from the browser, or a file the server
    // stored: the toolbar button is also how the owner brings back highlights, and every load of
    // a page differs a little, so a click must neither copy nor re-read it (#266). A link saved
    // twice, and an item still in the pipeline (a second click a moment after the first): a
    // second item would be a copy (#340).
    const item = await this.getItem(row.id);
    // Whether what it holds is a page the server fetched, which the server may fetch again.
    const fetched = row.status === "ready" && method === "server" && type === "text/html";
    return item ? { action: recapture ? "recapture" : "same", item, fetched } : null;
  }

  /**
   * Puts a finished item back at the start of the pipeline, for a new capture of its page. The
   * item is claimed with a conditional update, so of two saves at once only one takes it. Returns
   * false when it was no longer finished.
   */
  async restartCapture(itemId: string): Promise<boolean> {
    const at = now();
    // The claim, its change row and its job row in one batch; the rows are written only if the
    // claim took, so a failed write leaves no item queued without a job to recover it.
    const took = {
      sql: "EXISTS (SELECT 1 FROM items WHERE user_id = ? AND id = ? AND status = 'queued' AND updated_at = ?)",
      bind: [this.userId, itemId, at],
    };
    const [claim] = await this.db.batch([
      this.db
        .prepare(
          // The new capture is enriched again (issue #260): a page first saved as a paywall's stub
          // would otherwise keep the stub's summary, tags and Topics. "Do not process" stays.
          "UPDATE items SET status = 'queued', error = NULL, enrichment = CASE WHEN do_not_process = 1 THEN enrichment ELSE 'pending' END, updated_at = ? WHERE user_id = ? AND id = ? AND status IN ('ready', 'failed') RETURNING id",
        )
        .bind(at, this.userId, itemId),
      changeRow(
        this.db,
        this.userId,
        "item",
        itemId,
        { status: "queued", error: null, updatedAt: at },
        "upsert",
        took,
      ),
      this.db
        .prepare(
          `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, created_at, updated_at)
           SELECT ?, ?, ?, 'snapshot', '', 'queued', ?, ? WHERE ${took.sql}
           ON CONFLICT (item_id, stage, target_id) DO UPDATE SET status = excluded.status,
             updated_at = excluded.updated_at, attempts = 0, error = NULL, again = 0, again_at = NULL`,
        )
        .bind(newId(), this.userId, itemId, at, at, ...took.bind),
    ]);
    return Boolean(claim?.results.length);
  }

  /** Ends an item's capture without one: it says why, and its job is gone. */
  async endCapture(itemId: string, why: string): Promise<void> {
    await this.db.batch(this.itemUpdate(itemId, { status: "failed", error: why }, now()));
    await this.forgetJob(itemId, "snapshot", "");
  }

  /** Takes back `endCapture`: the stage that called it goes on, or fails for a reason of its own. */
  async goOnWithCapture(itemId: string): Promise<void> {
    const at = now();
    await this.db.batch([
      ...this.itemUpdate(itemId, { status: "queued", error: null }, at),
      this.jobRow(itemId, "snapshot", "running", at),
    ]);
  }

  /** Puts an item back as it was before a restarted capture that could not be started. */
  async abandonRestart(item: Pick<Item, "id" | "status" | "error" | "enrichment">): Promise<void> {
    const at = now();
    await this.db.batch([
      // restartCapture set the enrichment to pending; nothing will run it now.
      ...this.itemUpdate(
        item.id,
        { status: item.status, error: item.error, enrichment: item.enrichment },
        at,
      ),
      this.jobUpdate(
        item.id,
        "snapshot",
        item.status === "ready" ? "done" : "failed",
        item.error,
        at,
      ),
    ]);
  }

  /**
   * The item the member keeps of the file with this hash, the newest first; not one in Deleted. A
   * link whose file could not be read is none: its address is read again, so the file the member
   * brings would be lost.
   */
  async itemOfFile(hash: string): Promise<Item | null> {
    const row = await this.db
      .prepare(
        `SELECT s.item_id AS id FROM snapshots s JOIN items i ON i.id = s.item_id AND i.user_id = s.user_id
         WHERE s.user_id = ? AND s.content_hash = ? AND s.deleted_at IS NULL AND i.deleted_at IS NULL
           AND (i.status <> 'failed' OR i.url LIKE 'upload:%')
         ORDER BY s.created_at DESC LIMIT 1`,
      )
      .bind(this.userId, hash)
      .first<{ id: string }>();
    return row && this.getItem(row.id);
  }

  async getSnapshot(itemId: string): Promise<SnapshotRecord | null> {
    const row = await this.db
      .prepare(
        "SELECT id, r2_key, capture_method, origin, content_hash, content_type, size FROM snapshots WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .bind(this.userId, itemId)
      .first<{
        id: string;
        r2_key: string;
        capture_method: "client" | "server";
        origin: Origin;
        content_hash: string;
        content_type: string;
        size: number;
      }>();
    return row
      ? {
          id: row.id,
          key: row.r2_key,
          captureMethod: row.capture_method,
          origin: row.origin,
          contentHash: row.content_hash,
          contentType: row.content_type,
          size: row.size,
        }
      : null;
  }

  /**
   * Where an item's content came from: its newest snapshot's origin, and `private` while it has
   * none or once any snapshot it keeps is private. A page the member's own browser gave is never
   * outweighed by a read of ours, whichever came last. Whatever is made from the content (its
   * text, a transcript, a summary) has this origin too, so a stage asks here before it asks
   * shared work (decision 999).
   */
  async origin(itemId: string): Promise<Origin> {
    const row = await this.db
      .prepare(
        `SELECT origin,
                EXISTS (SELECT 1 FROM snapshots p WHERE p.user_id = s.user_id AND p.item_id = s.item_id
                          AND p.deleted_at IS NULL AND p.origin = 'private') AS private
         FROM snapshots s
         WHERE s.user_id = ? AND s.item_id = ? AND s.deleted_at IS NULL
         ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1`,
      )
      .bind(this.userId, itemId)
      .first<{ origin: Origin; private: number }>();
    return !row || row.private ? "private" : row.origin;
  }

  /** The row of a file or page that is stored, and its line in the change log. */
  snapshotRow(
    itemId: string,
    snapshot: Omit<SnapshotRecord, "id">,
    at = now(),
  ): D1PreparedStatement[] {
    const id = newId();
    return [
      this.db
        .prepare(
          "INSERT INTO snapshots (id, user_id, item_id, r2_key, capture_method, origin, content_hash, content_type, size, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          id,
          this.userId,
          itemId,
          snapshot.key,
          snapshot.captureMethod,
          snapshot.origin,
          snapshot.contentHash,
          snapshot.contentType,
          snapshot.size,
          at,
          at,
        ),
      changeRow(this.db, this.userId, "snapshot", id, {
        itemId,
        captureMethod: snapshot.captureMethod,
        contentHash: snapshot.contentHash,
        contentType: snapshot.contentType,
        size: snapshot.size,
        createdAt: at,
        updatedAt: at,
      }),
    ];
  }

  /** Records the stored snapshot, moves the item on to extraction and queues that job. */
  async recordSnapshot(
    itemId: string,
    {
      type,
      movedTo,
      recorded,
      ...snapshot
    }: Omit<SnapshotRecord, "id"> & {
      /** Set when what came is not what the address said: an article is open until the content settles it. */
      type?: ItemType;
      /** The address the item is kept under from now on (decision 1871). */
      movedTo?: string | null;
      /** The row is there already: an upload's is written with its item (`snapshotRow`). */
      recorded?: boolean;
    },
  ): Promise<void> {
    const at = now();
    await this.db.batch([
      ...(recorded ? [] : this.snapshotRow(itemId, snapshot, at)),
      ...this.itemUpdate(
        itemId,
        {
          status: "extracting",
          ...(type ? { type } : {}),
          ...(movedTo ? { url: movedTo, site: siteOf(movedTo) || null } : {}),
        },
        at,
      ),
      ...(type
        ? [
            this.db
              .prepare("UPDATE items SET type_settled = ? WHERE user_id = ? AND id = ?")
              .bind(type === "article" ? 0 : 1, this.userId, itemId),
          ]
        : []),
      this.jobUpdate(itemId, "snapshot", "done", null, at),
      this.jobRow(itemId, "extract", "queued", at),
    ]);
  }

  /** The content row as it is stored, of an item in Deleted too. */
  private async storedContent(itemId: string): Promise<StoredContent | null> {
    const row = await this.db
      .prepare(
        "SELECT blocks, extractor_name, extractor_version, quality, trace, updated_at FROM contents WHERE user_id = ? AND item_id = ?",
      )
      .bind(this.userId, itemId)
      .first<{
        blocks: string;
        extractor_name: string;
        extractor_version: string;
        quality: number;
        trace: string | null;
        updated_at: number;
      }>();
    return (
      row && {
        blocks: JSON.parse(row.blocks) as Block[],
        extractor: { name: row.extractor_name, version: row.extractor_version },
        quality: row.quality,
        trace: row.trace,
        updatedAt: row.updated_at,
      }
    );
  }

  /**
   * Writes content that was made from the content there was. Transcripts of one body are made side
   * by side, and beside a new extraction, so a batch that finds the row changed since it was read
   * fails whole (`contentUnchanged`), and is made again from what is there now.
   */
  private async fromStored<T>(
    itemId: string,
    write: (stored: StoredContent | null) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await write(await this.storedContent(itemId));
      } catch (error) {
        const changed = /NOT NULL constraint failed: (contents\.blocks|items\.url)/.test(
          String(error),
        );
        if (!changed || attempt >= CONTENT_TRIES) throw error;
      }
    }
  }

  /** The first statement of such a batch: it breaks the batch when the row is another by now. */
  private contentUnchanged(itemId: string, stored: StoredContent | null): D1PreparedStatement {
    return this.db
      .prepare(
        "UPDATE contents SET blocks = NULL WHERE user_id = ? AND item_id = ? AND updated_at IS NOT ?",
      )
      .bind(this.userId, itemId, stored?.updatedAt ?? null);
  }

  /** The same for the item's kept places: two players can save theirs at once. */
  private placesUnchanged(itemId: string, stored: MediaPlace[]): D1PreparedStatement {
    return this.db
      .prepare("UPDATE items SET url = NULL WHERE user_id = ? AND id = ? AND media_places <> ?")
      .bind(this.userId, itemId, JSON.stringify(stored));
  }

  /**
   * Puts the transcript of the videos and recordings at `src` in the item's content, ends its job
   * in the same batch, and has the item enriched (again), so its summary knows what is said. The
   * item's status is left alone: its page may be on its way through the pipeline once more.
   */
  async recordTranscript(itemId: string, src: string, transcript: Block[]): Promise<void> {
    await this.fromStored(itemId, async (stored) => {
      const at = Math.max(now(), (stored?.updatedAt ?? 0) + 1);
      const item = await this.db
        .prepare(
          "SELECT enrichment, do_not_process, reading_offset FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL",
        )
        .bind(this.userId, itemId)
        .first<{
          enrichment: EnrichmentStatus;
          do_not_process: number;
          reading_offset: number | null;
        }>();
      // The item, or the block, went while the transcript was made.
      if (!item || !stored || !mediaOf(stored.blocks).some((block) => block.src === src)) {
        await this.jobDone(itemId, "transcribe", at, src).run();
        return;
      }
      // A transcript gets the room the item's own words leave (decision 1882).
      const room = MAX_CONTENT_BYTES - storedBytes(withTranscript(stored.blocks, src, []));
      const said = fitBlocks(transcript, room);
      const blocks = withTranscript(stored.blocks, src, said.blocks);
      const text = contentText(blocks);
      const enrich = item.do_not_process !== 1;
      const place = item.reading_offset
        ? movedOffset(contentText(stored.blocks), text, item.reading_offset)
        : item.reading_offset;
      const fields = {
        ...(enrich ? { enrichment: "pending" as const } : {}),
        ...(place !== item.reading_offset ? { readingOffset: place } : {}),
      };
      await this.db.batch([
        this.contentUnchanged(itemId, stored),
        // Added to what is indexed, which holds the item's summary and tags too.
        appendToItemIndex(this.db, this.userId, itemId, contentText(said.blocks)),
        ...(enrich ? [this.jobRow(itemId, "enrich", "queued", at)] : []),
        ...this.contentWrite(
          itemId,
          { ...stored, blocks, ...(said.cut ? { trace: cutTrace(stored.trace) } : {}) },
          at,
        ),
        ...(Object.keys(fields).length ? this.itemUpdate(itemId, fields, at) : []),
        this.jobDone(itemId, "transcribe", at, src),
        ...(await new Highlights(this.db, this.userId).reanchorStatements(
          itemId,
          text,
          at,
          blocks,
        )),
      ]);
    });
  }

  /**
   * Puts the description of the pictures at `src` in the item's content (decision 1065), ends its
   * job in the same batch, and has the item enriched (again), so its summary knows what they show.
   * The text model is as it was, so no highlight and no reading place moves.
   */
  async recordDescription(
    itemId: string,
    src: string,
    target: string,
    description: string,
  ): Promise<void> {
    await this.fromStored(itemId, async (stored) => {
      const at = Math.max(now(), (stored?.updatedAt ?? 0) + 1);
      const item = await this.getItem(itemId);
      // The item, or the picture, went while the description was made.
      if (!item || !stored || !picturesOf(stored.blocks).some((block) => block.src === src)) {
        await this.jobDone(itemId, "visual", at, target).run();
        return;
      }
      const described = withDescription(stored.blocks, src, description);
      // No room for it beside the text: the picture stays without (decision 1882).
      if (storedBytes(described) > MAX_CONTENT_BYTES) {
        await this.jobDone(itemId, "visual", at, target).run();
        return;
      }
      const enrich = !item.doNotProcess;
      await this.db.batch([
        this.contentUnchanged(itemId, stored),
        appendToItemIndex(this.db, this.userId, itemId, description),
        ...(enrich
          ? [
              this.jobRow(itemId, "enrich", "queued", at),
              ...this.itemUpdate(itemId, { enrichment: "pending" }, at),
            ]
          : []),
        ...this.contentWrite(itemId, { ...stored, blocks: described }, at),
        this.jobDone(itemId, "visual", at, target),
      ]);
    });
  }

  /**
   * Whether words the item's summary should know wait or are being made: a transcript of the item
   * or of something in its body, or the description of a picture in it. An item's own visual pass
   * comes after its summary, and is not one of them.
   */
  async wordsUnderWay(itemId: string): Promise<boolean> {
    const row = await this.db
      .prepare(
        // `+` keeps SQLite from the index by member, which reads every job there ever was; the
        // item's own are a handful (#831).
        "SELECT 1 FROM jobs WHERE +user_id = ? AND item_id = ? AND (stage = 'transcribe' OR (stage = 'visual' AND target_id <> '')) AND status IN ('queued', 'running') LIMIT 1",
      )
      .bind(this.userId, itemId)
      .first();
    return row !== null;
  }

  /** Takes a claimed stage's job away, as if it had never been queued. */
  async forgetJob(itemId: string, stage: Stage, target: string): Promise<void> {
    await this.db
      .prepare("DELETE FROM jobs WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = ?")
      .bind(this.userId, itemId, stage, target)
      .run();
  }

  /** Statements that store content, with its change row. */
  private contentWrite(
    itemId: string,
    content: Omit<StoredContent, "updatedAt">,
    at: number,
  ): D1PreparedStatement[] {
    return [
      this.db
        .prepare(
          `INSERT INTO contents (id, user_id, item_id, blocks, extractor_name, extractor_version, quality, trace, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (item_id) DO UPDATE SET blocks = excluded.blocks, extractor_name = excluded.extractor_name,
             extractor_version = excluded.extractor_version, quality = excluded.quality, trace = excluded.trace,
             updated_at = excluded.updated_at, deleted_at = NULL`,
        )
        .bind(
          // One content row per item, so the content's identifier is the item's: concurrent
          // writers can never log an identifier other than the stored one.
          itemId,
          this.userId,
          itemId,
          JSON.stringify(content.blocks),
          content.extractor.name,
          content.extractor.version,
          content.quality,
          content.trace,
          at,
          at,
        ),
      // Bodies download on demand (docs/architecture.md, "Sync"), so the change carries metadata only.
      changeRow(this.db, this.userId, "content", itemId, {
        itemId,
        extractor: content.extractor,
        quality: content.quality,
        updatedAt: at,
      }),
    ];
  }

  /**
   * Stores the canonical content (replacing any earlier extraction) and marks the item ready. A
   * video or a recording in it keeps the transcript it had (decision 1049), and a picture its
   * description (decision 1065): this is the one place where that is seen to, whoever writes the
   * content.
   */
  async recordContent(
    itemId: string,
    content: {
      blocks: Block[];
      extractor: ExtractorInfo;
      quality: number;
      trace: unknown;
      title: string | null;
      author: string | null;
      /** The day the page says it was published; documents and media give none. */
      published?: string | null;
      language: string | null;
      /** Set when the extractor decided the item's type (a site extractor). */
      type?: ItemType | null;
      /** A PDF's page layout: highlights get their rectangles from it. */
      layout?: PdfLayout | null;
    },
  ): Promise<{ enrich: boolean }> {
    return this.fromStored(itemId, (stored) => {
      const before = stored?.blocks ?? [];
      const { blocks, cut } = fitBlocks(
        keepDescriptions(keepTranscripts(content.blocks, before), before),
      );
      const trace = cut ? { ...(content.trace as object | null), cut } : content.trace;
      return this.replaceContent(itemId, { ...content, blocks, trace }, stored);
    });
  }

  private async replaceContent(
    itemId: string,
    content: Parameters<Library["recordContent"]>[1],
    stored: StoredContent | null,
  ): Promise<{ enrich: boolean }> {
    const at = Math.max(now(), (stored?.updatedAt ?? 0) + 1);
    const state = await this.db
      .prepare(
        "SELECT shelf, shelf_changed_by, do_not_process, enrichment, media_places FROM items WHERE user_id = ? AND id = ?",
      )
      .bind(this.userId, itemId)
      .first<{
        shelf: Shelf;
        shelf_changed_by: ShelfMover;
        do_not_process: number;
        enrichment: EnrichmentStatus;
        media_places: string;
      }>();
    const text = contentText(content.blocks);
    // A place in a video or a recording the content no longer holds goes (decision 1055).
    const places = JSON.parse(state?.media_places ?? "[]") as MediaPlace[];
    const addresses = new Set(mediaOf(content.blocks).map((block) => block.src));
    const held = places.filter((place) => addresses.has(place.src));
    // Enrichment runs once per item; an item marked "do not process" is never sent to a model. One
    // that was passed over for want of words, or while it was marked, has its turn now.
    const enrichment: EnrichmentStatus | null =
      state?.do_not_process === 1
        ? "skipped"
        : state && state.enrichment !== "done"
          ? "pending"
          : null;
    const settled = content.type
      ? [
          this.db
            .prepare("UPDATE items SET type_settled = 1 WHERE user_id = ? AND id = ?")
            .bind(this.userId, itemId),
        ]
      : [];
    // Highlights made on earlier content move to the same passage in the new content.
    const reanchored = await new Highlights(this.db, this.userId).reanchorStatements(
      itemId,
      text,
      at,
      content.blocks,
      content.layout ?? null,
    );
    const entry = await itemEntry(this.db, this.userId, itemId, {
      title: content.title,
      blocks: content.blocks,
      // What is made again is added when it is there.
      ...(enrichment === "pending" ? { enriched: false } : {}),
    });
    await this.db.batch([
      this.contentUnchanged(itemId, stored),
      this.placesUnchanged(itemId, places),
      ...settled,
      ...entry,
      ...(enrichment === "pending" ? [this.jobRow(itemId, "enrich", "queued", at)] : []),
      ...this.contentWrite(itemId, { ...content, trace: JSON.stringify(content.trace) }, at),
      ...this.itemUpdate(
        itemId,
        {
          status: "ready",
          error: null,
          title: content.title,
          author: content.author,
          ...(content.published !== undefined ? { publishedOn: content.published } : {}),
          language: content.language,
          ...(content.type ? { type: content.type } : {}),
          ...(enrichment ? { enrichment } : {}),
          ...(held.length < places.length ? { mediaPlaces: held } : {}),
        },
        at,
      ),
      // A site extractor that found a repo or tool settles the shelf the save chose by type.
      ...(content.type && state && state.shelf_changed_by === "system"
        ? this.systemShelf(itemId, state.shelf, content.type, at)
        : []),
      this.jobUpdate(itemId, "extract", "done", null, at),
      ...reanchored,
    ]);
    return { enrich: enrichment === "pending" };
  }

  /**
   * Sets the flags the owner controls: "not for publication" and "do not process". One that was set
   * again after `made` stays as it is (decision 1430).
   */
  async update(itemId: string, update: ItemUpdate, made?: number): Promise<Item | null> {
    const at = now();
    const setAt = made ?? at;
    // The look at when it was set and the change are one statement, so of two at once the later
    // choice stays whichever is written last.
    const columns = {
      notForPublication: "not_for_publication",
      doNotProcess: "do_not_process",
    };
    const statements = (["notForPublication", "doNotProcess"] as const).flatMap((flag) => {
      const value = update[flag];
      if (value === undefined) return [];
      const column = columns[flag];
      return [
        this.db
          .prepare(
            `UPDATE items SET ${column} = ?1, ${column}_set_at = ?2, updated_at = ?3
             WHERE user_id = ?4 AND id = ?5 AND deleted_at IS NULL AND COALESCE(${column}_set_at, 0) <= ?2`,
          )
          .bind(value ? 1 : 0, setAt, at, this.userId, itemId),
        changeRow(
          this.db,
          this.userId,
          "item",
          itemId,
          { [flag]: value, updatedAt: at },
          "upsert",
          CHANGED_ROW,
        ),
      ];
    });
    if (statements.length > 0) await this.db.batch(statements);
    return this.getItem(itemId);
  }

  /** Statements that have the item enriched (again); the caller sends the message. */
  enrichAgain(itemId: string, at = now()): D1PreparedStatement[] {
    return [
      ...this.itemUpdate(itemId, { enrichment: "pending" }, at),
      this.jobRow(itemId, "enrich", "queued", at),
    ];
  }

  /**
   * Statements that write enrichment's item fields. When enrichment settles the type, an item the
   * owner has not moved goes to that type's shelf (a page that turns out to be a tool: Reference).
   */
  async enrichmentUpdate(
    itemId: string,
    fields: {
      type?: ItemType;
      triageScore?: number | null;
      enrichment: EnrichmentStatus;
    },
    at: number,
  ): Promise<D1PreparedStatement[]> {
    const row = await this.db
      .prepare("SELECT shelf, shelf_changed_by FROM items WHERE user_id = ? AND id = ?")
      .bind(this.userId, itemId)
      .first<{ shelf: Shelf; shelf_changed_by: ShelfMover }>();
    return [
      ...this.itemUpdate(itemId, fields, at),
      ...(fields.type && row?.shelf_changed_by === "system"
        ? this.systemShelf(itemId, row.shelf, fields.type, at)
        : []),
    ];
  }

  /** Moves an item the system shelved at save to the shelf its settled type belongs on. */
  private systemShelf(
    itemId: string,
    current: Shelf,
    type: ItemType,
    at: number,
  ): D1PreparedStatement[] {
    const shelf = shelfForType(type);
    if (shelf === current || (current !== "reading" && current !== "reference")) return [];
    return this.shelfStatements(itemId, shelf, "system", at);
  }

  /**
   * Saves where the owner is in an item: the scroll offset, the playback position or the PDF page,
   * and the share done. Progress follows the fraction and never goes back on its own; an explicit
   * `progress` sets it either way. It never changes the item's shelf (decision 206). Reading
   * further counts as touching the item. `made` is when the owner was there: a place sent late does
   * not undo a later one (decision 1106).
   */
  async saveProgress(itemId: string, update: ProgressUpdate, made?: number): Promise<Item | null> {
    const item = await this.getItem(itemId);
    if (!item) return null;
    const placeAt = made ?? now();
    if (await this.placedSince(itemId, placeAt)) return item;
    const read: Progress =
      update.fraction >= FINISHED_FRACTION
        ? "finished"
        : update.fraction > 0 || (update.offset ?? 0) > 0 || (update.position ?? 0) > 0
          ? "in_progress"
          : "unread";
    const progress =
      update.progress ??
      (PROGRESS_ORDER.indexOf(read) > PROGRESS_ORDER.indexOf(item.progress) ? read : item.progress);
    const at = now();
    const position = {
      ...(update.offset !== undefined ? { readingOffset: update.offset } : {}),
      ...(update.position !== undefined ? { mediaPosition: update.position } : {}),
      ...(update.page !== undefined ? { page: update.page } : {}),
    };
    const statements = [
      ...this.itemUpdate(
        itemId,
        { progress, readingFraction: update.fraction, ...position },
        at,
        placeAt,
      ),
      ...this.touchStatements(itemId, at),
    ];
    if (progress !== item.progress)
      statements.push(this.event("progress", itemId, at, { from: item.progress, to: progress }));
    await this.db.batch(statements);
    return {
      ...item,
      progress,
      readingFraction: update.fraction,
      ...position,
      touchedAt: at,
      updatedAt: at,
    };
  }

  /** Whether the owner's place in an item was noted after this moment. */
  private async placedSince(itemId: string, at: number): Promise<boolean> {
    const row = await this.db
      .prepare("SELECT 1 FROM items WHERE user_id = ? AND id = ? AND place_at > ?")
      .bind(this.userId, itemId, at)
      .first();
    return row !== null;
  }

  /**
   * Saves where the member is in a video or a recording of the body that is ten minutes or longer
   * (decision 1055). "absent" when the item, or a block at that address in it, is not there, and
   * "short" for one that keeps no place. Listening on touches the item, as reading further does,
   * and moves neither its progress nor its shelf. `made` is when the member was there: a place
   * sent late does not undo a later one (decision 1106).
   */
  async savePlace(
    itemId: string,
    update: PlaceUpdate,
    made?: number,
  ): Promise<Item | "absent" | "short"> {
    return this.fromStored(itemId, async (stored) => {
      const item = await this.getItem(itemId);
      const block = mediaOf(stored?.blocks ?? []).find((media) => media.src === update.src);
      if (!item || !block) return "absent";
      if (Math.max(block.duration ?? 0, update.duration ?? 0) < LONG_MEDIA_SECONDS) return "short";
      const at = now();
      const setAt = made ?? at;
      const kept = item.mediaPlaces.find((place) => place.src === update.src);
      if (kept?.setAt !== undefined && kept.setAt > setAt) return item;
      const mediaPlaces = withPlace(item.mediaPlaces, {
        src: update.src,
        at: Math.round(update.at * 10) / 10,
        setAt,
      });
      await this.db.batch([
        this.contentUnchanged(itemId, stored),
        this.placesUnchanged(itemId, item.mediaPlaces),
        ...this.itemUpdate(itemId, { mediaPlaces }, at),
        ...this.touchStatements(itemId, at),
      ]);
      return { ...item, mediaPlaces, touchedAt: at, updatedAt: at };
    });
  }

  /**
   * Records that the owner opened an item, which touches it. Opening an archived item the Librarian
   * resurfaced returns it to Reading (decision 207). `made` is when it was opened: one sent late
   * touches the item then, and not at all when it was touched since (decision 1106).
   */
  async recordOpened(itemId: string, made?: number): Promise<Item | null> {
    const item = await this.getItem(itemId);
    if (!item) return null;
    const at = now();
    const opened = made ?? at;
    const statements = [
      this.event("opened", itemId, opened),
      ...this.touchStatements(itemId, opened),
    ];
    if (item.resurfaced)
      statements.push(
        ...this.shelfStatements(itemId, "reading", "owner", at),
        this.event("returned", itemId, at, { from: "stacks", resurfaced: true }),
      );
    await this.db.batch(statements);
    return item.resurfaced
      ? {
          ...item,
          shelf: "reading",
          shelfChangedAt: at,
          shelfChangedBy: "owner",
          resurfaced: false,
          touchedAt: at,
          updatedAt: at,
        }
      : { ...item, touchedAt: Math.max(item.touchedAt, opened) };
  }

  private event(kind: string, itemId: string, at: number, data?: unknown): D1PreparedStatement {
    return this.db
      .prepare(
        "INSERT INTO events (id, user_id, kind, target_type, target_id, data, created_at) VALUES (?, ?, ?, 'item', ?, ?, ?)",
      )
      .bind(
        newId(),
        this.userId,
        kind,
        itemId,
        data === undefined ? null : JSON.stringify(data),
        at,
      );
  }

  async getContent(itemId: string): Promise<ItemContent | null> {
    const row = await this.db
      .prepare(
        // A deleted item's content stays in place for restore, but is not read (#255).
        `SELECT c.blocks, c.extractor_name, c.extractor_version, c.quality, c.trace, i.type FROM contents c
         JOIN items i ON i.id = c.item_id AND i.user_id = c.user_id AND i.deleted_at IS NULL
         WHERE c.user_id = ? AND c.item_id = ? AND c.deleted_at IS NULL`,
      )
      .bind(this.userId, itemId)
      .first<{
        blocks: string;
        extractor_name: string;
        extractor_version: string;
        quality: number;
        trace: string | null;
        type: ItemType;
      }>();
    if (!row) return null;
    const blocks = JSON.parse(row.blocks) as Block[];
    const missing = whatIsMissing(row.type, blocks, JSON.parse(row.trace ?? "null"));
    return {
      itemId,
      blocks,
      extractor: { name: row.extractor_name, version: row.extractor_version },
      quality: row.quality,
      ...(missing ? { missing } : {}),
    };
  }

  /**
   * Marks a stage as failed for good. The item stays usable with what earlier stages produced: a
   * failed snapshot or extraction fails the item, a failed enrichment only its enrichment, and a
   * failed transcript, visual pass or connect stage only its job. One that failed for a `passing`
   * reason is tried again later (`again.ts`). An item in Deleted stays as it is: the answer is then
   * false, and the caller tells no fault and starts nothing that follows a failure.
   */
  async recordFailure(
    itemId: string,
    stage: Stage,
    error: string,
    target = "",
    passing = false,
  ): Promise<boolean> {
    // A stage that finished is not failed by an error that came after it (issue #260).
    if ((await this.jobStatus(itemId, stage, target)) === "done") return true;
    // Nor is one whose item was moved to Deleted meanwhile (decision 1513): it waits, to run from
    // the start should the item be restored.
    const waits = await this.db
      .prepare(
        `UPDATE jobs SET status = 'queued', attempts = 0, updated_at = ?1
         WHERE user_id = ?2 AND item_id = ?3 AND stage = ?4 AND target_id = ?5
           AND EXISTS (SELECT 1 FROM items WHERE id = ?3 AND user_id = ?2 AND deleted_at IS NOT NULL)`,
      )
      .bind(now(), this.userId, itemId, stage, target)
      .run();
    if (waits.meta.changes) return false;
    // Every caller's failure is kept as a sentence of the app's (decision 1167). The error's own
    // words are logged here, once, since this is a stage's last try.
    const words = error;
    error = plainReason(words);
    if (error !== words) {
      console.error(`Stage ${stage} failed: ${words}`);
      stageFault(stage);
    }
    const at = now();
    const item =
      stage === "snapshot" || stage === "extract"
        ? this.itemUpdate(itemId, { status: "failed", error }, at)
        : stage === "enrich"
          ? this.itemUpdate(itemId, { enrichment: "failed" }, at)
          : [];
    const statements = [...item, this.jobUpdate(itemId, stage, "failed", error, at, target)];
    if (passing) {
      const times = await this.db
        .prepare(
          "SELECT again FROM jobs WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = ?",
        )
        .bind(this.userId, itemId, stage, target)
        .first<{ again: number }>();
      statements.push(
        this.db
          .prepare(
            "UPDATE jobs SET again_at = ?, again = again + 1 WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = ?",
          )
          .bind(nextTry(times?.again ?? 0, at), this.userId, itemId, stage, target),
      );
    }
    await this.db.batch(statements);
    return true;
  }

  /**
   * Opens a failed stage for another run, with its item as it was before the stage. False when it
   * is not failed any more: its member was first, or another run of the step.
   */
  async reopenFailed(itemId: string, stage: Stage, target: string, at: number): Promise<boolean> {
    const claimed = await this.db
      .prepare(
        "UPDATE jobs SET status = 'queued', attempts = 0, again_at = NULL, updated_at = ? WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = ? AND status = 'failed' AND again_at IS NOT NULL",
      )
      .bind(at, this.userId, itemId, stage, target)
      .run();
    if (claimed.meta.changes !== 1) return false;
    if (stage === "snapshot" || stage === "extract")
      await this.db.batch(
        this.itemUpdate(
          itemId,
          { status: stage === "snapshot" ? "queued" : "extracting", error: null },
          at,
        ),
      );
    if (stage === "enrich")
      await this.db.batch(this.itemUpdate(itemId, { enrichment: "pending" }, at));
    return true;
  }

  /**
   * Takes a pipeline stage for this delivery. Only one delivery runs a stage at a time: a stage
   * that is running is "busy" until its lease runs out (a consumer that died), and a finished one
   * is "done".
   */
  async claim(itemId: string, stage: Stage, target = ""): Promise<"claimed" | "done" | "busy"> {
    const at = now();
    const claimed = await this.db
      .prepare(
        `UPDATE jobs SET status = 'running', attempts = attempts + 1, unrendered_at = NULL, again_at = NULL, updated_at = ?
         WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = ?
           AND (status = 'queued' OR (status = 'running' AND updated_at < ?)) RETURNING id`,
      )
      .bind(at, this.userId, itemId, stage, target, at - STAGE_LEASE_MS)
      .first();
    if (claimed) return "claimed";
    const job = await this.jobStatus(itemId, stage, target);
    return job === "done" || job === "failed" || job === null ? "done" : "busy";
  }

  /** Marks a capture that needed a browser while page rendering was off (`unrendered.ts`). */
  async markUnrendered(itemId: string, at: number): Promise<void> {
    await this.db
      .prepare(
        "UPDATE jobs SET unrendered_at = ? WHERE user_id = ? AND item_id = ? AND stage = 'snapshot'",
      )
      .bind(at, this.userId, itemId)
      .run();
  }

  /** Takes the mark off, for the one run that tries the item again. False when it was gone. */
  async takeUnrendered(itemId: string, markedAt: number): Promise<boolean> {
    const taken = await this.db
      .prepare(
        "UPDATE jobs SET unrendered_at = NULL WHERE user_id = ? AND item_id = ? AND stage = 'snapshot' AND unrendered_at = ?",
      )
      .bind(this.userId, itemId, markedAt)
      .run();
    return taken.meta.changes === 1;
  }

  /** Queues a stage that failed, for the one caller that gets to ask for it again. */
  async takeFailed(itemId: string, stage: Stage): Promise<boolean> {
    const taken = await this.db
      .prepare(
        `UPDATE jobs SET status = 'queued', attempts = 0, again_at = NULL, updated_at = ?
         WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = '' AND status = 'failed'`,
      )
      .bind(now(), this.userId, itemId, stage)
      .run();
    return taken.meta.changes === 1;
  }

  async jobStatus(itemId: string, stage: Stage, target = ""): Promise<string | null> {
    const row = await this.db
      .prepare(
        "SELECT status FROM jobs WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = ?",
      )
      .bind(this.userId, itemId, stage, target)
      .first<{ status: string }>();
    return row?.status ?? null;
  }

  /**
   * Releases a claimed stage after a failed attempt, so the queue's retry can claim it again. A
   * stage already done stays done: the error came after it (issue #260), and running it again
   * would pay for its model calls twice.
   */
  async releaseAfterError(itemId: string, stage: Stage, error: string, target = ""): Promise<void> {
    // The words of a try that is made again are logged too: no row holds them.
    if (plainReason(error) !== error)
      console.error(`Stage ${stage} failed, to try again: ${error}`);
    await this.db
      .prepare(
        "UPDATE jobs SET status = 'queued', error = ?, updated_at = ? WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = ? AND status <> 'done'",
      )
      .bind(plainReason(error), now(), this.userId, itemId, stage, target)
      .run();
  }

  /**
   * Puts a claimed stage back to wait, without counting the try that claimed it: its model call
   * was refused because the account rests (fair use, decision 840).
   */
  async releaseWaiting(itemId: string, stage: Stage, target = ""): Promise<void> {
    await this.db
      .prepare(
        "UPDATE jobs SET status = 'queued', attempts = MAX(attempts - 1, 0), updated_at = ? WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = ? AND status = 'running'",
      )
      .bind(now(), this.userId, itemId, stage, target)
      .run();
  }

  /**
   * A resting account's stages of these kinds that looked stalled wait on: queued, not
   * counted, and looked at again after as long as a stalled job is. Of the highlights only a
   * capture without its description waits.
   */
  async keepWaiting(stages: Stage[], at: number, stalledBefore: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE jobs SET status = 'queued', updated_at = ? WHERE user_id = ? AND stage IN (${stages.map(() => "?").join(", ")}) AND status IN ('queued', 'running') AND updated_at < ?
           AND (stage <> 'connect' OR EXISTS (SELECT 1 FROM highlights h
             WHERE h.id = jobs.target_id AND h.user_id = jobs.user_id AND h.description_status = 'pending'))`,
      )
      .bind(at, this.userId, ...stages, stalledBefore)
      .run();
  }

  /**
   * Queues a stalled stage again and counts it as an attempt (the sweep in pipeline.ts). Not
   * `counted`, it is queued without the attempt: a stage that waits for a switched-off service.
   */
  async releaseStalled(
    itemId: string,
    stage: Stage,
    target: string,
    at: number,
    counted = true,
  ): Promise<void> {
    await this.db
      .prepare(
        "UPDATE jobs SET status = 'queued', attempts = attempts + ?, updated_at = ? WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = ? AND status IN ('queued', 'running')",
      )
      .bind(counted ? 1 : 0, at, this.userId, itemId, stage, target)
      .run();
  }

  /** Marks a claimed stage done. */
  jobDone(itemId: string, stage: Stage, at: number, target = ""): D1PreparedStatement {
    return this.jobUpdate(itemId, stage, "done", null, at, target);
  }

  itemUpdate(
    itemId: string,
    fields: Partial<
      Pick<
        Item,
        | "type"
        | "url"
        | "site"
        | "status"
        | "error"
        | "title"
        | "author"
        | "publishedOn"
        | "language"
        | "progress"
        | "readingOffset"
        | "readingFraction"
        | "mediaPosition"
        | "mediaPlaces"
        | "page"
        | "triageScore"
        | "notForPublication"
        | "doNotProcess"
        | "enrichment"
      >
    >,
    at: number,
    /** When the owner was at the place these fields hold, for `saveProgress`. */
    placeAt?: number,
  ): D1PreparedStatement[] {
    const columns = Object.keys(fields).map((name) =>
      name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
    );
    const assignments = columns.map((name) => `${name} = ?`).join(", ");
    const values = Object.entries(fields).map(([name, value]) =>
      name === "progress"
        ? progressColumn(value as Progress)
        : typeof value === "boolean"
          ? value
            ? 1
            : 0
          : Array.isArray(value)
            ? JSON.stringify(value)
            : value,
    );
    return [
      this.db
        .prepare(
          `UPDATE items SET ${assignments}, ${placeAt === undefined ? "" : "place_at = ?, "}updated_at = ?
           WHERE user_id = ? AND id = ?`,
        )
        .bind(...values, ...(placeAt === undefined ? [] : [placeAt]), at, this.userId, itemId),
      changeRow(this.db, this.userId, "item", itemId, { ...fields, updatedAt: at }),
    ];
  }

  jobRow(
    itemId: string,
    stage: Stage,
    status: string,
    at: number,
    target = "",
  ): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO jobs (id, user_id, item_id, stage, target_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (item_id, stage, target_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at,
           attempts = 0, error = NULL, again = 0, again_at = NULL`,
      )
      .bind(newId(), this.userId, itemId, stage, target, status, at, at);
  }

  private jobUpdate(
    itemId: string,
    stage: Stage,
    status: string,
    error: string | null,
    at: number,
    target = "",
  ): D1PreparedStatement {
    return this.db
      .prepare(
        "UPDATE jobs SET status = ?, error = ?, updated_at = ? WHERE user_id = ? AND item_id = ? AND stage = ? AND target_id = ?",
      )
      .bind(status, error, at, this.userId, itemId, stage, target);
  }
}

export function parseCursor(cursor: string | undefined): [number, string] {
  if (!cursor) return [Number.MAX_SAFE_INTEGER, ""];
  const dot = cursor.indexOf(".");
  const at = Number(cursor.slice(0, dot));
  if (dot < 1 || !Number.isSafeInteger(at)) throw new RangeError("invalid cursor");
  return [at, cursor.slice(dot + 1)];
}

/** The shelf a save goes to: repositories and tools to Reference, everything else to Reading. */
export function shelfForType(type: ItemType): Shelf {
  return type === "repo" || type === "tool" ? "reference" : "reading";
}

/** The behaviour event each owner move records (docs/data-model.md, "Operations"). */
const SHELF_EVENT: Record<Shelf, string> = {
  done: "done",
  stacks: "archived",
  reading: "returned",
  reference: "referenced",
};

/** The host a URL belongs to, without "www."; empty for an upload. */
export function siteOf(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}

/** The address an uploaded file is saved under: its name, as it was uploaded. */
export function uploadUrl(name: string): string {
  return `upload:${encodeURIComponent(name)}`;
}
