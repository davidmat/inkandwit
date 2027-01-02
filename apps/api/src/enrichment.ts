/**
 * The enrich stage (docs/architecture.md, "Capture and ingestion flow", step 4): renditions,
 * tags, Topics, an embedding, the queue default and the triage score for one item. The model work
 * is in `@library/ai`; this file reads the library and writes the results, each change with its
 * change-log row in one batch.
 */
import {
  BudgetRefused,
  type Call,
  decideEnrichment,
  type EnrichInput,
  type EnrichmentDecision,
  GIST_TOKENS,
  Gist,
  gistMessages,
  itemEmbeddingText,
  type Models,
  type OwnerContext,
  RENDITION_LISTS,
  type Renditions,
  unreached,
  WHY_TOKENS,
  Why,
  whyMessages,
} from "@library/ai";
import { describedText } from "@library/reader/text";
import type { Item, ItemEnrichment, ItemType, Tag, Topic, VisualScene } from "@library/schema";
import { changeRow } from "./changes";
import { writeSourcePage } from "./encyclopedia/sources";
import { Library } from "./library";
import { visualIndexText } from "./media";
import { accountOpenIn } from "./members";
import { passagesOfEnriched } from "./passages";
import { appendToItemIndex, indexStatements } from "./search";
import { onceFor } from "./shared-work";
import { newId, now, sha256Hex } from "./util";
import { upsertVector } from "./vectors";

/**
 * Generator label of renditions written by this code: workload alias and prompt version. Version 2
 * (decision 550) writes short English renditions; older ones are rewritten by the `summaries` job.
 */
export const SUMMARISE_GENERATOR = "summarise@2";
/**
 * The label of what the fallback model wrote with the same prompt (decision 1802): the
 * `summaries` job asks the first model for it again, as it does for an older prompt's.
 */
export const BY_FALLBACK = `${SUMMARISE_GENERATOR}:fallback`;
/** Existing Topics put to the decision model for one item, at most. */
const TOPIC_CANDIDATES = 20;
/** New Topics one item may create when it fits none of the existing ones. */
const NEW_TOPICS_PER_ITEM = 2;

/**
 * How the enrichment has work done that may be done once for everybody (decision 999): the
 * pipeline gives one that asks shared work for an item of a public origin (`onceFor`), and
 * without one the work is the member's alone. `input` is all the work depends on but the model,
 * which the giver adds.
 */
export type Once = <T>(
  kind: "gist" | "embed",
  input: string[],
  work: () => Promise<T>,
  whole?: (result: T) => boolean,
) => Promise<T>;
const alone: Once = (_kind, _input, work) => work();

/**
 * An item's renditions, asked for in two calls (decisions 1000 and 1003). The first is given the
 * item alone, so its answer is the same for every member and is kept once for a public page. The
 * second is given that answer and what the library says about its owner, and is never shared.
 */
async function renditionsOf(
  models: Models,
  input: EnrichInput,
  owner: OwnerContext,
  importance: "essential" | "standard",
  once: Once,
  firstOnly = false,
): Promise<{ renditions: Renditions; generator: string }> {
  const messages = gistMessages(input);
  let fallback = false;
  const told = (call: Call) => {
    fallback ||= call.fallback;
  };
  const ask = () =>
    models.chatJson("summarise", messages, importance, {
      maxTokens: GIST_TOKENS,
      lists: RENDITION_LISTS,
      check: (value) => Gist.parse(value),
      told,
      firstOnly,
    });
  // The key names the answer's fields, so a change to what a gist holds makes a new key: work
  // kept once is never replaced, and every member would be asked for again under the old one.
  const found = Gist.safeParse(
    await once(
      "gist",
      [await sha256Hex(JSON.stringify(messages)), Object.keys(Gist.shape).sort().join(",")],
      ask,
      // What the fallback wrote is this member's alone: work kept once is never replaced, and
      // everybody would have it for as long as the prompt stands.
      () => !fallback,
    ),
  );
  // Kept badly all the same: asked again, for this member.
  const gist = found.success ? found.data : await ask();
  const why = await models.chatJson("summarise", whyMessages(input, gist, owner), importance, {
    maxTokens: WHY_TOKENS,
    check: (value) => Why.parse(value),
    told,
    firstOnly,
  });
  return {
    renditions: { ...gist, ...why },
    generator: fallback ? BY_FALLBACK : SUMMARISE_GENERATOR,
  };
}

export async function enrichItem(
  db: D1Database,
  vectors: VectorizeIndex,
  library: Library,
  models: Models,
  itemId: string,
  /** More statements for the batch that finishes the enrichment, such as the compile mark. */
  extra: () => D1PreparedStatement[] = () => [],
  once: Once = alone,
): Promise<void> {
  const userId = library.userId;
  const item = await library.getItem(itemId);
  // Marked "do not process" after the enrich message was queued: nothing goes to a model (#244).
  if (!item || item.doNotProcess) return;
  const input = await enrichInput(db, library, item);
  const owner = await ownerContext(db, userId);

  // A new save's summary is essential enrichment: past the allowance it is still written, while
  // page writing waits (decision 230). Only a resting account's is refused (decision 840), and
  // the refusal leaves this stage waiting: the pipeline queues it again when the account works.
  const { renditions, generator } = await renditionsOf(models, input, owner, "essential", once);

  const allTopics = await topicsByUse(db, userId);
  const proposed = renditions.topics;
  const candidates = pickTopicCandidates(allTopics, proposed, input.text);
  const decision = await decideEnrichment(
    models,
    input,
    renditions,
    candidates.map((t) => t.name),
    owner,
  );

  // Topics: those the cascade chose, plus proposed names that already exist; new Topics only when
  // the item fits none of the existing ones.
  const chosen = new Map<string, string>();
  for (const name of decision.topics) chosen.set(name.toLowerCase(), name);
  for (const name of proposed) {
    const existing = allTopics.find((t) => t.name.toLowerCase() === name.toLowerCase());
    if (existing) chosen.set(existing.name.toLowerCase(), existing.name);
  }
  if (!chosen.size)
    for (const name of proposed.slice(0, NEW_TOPICS_PER_ITEM)) chosen.set(name.toLowerCase(), name);

  // Made from the title, the summary and the text's start, none of them the member's: the vector
  // of a public page is everybody's too.
  const embedded = itemEmbeddingText(input, renditions.summary);
  const vector = await once(
    "embed",
    [await sha256Hex(embedded)],
    async () => (await models.embed([embedded], "essential"))[0] ?? null,
    (made) => made !== null,
  );
  // The vector is written before the job is marked done, with the type the write below gives the
  // item: if writing it fails, the stage is tried again; once done, nothing would write it.
  if (vector)
    await upsertVector(vectors, userId, "item", itemId, vector, {
      type: (decision.type as ItemType | null) || item.type,
    });
  // The model calls are made once; writing their result is tried again when another enrichment
  // created one of the same new tags or Topics meanwhile (issue #260), which it then finds.
  for (let attempt = 1; ; attempt++) {
    try {
      await writeEnrichment(db, library, item, itemId, {
        renditions,
        generator,
        decision,
        topics: [...chosen.values()],
        extra,
      });
      break;
    } catch (error) {
      if (attempt >= 3 || !nameTaken(error)) throw error;
    }
  }
  // Last: the item is enriched without them, and they are the one part that can take a while.
  await passagesOfEnriched(db, vectors, models, userId, itemId, input.text);
}

/** Whether a batch failed because a tag or Topic of the same name was created meanwhile. */
export function nameTaken(error: unknown): boolean {
  return /UNIQUE constraint failed: (tags|topics)\./.test(String(error));
}

/** Writes an enrichment's result in one batch; returns the item's new type, if it changed. */
async function writeEnrichment(
  db: D1Database,
  library: Library,
  item: Item,
  itemId: string,
  result: {
    renditions: Renditions;
    generator: string;
    decision: EnrichmentDecision;
    topics: string[];
    extra: () => D1PreparedStatement[];
  },
): Promise<ItemType | undefined> {
  const { renditions, generator, decision } = result;
  const userId = library.userId;
  const at = now();
  const statements = summaryStatements(db, userId, itemId, renditions, generator, at);
  if (!item.language && renditions.language)
    statements.push(...library.itemUpdate(itemId, { language: renditions.language }, at));
  const tags = await ensureNamed(db, userId, "tags", "tag", decision.tags, at, statements);
  const topics = await ensureNamed(db, userId, "topics", "topic", result.topics, at, statements);
  statements.push(
    ...(await membershipStatements(
      db,
      userId,
      "item_tags",
      "tag_id",
      "item_tag",
      itemId,
      tags,
      at,
    )),
    ...(await membershipStatements(
      db,
      userId,
      "item_topics",
      "topic_id",
      "item_topic",
      itemId,
      topics,
      at,
    )),
  );
  const type =
    decision.type && decision.type !== item.type ? (decision.type as ItemType) : undefined;
  statements.push(
    ...(await library.enrichmentUpdate(
      itemId,
      {
        ...(type ? { type } : {}),
        triageScore: Number(decision.triage.toFixed(3)),
        enrichment: "done",
      },
      at,
    )),
    appendToItemIndex(
      db,
      userId,
      itemId,
      [
        renditions.summary,
        ...renditions.keyPoints,
        tags.map((t) => t.name).join(" "),
        topics.map((t) => t.name).join(" "),
      ]
        .filter(Boolean)
        .join("\n"),
    ),
    ...result.extra(),
    library.jobDone(itemId, "enrich", at),
  );
  await db.batch(statements);
  return type;
}

/** What the summarise and decision models are given about an item. */
async function enrichInput(
  db: D1Database,
  library: Library,
  item: Pick<Item, "id" | "url" | "title" | "site" | "type" | "language">,
): Promise<EnrichInput> {
  const content = await library.getContent(item.id);
  if (!content) throw new Error("no content to enrich");
  const settled = await db
    .prepare("SELECT type_settled FROM items WHERE user_id = ? AND id = ?")
    .bind(library.userId, item.id)
    .first<{ type_settled: number }>();
  return {
    url: item.url,
    title: item.title,
    site: item.site,
    type: item.type,
    typeSettled: settled?.type_settled === 1,
    language: item.language,
    text: describedText(content.blocks),
  };
}

/** Items whose renditions an older prompt wrote, rewritten per run of the `summaries` job. */
export const SUMMARY_REWRITES_PER_RUN = 12;

/**
 * Rewrites an item's summary, key points and "why this matters to you" with the current prompt
 * (decision 550), leaving its tags, Topics, triage score and vector as they are. Returns false
 * when there was nothing to rewrite (no content, or the item is gone).
 */
export async function rewriteSummary(
  db: D1Database,
  library: Library,
  models: Models,
  itemId: string,
  once: Once = alone,
): Promise<boolean> {
  const item = await library.getItem(itemId);
  if (!item) return false;
  if (!(await library.getContent(itemId))) return false;
  const input = await enrichInput(db, library, item);
  const owner = await ownerContext(db, library.userId);
  // Background work: past the allowance it stops (BudgetRefused), unlike a new save's summary.
  // What the fallback wrote is asked of the first model alone: the fallback would only write the
  // same again, and be paid for it every time until the first model answers.
  const written = await db
    .prepare(
      "SELECT generator FROM renditions WHERE user_id = ? AND item_id = ? AND kind = 'summary'",
    )
    .bind(library.userId, itemId)
    .first<{ generator: string }>();
  const { renditions, generator } = await renditionsOf(
    models,
    input,
    owner,
    "standard",
    once,
    written?.generator.startsWith(BY_FALLBACK),
  );
  const at = now();
  const kept = await itemEnrichment(db, library.userId, itemId);
  // A video's visual pass appended its scene notes to the entry; they are kept.
  const visual = await db
    .prepare(
      "SELECT data FROM renditions WHERE user_id = ? AND item_id = ? AND kind = 'visual' AND deleted_at IS NULL",
    )
    .bind(library.userId, itemId)
    .first<{ data: string }>();
  const scenes = visual
    ? ((JSON.parse(visual.data) as { scenes?: VisualScene[] }).scenes ?? [])
    : [];
  await db.batch([
    ...summaryStatements(db, library.userId, itemId, renditions, generator, at),
    // The search entry is built again, so the old summary's words do not stay findable.
    ...indexStatements(
      db,
      library.userId,
      "item",
      itemId,
      itemId,
      item.title ?? "",
      // The renditions go first: the entry is cut at its size limit, and a long text must not
      // push them out.
      [
        renditions.summary,
        ...renditions.keyPoints,
        kept.tags.map((t) => t.name).join(" "),
        kept.topics.map((t) => t.name).join(" "),
        visualIndexText(scenes),
        input.text,
      ]
        .filter(Boolean)
        .join("\n\n"),
    ),
  ]);
  return true;
}

/**
 * The `summaries` job: rewrites a few items whose renditions an older prompt or the fallback model
 * wrote, oldest first, and their source pages with them. Safe to run twice: a rewritten item carries the current
 * generator and is not picked again. Stops at the monthly budget's cap.
 */
export async function rewriteOldSummaries(
  env: Env,
  modelsFor: (userId: string) => Promise<Models>,
  limit = SUMMARY_REWRITES_PER_RUN,
): Promise<{ rewritten: number; left: number; failed: number; refused: number }> {
  const due = `r.kind = 'summary' AND r.deleted_at IS NULL AND r.generator <> ?
       AND r.generator NOT LIKE '%${GAVE_UP}' AND i.deleted_at IS NULL AND i.do_not_process = 0`;
  const { results } = await env.DB.prepare(
    `SELECT r.user_id, r.item_id, r.generator FROM renditions r JOIN items i ON i.id = r.item_id
     WHERE ${due} AND ${accountOpenIn(env.DB, "r.user_id")} ORDER BY r.updated_at LIMIT ?`,
  )
    .bind(SUMMARISE_GENERATOR, limit)
    .all<{ user_id: string; item_id: string; generator: string }>();
  let rewritten = 0;
  let failed = 0;
  let refused = 0;
  const atCap = new Set<string>();
  const mark = (itemId: string, generator: string) =>
    env.DB.prepare(
      "UPDATE renditions SET updated_at = ?, generator = ? WHERE item_id = ? AND kind = 'summary'",
    )
      .bind(now(), generator, itemId)
      .run();
  for (const row of results) {
    if (atCap.has(row.user_id)) continue;
    const library = new Library(env.DB, row.user_id);
    try {
      const once = await onceFor(env, library, row.item_id);
      if (await rewriteSummary(env.DB, library, await modelsFor(row.user_id), row.item_id, once)) {
        await writeSourcePage(env.DB, row.user_id, row.item_id);
        rewritten++;
      } else {
        // Nothing to summarise from: mark it current so it is not picked again.
        await mark(row.item_id, SUMMARISE_GENERATOR);
      }
    } catch (error) {
      if (error instanceof BudgetRefused) {
        // This account is past its allowance: all its waiting items go to the back, so the next runs
        // reach other accounts first, and the rest of this run skips it.
        atCap.add(row.user_id);
        await env.DB.prepare(
          `UPDATE renditions SET updated_at = ? WHERE user_id = ? AND kind = 'summary'
             AND deleted_at IS NULL AND generator <> ?`,
        )
          .bind(now(), row.user_id, SUMMARISE_GENERATOR)
          .run();
        refused++;
        continue;
      }
      if (row.generator.startsWith(BY_FALLBACK) && unreached(error)) {
        // The first model is still away, which says nothing about this item: it waits uncounted.
        await mark(row.item_id, row.generator);
        failed++;
        continue;
      }
      // A failure goes to the back of the line and counts; after MAX_SUMMARY_TRIES the old
      // summary is kept for good. A summary rewritten whose source page failed is tried again.
      console.error(`summary rewrite failed for ${row.item_id}`, error);
      const current = (
        await env.DB.prepare(
          "SELECT generator FROM renditions WHERE item_id = ? AND kind = 'summary'",
        )
          .bind(row.item_id)
          .first<{ generator: string }>()
      )?.generator;
      await mark(row.item_id, failedGenerator(current ?? row.generator));
      failed++;
    }
  }
  const left = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM renditions r JOIN items i ON i.id = r.item_id WHERE ${due}`,
  )
    .bind(SUMMARISE_GENERATOR)
    .first<{ n: number }>();
  return { rewritten, left: left?.n ?? 0, failed, refused };
}

/** Tries of one item's rewrite before the `summaries` job leaves its old summary for good. */
export const MAX_SUMMARY_TRIES = 3;
const GAVE_UP = "!gave-up";

/**
 * The generator label after a failed rewrite: the old label with a count of failures (`!1`,
 * `!2`), then `!gave-up`. A rewrite that was stored but whose source page failed starts over
 * from `:retry`, so it is picked again.
 */
export function failedGenerator(generator: string): string {
  const base = generator === SUMMARISE_GENERATOR ? `${SUMMARISE_GENERATOR}:retry` : generator;
  const match = /^(.*)!(\d+)$/.exec(base);
  const label = match?.[1] ?? base;
  const tries = (match ? Number(match[2]) : 0) + 1;
  return tries >= MAX_SUMMARY_TRIES ? `${label}${GAVE_UP}` : `${label}!${tries}`;
}

/** The owner's largest Topics and recent highlights, for "why this matters to you" and triage. */
async function ownerContext(db: D1Database, userId: string): Promise<OwnerContext> {
  const topics = (await topicsByUse(db, userId)).slice(0, 12).map((t) => t.name);
  const { results } = await db
    .prepare(
      `SELECT h.quote, n.body AS note FROM highlights h
       JOIN items i ON i.id = h.item_id AND i.deleted_at IS NULL AND i.do_not_process = 0
       LEFT JOIN notes n ON n.target_type = 'highlight' AND n.target_id = h.id AND n.deleted_at IS NULL
       WHERE h.user_id = ? AND h.deleted_at IS NULL ORDER BY h.created_at DESC LIMIT 8`,
    )
    .bind(userId)
    .all<{ quote: string; note: string | null }>();
  return {
    topics,
    recent: results.map(
      (r) => `${r.quote.slice(0, 280)}${r.note ? ` (note: ${r.note.slice(0, 200)})` : ""}`,
    ),
  };
}

async function topicsByUse(db: D1Database, userId: string): Promise<(Topic & { items: number })[]> {
  const { results } = await db
    .prepare(
      `SELECT t.id, t.name, t.description, COUNT(it.id) AS items FROM topics t
       LEFT JOIN item_topics it ON it.topic_id = t.id AND it.deleted_at IS NULL
       WHERE t.user_id = ? AND t.deleted_at IS NULL GROUP BY t.id ORDER BY items DESC, t.name`,
    )
    .bind(userId)
    .all<Topic & { items: number }>();
  return results;
}

/**
 * The existing Topics worth asking about: those whose names the summary proposed or the text
 * mentions first, then the largest, up to the limit.
 */
export function pickTopicCandidates<T extends { name: string }>(
  topics: T[],
  proposed: string[],
  text: string,
): T[] {
  const lowerText = text.slice(0, 50_000).toLowerCase();
  const lowerProposed = proposed.map((p) => p.toLowerCase());
  const score = (t: T) =>
    (lowerProposed.includes(t.name.toLowerCase()) ? 2 : 0) +
    (lowerText.includes(t.name.toLowerCase()) ? 1 : 0);
  return [...topics]
    .map((t, i) => ({ t, i, s: score(t) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, TOPIC_CANDIDATES)
    .map(({ t }) => t);
}

/** The three renditions of a summary, with the label of what wrote them. */
function summaryStatements(
  db: D1Database,
  userId: string,
  itemId: string,
  renditions: Renditions,
  generator: string,
  at: number,
): D1PreparedStatement[] {
  return [
    ["summary", renditions.summary] as const,
    ["key_points", renditions.keyPoints] as const,
    ["why_it_matters", renditions.whyItMatters] as const,
  ].flatMap(([kind, data]) => renditionStatements(db, userId, itemId, kind, data, generator, at));
}

function renditionStatements(
  db: D1Database,
  userId: string,
  itemId: string,
  kind: string,
  data: unknown,
  generator: string,
  at: number,
): D1PreparedStatement[] {
  // One rendition per item and kind, so its identifier is derived from them.
  const id = `${itemId}:${kind}`;
  const json = JSON.stringify(data);
  return [
    db
      .prepare(
        `INSERT INTO renditions (id, user_id, item_id, kind, generator, status, data, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'ready', ?, ?, ?)
         ON CONFLICT (item_id, kind) DO UPDATE SET generator = excluded.generator, status = 'ready',
           data = excluded.data, updated_at = excluded.updated_at, deleted_at = NULL`,
      )
      .bind(id, userId, itemId, kind, generator, json, at, at),
    changeRow(db, userId, "rendition", id, {
      itemId,
      kind,
      generator,
      status: "ready",
      data,
      updatedAt: at,
    }),
  ];
}

/** Finds or creates tags or Topics by name; creation statements are appended to `statements`. */
async function ensureNamed(
  db: D1Database,
  userId: string,
  table: "tags" | "topics",
  entity: "tag" | "topic",
  names: string[],
  at: number,
  statements: D1PreparedStatement[],
): Promise<Tag[]> {
  const found: Tag[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = await db
      .prepare(
        `SELECT id, name FROM ${table} WHERE user_id = ? AND name = ? COLLATE NOCASE AND deleted_at IS NULL`,
      )
      .bind(userId, name)
      .first<Tag>();
    if (existing) {
      found.push(existing);
      continue;
    }
    const id = newId();
    statements.push(
      db
        .prepare(
          `INSERT INTO ${table} (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(id, userId, name, at, at),
      changeRow(db, userId, entity, id, { name, createdAt: at, updatedAt: at }),
    );
    found.push({ id, name });
  }
  return found;
}

/** Makes an item's tags or Topics exactly `wanted`: adds missing memberships, removes others. */
async function membershipStatements(
  db: D1Database,
  userId: string,
  table: "item_tags" | "item_topics",
  column: "tag_id" | "topic_id",
  entity: "item_tag" | "item_topic",
  itemId: string,
  wanted: { id: string }[],
  at: number,
): Promise<D1PreparedStatement[]> {
  const { results } = await db
    .prepare(
      `SELECT id, ${column} AS target FROM ${table} WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL`,
    )
    .bind(userId, itemId)
    .all<{ id: string; target: string }>();
  const have = new Set(results.map((r) => r.target));
  const wantedIds = new Set(wanted.map((w) => w.id));
  const statements: D1PreparedStatement[] = [];
  for (const { id: targetId } of wanted) {
    if (have.has(targetId)) continue;
    const id = newId();
    statements.push(
      db
        .prepare(
          `INSERT INTO ${table} (id, user_id, item_id, ${column}, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, userId, itemId, targetId, at, at),
      changeRow(db, userId, entity, id, {
        itemId,
        [column === "tag_id" ? "tagId" : "topicId"]: targetId,
        createdAt: at,
        updatedAt: at,
      }),
    );
  }
  for (const row of results.filter((r) => !wantedIds.has(r.target)))
    statements.push(
      db
        .prepare(`UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?`)
        .bind(at, at, userId, row.id),
      changeRow(db, userId, entity, row.id, {}, "delete"),
    );
  return statements;
}

/** What enrichment produced for an item, for the item page. */
export async function itemEnrichment(
  db: D1Database,
  userId: string,
  itemId: string,
): Promise<ItemEnrichment> {
  const [renditions, tags, topics] = await Promise.all([
    db
      .prepare(
        "SELECT kind, data FROM renditions WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL",
      )
      .bind(userId, itemId)
      .all<{ kind: string; data: string }>(),
    db
      .prepare(
        `SELECT t.id, t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id
         WHERE it.user_id = ? AND it.item_id = ? AND it.deleted_at IS NULL ORDER BY t.name`,
      )
      .bind(userId, itemId)
      .all<Tag>(),
    db
      .prepare(
        `SELECT t.id, t.name, t.description, p.id AS pageId
         FROM item_topics it JOIN topics t ON t.id = it.topic_id
         LEFT JOIN pages p ON p.user_id = it.user_id AND p.topic_id = it.topic_id
           AND p.deleted_at IS NULL AND p.status = 'active'
         WHERE it.user_id = ? AND it.item_id = ? AND it.deleted_at IS NULL ORDER BY t.name`,
      )
      .bind(userId, itemId)
      .all<Topic>(),
  ]);
  const data = (kind: string): unknown => {
    const row = renditions.results.find((r) => r.kind === kind);
    return row ? JSON.parse(row.data) : null;
  };
  const keyPoints = data("key_points");
  return {
    itemId,
    summary: (data("summary") as string | null) ?? null,
    keyPoints: Array.isArray(keyPoints) ? (keyPoints as string[]) : [],
    whyItMatters: (data("why_it_matters") as string | null) ?? null,
    tags: tags.results,
    topics: topics.results,
  };
}
