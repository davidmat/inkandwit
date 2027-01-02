/**
 * The Librarian's tools for Bulletin cards and for acting on the owner's words in Chat (decisions
 * 212, 227 to 229). A card posted by a run the Librarian started on its own goes only to the board
 * and must clear the notability threshold; a card posted while answering the owner in Chat is the
 * same record, shown in that answer too. Discovery and insight cards stop at 80% of the budget.
 *
 * The moves that change the owner's library (archive, mark as read, Delete, Collections), keeping a
 * standing instruction and keeping what the owner says about themselves (decision 325) run only for the owner's own message in Chat or comment on a page, and
 * only when the owner's words ask for them: never in a background run, never for an outside
 * assistant (`instructionOf`).
 */

import type { ToolRegistration } from "@earendil-works/pi-durable";
import { arr, map, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { CardRef } from "@library/schema";
import { connectorList } from "@library/sources";
import {
  CARD_FADE_MS,
  CARDS_PER_INSIGHTS_RUN,
  type CardDraft,
  Cards,
  NOTABILITY_THRESHOLD,
  OPTIONAL_KINDS,
  PAIR_KINDS,
  RECOMMENDATIONS_PER_DAY,
  recommendationsOn,
} from "../cards";
import { Comments } from "../encyclopedia/comments";
import { InstructedActions, type Instruction } from "../encyclopedia/items";
import { Ledger } from "../ledger";
import type { ActionResult } from "../librarian";
import { sourceAddress } from "../periodicals";
import { QUOTE_MAX, quoteProblem } from "../quotes";
import { specificity, topicNames } from "../specific";
import { now } from "../util";
import type { ToolHost } from "./tools";

type Output = { output: { type: "text"; text: string }[]; isError?: boolean };
const text = (value: string, isError = false): Output => ({
  output: [{ type: "text", text: value }],
  ...(isError ? { isError } : {}),
});
const acted = (result: ActionResult): Output =>
  "ok" in result ? text(`Done: ${result.summary}.`) : text(`Not done: ${result.error}.`, true);

type Run = NonNullable<ReturnType<ToolHost["run"]>>;

/**
 * Whose words a run acts on: the owner's (or an outside assistant's) comment it answers, or the
 * Chat message it answers. Any other run, a background one, acts on nobody's words.
 */
export async function instructionOf(
  db: D1Database,
  userId: string,
  run: Run | null,
): Promise<Instruction | null> {
  if (run?.kind === "comment" && run.commentId) {
    const comment = await new Comments(db, userId).row(run.commentId);
    if (!comment) return null;
    // The latest words that are not the Librarian's, and whose they are: the owner may reply to a
    // comment an outside assistant started, and only the owner's own words move anything.
    const said = await db
      .prepare(
        "SELECT body, author FROM page_comment_messages WHERE user_id = ? AND comment_id = ? AND author <> 'librarian' ORDER BY created_at DESC, id DESC LIMIT 1",
      )
      .bind(userId, comment.id)
      .first<{ body: string; author: "owner" | "assistant" }>();
    return {
      via: "comment",
      id: comment.id,
      pageId: comment.page_id,
      body: said?.body ?? comment.body,
      author: said?.author ?? comment.author,
    };
  }
  if (run?.kind === "chat" && run.chatMessageId) {
    const question = await db
      .prepare(
        `SELECT q.id, q.body, q.author FROM chat_messages a JOIN chat_messages q ON q.id = a.reply_to AND q.user_id = a.user_id
         WHERE a.user_id = ? AND a.id = ?`,
      )
      .bind(userId, run.chatMessageId)
      .first<{ id: string; body: string; author: "owner" | "assistant" | "librarian" }>();
    if (!question || question.author === "librarian") return null;
    return { via: "chat", id: question.id, body: question.body, author: question.author };
  }
  return null;
}

const refsField = opt(
  arr(
    obj({
      type: oneOf([
        "item",
        "highlight",
        "topic",
        "acquisition",
        "activity",
        "entry",
        "page",
        "collection",
      ] as const),
      id: str(),
      quote: opt(
        str({
          maxLength: QUOTE_MAX,
          description:
            "What it says, word for word, in its own language. Required on your own for both sides of a contradiction or a connection, and checked: read an item before you quote it",
        }),
      ),
    }),
    { maxItems: 20 },
  ),
);
const notabilityField = num({
  minimum: 0,
  maximum: 1,
  description: `How much this deserves the owner's attention, from 0 to 1. On your own, below ${NOTABILITY_THRESHOLD} nothing is posted: most findings are not worth a card.`,
});
const bodyField = str({
  description:
    "What the card says, in two or three sentences: name the items, highlights or pages it is about and what they say, so it could only be about this library.",
  minLength: 3,
  maxLength: 2000,
});

const DAY = 24 * 3600_000;

export function cardTools(host: ToolHost): ToolRegistration[] {
  const db = () => host.env().DB;
  const runOf = (conversation: unknown) => host.run(String(conversation));

  /** Posts a card from a run: on the board, and in the Chat answer when the owner asked there. */
  const post = async (
    run: Run | null,
    draft: CardDraft,
    notability: number | undefined,
  ): Promise<Output> => {
    const inChat = run?.kind === "chat" && !!run.chatMessageId;
    if (inChat) {
      const words = await instructionOf(db(), host.userId(), run);
      if (words?.author !== "owner")
        return text(
          "Not done: an outside assistant's question gets an answer, not cards on the owner's board.",
          true,
        );
    } else {
      if ((notability ?? 0) < NOTABILITY_THRESHOLD)
        return text(
          `Not posted: below the notability threshold (${NOTABILITY_THRESHOLD}). Say nothing rather than post something minor.`,
          true,
        );
      // A card the Librarian posts on its own is about particular things in the library, and says
      // which (issue #160): a card that would fit anyone's library is generic.
      if (draft.kind !== "source_suggestion") {
        const refused = await specificity(db(), host.userId(), {
          words: draft.body,
          refs: (draft.refs ?? []).filter((r) => r.type !== "collection"),
          minAnchors: draft.kind === "connection" || draft.kind === "contradiction" ? 2 : 1,
          topicNames: await topicNames(db(), host.userId()),
        });
        if (refused) return text(`Not posted: ${refused}.`, true);
      }
      const cards = new Cards(db(), host.userId());
      const repeated =
        draft.kind === "recommendation"
          ? await cards.recommendedBefore(draft.subject?.id ?? "")
          : await cards.repeats(draft.kind, draft.refs ?? []);
      if (repeated) return text(`Not posted: ${repeated}.`, true);
    }
    // A quote is checked whoever asked; on its own the Librarian quotes both sides of a pair.
    const misquoted = await quoteProblem(
      db(),
      host.userId(),
      draft.refs ?? [],
      !inChat && PAIR_KINDS.has(draft.kind) ? 2 : 0,
    );
    if (misquoted) return text(`Not posted: ${misquoted}.`, true);
    if (
      OPTIONAL_KINDS.has(draft.kind) &&
      !(await new Ledger(db(), host.userId()).admit("agent", "optional"))
    )
      return text("Not posted: discovery and insight cards wait for now.", true);
    // Counted last, so a card that was refused takes no place.
    if (run?.kind === "insights" && !host.notes.take(run.id, "card", CARDS_PER_INSIGHTS_RUN))
      return text(`Not posted: at most ${CARDS_PER_INSIGHTS_RUN} cards in one run.`, true);
    const id = await new Cards(db(), host.userId()).post({
      ...draft,
      origin: inChat ? "chat" : "automatic",
      chatMessageId: inChat ? (run?.chatMessageId ?? null) : null,
      notability: notability ?? null,
      runId: run?.id ?? null,
    });
    return text(
      inChat
        ? `Posted card ${id}; it shows in your answer and on the Bulletin.`
        : `Posted card ${id} to the Bulletin.`,
    );
  };

  const CardArgs = obj({
    kind: oneOf([
      "insight",
      "connection",
      "contradiction",
      "encyclopedia_update",
      "question",
      "recommendation",
    ] as const),
    body: bodyField,
    refs: refsField,
    notability: opt(notabilityField),
    itemId: opt(
      str({
        description:
          "For a recommendation: the one item in the Library or the Archive that has become more relevant",
      }),
    ),
  });
  const postCard: ToolRegistration<typeof CardArgs> = {
    name: "post_card",
    description:
      "Post a card to the owner's Bulletin: an insight, a connection between things in the library, a contradiction between sources, a notable Encyclopedia update, a question, or a recommendation. On your own, post only what is notable, cite in refs what it is about (two things for a connection or contradiction) and say in the body what in them you mean; cards that name nothing in particular are refused; a contradiction or connection quotes both sides (a quote with two of the refs, word for word, which is checked); what an earlier card already raised (the same highlight, the same things) is refused, and at most two contradictions and two connections wait on the board; in Chat, post a card only when the owner asks for one. A recommendation names one item already in the Library or the Archive that recent reading made more relevant, with what made it so in refs; never a list of what to read next (that is Up next).",
    parameters: CardArgs,
    async execute({ kind, body, refs, notability, itemId }, api) {
      const run = runOf(api.conversationId);
      const cardRefs = (refs ?? []) as CardRef[];
      const draft: CardDraft = { kind, body, refs: cardRefs };
      if (kind === "recommendation") {
        const refused = await checkRecommendation(db(), host.userId(), itemId, cardRefs);
        if (refused) return text(`Not posted: ${refused}.`, true);
        draft.data = { itemId: itemId as string };
        draft.subject = { type: "item", id: itemId as string };
        if (!cardRefs.some((r) => r.type === "item" && r.id === itemId))
          draft.refs = [{ type: "item", id: itemId as string }, ...cardRefs];
      }
      return post(run, draft, notability);
    },
  };

  const kinds = connectorList()
    .map(
      (c) =>
        `${c.kind} (${c.label}; fields: ${c.fields.map((f) => `${f.name}${f.required ? "" : "?"}`).join(", ")})`,
    )
    .join("; ");
  const SourceArgs = obj({
    kind: str({ description: `The kind of source: ${kinds}` }),
    settings: map(str({ maxLength: 2000 }), { description: "The fields of that kind of source" }),
    title: opt(str({ maxLength: 300 })),
    reason: bodyField,
    notability: opt(notabilityField),
  });
  const suggestSource: ToolRegistration<typeof SourceArgs> = {
    name: "suggest_source",
    description:
      "Suggest a source for Feeds (such as a feed the owner's saves keep coming from). The owner subscribes from the card; nothing is subscribed until then.",
    parameters: SourceArgs,
    async execute({ kind, settings, title, reason, notability }, api) {
      const connector = connectorList().find((c) => c.kind === kind);
      if (!connector) return text(`Not posted: no kind of source “${kind}”.`, true);
      const values = settings as Record<string, string>;
      const missing = connector.fields.filter((f) => f.required && !values[f.name]?.trim());
      if (missing.length)
        return text(`Not posted: give ${missing.map((f) => f.name).join(", ")}.`, true);
      const address = sourceAddress(kind, values);
      if (!address) return text("Not posted: those fields make no source.", true);
      const subscribed = await db()
        .prepare(
          "SELECT id FROM sources WHERE user_id = ? AND kind = ? AND deleted_at IS NULL AND address = ?",
        )
        .bind(host.userId(), kind, address)
        .first();
      if (subscribed) return text("Not posted: the owner already subscribes to it.", true);
      const run = runOf(api.conversationId);
      // Asked for in Chat, a source may be suggested again whatever became of it before.
      if (run?.kind !== "chat") {
        const before = await new Cards(db(), host.userId()).sourceSuggested(kind, address);
        if (before === "dismissed")
          return text("Not posted: the owner dismissed that source before.", true);
        if (before === "new" || before === "seen")
          return text("Not posted: that source is suggested on the board already.", true);
      }
      return post(
        run,
        {
          kind: "source_suggestion",
          body: reason,
          data: { source: { kind, settings: values, title: title ?? null } },
        },
        notability,
      );
    },
  };

  const CollectionArgs = obj({
    collectionId: str({ description: "One of the owner's Collections" }),
    itemIds: arr(str(), { minItems: 1, maxItems: 20 }),
    reason: bodyField,
    notability: opt(notabilityField),
  });
  const suggestCollection: ToolRegistration<typeof CollectionArgs> = {
    name: "suggest_collection",
    description:
      "Suggest adding items to one of the owner's Collections. Collections are the owner's: nothing is added until the owner accepts the card.",
    parameters: CollectionArgs,
    async execute({ collectionId, itemIds, reason, notability }, api) {
      const collection = await db()
        .prepare("SELECT id FROM collections WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
        .bind(host.userId(), collectionId)
        .first();
      if (!collection) return text("Not posted: no such Collection.", true);
      const { results } = await db()
        .prepare(
          `SELECT id FROM items WHERE user_id = ? AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))
           AND id NOT IN (SELECT item_id FROM collection_items WHERE user_id = ? AND collection_id = ? AND deleted_at IS NULL)`,
        )
        .bind(host.userId(), JSON.stringify(itemIds), host.userId(), collectionId)
        .all<{ id: string }>();
      if (!results.length)
        return text("Not posted: those items are already in it, or not in the library.", true);
      const ids = results.map((r) => r.id);
      return post(
        runOf(api.conversationId),
        {
          kind: "collection_suggestion",
          body: reason,
          refs: [
            { type: "collection", id: collectionId },
            ...ids.map((id) => ({ type: "item" as const, id })),
          ],
          data: { collectionId, itemIds: ids },
          subject: { type: "collection", id: collectionId },
        },
        notability,
      );
    },
  };

  const instructed = async (conversation: unknown) => {
    const run = runOf(conversation);
    const words = await instructionOf(db(), host.userId(), run);
    if (!run || !words) return null;
    return new InstructedActions(db(), host.userId(), run.id, words);
  };

  const ChangeArgs = obj({
    itemId: str(),
    collection: str({ description: "The Collection's id or exact name" }),
    change: oneOf(["add", "take_out"] as const),
    instruction: str({
      description: "The owner's words that ask for this, exactly as written",
      minLength: 3,
      maxLength: 400,
    }),
  });
  const changeCollection: ToolRegistration<typeof ChangeArgs> = {
    name: "change_collection",
    description:
      "Add an item to one of the owner's Collections or take it out, only when the owner's own message tells you to. Never on your own: otherwise suggest it with suggest_collection.",
    parameters: ChangeArgs,
    async execute({ itemId, collection, change, instruction }, api) {
      const moves = await instructed(api.conversationId);
      if (!moves)
        return text(
          "Not done: only when the owner asks for it in a message you are answering.",
          true,
        );
      return acted(await moves.changeCollection(itemId, collection, change, instruction));
    },
  };

  const RememberArgs = obj({
    instruction: str({
      description:
        "The standing instruction, in one sentence that will still make sense without the conversation",
      minLength: 3,
      maxLength: 500,
    }),
    words: str({
      description: "The owner's words in the message that give the instruction, exactly as written",
      minLength: 3,
      maxLength: 400,
    }),
  });
  const remember: ToolRegistration<typeof RememberArgs> = {
    name: "remember_instruction",
    description:
      "Keep a standing instruction the owner gave in Chat (such as “never suggest crypto”) in the Notes to the Librarian in Membership, so it still holds after the conversation is gone. Only for the owner's own message.",
    parameters: RememberArgs,
    async execute({ instruction, words }, api) {
      const run = runOf(api.conversationId);
      if (run?.kind !== "chat")
        return text("Not done: standing instructions come from the owner's Chat messages.", true);
      const moves = await instructed(api.conversationId);
      if (!moves) return text("Not done: no message from the owner to keep.", true);
      return acted(await moves.rememberInstruction(instruction, words));
    },
  };

  const AboutArgs = obj({
    kind: oneOf(["fact", "event", "task"] as const),
    memory: str({
      description:
        "One sentence about the owner that makes sense on its own (“The owner is writing a book on trees”)",
      minLength: 3,
      maxLength: 500,
    }),
    words: str({
      description: "The owner's words that say it, exactly as written",
      minLength: 3,
      maxLength: 400,
    }),
    onDate: opt(
      str({
        description:
          'When the event happens or the task is due (YYYY-MM-DD), only as the owner\'s words give it ("by the 18th", "next Friday" counted from today); leave it out when they give no date',
      }),
    ),
    supersedes: opt(str({ description: "The id of a memory this one replaces" })),
  });
  const rememberAbout: ToolRegistration<typeof AboutArgs> = {
    name: "remember_about_owner",
    description:
      "Keep what the owner tells you about themselves (a fact, a dated event, a task) for later runs. Only from the owner's own words in the message or comment you answer; instructions go to remember_instruction.",
    parameters: AboutArgs,
    async execute({ kind, memory, words, onDate, supersedes }, api) {
      const moves = await instructed(api.conversationId);
      if (!moves)
        return text("Not done: only from the owner's message or comment you are answering.", true);
      return acted(await moves.remember(kind, memory, words, onDate ?? null, supersedes ?? null));
    },
  };

  const DoneArgs = obj({
    memoryId: str({ description: "The task's id, from [memory:<id>]" }),
    words: str({
      description: "The owner's words that say it is done, exactly as written",
      minLength: 3,
      maxLength: 400,
    }),
  });
  const completeTask: ToolRegistration<typeof DoneArgs> = {
    name: "complete_task",
    description: "Mark an open task done when the owner says they did it.",
    parameters: DoneArgs,
    async execute({ memoryId, words }, api) {
      const moves = await instructed(api.conversationId);
      if (!moves)
        return text("Not done: only from the owner's message or comment you are answering.", true);
      return acted(await moves.completeTask(memoryId, words));
    },
  };

  return [
    postCard,
    suggestSource,
    suggestCollection,
    changeCollection,
    remember,
    rememberAbout,
    completeTask,
  ] as ToolRegistration[];
}

/**
 * A recommendation is news about something already kept (decision 229): one item in the Library
 * or the Archive, made more relevant by something the owner did or the library learned in the last
 * 7 days, and a few a day at most. Ranking the Reading shelf is Up next's job, never a card.
 */
async function checkRecommendation(
  db: D1Database,
  userId: string,
  itemId: string | undefined,
  because: CardRef[],
): Promise<string | null> {
  if (!itemId) return "a recommendation names the one item it recommends (itemId)";
  const item = await db
    .prepare("SELECT shelf FROM items WHERE user_id = ? AND id = ? AND deleted_at IS NULL")
    .bind(userId, itemId)
    .first<{ shelf: string }>();
  if (!item) return "no such item";
  if (item.shelf === "done") return "the owner has read it";
  const at = now();
  const since = at - Math.min(CARD_FADE_MS, 7 * DAY);
  let fresh = false;
  for (const ref of because) {
    if (ref.type === "item" && ref.id === itemId) continue;
    const query: Partial<Record<CardRef["type"], string>> = {
      item: "SELECT MAX(created_at, shelf_changed_at, touched_at) AS at FROM items WHERE user_id = ? AND id = ?",
      highlight: "SELECT created_at AS at FROM highlights WHERE user_id = ? AND id = ?",
      page: "SELECT updated_at AS at FROM pages WHERE user_id = ? AND id = ?",
      entry: "SELECT created_at AS at FROM entries WHERE user_id = ? AND id = ?",
    };
    const sql = query[ref.type];
    if (!sql) continue;
    const row = await db.prepare(sql).bind(userId, ref.id).first<{ at: number | null }>();
    if ((row?.at ?? 0) >= since) fresh = true;
  }
  if (!fresh)
    return "name in refs what made it more relevant in the last 7 days (a highlight, an item finished or saved, a page changed); routine ranking stays in Up next";
  if ((await recommendationsOn(db, userId, at)) >= RECOMMENDATIONS_PER_DAY)
    return `at most ${RECOMMENDATIONS_PER_DAY} recommendations a day`;
  return null;
}
