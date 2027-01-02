/**
 * The enrich stage (docs/architecture.md, "Capture and ingestion flow", step 4): renditions,
 * tags, Topics, an embedding, the queue default and the triage score for one item. The model work
 * is in `@library/ai`; this file reads the library and writes the results, each change with its
 * change-log row in one batch.
 */
import {
  BudgetRefused,
  type Call,
  canBeSummarised,
  decideEnrichment,
  type EnrichInput,
  type EnrichmentDecision,
  GIST_TOKENS,
  Gist,
  GistReply,
  gistMessages,
  heldGist,
  heldWhy,
  itemEmbeddingText,
  type Models,
  type OwnerContext,
  RENDITION_LISTS,
  type Renditions,
  sameTopic,
  subjectKey,
  type TopicProposal,
  unreached,
  WHY_TOKENS,
  Why,
  whyMessages,
} from "@library/ai";
import { describedText } from "@library/reader/text";
import type {
  Block,
  Item,
  ItemEnrichment,
  ItemType,
  Tag,
  Topic,
  VisualScene,
} from "@library/schema";
import { changeRow } from "./changes";
import { writeSourcePage } from "./encyclopedia/sources";
import { foldTags, handMade, type Membership, NO_NEIGHBOURS, neighbours } from "./filing";
import { Library } from "./library";
import { visualIndexText } from "./media";
import { accountOpenIn } from "./members";
import { passagesOfEnriched } from "./passages";
import { indexStatements, MAX_BODY, startOf } from "./search";
import { onceFor } from "./shared-work";
import { newId, now, sha256Hex } from "./util";
import { deleteVectors, upsertVector, vectorId } from "./vectors";

/**
 * Generator label of renditions written by this code: workload alias and prompt version. Version 2
 * (decision 550) writes short English renditions. Version 3 (decisions 1841 to 1844) reads the
 * whole text, leaves an item without words alone and says what the item offers; older ones are
 * put right by the `summaries` job.
 */
export const SUMMARISE_GENERATOR = "summarise@3";
/**
 * The label of what the fallback model wrote with the same prompt (decision 1802): the
 * `summaries` job asks the first model for it again, as it does for an older prompt's.
 */
export const BY_FALLBACK = `${SUMMARISE_GENERATOR}:fallback`;
/** Characters of a text that version 2 read: a gist it wrote of a shorter one stands. */
const TEXT_OF_VERSION_2 = 24_000;
/** Existing Topics put to the decision model for one item, at most. */
const TOPIC_CANDIDATES = 20;
/**
 * A Topic that holds this many items, and more than this share of the library, says little about
 * what is in it. An item that fits only such Topics may get a narrower one of its own, once two
 * of the items nearest to it are in them too (decision 1845).
 */
const WIDE_ITEMS = 12;
const WIDE_SHARE = 1 / 3;
const CLUSTER = 2;
/** Tries to write an enrichment when others make Topics or tags at the same time. */
const WRITE_TRIES = 12;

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

/** Who may answer a summary's calls, and whether the fallback model answered one (decision 1802). */
interface Asked {
  fallback: boolean;
  firstOnly?: boolean;
}

const answeredBy = (asked: Asked) => ({
  firstOnly: asked.firstOnly,
  told: (call: Call) => {
    asked.fallback ||= call.fallback;
  },
});
const generatorOf = (asked: Asked) => (asked.fallback ? BY_FALLBACK : SUMMARISE_GENERATOR);

/**
 * An item's gist: the first of the summary's two calls (decisions 1000 and 1003). It is given the
 * item alone, so its answer is the same for every member and is kept once for a public page. Null
 * when the item has too little text for one, or none that can be read (decision 1842).
 */
async function gistOf(
  models: Models,
  input: EnrichInput,
  importance: "essential" | "standard",
  once: Once,
  asked: Asked,
): Promise<Gist | null> {
  if (!canBeSummarised(input)) return null;
  const messages = gistMessages(input);
  const ask = () =>
    models.chatJson("summarise", messages, importance, {
      maxTokens: GIST_TOKENS,
      lists: RENDITION_LISTS,
      check: (value) => GistReply.parse(value),
      ...answeredBy(asked),
    });
  // The key names the answer's fields, so a change to what a gist holds makes a new key: work
  // kept once is never replaced, and every member would be asked for again under the old one.
  const found = GistReply.safeParse(
    await once(
      "gist",
      [await sha256Hex(JSON.stringify(messages)), Object.keys(Gist.shape).sort().join(",")],
      ask,
      // What the fallback wrote is this member's alone: work kept once is never replaced, and
      // everybody would have it for as long as the prompt stands.
      () => !asked.fallback,
    ),
  );
  // Kept badly all the same: asked again, for this member.
  const reply = found.success ? found.data : await ask();
  // Held to its brief when it is read, not when it is kept: a rule that changes needs no new call.
  return "unreadable" in reply ? null : heldGist(reply);
}

/** The second call: given the gist and what is the member's own, and never shared. */
async function whyOf(
  models: Models,
  input: EnrichInput,
  gist: Gist,
  owner: Pick<OwnerContext, "near">,
  importance: "essential" | "standard",
  asked: Asked,
): Promise<string> {
  const { whyItMatters } = await models.chatJson(
    "summarise",
    whyMessages(input, gist, owner),
    importance,
    { maxTokens: WHY_TOKENS, check: (value) => Why.parse(value), ...answeredBy(asked) },
  );
  return heldWhy(whyItMatters);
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
  if (!item) return;
  // Marked "do not process" after the enrich message was queued: nothing goes to a model (#244),
  // and the stage is over, or the sweep would take its job for a run that died (decision 1513).
  if (item.doNotProcess) {
    const at = now();
    await db.batch([
      // One that has its summary keeps it, and keeps saying so.
      ...(item.enrichment === "pending"
        ? library.itemUpdate(itemId, { enrichment: "skipped" }, at)
        : []),
      library.jobDone(itemId, "enrich", at),
    ]);
    return;
  }
  const input = await enrichInput(db, library, item);

  // A new save's summary is essential enrichment: past the allowance it is still written, while
  // page writing waits (decision 230). Only a resting account's is refused (decision 840), and
  // the refusal leaves this stage waiting: the pipeline queues it again when the account works.
  const asked: Asked = { fallback: false };
  const gist = await gistOf(models, input, "essential", once, asked);
  const embed = async (text: string) =>
    once(
      "embed",
      [await sha256Hex(text)],
      async () => (await models.embed([text], "essential"))[0] ?? null,
      (made) => made !== null,
    );
  if (!gist) {
    await withoutSummary(db, vectors, library, models, item, input, embed);
    // A text this short has no passages: this takes away those of a longer one it had before.
    await passagesOfEnriched(db, vectors, models, userId, itemId, input.text);
    return;
  }

  // Made from the title, the summary and the text's start, none of them the member's: the vector
  // of a public page is everybody's too.
  const vector = await embed(itemEmbeddingText(input, gist.summary));
  const near = vector
    ? await neighbours(db, vectors, userId, itemId, vector, models.minSimilarity)
    : NO_NEIGHBOURS;
  const allTopics = await topicsByUse(db, userId);
  const owner: OwnerContext = {
    topics: allTopics.slice(0, 12).map((t) => t.name),
    near: near.lines,
  };
  const renditions: Renditions = {
    ...gist,
    whyItMatters: await whyOf(models, input, gist, owner, "essential", asked),
  };

  // Tags the library has come first: one of the same stem in place of the proposed one, then the
  // ones its nearest items carry. All are still the decision model's to take or leave.
  renditions.tags = [...(await foldTags(db, userId, gist.tags)), ...near.tags];
  const candidates = pickTopicCandidates(allTopics, gist.topics, input.text, near.topics);
  const decision = await decideEnrichment(models, input, renditions, candidates, owner);

  // Topics: those the cascade chose, plus the proposed ones the library has.
  const chosen = new Map<string, TopicProposal>();
  const choose = (topic: TopicProposal) => chosen.set(topic.name.toLowerCase(), topic);
  for (const topic of candidates) if (decision.topics.includes(topic.name)) choose(topic);
  for (const proposal of gist.topics) {
    const key = subjectKey(proposal.name);
    const existing = allTopics.find((t) => subjectKey(t.name) === key);
    if (existing)
      choose({ name: existing.name, description: existing.description || proposal.description });
  }
  const byHand = await handMade(db, userId, "item_topics", itemId);
  let born: TopicProposal | null = null;
  if (
    !byHand.live.length &&
    (!chosen.size || (await onlyWide(db, userId, chosen, allTopics, near.topics)))
  ) {
    const proposal = gist.topics.find((t) => !chosen.has(t.name.toLowerCase())) ?? null;
    const same = proposal && (await sameTopic(models, proposal, candidates));
    if (same) choose(same);
    else born = proposal;
  }

  // The vector is written before the job is marked done, with the type the write below gives the
  // item: if writing it fails, the stage is tried again; once done, nothing would write it.
  if (vector)
    await upsertVector(vectors, userId, "item", itemId, vector, {
      type: (decision.type as ItemType | null) || item.type,
    });
  // The model calls are made once; writing their result is tried again when another enrichment
  // created one of the same new tags meanwhile (issue #260), which it then finds. A new Topic is
  // written only while the library's Topics are the ones it was compared with: many links saved
  // at once would otherwise each make one for the same subject (decision 1845).
  let known = allTopics;
  for (let attempt = 1; ; attempt++) {
    try {
      await writeEnrichment(db, library, item, input, {
        renditions,
        generator: generatorOf(asked),
        decision,
        topics: [...chosen.values(), ...(born ? [born] : [])],
        topicsKnown: born && attempt < WRITE_TRIES ? known.map((t) => t.id) : null,
        extra,
      });
      break;
    } catch (error) {
      if (attempt >= WRITE_TRIES || !(nameTaken(error) || topicsChanged(error))) throw error;
      if (!born) continue;
      const latest = await topicsByUse(db, userId);
      const before = new Set(known.map((t) => t.id));
      const same = await sameTopic(
        models,
        born,
        latest.filter((t) => !before.has(t.id)),
      );
      if (same) {
        choose(same);
        born = null;
      }
      known = latest;
    }
  }
  // Last: the item is enriched without them, and they are the one part that can take a while.
  await passagesOfEnriched(db, vectors, models, userId, itemId, input.text);
}

/**
 * Ends the enrichment of an item without a summary (decision 1842): its type is still decided, and
 * it can still be found by its title, by meaning too. What an earlier reading of it gave (a
 * summary, tags and Topics nobody set by hand) goes, since it was of a text that is not there.
 */
async function withoutSummary(
  db: D1Database,
  vectors: VectorizeIndex,
  library: Library,
  models: Models,
  item: Item,
  input: EnrichInput,
  embed: (text: string) => Promise<number[] | null>,
): Promise<void> {
  const decision = await decideEnrichment(models, input, null, [], { topics: [] });
  const vector = item.title ? await embed(item.title) : null;
  if (vector)
    await upsertVector(vectors, library.userId, "item", item.id, vector, {
      type: (decision.type as ItemType | null) || item.type,
    });
  else await deleteVectors(vectors, [{ kind: "item", id: item.id }]);
  await writeEnrichment(db, library, item, input, {
    renditions: null,
    generator: SUMMARISE_GENERATOR,
    decision,
    topics: [],
    topicsKnown: null,
    // Nothing for the Encyclopedia: a page would have no words of the item to go by.
    extra: () => [],
  });
}

/** Whether the chosen Topics are all wide ones, with a few of the nearest items in them. */
async function onlyWide(
  db: D1Database,
  userId: string,
  chosen: Map<string, TopicProposal>,
  topics: (Topic & { items: number })[],
  near: Map<string, number>,
): Promise<boolean> {
  const of = topics.filter((t) => chosen.has(t.name.toLowerCase()));
  if (!of.every((t) => t.items >= WIDE_ITEMS) || !of.some((t) => (near.get(t.id) ?? 0) >= CLUSTER))
    return false;
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM items WHERE user_id = ? AND deleted_at IS NULL")
    .bind(userId)
    .first<{ n: number }>();
  return of.every((t) => t.items > (row?.n ?? 0) * WIDE_SHARE);
}

/** Whether a batch failed because the library has a Topic it was not made for. */
const topicsChanged = (error: unknown): boolean =>
  /NOT NULL constraint failed: items\.url/.test(String(error));

/** Whether a batch failed because a tag or Topic of the same name was created meanwhile. */
export function nameTaken(error: unknown): boolean {
  return /UNIQUE constraint failed: (tags|topics)\./.test(String(error));
}

/** Writes an enrichment's result in one batch. */
async function writeEnrichment(
  db: D1Database,
  library: Library,
  item: Item,
  input: EnrichInput,
  result: {
    /** Null for an item that has no summary. */
    renditions: Renditions | null;
    generator: string;
    decision: EnrichmentDecision;
    topics: TopicProposal[];
    /** The ids of the Topics a new one was compared with, if one is made. */
    topicsKnown: string[] | null;
    extra: () => D1PreparedStatement[];
  },
): Promise<void> {
  const { renditions, generator, decision } = result;
  const userId = library.userId;
  const itemId = item.id;
  const at = now();
  const statements: D1PreparedStatement[] = [];
  if (result.topicsKnown !== null)
    // Breaks the batch when there is a Topic the new one was not compared with (`topicsChanged`):
    // `url` may not be null, as in `Library.fromStored`. "thirty links" in filing.test.ts tries it.
    statements.push(
      db
        .prepare(
          `UPDATE items SET url = NULL WHERE user_id = ?1 AND id = ?2
             AND EXISTS (SELECT 1 FROM topics WHERE user_id = ?1 AND deleted_at IS NULL
               AND id NOT IN (SELECT value FROM json_each(?3)))`,
        )
        .bind(userId, itemId, JSON.stringify(result.topicsKnown)),
    );
  if (renditions) {
    statements.push(...summaryStatements(db, userId, itemId, renditions, generator, at));
    if (!item.language && renditions.language)
      statements.push(...library.itemUpdate(itemId, { language: renditions.language }, at));
  } else statements.push(...(await renditionsGone(db, userId, itemId, at)));
  // What the Librarian or an assistant chose for this item holds (decision 1840): what they set
  // stays, and what they took off is not put on again.
  const [tagsByHand, topicsByHand, scenes] = await Promise.all([
    handMade(db, userId, "item_tags", itemId),
    handMade(db, userId, "item_topics", itemId),
    visualScenes(db, userId, itemId),
  ]);
  const tags = await ensureNamed(
    db,
    userId,
    "tags",
    "tag",
    decision.tags
      .filter((name) => !tagsByHand.refused.has(name.toLowerCase()))
      .map((name) => ({ name, description: "" })),
    at,
    statements,
  );
  const topics = await ensureNamed(
    db,
    userId,
    "topics",
    "topic",
    result.topics.filter((t) => !topicsByHand.refused.has(t.name.toLowerCase())),
    at,
    statements,
  );
  statements.push(
    ...membershipStatements(db, userId, "item_tags", itemId, tags, tagsByHand.rows, at),
    ...membershipStatements(db, userId, "item_topics", itemId, topics, topicsByHand.rows, at),
  );
  const type =
    decision.type && decision.type !== item.type ? (decision.type as ItemType) : undefined;
  const names = (found: Tag[], live: string[]) => [
    ...new Set([...found.map((t) => t.name), ...live]),
  ];
  statements.push(
    ...(await library.enrichmentUpdate(
      itemId,
      {
        ...(type ? { type } : {}),
        triageScore: decision.triage === null ? null : Number(decision.triage.toFixed(3)),
        enrichment: renditions ? "done" : "skipped",
      },
      at,
    )),
    // Built whole, so what an earlier enrichment said, and a tag that was taken off, are not
    // found any more.
    ...itemEntry(db, userId, item, input, {
      renditions,
      tags: names(tags, tagsByHand.live),
      topics: names(topics, topicsByHand.live),
      scenes,
    }),
    ...result.extra(),
    library.jobDone(itemId, "enrich", at),
  );
  await db.batch(statements);
}

/**
 * The statements that build an item's search entry whole. The text goes first, so an excerpt reads
 * as the item does (#499), and leaves room within the entry's size limit for what was made of it.
 */
function itemEntry(
  db: D1Database,
  userId: string,
  item: Pick<Item, "id" | "title">,
  input: Pick<EnrichInput, "text">,
  about: {
    renditions: Pick<Renditions, "summary" | "keyPoints"> | null;
    tags: string[];
    topics: string[];
    scenes: VisualScene[];
  },
): D1PreparedStatement[] {
  const added = [
    about.renditions?.summary,
    ...(about.renditions?.keyPoints ?? []),
    about.tags.join(" "),
    about.topics.join(" "),
    visualIndexText(about.scenes),
  ]
    .filter(Boolean)
    .join("\n\n");
  const room = MAX_BODY - new TextEncoder().encode(added).byteLength - 2;
  const text = startOf(input.text, Math.max(0, room));
  return indexStatements(
    db,
    userId,
    "item",
    item.id,
    item.id,
    item.title ?? "",
    [text, added].filter(Boolean).join("\n\n"),
  );
}

/** What a video's visual pass saw, which its search entry keeps. */
async function visualScenes(
  db: D1Database,
  userId: string,
  itemId: string,
): Promise<VisualScene[]> {
  const visual = await db
    .prepare(
      "SELECT data FROM renditions WHERE user_id = ? AND item_id = ? AND kind = 'visual' AND deleted_at IS NULL",
    )
    .bind(userId, itemId)
    .first<{ data: string }>();
  return visual ? ((JSON.parse(visual.data) as { scenes?: VisualScene[] }).scenes ?? []) : [];
}

/** Takes an item's summary, key points and "why it matters" away. */
async function renditionsGone(
  db: D1Database,
  userId: string,
  itemId: string,
  at: number,
): Promise<D1PreparedStatement[]> {
  const { results } = await db
    .prepare(
      `SELECT id FROM renditions WHERE user_id = ? AND item_id = ? AND deleted_at IS NULL
         AND kind IN ('summary', 'key_points', 'why_it_matters')`,
    )
    .bind(userId, itemId)
    .all<{ id: string }>();
  return results.flatMap(({ id }) => [
    db
      .prepare("UPDATE renditions SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")
      .bind(at, at, userId, id),
    changeRow(db, userId, "rendition", id, {}, "delete"),
  ]);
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
    sections: sectionStarts(content.blocks),
  };
}

/** Where the headings of a body are in its described text. */
export function sectionStarts(blocks: Block[]): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const block of blocks) {
    if (block.type === "heading") starts.push(at);
    at += describedText([block]).length + 1;
  }
  return starts;
}

/** Items whose renditions an older prompt wrote, rewritten per run of the `summaries` job. */
export const SUMMARY_REWRITES_PER_RUN = 12;

/**
 * Puts an item's summary right that an older prompt wrote, leaving its tags, Topics, triage score
 * and vector as they are (decision 552). A gist of version 2 stands when that version read the
 * whole text: it is only held to its lengths, and the "why it matters" line is written again. One
 * of a longer text, or of an older version, is asked for again. An item with too little text loses
 * its summary, which was a guess (decision 1842). Returns false when there was nothing to rewrite
 * (no content, or the item is gone).
 */
export async function rewriteSummary(
  env: Pick<Env, "DB" | "VECTORS">,
  library: Library,
  models: Models,
  itemId: string,
  generator: string,
  once: Once = alone,
): Promise<boolean> {
  const db = env.DB;
  const userId = library.userId;
  const item = await library.getItem(itemId);
  if (!item) return false;
  if (!(await library.getContent(itemId))) return false;
  const input = await enrichInput(db, library, item);
  const kept = await itemEnrichment(db, userId, itemId);
  // What the fallback wrote is asked of the first model alone: the fallback would only write the
  // same again, and be paid for it every time until the first model answers.
  const asked: Asked = { fallback: false, firstOnly: generator.startsWith(BY_FALLBACK) };
  const stands =
    !asked.firstOnly &&
    // One of this version is back for its source page alone.
    (generator.startsWith(SUMMARISE_GENERATOR) ||
      (/^summarise@2(?!\d)/.test(generator) && input.text.length <= TEXT_OF_VERSION_2)) &&
    kept.summary &&
    kept.keyPoints.length;
  // Background work: past the allowance it stops (BudgetRefused), unlike a new save's summary.
  const gist = !canBeSummarised(input)
    ? null
    : stands
      ? heldGist({
          summary: kept.summary as string,
          keyPoints: kept.keyPoints,
          language: null,
          tags: [],
          topics: [],
        })
      : await gistOf(models, input, "standard", once, asked);
  const about = {
    tags: kept.tags.map((t) => t.name),
    topics: kept.topics.map((t) => t.name),
    scenes: await visualScenes(db, userId, itemId),
  };
  const at = now();
  if (!gist) {
    await db.batch([
      ...(await renditionsGone(db, userId, itemId, at)),
      ...library.itemUpdate(itemId, { enrichment: "skipped" }, at),
      ...itemEntry(db, userId, item, input, { renditions: null, ...about }),
    ]);
    return true;
  }
  const [stored] = await env.VECTORS.getByIds([vectorId("item", itemId)]);
  const near =
    stored && stored.namespace === userId
      ? await neighbours(db, env.VECTORS, userId, itemId, [...stored.values], models.minSimilarity)
      : NO_NEIGHBOURS;
  const why = await whyOf(models, input, gist, { near: near.lines }, "standard", asked);
  await db.batch([
    ...summaryStatements(
      db,
      userId,
      itemId,
      { ...gist, whyItMatters: why },
      generatorOf(asked),
      at,
    ),
    ...itemEntry(db, userId, item, input, { renditions: gist, ...about }),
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
      const models = await modelsFor(row.user_id);
      if (await rewriteSummary(env, library, models, row.item_id, row.generator, once)) {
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
 * The existing Topics worth asking about, closest to the item first (decision 1845): one the gist
 * names, one that holds the items nearest to it in meaning, one whose name is in the text or that
 * shares a word with a proposed name. Only Topics equally close go by size.
 */
export function pickTopicCandidates<T extends { id: string; name: string }>(
  topics: T[],
  proposed: TopicProposal[],
  text: string,
  near: Map<string, number> = new Map(),
): T[] {
  const lowerText = text.slice(0, 50_000).toLowerCase();
  const keys = proposed.map((p) => subjectKey(p.name));
  const words = new Set(keys.flatMap((key) => key.split("-")));
  const score = (t: T) => {
    const key = subjectKey(t.name);
    return (
      (keys.includes(key) ? 8 : 0) +
      Math.min(4, near.get(t.id) ?? 0) +
      (lowerText.includes(t.name.toLowerCase()) ? 2 : 0) +
      (key.split("-").some((word) => words.has(word)) ? 2 : 0)
    );
  };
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
  renditions: Pick<Renditions, "summary" | "keyPoints" | "whyItMatters">,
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

/**
 * Finds or creates tags or Topics by name; creation statements are appended to `statements`. A
 * Topic is made with the line that describes it, and one without such a line is given it.
 */
async function ensureNamed(
  db: D1Database,
  userId: string,
  table: "tags" | "topics",
  entity: "tag" | "topic",
  names: TopicProposal[],
  at: number,
  statements: D1PreparedStatement[],
): Promise<Tag[]> {
  const found: Tag[] = [];
  const seen = new Set<string>();
  const describes = table === "topics";
  for (const { name, description } of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = await db
      .prepare(
        `SELECT id, name${describes ? ", description" : ""} FROM ${table} WHERE user_id = ? AND name = ? COLLATE NOCASE AND deleted_at IS NULL`,
      )
      .bind(userId, name)
      .first<Tag & { description?: string }>();
    if (existing) {
      found.push({ id: existing.id, name: existing.name });
      if (describes && description && !existing.description)
        statements.push(
          db
            .prepare(
              "UPDATE topics SET description = ?, updated_at = ? WHERE user_id = ? AND id = ?",
            )
            .bind(description, at, userId, existing.id),
          changeRow(db, userId, "topic", existing.id, { description, updatedAt: at }),
        );
      continue;
    }
    const id = newId();
    statements.push(
      db
        .prepare(
          `INSERT INTO ${table} (id, user_id, name, created_at, updated_at${describes ? ", description" : ""})
           VALUES (?, ?, ?, ?, ?${describes ? ", ?" : ""})`,
        )
        .bind(id, userId, name, at, at, ...(describes ? [description] : [])),
      changeRow(db, userId, entity, id, {
        name,
        ...(describes ? { description } : {}),
        createdAt: at,
        updatedAt: at,
      }),
    );
    found.push({ id, name });
  }
  return found;
}

/**
 * Makes what enrichment gave an item exactly `wanted`: adds what is missing and removes the rest
 * of its own. What another hand set stays (decision 1840).
 */
function membershipStatements(
  db: D1Database,
  userId: string,
  table: "item_tags" | "item_topics",
  itemId: string,
  wanted: { id: string }[],
  rows: Membership[],
  at: number,
): D1PreparedStatement[] {
  const [column, entity, field] =
    table === "item_tags"
      ? (["tag_id", "item_tag", "tagId"] as const)
      : (["topic_id", "item_topic", "topicId"] as const);
  const live = rows.filter((r) => r.deleted_at === null);
  const have = new Set(live.map((r) => r.target));
  const wantedIds = new Set(wanted.map((w) => w.id));
  const statements: D1PreparedStatement[] = [];
  for (const { id: targetId } of wanted) {
    if (have.has(targetId)) continue;
    const id = newId();
    statements.push(
      db
        .prepare(
          `INSERT INTO ${table} (id, user_id, item_id, ${column}, set_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'enrichment', ?, ?)`,
        )
        .bind(id, userId, itemId, targetId, at, at),
      changeRow(db, userId, entity, id, {
        itemId,
        [field]: targetId,
        createdAt: at,
        updatedAt: at,
      }),
    );
  }
  for (const row of live.filter((r) => r.set_by === "enrichment" && !wantedIds.has(r.target)))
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
