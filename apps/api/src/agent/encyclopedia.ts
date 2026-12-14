/**
 * The Librarian's Encyclopedia tools (decisions 213 to 216 and 227). Reading a page shows its
 * body, citations and links but never the owner's notes on it, which no model sees. Every write
 * goes through `EncyclopediaActions`, which refuses a body with an uncited sentence, a citation of
 * something outside the library, a quote that is not word for word, a page not in English, or a
 * page past the size limit, and logs the change with its undo. The moves on items (Archive, Done,
 * Delete) exist only in a run answering the owner's own comment, and only when the comment asks
 * for them.
 */

import type { ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { BudgetRefused } from "@library/ai";
import { Activities } from "../activity";
import { modelsFor } from "../ai";
import { EncyclopediaActions, type PageActionResult } from "../encyclopedia/actions";
import { Comments } from "../encyclopedia/comments";
import { PAGE_READS_PER_RUN } from "../encyclopedia/compile";
import { asOfLabel } from "../encyclopedia/dates";
import { InstructedActions } from "../encyclopedia/items";
import { Encyclopedia } from "../encyclopedia/pages";
import { MAX_PAGE_CHARS } from "../encyclopedia/text";
import type { ActionResult } from "../librarian";
import { deleteVectors, pageEmbeddingText, upsertVector } from "../vectors";
import { instructionOf } from "./cards";
import { doNotProcess, type ToolHost } from "./tools";

type Output = { output: { type: "text"; text: string }[]; isError?: boolean };
const text = (value: unknown, isError = false): Output => ({
  output: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  ...(isError ? { isError } : {}),
});
const acted = (result: ActionResult | PageActionResult): Output =>
  "ok" in result
    ? text(
        `Done: ${result.summary}.${"pageId" in result ? ` The page is [page:${result.pageId}].` : ""}`,
      )
    : text(`Not done: ${result.error}.`, true);

const reasonField = str({
  description: "Why, in one or two sentences the owner will read in the activity log.",
  minLength: 3,
  maxLength: 600,
});
const bodyField = str({
  description:
    "Markdown: paragraphs, ## sections and - lists. Every sentence ends with its citation: [highlight:<id>], [note:<id>] or [item:<id>]. A capture (image, PDF region, video moment) can be shown as a figure: [figure:<highlight id>] alone on its own line.",
  minLength: 1,
  maxLength: MAX_PAGE_CHARS,
});

/**
 * Embeds a page for meaning-based search after the Librarian wrote it. Optional work: at 80% of
 * the budget the page is still found by keyword. A page no longer active (retired, merged) loses
 * its vectors instead, so it takes no place in meaning-based search (#261).
 */
async function embedPage(env: Env, userId: string, pageId: string): Promise<void> {
  const page = await new Encyclopedia(env.DB, userId).row(pageId);
  if (page?.status !== "active") {
    await deleteVectors(env.VECTORS, [
      { kind: "page", id: pageId },
      { kind: "concept_page", id: pageId },
    ]);
    return;
  }
  try {
    const [vector] = await (await modelsFor(env, userId)).embed(
      [pageEmbeddingText(page)],
      "optional",
    );
    if (vector) await upsertVector(env.VECTORS, userId, "page", pageId, vector);
    await deleteVectors(env.VECTORS, [{ kind: "concept_page", id: pageId }]);
  } catch (error) {
    if (!(error instanceof BudgetRefused)) throw error;
  }
}

export function encyclopediaTools(host: ToolHost): ToolRegistration[] {
  const db = () => host.env().DB;
  const runOf = (conversation: unknown) => host.run(String(conversation));
  const actions = (conversation: unknown) =>
    new EncyclopediaActions(db(), host.userId(), runOf(conversation)?.id ?? null);
  /** The result, once the page it wrote is embedded. */
  const written = async (result: PageActionResult): Promise<Output> => {
    if ("ok" in result) await embedPage(host.env(), host.userId(), result.pageId);
    return acted(result);
  };
  // The open comments each run has been shown by read_page ("shown"): a compile or upkeep run may
  // answer those, a comment run only its own (issue #88).

  const PageArgs = obj({ pageId: str() });
  const readPage: ToolRegistration<typeof PageArgs> = {
    name: "read_page",
    description:
      "Read an Encyclopedia page: its kind, title, summary, body, what it cites (with the quotes) and its links to other pages.",
    parameters: PageArgs,
    replay: "safe",
    async execute({ pageId }, api) {
      const run = runOf(api.conversationId);
      if (run && !host.notes.take(run.id, "read", PAGE_READS_PER_RUN))
        return text(`Not done: at most ${PAGE_READS_PER_RUN} pages are read in one run.`, true);
      const page = await new Encyclopedia(db(), host.userId()).get(pageId);
      if (!page) return text("No such page.", true);
      if (run)
        host.notes.add(
          run.id,
          "shown",
          page.comments.filter((c) => c.state !== "answered").map((c) => c.id),
        );
      // A highlight in an item marked "do not process" (perhaps after the page was written) is
      // cited by reference only: its quote never reaches a model (decision 285).
      const withheld = await doNotProcess(
        db(),
        host.userId(),
        page.citations.map((c) => c.itemId).filter((id): id is string => !!id),
      );
      // The owner's notes and the comments' authors stay out: notes never reach a model.
      return text({
        id: page.id,
        kind: page.kind,
        title: page.title,
        summary: page.summary,
        status: page.status,
        unreadOnly: page.unreadOnly,
        body: page.body,
        cites: page.citations.map((c) => ({
          ref: `[${c.type}:${c.id}]`,
          item: c.itemId,
          title: c.title,
          shelf: c.shelf,
          asOf: asOfLabel(c.asOf),
          quote:
            c.type === "highlight" && !(c.itemId && withheld.has(c.itemId)) ? c.quote : undefined,
        })),
        links: page.links.map((l) => ({
          relation: l.relation.key,
          direction: l.direction,
          page: `[page:${l.page.id}]`,
          title: l.page.title,
        })),
        openComments: page.comments
          .filter((c) => c.state !== "answered")
          .map((c) => ({
            id: c.id,
            kind: c.kind,
            mark: c.mark,
            quote: c.quote,
            said: c.messages.at(-1)?.body,
          })),
      });
    },
  };

  const NoArgs = obj({});
  const listKinds: ToolRegistration<typeof NoArgs> = {
    name: "list_page_kinds",
    description: "The catalogue of page kinds, with their definitions.",
    parameters: NoArgs,
    replay: "safe",
    async execute() {
      const kinds = await new Encyclopedia(db(), host.userId()).kinds();
      return text(
        kinds
          .filter((k) => k.status === "active")
          .map((k) => ({ key: k.key, definition: k.definition })),
      );
    },
  };

  const ParentArgs = obj({
    pageId: str(),
    relation: oneOf(["part_of", "made_by", "example_of", "implements", "extends"] as const),
    explanation: str({ minLength: 3, maxLength: 300 }),
  });
  const CreateArgs = obj({
    kind: str({
      description: "A key from the catalogue, such as concept, technology, organisation, person",
    }),
    title: str({ minLength: 1, maxLength: 120 }),
    summary: str({
      description: "One line on what the subject is or claims, never on its sources or the library",
      maxLength: 300,
    }),
    body: bodyField,
    parents: opt(arr(ParentArgs, { maxItems: 5 })),
    reason: reasonField,
  });
  const createPage: ToolRegistration<typeof CreateArgs> = {
    name: "create_page",
    description:
      "Write a new page, filed under parent pages (a Topic, a platform, a company) with typed links. Only when several sources support it.",
    parameters: CreateArgs,
    async execute(args, api) {
      const run = runOf(api.conversationId);
      return written(
        await actions(api.conversationId).createPage({
          ...args,
          parents: args.parents ?? [],
          cause:
            run?.kind === "upkeep" ? "upkeep" : run?.kind === "comment" ? "comment" : "compile",
        }),
      );
    },
  };

  const SectionArgs = obj({
    pageId: str(),
    heading: str({
      description:
        'The ## section to rewrite, as it is headed; "" for the lead. A new heading adds a section.',
      maxLength: 120,
    }),
    text: str({
      description:
        "The section's new text (without its heading), every sentence cited. Empty removes the section.",
      maxLength: MAX_PAGE_CHARS,
    }),
    rename: opt(
      str({
        description:
          "A new heading for the section, to rename it in place (not the lead). Without it the heading stays.",
        maxLength: 120,
      }),
    ),
    title: opt(str({ minLength: 1, maxLength: 120 })),
    summary: opt(str({ maxLength: 300 })),
    reason: reasonField,
  });
  const writeSection: ToolRegistration<typeof SectionArgs> = {
    name: "write_section",
    description:
      "Rewrite one section of a page (and optionally its title or summary). Every other section stays as it is.",
    parameters: SectionArgs,
    async execute(args, api) {
      const run = runOf(api.conversationId);
      return written(
        await actions(api.conversationId).writeSection({
          ...args,
          cause:
            run?.kind === "upkeep" ? "upkeep" : run?.kind === "comment" ? "comment" : "compile",
        }),
      );
    },
  };

  const PartArgs = obj({
    kind: str(),
    title: str({ minLength: 1, maxLength: 120 }),
    summary: str({ maxLength: 300 }),
    body: bodyField,
  });
  const SplitArgs = obj({
    pageId: str(),
    body: bodyField,
    parts: arr(PartArgs, { minItems: 1, maxItems: 6 }),
    reason: reasonField,
  });
  const splitPage: ToolRegistration<typeof SplitArgs> = {
    name: "split_page",
    description:
      "Split a page that grew past the size limit or covers several subjects: the parts become pages filed under it, and it keeps the body you give.",
    parameters: SplitArgs,
    async execute(args, api) {
      return written(await actions(api.conversationId).splitPage(args));
    },
  };

  const MergeArgs = obj({
    fromPageId: str({ description: "The page that is retired" }),
    intoPageId: str({ description: "The page that is kept" }),
    body: bodyField,
    reason: reasonField,
  });
  const mergePages: ToolRegistration<typeof MergeArgs> = {
    name: "merge_pages",
    description:
      "Merge a page into another that covers the same thing: the kept page takes the body you give, and links move to it.",
    parameters: MergeArgs,
    async execute(args, api) {
      const result = await actions(api.conversationId).mergePages(args);
      // The page merged away is retired: its vectors go.
      if ("ok" in result) await embedPage(host.env(), host.userId(), args.fromPageId);
      return written(result);
    },
  };

  const RetireArgs = obj({ pageId: str(), reason: reasonField });
  const retirePage: ToolRegistration<typeof RetireArgs> = {
    name: "retire_page",
    description:
      "Retire a page nothing in the library supports any more, or an orphan not worth keeping.",
    parameters: RetireArgs,
    async execute({ pageId, reason }, api) {
      return written(await actions(api.conversationId).retirePage(pageId, reason));
    },
  };

  const LinkArgs = obj({
    fromPageId: str(),
    toPageId: str(),
    relation: str({ description: "A relation key, such as part_of or made_by" }),
    explanation: str({ minLength: 3, maxLength: 300 }),
    reason: reasonField,
  });
  const linkPages: ToolRegistration<typeof LinkArgs> = {
    name: "link_pages",
    description:
      "Link a page to another with a typed relation: part_of (a service of a platform, a page under its Topic), made_by (a product by its company) or another from the catalogue. A page may have several parents.",
    parameters: LinkArgs,
    async execute(args, api) {
      return acted(await actions(api.conversationId).linkPages(args));
    },
  };

  const KindArgs = obj({
    key: str({
      description: "lowercase_with_underscores, such as 'event'",
      minLength: 3,
      maxLength: 40,
    }),
    name: str({ minLength: 3, maxLength: 40 }),
    definition: str({ minLength: 10, maxLength: 200 }),
    reason: reasonField,
  });
  const addKind: ToolRegistration<typeof KindArgs> = {
    name: "add_page_kind",
    description:
      "Add a kind of page to the catalogue when the material keeps calling for pages none of the kinds fits. Rarely.",
    parameters: KindArgs,
    async execute(args, api) {
      return acted(await actions(api.conversationId).addPageKind(args));
    },
  };

  const AnswerArgs = obj({
    commentId: str(),
    reply: str({
      description:
        "What you changed, or the answer, in a few sentences. Offer item moves here when not asked for them.",
      minLength: 3,
      maxLength: 2000,
    }),
    revised: opt(bool({ description: "Whether you revised the page for it" })),
  });
  const answerComment: ToolRegistration<typeof AnswerArgs> = {
    name: "answer_comment",
    description: "Answer the owner's comment once you have acted on it. This closes the thread.",
    parameters: AnswerArgs,
    async execute({ commentId, reply }, api) {
      const run = runOf(api.conversationId);
      const allowed =
        run?.kind === "comment"
          ? run.commentId === commentId
          : !!run && run.kind !== "chat" && host.notes.has(run.id, "shown", commentId);
      if (!allowed)
        return text(
          "Not done: answer only the comment this run was asked about, or an open comment you read on a page in this run.",
          true,
        );
      const result = await new Comments(db(), host.userId()).answer(commentId, reply);
      return result === "missing"
        ? text("No such comment.", true)
        : text("Answered; the thread is closed.");
    },
  };

  const MoveArgs = obj({
    itemId: str(),
    instruction: str({
      description:
        "The owner's words in the comment or Chat message that ask for this, exactly as written",
      minLength: 3,
      maxLength: 400,
    }),
  });
  const instructed = (
    name: string,
    description: string,
    act: (a: InstructedActions, itemId: string, instruction: string) => Promise<ActionResult>,
  ): ToolRegistration<typeof MoveArgs> => ({
    name,
    description,
    parameters: MoveArgs,
    async execute({ itemId, instruction }, api) {
      const run = runOf(api.conversationId);
      // Only the owner's own words, in a comment or a Chat message this run answers (decision 227).
      const words = await instructionOf(db(), host.userId(), run);
      if (!run || !words)
        return text(
          "Not done: only when the owner asks for it in a comment or a Chat message you are answering.",
          true,
        );
      const moves = new InstructedActions(db(), host.userId(), run.id, words);
      return acted(await act(moves, itemId, instruction));
    },
  });

  return [
    readPage,
    listKinds,
    createPage,
    writeSection,
    splitPage,
    mergePages,
    retirePage,
    linkPages,
    addKind,
    answerComment,
    instructed(
      "archive_item",
      "Archive an item to the Stacks, only when the owner's comment or Chat message tells you to. Never permanent.",
      (a, id, words) => a.moveToShelf(id, "stacks", words),
    ),
    instructed(
      "mark_done",
      "Mark an item Done, only when the owner's comment or Chat message tells you to.",
      (a, id, words) => a.moveToShelf(id, "done", words),
    ),
    instructed(
      "move_to_deleted",
      "Move an item to Deleted, only when the owner's comment or Chat message tells you to delete it. The owner can restore it; only the owner empties Deleted.",
      (a, id, words) => a.moveToDeleted(id, words),
    ),
  ] as ToolRegistration[];
}

/** For tests: the activity records a run wrote. */
export async function runActivities(db: D1Database, userId: string, runId: string) {
  const { results } = await db
    .prepare("SELECT id FROM activities WHERE user_id = ? AND run_id = ? ORDER BY created_at")
    .bind(userId, runId)
    .all<{ id: string }>();
  const activities = new Activities(db, userId);
  return Promise.all(results.map((r) => activities.get(r.id)));
}
