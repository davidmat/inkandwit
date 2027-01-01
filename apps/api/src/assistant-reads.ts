/**
 * What an agent from outside reads of a library, whichever door it came through: an assistant over
 * MCP (`assistant-service.ts`) or the browser's own agent over WebMCP (`webmcp.ts`). What an item
 * marked "do not process" holds back is decided here, once for both (decision 734).
 */
import type {
  AssistantCards,
  AssistantItemSummary,
  AssistantItemsQuery,
  AssistantPage,
  AssistantPageSummary,
  AssistantShelf,
  AssistantTags,
  Item,
  PageSummary,
  Shelf,
} from "@library/schema";
import { Cards } from "./cards";
import { Encyclopedia } from "./encyclopedia/pages";
import { Library } from "./library";

export const iso = (at: number) => new Date(at).toISOString();

/** The shelves as they are stored, by the names the owner sees (decisions 1182 and 1183). */
const SHELVES: Record<AssistantShelf, Shelf> = {
  reading: "reading",
  reference: "reference",
  read: "done",
  archive: "stacks",
};
const SHELF_NAMES = Object.fromEntries(
  Object.entries(SHELVES).map(([name, shelf]) => [shelf, name]),
) as Record<Shelf, AssistantShelf>;

/** The part of a whole list a cursor asks for, where the cursor is how far the list was read. */
export function partOf<T>(list: T[], cursor: string | undefined, limit: number) {
  const start = positionOf(cursor);
  const end = start + limit;
  return { part: list.slice(start, end), next: end < list.length ? String(end) : null };
}

export function positionOf(cursor: string | undefined): number {
  if (!cursor) return 0;
  if (!/^\d{1,9}$/.test(cursor)) throw new RangeError("invalid cursor");
  return Number(cursor);
}

/**
 * The address of each of these items, and whether its words may be given: not those of an item
 * that is marked "do not process" or that waits in Deleted.
 */
export async function itemFacts(
  db: D1Database,
  userId: string,
  ids: (string | null)[],
): Promise<Map<string, { url: string | null; marked: boolean; open: boolean }>> {
  const named = [...new Set(ids.filter((id) => id !== null))];
  if (!named.length) return new Map();
  const { results } = await db
    .prepare(
      `SELECT i.id, i.url, i.do_not_process, i.deleted_at FROM json_each(?2) j
       CROSS JOIN items i ON i.id = j.value WHERE i.user_id = ?1`,
    )
    .bind(userId, JSON.stringify(named))
    .all<{ id: string; url: string; do_not_process: number; deleted_at: number | null }>();
  return new Map(
    results.map((r) => [
      r.id,
      {
        url: r.deleted_at === null ? r.url : null,
        marked: r.do_not_process === 1,
        open: r.do_not_process === 0 && r.deleted_at === null,
      },
    ]),
  );
}

/** Items as a list shows them; one marked "do not process" comes without its summary. */
export async function itemSummaries(
  db: D1Database,
  userId: string,
  items: Item[],
): Promise<AssistantItemSummary[]> {
  const ids = items.filter((i) => !i.doNotProcess).map((i) => i.id);
  const { results } = ids.length
    ? await db
        .prepare(
          `SELECT r.item_id, r.data FROM json_each(?2) j CROSS JOIN renditions r ON r.item_id = j.value
           WHERE r.user_id = ?1 AND r.kind = 'summary' AND r.deleted_at IS NULL`,
        )
        .bind(userId, JSON.stringify(ids))
        .all<{ item_id: string; data: string }>()
    : { results: [] };
  const summaries = new Map(
    results.map((r) => [r.item_id, JSON.parse(r.data) as string | null] as const),
  );
  return items.map((i) => ({
    id: i.id,
    title: i.title,
    url: i.url,
    type: i.type,
    shelf: SHELF_NAMES[i.shelf],
    progress: i.progress,
    savedAt: iso(i.createdAt),
    summary: summaries.get(i.id) ?? null,
    ...(i.doNotProcess ? { withheld: true as const } : {}),
  }));
}

/** The ID of a Topic or a Collection an assistant names, by its name, its ID or its page's ID. */
export async function groupId(
  db: D1Database,
  userId: string,
  kind: "tag" | "topic" | "collection",
  named: string,
): Promise<string | null> {
  const wanted = named.trim();
  const sql = {
    tag: "SELECT id FROM tags WHERE user_id = ?1 AND deleted_at IS NULL AND (id = ?2 OR name = ?2 COLLATE NOCASE) ORDER BY name = ?2 DESC LIMIT 1",
    topic: `SELECT id FROM topics WHERE user_id = ?1 AND deleted_at IS NULL AND (id = ?2 OR name = ?2 COLLATE NOCASE
      OR id = (SELECT topic_id FROM pages WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL)) LIMIT 1`,
    collection:
      "SELECT id FROM collections WHERE user_id = ?1 AND deleted_at IS NULL AND (id = ?2 OR name = ?2 COLLATE NOCASE) ORDER BY id = ?2 DESC LIMIT 1",
  }[kind];
  return (await db.prepare(sql).bind(userId, wanted).first<string>("id")) ?? null;
}

/** What is said of a group the library does not have. */
export const NO_GROUP = {
  tag: "No such tag.",
  topic: "No such Topic.",
  collection: "No such Collection.",
} as const;

/**
 * The library's items, newest save first. An item marked "do not process" is listed by its title
 * and address, but not under a tag or a Topic, which can come from a model that read its text:
 * that it has one would tell what it says.
 */
export async function listItems(
  db: D1Database,
  userId: string,
  query: AssistantItemsQuery,
  limit: number,
): Promise<{ items: AssistantItemSummary[]; next: string | null } | { error: string }> {
  const groups: { tag?: string; topic?: string; collection?: string } = {};
  for (const kind of ["tag", "topic", "collection"] as const) {
    const named = query[kind];
    if (!named) continue;
    const id = await groupId(db, userId, kind, named);
    if (!id) return { error: NO_GROUP[kind] };
    groups[kind] = id;
  }
  const since = query.savedSince ? Date.parse(query.savedSince) : undefined;
  if (Number.isNaN(since)) return { error: "savedSince is not a date." };
  const { items, next } = await new Library(db, userId).listItems(limit, query.cursor, {
    ...groups,
    ...(query.shelf ? { shelf: SHELVES[query.shelf] } : {}),
    type: query.type,
    since,
    skipWithheld: Boolean(groups.tag || groups.topic),
  });
  return { items: await itemSummaries(db, userId, items), next };
}

/** The tags in use, most used first, counted over the items an assistant may read. */
export async function listTags(
  db: D1Database,
  userId: string,
  cursor: string | undefined,
  limit: number,
): Promise<AssistantTags> {
  const start = positionOf(cursor);
  const { results } = await db
    .prepare(
      `SELECT t.name, COUNT(*) AS n FROM tags t
       JOIN item_tags it ON it.user_id = t.user_id AND it.tag_id = t.id AND it.deleted_at IS NULL
       JOIN items i ON i.id = it.item_id AND i.deleted_at IS NULL AND i.do_not_process = 0
       WHERE t.user_id = ? AND t.deleted_at IS NULL
       GROUP BY t.id ORDER BY n DESC, t.name LIMIT ? OFFSET ?`,
    )
    .bind(userId, limit + 1, start)
    .all<{ name: string; n: number }>();
  return {
    tags: results.slice(0, limit).map((t) => ({ name: t.name, items: t.n })),
    next: results.length > limit ? String(start + limit) : null,
  };
}

/** The Bulletin's cards, without those about an item marked "do not process" (decision 734). */
export async function listCards(
  db: D1Database,
  userId: string,
  history: boolean,
  cursor: string | undefined,
  limit: number,
): Promise<AssistantCards> {
  const { cards, next } = await new Cards(db, userId).listForAgents({
    history,
    before: cursor,
    limit,
  });
  return {
    cards: cards.map((card) => ({
      id: card.id,
      kind: card.kind,
      state: card.state,
      body: card.body,
      refs: card.refs.map((r) => ({ type: r.type, id: r.id, label: r.label ?? null })),
      acquisitionId: card.acquisition?.state === "pending" ? card.acquisition.id : null,
      createdAt: iso(card.createdAt),
    })),
    next,
  };
}

export function pageSummary(page: PageSummary): AssistantPageSummary {
  return {
    id: page.id,
    kind: page.kind,
    title: page.title,
    summary: page.summary,
    itemId: page.itemId,
    updatedAt: iso(page.updatedAt),
  };
}

/**
 * One Encyclopedia page with what each mark in it points at. The owner's notes on a page are
 * theirs alone: never shown to a model (decision 216).
 */
export async function readPage(
  db: D1Database,
  userId: string,
  pageId: string,
): Promise<AssistantPage | null> {
  const page = await new Encyclopedia(db, userId).get(pageId);
  if (!page) return null;
  const facts = await itemFacts(
    db,
    userId,
    page.citations.map((c) => c.itemId),
  );
  // A passage cited twice is one source.
  const cited = new Map(page.citations.map((c) => [`${c.type}:${c.id}`, c]));
  return {
    ...pageSummary(page),
    status: page.status,
    body: page.body,
    revision: page.revision,
    sources: [...cited.values()].map((c) => {
      const item = c.itemId ? facts.get(c.itemId) : undefined;
      return {
        type: c.type,
        id: c.id,
        itemId: c.itemId,
        title: c.title,
        url: item?.url ?? null,
        // A picture or a moment of a video has no words of its own: what it shows stands in.
        quote: item?.open ? c.quote || (c.capture?.description ?? null) : null,
        ...(item?.marked ? { withheld: true as const } : {}),
      };
    }),
    items: await itemSummaries(
      db,
      userId,
      page.topicItems.filter((i) => !i.doNotProcess),
    ),
    links: page.links.map((l) => ({
      relation: l.relation.key,
      direction: l.direction,
      pageId: l.page.id,
      kind: l.page.kind,
      title: l.page.title,
    })),
    comments: page.comments.map((c) => ({
      id: c.id,
      kind: c.kind,
      state: c.state,
      quote: c.quote,
      messages: c.messages.map((m) => ({ author: m.author, body: m.body })),
    })),
  };
}
