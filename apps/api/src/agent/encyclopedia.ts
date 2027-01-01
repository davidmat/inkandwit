/**
 * The Librarian's Encyclopedia tools (decisions 213 to 216 and 227). Reading a page shows its
 * body, citations and links but never the owner's notes on it, which no model sees. Every write
 * goes through `EncyclopediaActions`, which refuses a body with an uncited sentence, a citation of
 * something outside the library, a quote that is not word for word, a page not in English, or a
 * page past the size limit, and logs the change with its undo. The moves on items (Archive, Mark as read,
 * Delete) exist only in a run answering the owner's own comment, and only when the comment asks
 * for them.
 */

import type { ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { Activities } from "../activity";
import { EncyclopediaActions, type PageActionResult } from "../encyclopedia/actions";
import { Comments } from "../encyclopedia/comments";
import { PAGE_READS_PER_RUN } from "../encyclopedia/compile";
import { embedPage } from "../encyclopedia/embed";
import { InstructedActions } from "../encyclopedia/items";
import { Encyclopedia } from "../encyclopedia/pages";
import { MAX_PAGE_CHARS, sections } from "../encyclopedia/text";
import type { ActionResult } from "../librarian";
import { instructionOf } from "./cards";
import { commentsFor, pageForRun } from "./page-reading";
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

export function encyclopediaTools(host: ToolHost): ToolRegistration[] {
  const db = () => host.env().DB;
  const runOf = (conversation: unknown) => host.run(String(conversation));
  const actions = (conversation: unknown) =>
    new EncyclopediaActions(db(), host.userId(), runOf(conversation)?.id ?? null);
  /** The result, once the page it wrote is embedded. */
  const written = async (result: PageActionResult): Promise<Output> => {
    if ("ok" in result)
      for (const pageId of [result.pageId, ...(result.alsoWrote ?? [])])
        await embedPage(host.env(), host.userId(), pageId);
    return acted(result);
  };
  // The open comments each run has been shown by read_page ("shown"): a compile or upkeep run may
  // answer those, a comment run only its own (issue #88).

  const PageArgs = obj({
    pageId: str(),
    section: opt(
      str({
        description:
          'The heading of one section, as the outline has it ("" for the lead): its text and only the sources it cites.',
        maxLength: 200,
      }),
    ),
    whole: opt(
      bool({
        description: "The whole page with every source: to check, split, merge or rewrite it",
      }),
    ),
  });
  const readPage: ToolRegistration<typeof PageArgs> = {
    name: "read_page",
    description:
      "Read an Encyclopedia page: one section with the sources it cites and what they say, or its lead, its sections with their lengths, its links and open comments; the whole page only when you need all of it.",
    parameters: PageArgs,
    replay: "safe",
    async execute({ pageId, section, whole }, api) {
      const run = runOf(api.conversationId);
      if (run && !host.notes.take(run.id, "read", PAGE_READS_PER_RUN))
        return text(`Not done: at most ${PAGE_READS_PER_RUN} pages are read in one run.`, true);
      const page = await new Encyclopedia(db(), host.userId()).get(pageId);
      if (!page) return text("No such page.", true);
      // A source in an item marked "do not process" (perhaps after the page was written) is cited
      // by reference only: its words never reach a model (decision 285).
      const withheld = await doNotProcess(
        db(),
        host.userId(),
        page.citations.map((c) => c.itemId).filter((id): id is string => !!id),
      );
      // The owner's notes on the page stay out: no model sees them.
      const own = run?.kind === "comment" ? (run.commentId ?? null) : null;
      const answer = pageForRun(page, { section, whole }, withheld, own);
      if (!answer)
        return text(
          `No section headed “${section}”. Its sections: ${
            sections(page.body)
              .map((s) => s.heading)
              .filter(Boolean)
              .join(" | ") || "none"
          }.`,
          true,
        );
      if (run && answer.openComments)
        host.notes.add(
          run.id,
          "shown",
          commentsFor(page, own).shown.map((c) => c.id),
        );
      return text(answer);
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
    confirm: opt(
      bool({
        description: "Set only after you were shown a page much like it and it is another subject",
      }),
    ),
    reason: reasonField,
  });
  const createPage: ToolRegistration<typeof CreateArgs> = {
    name: "create_page",
    description:
      "Write a new page, filed under parent pages (a Topic, a platform, a company) with typed links. For a named subject that a source is mainly about and says enough on, or that several sources say something about; never for a mention or an author's byline.",
    parameters: CreateArgs,
    async execute({ confirm, ...args }, api) {
      const run = runOf(api.conversationId);
      // Two pages on one subject under nearly one name are hard to tell apart later (#1017).
      const alike = confirm ? [] : await actions(api.conversationId).titledLike(args.title);
      if (alike.length)
        return text(
          `Not done: a page like this exists: ${alike
            .map((p) => `[page:${p.id}] ${p.kind} “${p.title}”`)
            .join(
              ", ",
            )}. Write there with write_section, or call create_page again with confirm when yours is about something else.`,
          true,
        );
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
      "Split a page that grew past the size limit or covers several subjects, such as a Topic page longer than an overview: the parts become pages filed under it, and it keeps the body you give.",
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
      "Archive an item, only when the owner's comment or Chat message tells you to. Never permanent.",
      (a, id, words) => a.moveToShelf(id, "stacks", words),
    ),
    instructed(
      "mark_done",
      "Mark an item as read (the shelf named done), only when the owner's comment or Chat message tells you to.",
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
